// Unit tests for Meet by Kayak: the rules a recording's parts must follow, the receipt that ties a caption
// to Kayak's speech-to-text, which translation engine a language goes to, the shared language list, and
// the calendar file. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { tmpdir } from "node:os";
import { join } from "node:path";

const bundle = (src, name) => {
  const out = join(tmpdir(), `${name}-${process.pid}.mjs`);
  buildSync({ entryPoints: [new URL(src, import.meta.url).pathname], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
  return import(out);
};
const REC = await bundle("../../apps/meet/src/recordings.ts", "meet-recordings");
const CAP = await bundle("../../apps/meet/src/captions.ts", "meet-captions");
const TR = await bundle("../../apps/meet/src/translate.ts", "meet-translate");
const ICS = await bundle("../../apps/meet/src/ics.ts", "meet-ics");
const L = await import(new URL("../../apps/meet/public/assets/langs.js", import.meta.url).href);
const MiB = 1024 * 1024;

// ---------------------------------------------------------------- recordings
test("recording: parts are 5 MiB, the size storage needs to join them", () => {
  assert.equal(REC.REC_PART, 5 * MiB);
});
test("recording: a part is accepted only at the full size, unless it is the last", () => {
  assert.equal(REC.partRefusal(1, REC.REC_PART, false), "");
  assert.equal(REC.partRefusal(7, 1, true), "");
  assert.equal(REC.partRefusal(7, REC.REC_PART, true), "");
  assert.match(REC.partRefusal(1, 3 * MiB, false), /Reload the meeting/);
  assert.match(REC.partRefusal(1, REC.REC_PART + 1, true), /too large/);
  assert.match(REC.partRefusal(1, 0, true), /empty/);
  for (const n of [0, -1, 1.5, REC.REC_MAX_PARTS + 1, NaN]) assert.equal(REC.partRefusal(n, REC.REC_PART, false), "Bad part.");
});
test("recording: a part sent twice counts once, and parts come back in order", () => {
  const raw = JSON.stringify([{ partNumber: 2, etag: "b", size: 5 }, { partNumber: 1, etag: "a", size: 5 }, { partNumber: 2, etag: "b2", size: 5 }, { partNumber: "x", etag: "bad" }, null]);
  assert.deepEqual(REC.partsOf(raw).map((p) => [p.partNumber, p.etag]), [[1, "a"], [2, "b2"]]);
  assert.deepEqual(REC.partsOf("not json"), []);
  assert.deepEqual(REC.partsOf(null), []);
});
test("recording: uneven parts are caught before storage is asked to join them", () => {
  const p = (n, size) => ({ partNumber: n, etag: "e" + n, size });
  assert.equal(REC.partsProblem([p(1, REC.REC_PART), p(2, REC.REC_PART), p(3, 1234)]), "");
  assert.equal(REC.partsProblem([p(1, 1234)]), "");
  assert.equal(REC.partsProblem([]), "");
  assert.match(REC.partsProblem([p(1, 6 * MiB), p(2, 6 * MiB), p(3, 2 * MiB)]), /part 1 is/); // what the browser used to send
  assert.match(REC.partsProblem([p(1, REC.REC_PART), p(2, 1234), p(3, REC.REC_PART)]), /part 2 is/);
  assert.match(REC.partsProblem([p(1, REC.REC_PART), p(2, REC.REC_PART + 1)]), /last part is larger/);
});
test("recording: finishing joins the parts, or says exactly what happened", async () => {
  const run = async (parts, { fail = false } = {}) => {
    const calls = [];
    const row = { id: "r", meeting_id: "m", r2_key: "k", upload_id: "u", parts: JSON.stringify(parts), status: "recording" };
    const env = {
      // Storage: the upload, no checkpoints, and a finished file whose first bytes are those of a WebM file.
      REC: { resumeMultipartUpload: () => ({ complete: async (list) => { calls.push(["complete", list.length]); if (fail) throw new Error("storage said no"); }, abort: async () => calls.push(["abort"]) }),
        list: async () => ({ objects: [], truncated: false }), delete: async () => {}, get: async () => ({ arrayBuffer: async () => Uint8Array.from(Buffer.from("1a45dfa39f4286810142f7810142f2810442f381084282847765626d", "hex")).buffer }) },
      // The database: the row is claimed by one finisher, read, and its status written (only that write is noted).
      DB: { prepare: (q) => ({ bind: (...a) => ({ run: async () => { if (/SET status = /.test(q)) calls.push(["status", a[0]]); return { meta: { changes: 1 } }; }, first: async () => row }) }) },
    };
    const out = await REC.finishRecording(env, row, fail === "salvaged" ? "salvaged" : "stopped");
    return { out, calls };
  };
  const full = { partNumber: 1, etag: "a", size: REC.REC_PART }, tail = { partNumber: 2, etag: "b", size: 99 };
  let r = await run([full, tail]);
  assert.deepEqual([r.out.status, r.out.parts], ["ready", 2]); assert.deepEqual(r.calls, [["complete", 2], ["status", "ready"]]);
  r = await run([]);
  assert.equal(r.out.status, "empty"); assert.deepEqual(r.calls, [["abort"], ["status", "empty"]]);
  const quiet = console.error; console.error = () => {};
  try {
    r = await run([{ ...full, size: 6 * MiB }, tail]);
    assert.equal(r.out.status, "failed"); assert.match(r.out.error, /part 1 is/); assert.deepEqual(r.calls, []); // storage is not even asked; a host's Stop leaves the upload open
    r = await run([full, tail], { fail: true });
    assert.equal(r.out.status, "failed"); assert.match(r.out.error, /storage said no/);
  } finally { console.error = quiet; }
});

// ---------------------------------------------------------------- caption receipts
test("captions: a receipt fits exactly one line, said by one person in one meeting", async () => {
  const secret = "unit-test-secret";
  const line = { room: "abc-defg-hjk", who: "Ria@Kayaksa.com", text: "We agree to the fee.", en: null, lang: "en", conf: 0.98, exp: Date.now() + 60_000 };
  const sig = await CAP.captionReceipt(secret, line);
  assert.equal(await CAP.captionReceiptOk(secret, line, sig), true);
  assert.equal(await CAP.captionReceiptOk(secret, { ...line, who: "ria@kayaksa.com" }, sig), true, "the same person, whatever the capitals in their email");
  for (const [what, changed] of [["the words", { text: "We agree to the fee. And the bonus." }], ["the translation", { en: "Something else" }], ["the speaker", { who: "kabir@kayaksa.com" }], ["the meeting", { room: "xyz-abcd-efg" }], ["the language", { lang: "hi" }], ["the confidence", { conf: 0.5 }], ["the expiry", { exp: line.exp + 60_000 }]])
    assert.equal(await CAP.captionReceiptOk(secret, { ...line, ...changed }, sig), false, `changing ${what} breaks the receipt`);
  assert.equal(await CAP.captionReceiptOk("another-secret", line, sig), false);
  assert.equal(await CAP.captionReceiptOk(secret, line, sig.slice(0, -2) + "zz"), false);
  assert.equal(await CAP.captionReceiptOk(secret, line, ""), false);
});
test("captions: a receipt stops working when it expires, and can't be made to last", async () => {
  const secret = "unit-test-secret";
  const old = { room: "r", who: "", text: "hello", en: null, lang: "en", conf: null, exp: Date.now() - 1 };
  assert.equal(await CAP.captionReceiptOk(secret, old, await CAP.captionReceipt(secret, old)), false, "expired");
  const far = { ...old, exp: Date.now() + 24 * 3600_000 };
  assert.equal(await CAP.captionReceiptOk(secret, far, await CAP.captionReceipt(secret, far)), false, "an expiry further off than receipts are ever given is refused");
  assert.equal(await CAP.captionReceiptOk(undefined, far, "x"), false, "no signing key, no receipts");
});

// ---------------------------------------------------------------- a piece of speech is taken once
const PIECE = { st: "k3J9x2ab7Qm1", seq: 7, at: 1_800_000_000_000 };
/** A stand-in for a Durable Object's storage: a Map that outlives the "room object" using it. */
const storage = (m = new Map()) => ({
  m,
  list: async ({ prefix, limit = Infinity }) => new Map([...m].filter(([k]) => k.startsWith(prefix)).sort().slice(0, limit)),
  put: async (k, v) => { m.set(k, structuredClone(v)); },
  delete: async (keys) => { assert.ok(keys.length <= 128, "storage deletes at most 128 keys in one go"); return keys.filter((k) => m.delete(k)).length; },
});
test("captions: the receipt names the piece of speech, and nothing about it can be changed", async () => {
  const secret = "unit-test-secret";
  const line = { room: "abc-defg-hjk", who: "Ria@Kayaksa.com", text: "We agree to the fee.", en: null, lang: "en", conf: 0.98, exp: Date.now() + 60_000, ...PIECE };
  const sig = await CAP.captionReceipt(secret, line);
  assert.equal(await CAP.captionReceiptOk(secret, line, sig), true);
  assert.equal(await CAP.captionReceiptOk(secret, { ...line, who: "ria@kayaksa.com" }, sig), true);
  for (const [what, changed] of [["its number in the run", { seq: 8 }], ["the run of captions", { st: "another-run-0001" }], ["the time spoken", { at: PIECE.at - 60_000 }], ["the words", { text: "We agree to the fee. And the bonus." }], ["the speaker", { who: "kabir@kayaksa.com" }], ["the meeting", { room: "xyz-abcd-efg" }], ["the expiry", { exp: line.exp + 1 }]])
    assert.equal(await CAP.captionReceiptOk(secret, { ...line, ...changed }, sig), false, `changing ${what} breaks the receipt`);
  const { st, seq, at, ...bare } = line;
  assert.equal(await CAP.captionReceiptOk(secret, bare, sig), false, "a receipt that names a piece of speech does not fit the line with the piece taken off");
  const plain = await CAP.captionReceipt(secret, bare);
  assert.equal(await CAP.captionReceiptOk(secret, bare, plain), true, "a line that names no piece (a page loaded before pieces were named) still has its receipt");
  assert.equal(await CAP.captionReceiptOk(secret, line, plain), false, "…and that receipt cannot be given a piece of speech afterwards");
  for (const bad of [{ st: "short" }, { st: "has spaces in it" }, { st: "x".repeat(41) }, { seq: 0 }, { seq: 1.5 }, { seq: "7" }, { seq: 2_000_000 }, { at: NaN }, { at: null }]) {
    const odd = { ...line, ...bad };
    assert.equal(await CAP.captionReceiptOk(secret, odd, await CAP.captionReceipt(secret, odd)), false, `a piece of speech that is not in the form Meet's pages send is refused: ${JSON.stringify(bad)}`);
  }
});
test("captions: a receipt in the form used before pieces were named is still accepted as it was", async () => {
  // Made here the way the first version made it, not by the code under test: receipts issued just before a deploy must still fit after it.
  const { createHmac } = await import("node:crypto");
  const secret = "unit-test-secret", exp = Date.now() + 60_000;
  const sig = createHmac("sha256", secret + ":caption").update(["abc-defg-hjk", "ria@kayaksa.com", String(exp), "hi", "0.931", "नमस्ते", "Hello"].join("\n")).digest("base64url");
  assert.equal(await CAP.captionReceiptOk(secret, { room: "abc-defg-hjk", who: "Ria@kayaksa.com", text: "नमस्ते", en: "Hello", lang: "hi", conf: 0.9312, exp }, sig), true);
});
test("captions: a retry is the same piece of speech; the same words said again are another", async () => {
  const now = 1_800_000_000_000;
  assert.deepEqual(CAP.segmentAsked(PIECE.st, "7", "0", now), { st: PIECE.st, seq: 7, at: now });
  assert.deepEqual(CAP.segmentAsked(PIECE.st, "7", "2500", now + 2500), { st: PIECE.st, seq: 7, at: now }, "a retry sent 2.5 s later says the speech is 2.5 s old, so the time spoken stays the same");
  assert.equal(CAP.segmentAsked(PIECE.st, "7", "-5000", now).at, now, "a browser cannot put its speech in the future");
  assert.equal(CAP.segmentAsked(PIECE.st, "7", String(3_600_000), now).at, now - CAP.RECEIPT_MS, "…or more than two minutes back");
  assert.equal(CAP.segmentAsked(PIECE.st, "7", "12.7", now).at, now - 12, "whole milliseconds");
  for (const [st, seq] of [[undefined, undefined], [PIECE.st, undefined], [undefined, "7"], ["short", "1"], [PIECE.st, "0"], [PIECE.st, "1.5"], [PIECE.st, "seven"], ["<script>alert(1)</script>", "1"]])
    assert.equal(CAP.segmentAsked(st, seq, "0", now), null, `no piece of speech is made of ${JSON.stringify([st, seq])}: the speech is transcribed on the earlier rules`);
  assert.equal(CAP.segmentOf({ text: "hello" }), undefined, "a caption message from a page loaded before pieces were named");
  assert.deepEqual(CAP.segmentOf({ ...PIECE, text: "hello" }), PIECE);
  for (const odd of [{ st: PIECE.st }, { ...PIECE, seq: "7" }, { ...PIECE, st: 5 }, { ...PIECE, at: "now" }, { seq: 7, at: 5 }]) assert.equal(CAP.segmentOf(odd), null);

  const first = await CAP.segmentId("Ria@Kayaksa.com", PIECE, "receipt-one");
  assert.deepEqual(await CAP.segmentId("ria@kayaksa.com", { ...PIECE, at: PIECE.at + 9 }, "receipt-two"), first, "transcribed again: another receipt, the same piece");
  const name = CAP.segmentName(first);
  assert.match(name, /^s[\w-]{22}\.7$/);
  assert.ok(!/ria|kayaksa/i.test(name) && !name.includes(PIECE.st), "what is stored holds neither the speaker's address nor the browser's own id");
  for (const [what, other] of [["the next piece of the run", await CAP.segmentId("ria@kayaksa.com", { ...PIECE, seq: 8 }, "x")], ["another run of captions", await CAP.segmentId("ria@kayaksa.com", { ...PIECE, st: "another-run-0001" }, "x")], ["another speaker with the same ids", await CAP.segmentId("kabir@kayaksa.com", PIECE, "x")]])
    assert.notEqual(CAP.segmentName(other), name, `${what} is a different piece`);
  // No piece named: the receipt itself is the identity, so the same receipt is the same line and no other is.
  const bare = await CAP.segmentId("ria@kayaksa.com", undefined, "receipt-one");
  assert.match(CAP.segmentName(bare), /^r[\w-]{22}\.0$/);
  assert.deepEqual(await CAP.segmentId("ria@kayaksa.com", undefined, "receipt-one"), bare);
  assert.notEqual(CAP.segmentName(await CAP.segmentId("ria@kayaksa.com", undefined, "receipt-two")), CAP.segmentName(bare));
});
test("captions: a piece is taken once, and the answer is the same after the room object restarts", async () => {
  const disk = storage(), now = PIECE.at + 500;
  const id = await CAP.segmentId("ria@kayaksa.com", PIECE, "receipt-one");
  assert.equal(await CAP.takeOnce(disk, id, PIECE.at, now), PIECE.at, "taken, at the time it was spoken");
  assert.equal(await CAP.takeOnce(disk, id, PIECE.at, now + 10), null, "the receipt handed in again");
  assert.equal(await CAP.takeOnce(disk, await CAP.segmentId("ria@kayaksa.com", { ...PIECE, at: PIECE.at + 3 }, "receipt-two"), PIECE.at + 3, now + 20), null, "the same piece transcribed again (a retry)");
  // A restart: a second copy of the code, with nothing in memory, and only the storage carried over.
  const AFTER = await bundle("../../apps/meet/src/captions.ts", "meet-captions-restarted");
  assert.notEqual(AFTER.takeOnce, CAP.takeOnce);
  const kept = storage(new Map(structuredClone([...disk.m])));
  assert.equal(await AFTER.takeOnce(kept, await AFTER.segmentId("ria@kayaksa.com", PIECE, "receipt-one"), PIECE.at, now + 30_000), null, "after a restart the room still knows the piece");
  assert.equal(await AFTER.takeOnce(storage(), id, PIECE.at, now + 30_000), PIECE.at, "(with its storage gone it would not: the transcript table's own rule is what stands then)");
  // What is not a repeat is taken: the next piece with the very same words, another speaker, a line with no piece named.
  assert.equal(await AFTER.takeOnce(kept, await AFTER.segmentId("ria@kayaksa.com", { ...PIECE, seq: 8 }, "x"), PIECE.at + 2000, now + 30_000), PIECE.at + 2000);
  assert.equal(await AFTER.takeOnce(kept, await AFTER.segmentId("kabir@kayaksa.com", PIECE, "x"), PIECE.at, now + 30_000), PIECE.at);
  const bare = await AFTER.segmentId("ria@kayaksa.com", undefined, "old-receipt");
  assert.equal(await AFTER.takeOnce(kept, bare, now, now), now);
  assert.equal(await AFTER.takeOnce(kept, bare, now + 5, now + 5), null, "a line with no piece named: its receipt works once");
  assert.equal(kept.m.size, 4);
  assert.ok([...kept.m.keys()].every((k) => /^cap:[rs][\w-]{22}:\d+$/.test(k)) && !JSON.stringify([...kept.m]).match(/ria|kabir|receipt|k3J9/), "the room keeps a fingerprint and two times for each piece, nothing else");
});
test("captions: lines are placed by when they were spoken, and one speaker's lines follow that speaker's numbering", async () => {
  const t = PIECE.at;
  assert.equal(CAP.spokenAt(t, 5, []), t, "the first line of a run keeps its time");
  assert.equal(CAP.spokenAt(t + 900, 5, [{ seq: 4, at: t }, { seq: 6, at: t + 2000 }]), t + 900, "a time that already fits is not touched");
  assert.equal(CAP.spokenAt(t, 5, [{ seq: 6, at: t + 2000 }]), t, "a piece that arrives after the one spoken after it keeps its own, earlier time");
  assert.ok(CAP.spokenAt(t - 400, 5, [{ seq: 3, at: t - 3000 }, { seq: 4, at: t }]) > t, "a later piece whose time came out earlier (a slow upload) goes after the earlier piece");
  const between = CAP.spokenAt(t + 5000, 5, [{ seq: 4, at: t }, { seq: 6, at: t + 250 }]);
  assert.ok(between > t && between < t + 250, "…and one that belongs between two lines goes between them");
  // Through the room's storage: pieces 1 to 6 handed in backwards, with times that are no help at all.
  const disk = storage(), who = "ria@kayaksa.com", when = {};
  for (const seq of [6, 5, 4, 3, 2, 1]) when[seq] = await CAP.takeOnce(disk, await CAP.segmentId(who, { st: PIECE.st, seq, at: 0 }, "x"), t + (seq % 2 ? 4000 : -4000), t + 10_000);
  assert.deepEqual(Object.keys(when).sort((a, b) => when[a] - when[b]), ["1", "2", "3", "4", "5", "6"]);
  assert.equal(new Set(Object.values(when)).size, 6, "no two lines of a run share a time");
  // Someone else's lines are not moved by any of that.
  assert.equal(await CAP.takeOnce(disk, await CAP.segmentId("kabir@kayaksa.com", { st: PIECE.st, seq: 1, at: 0 }, "x"), t + 123, t + 10_000), t + 123);
});
test("captions: what the room remembers is forgotten once a receipt could no longer be used", async () => {
  const disk = storage(), who = "ria@kayaksa.com", t = PIECE.at;
  assert.equal(CAP.TAKEN_MS, CAP.RECEIPT_MS + 60_000, "the life of a receipt and a minute over");
  assert.equal(await CAP.forgetOld(disk, t), null, "nothing kept, nothing to come back for");
  const id = (seq, st = PIECE.st) => CAP.segmentId(who, { st, seq, at: 0 }, "x");
  await CAP.takeOnce(disk, await id(1), t, t);
  await CAP.takeOnce(disk, await id(2), t + 5000, t + 5000);
  await CAP.takeOnce(disk, await id(1, "another-run-0001"), t + 6000, t + 6000);
  assert.equal(await CAP.forgetOld(disk, t + 60_000), t + CAP.TAKEN_MS, "says when the oldest can go");
  assert.equal(disk.m.size, 3);
  assert.equal(await CAP.takeOnce(disk, await id(1), t, t + CAP.TAKEN_MS - 1), null, "still known for the whole of that time");
  assert.equal(await CAP.forgetOld(disk, t + CAP.TAKEN_MS + 1), t + 5000 + CAP.TAKEN_MS);
  assert.equal(disk.m.size, 2, "the oldest has gone");
  // Tidied on the way too: the next piece of a run clears that run's old ones without waiting for the alarm.
  await CAP.takeOnce(disk, await id(3), t + 400_000, t + 400_000);
  assert.deepEqual([...disk.m.keys()].map((k) => k.split(":")[2]).sort(), ["1", "3"], "piece 2 of this run went when piece 3 was taken; the other run's waits for the alarm");
  assert.equal(await CAP.forgetOld(disk, t + 400_001), t + 400_000 + CAP.TAKEN_MS);
  assert.equal(disk.m.size, 1);
  // A line that could not be written to the transcript is given back, so it can be handed in again.
  const again = await id(9);
  assert.equal(await CAP.takeOnce(disk, again, t + 400_100, t + 400_100), t + 400_100);
  await CAP.giveBack(disk, again);
  assert.equal(await CAP.takeOnce(disk, again, t + 400_100, t + 400_200), t + 400_100);
  // Many at once (a flood within the room's limits) are cleared in batches storage accepts.
  const many = storage();
  for (let i = 1; i <= 300; i++) await CAP.takeOnce(many, await id(i, `flood-run-${String(i).padStart(4, "0")}`), t, t);
  assert.equal(await CAP.forgetOld(many, t + CAP.TAKEN_MS + 1), null);
  assert.equal(many.m.size, 0);
});

// ---------------------------------------------------------------- translation
test("languages: one list, and every language offered to read in can be translated", () => {
  assert.ok(L.READ_IN.length > 100, `"over 100 languages" is what the product page says (${L.READ_IN.length})`);
  assert.equal(new Set(L.READ_IN).size, L.READ_IN.length);
  for (const k of L.READ_IN) assert.ok(L.LANGUAGES[k], `${k} has a name`);
  const viaWriter = L.READ_IN.filter((k) => TR.route(k) === "writer");
  assert.deepEqual(viaWriter.sort(), ["as", "te"], "only Telugu and Assamese rely on the language model alone");
  assert.equal(new Set(Object.values(L.LANGUAGES)).size, Object.keys(L.LANGUAGES).length, "no language is listed twice under two codes");
  for (const k of ["hi", "bn", "mr", "te", "ta", "gu", "ur", "kn", "ml", "pa", "or", "as", "ne", "sd"]) assert.ok(L.READ_IN.includes(k), `${L.LANGUAGES[k]} is offered`);
  assert.ok(!L.READ_IN.includes("fil") && L.LANGUAGES.tl === "Filipino", "Filipino is offered once, under its standard code");
  assert.ok(!L.READ_IN.includes("sa") && L.LANGUAGES.sa === "Sanskrit", "a language that can be recognised but not written is named, not offered");
  assert.equal(L.langName("hi"), "Hindi"); assert.equal(L.langName("zz"), "ZZ"); assert.equal(L.langName(""), "");
});
test("translation: which engine a language goes to", () => {
  assert.equal(TR.route("hi"), "m2m"); assert.equal(TR.route("hi", "en"), "m2m"); assert.equal(TR.route("en", "te"), "writer");
  assert.equal(TR.route("te"), "writer"); assert.equal(TR.route("as"), "writer"); assert.equal(TR.route("fil"), "m2m"); assert.equal(TR.route("jw"), "m2m");
  assert.equal(TR.M2M.size, 100);
  assert.equal(TR.langCode(" HI "), "hi"); assert.equal(TR.langCode("zh-CN"), "zh-cn"); assert.equal(TR.langCode("english"), ""); assert.equal(TR.langCode(42), ""); assert.equal(TR.langCode("x"), "");
  assert.equal(TR.langName("fil"), "Filipino"); assert.equal(TR.langName("te"), "Telugu");
});
test("translation: falls back to the language model, and never passes the original off as a translation", async () => {
  const ai = (m2m, writer) => { const calls = []; return { calls, run: async (model, input) => { calls.push(model.includes("m2m") ? "m2m" : "writer"); const f = model.includes("m2m") ? m2m : writer; return f(input); } }; };
  let a = ai((i) => ({ translated_text: ` नमस्ते (${i.target_lang}) ` }), () => { throw new Error("not needed"); });
  assert.deepEqual(await TR.translate(a, "Hello", "hi"), { text: "नमस्ते (hi)", engine: "m2m" }); assert.deepEqual(a.calls, ["m2m"]);
  a = ai((i) => ({ translated_text: i.target_lang }), () => ({}));
  assert.equal((await TR.translate(a, "Hello", "fil")).text, "tl", "Filipino is asked for under the code the model knows");
  a = ai(() => { throw new Error("should not be asked"); }, (i) => ({ response: "హలో" }));
  assert.deepEqual(await TR.translate(a, "Hello", "te"), { text: "హలో", engine: "writer" }); assert.deepEqual(a.calls, ["writer"]);
  a = ai(() => { throw new Error("m2m is down"); }, () => ({ response: "नमस्ते" }));
  assert.deepEqual(await TR.translate(a, "Hello", "hi"), { text: "नमस्ते", engine: "writer" }); assert.deepEqual(a.calls, ["m2m", "writer"]);
  a = ai(() => ({ translated_text: "" }), () => ({ response: "  " }));
  const none = await TR.translate(a, "Hello", "hi");
  assert.equal(none.text, ""); assert.equal(none.engine, "");
  a = ai(() => { throw new Error("m2m is down"); }, () => { throw new Error("writer is down"); });
  const failed = await TR.translate(a, "Hello", "hi");
  assert.equal(failed.text, ""); assert.match(String(failed.error?.message), /m2m is down/);
});

// ---------------------------------------------------------------- the calendar file
test("calendar file: long lines are folded at 75 bytes without cutting a character in half", () => {
  assert.equal(ICS.foldIcs("SUMMARY:Short"), "SUMMARY:Short");
  for (const line of ["SUMMARY:" + "A".repeat(200), "SUMMARY:" + "बैठक ".repeat(40), "SUMMARY:" + "😀".repeat(60), "X".repeat(75), "X".repeat(76)]) {
    const folded = ICS.foldIcs(line), parts = folded.split("\r\n");
    assert.ok(parts.every((p) => Buffer.byteLength(p) <= 75), "no line is over 75 bytes");
    assert.ok(parts.slice(1).every((p) => p.startsWith(" ")), "continuation lines start with a space");
    assert.equal(folded.replace(/\r\n /g, ""), line, "unfolding gives the original back");
  }
});
test("calendar file: a whole meeting, with awkward punctuation in the title and the host's name", () => {
  const ics = ICS.meetingIcs({ id: "abc-defg-hjk", title: "Board; review, Q3\nfinal \\ draft", starts_at: "2026-12-10T04:30:00.000Z", duration_min: 45, host_name: 'Agarwal, Anuj: "CA"', host_email: "anuj@kayaksa.com" }, "https://meet.kayaksa.com", "2026-12-02T10:00:00.123Z");
  const lines = ics.replace(/\r\n /g, "").split("\r\n");
  assert.equal(lines[0], "BEGIN:VCALENDAR"); assert.equal(lines.at(-2), "END:VCALENDAR"); assert.equal(lines.at(-1), "", "the file ends with a line break");
  assert.ok(lines.includes(String.raw`SUMMARY:Board\; review\, Q3\nfinal \\ draft`), "semicolon, comma, backslash and the line break are all escaped");
  assert.ok(lines.includes("DTSTAMP:20261202T100000Z") && lines.includes("DTSTART:20261210T043000Z") && lines.includes("DTEND:20261210T051500Z"));
  assert.ok(lines.includes('ORGANIZER;CN="Agarwal, Anuj: CA":mailto:anuj@kayaksa.com'), "a name with a comma or colon is quoted, as the standard requires");
  assert.ok(lines.includes("UID:abc-defg-hjk@meet.kayaksa.com") && lines.includes("URL:https://meet.kayaksa.com/abc-defg-hjk"));
  assert.ok(ics.split("\r\n").every((l) => Buffer.byteLength(l) <= 75));
});
