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
