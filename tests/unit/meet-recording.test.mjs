// Unit tests for recordings that survive the host's browser going away: which checkpoints may be used
// to build the end of a recording (gaps, copies, out of order, a wrong checksum), what a file is judged
// from its own first bytes, and what closing a recording records. Storage and the database are small
// stand-ins kept in memory here. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildSync } from "esbuild";
import { tmpdir } from "node:os";
import { join } from "node:path";

const bundle = (src, name) => {
  const out = join(tmpdir(), `${name}-${process.pid}.mjs`);
  buildSync({ entryPoints: [new URL(src, import.meta.url).pathname], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
  return import(out);
};
const REC = await bundle("../../apps/meet/src/recordings.ts", "meet-recordings-o02");
const FMT = await bundle("../../packages/core/src/recording.ts", "core-recording-o02");
const MiB = 1024 * 1024, PART = REC.REC_PART;
const sha = (b) => createHash("sha256").update(b).digest("hex");
const hex = (h) => Uint8Array.from(Buffer.from(h.replace(/\s+/g, ""), "hex"));
// The first bytes Chromium's recorder writes for WebM, and the start of an MP4 file ("ftyp" at bytes 4 to 7).
const WEBM = hex("1a45dfa3 9f 42868101 42f78101 42f28104 42f38108 4282847765626d 42878104 42858102");
const MP4 = hex("00000024 66747970 69736f6d 00000200 69736f6d 69736f32");
/** `n` bytes that differ from byte to byte, optionally starting as a WebM file does. */
const bytes = (n, seed = 1, head = null) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + seed * 17) & 255; if (head) b.set(head.subarray(0, Math.min(n, head.length))); return b; };
const piece = (part, pos, body, key = `rec-tail/m/r/${part}-${pos}-${body.length}`) => ({ part, pos, len: body.length, sha256: sha(body), key });

// ---------------------------------------------------------------- what a file is, from its first bytes
test("recording type: WebM and MP4 are told from the file's first bytes", () => {
  assert.equal(FMT.containerOf(WEBM), "webm");
  assert.equal(FMT.containerOf(WEBM.buffer), "webm");
  assert.equal(FMT.containerOf(MP4), "mp4");
  assert.equal(FMT.containerOf(hex("00000018 66747970 6d703432")), "mp4");
});
test("recording type: anything else is neither, whatever it is called", () => {
  assert.equal(FMT.containerOf(new Uint8Array(64)), "");
  assert.equal(FMT.containerOf(new Uint8Array(0)), "");
  assert.equal(FMT.containerOf(null), "");
  assert.equal(FMT.containerOf(hex("1a45df")), ""); // cut short
  assert.equal(FMT.containerOf(new TextEncoder().encode("<!doctype html><title>not a video</title>")), "");
  // The same container family as WebM, but a Matroska file: not what a .webm name promises.
  assert.equal(FMT.containerOf(hex("1a45dfa3 a3 42868101 42f78101 42f28104 42f38108 4282886d6174726f736b61 42878104 42858102")), "");
  assert.equal(FMT.containerOf(hex("1a45dfa3 00000000 00000000")), ""); // the right first four bytes and nothing else
});
test("recording type: the recorder's reported type names a container, and only video/webm or video/mp4 do", () => {
  assert.equal(FMT.containerOfMime("video/webm;codecs=vp9,opus"), "webm");
  assert.equal(FMT.containerOfMime("video/webm"), "webm");
  assert.equal(FMT.containerOfMime("video/mp4;codecs=avc1.42E01E,mp4a.40.2"), "mp4");
  assert.equal(FMT.containerOfMime("VIDEO/MP4"), "mp4");
  for (const m of ["", null, undefined, "video/x-matroska;codecs=avc1", "audio/webm", "video/webmx", "text/html"]) assert.equal(FMT.containerOfMime(m), "");
});
test("recording type: a download is given the type and the extension of what the file is", () => {
  let h = FMT.downloadHeaders("webm", "Client review: Q3 / plan", "2026-12-03T10:00:00.000Z");
  assert.equal(h["Content-Type"], "video/webm"); assert.equal(h["Content-Disposition"], 'attachment; filename="Client review Q3  plan 2026-12-03.webm"');
  h = FMT.downloadHeaders("mp4", "Board", "2026-12-03T10:00:00.000Z");
  assert.equal(h["Content-Type"], "video/mp4"); assert.match(h["Content-Disposition"], /Board 2026-12-03\.mp4"$/);
  h = FMT.downloadHeaders("", "", "2026-12-03T10:00:00.000Z"); // neither: a plain file, never a video it is not
  assert.equal(h["Content-Type"], "application/octet-stream"); assert.match(h["Content-Disposition"], /meeting 2026-12-03\.bin"$/);
  assert.equal(h["X-Content-Type-Options"], "nosniff");
});
test("recording list: a recording closed by the server says so, and an ordinary one says nothing", () => {
  assert.equal(FMT.endedNote({ status: "ready", ended_how: "stopped", complete: 1 }), "");
  assert.equal(FMT.endedNote({ status: "ready" }), ""); // made before this was recorded
  assert.match(FMT.endedNote({ status: "ready", ended_how: "server", complete: 0 }), /Closed by Kayak after the host was lost\. The last few seconds may be missing\./);
  assert.match(FMT.endedNote({ status: "ready", ended_how: "server", complete: 1 }), /^Closed by Kayak after the host left\.$/);
  assert.match(FMT.endedNote({ status: "ready", ended_how: "stopped", complete: 0 }), /could not be uploaded/);
  assert.equal(FMT.endedNote({ status: "failed", ended_how: "server", complete: 0 }), "");
});

// ---------------------------------------------------------------- which checkpoints may be used
test("checkpoints: the usable run starts at byte 0 and has no gap", () => {
  const a = piece(1, 0, bytes(100)), b = piece(1, 100, bytes(50, 2)), c = piece(1, 150, bytes(70, 3));
  assert.deepEqual(REC.tailRun([a, b, c], 1).map((p) => p.pos), [0, 100, 150]);
  assert.equal(REC.reachOf(REC.tailRun([a, b, c], 1)), 220);
  assert.deepEqual(REC.tailRun([c, a, b], 1).map((p) => p.pos), [0, 100, 150], "out of order");
  assert.deepEqual(REC.tailRun([a, c], 1).map((p) => p.pos), [0], "a gap ends the run");
  assert.deepEqual(REC.tailRun([b, c], 1), [], "nothing at byte 0: nothing can be used");
  assert.deepEqual(REC.tailRun([a, b, c], 2), [], "another part's checkpoints are not this part's");
  assert.deepEqual(REC.tailRun([], 1), []);
});
test("checkpoints: copies and overlaps are never used twice", () => {
  const a = piece(1, 0, bytes(100)), b = piece(1, 100, bytes(50, 2)), c = piece(1, 150, bytes(70, 3));
  assert.deepEqual(REC.tailRun([a, a, b, b, c], 1).map((p) => p.pos), [0, 100, 150], "the same checkpoint twice");
  // After a merge the first 150 bytes are one object; the two it was made from may still be there.
  const merged = piece(1, 0, bytes(150, 9));
  assert.deepEqual(REC.tailRun([a, b, merged, c], 1).map((p) => [p.pos, p.len]), [[0, 150], [150, 70]], "the longer copy is the one used");
  const overlap = piece(1, 60, bytes(80, 4)); // starts inside bytes already covered
  assert.deepEqual(REC.tailRun([a, overlap, b], 1).map((p) => p.pos), [0, 100]);
  assert.deepEqual(REC.tailRun([{ ...a, pos: -1 }, { ...a, len: 0 }, { ...a, pos: 1.5 }, null], 1), [], "nonsense is ignored");
  const big = piece(1, 0, bytes(10)); big.len = PART + 1;
  assert.deepEqual(REC.tailRun([big], 1), [], "nothing reaches past the end of a part");
});
test("checkpoints: a part is built only from checkpoints that pass their checksum", async () => {
  const A = bytes(1000, 1), B = bytes(500, 2), C = bytes(700, 3);
  const store = new Map([["a", A], ["b", B], ["c", C]]);
  const read = async (k) => store.get(k)?.slice().buffer ?? null;
  const run = [piece(1, 0, A, "a"), piece(1, 1000, B, "b"), piece(1, 1500, C, "c")];
  let out = await REC.assemblePart(run, read);
  assert.equal(out.stopped, ""); assert.equal(out.used, 3);
  assert.equal(sha(out.bytes), sha(Buffer.concat([A, B, C])), "joined in order, byte for byte");

  const damaged = B.slice(); damaged[10] ^= 1; store.set("b", damaged); // one bit wrong in storage
  out = await REC.assemblePart(run, read);
  assert.match(out.stopped, /byte 1000 of part 1 failed its checksum/);
  assert.equal(out.used, 1); assert.equal(sha(out.bytes), sha(A), "only what came before the damaged checkpoint is used");

  store.set("b", B.slice(0, 499)); // the right start, a byte short
  assert.match((await REC.assemblePart(run, read)).stopped, /failed its checksum/);
  store.delete("b");
  out = await REC.assemblePart(run, read);
  assert.match(out.stopped, /was not in storage/); assert.equal(out.bytes.length, 1000);
  out = await REC.assemblePart(run, async () => { throw new Error("storage is away"); });
  assert.equal(out.bytes.length, 0); assert.match(out.stopped, /was not in storage/);
  assert.deepEqual([...(await REC.assemblePart([], read)).bytes], []);
});
test("checkpoints: an object's key and metadata say which bytes it holds", () => {
  const s = "a".repeat(64);
  assert.deepEqual(REC.pieceOf(REC.tailKey("abc-defg-hjk", "rec1", 3, 4096, 512), s, 512), { part: 3, pos: 4096, len: 512, sha256: s, key: "rec-tail/abc-defg-hjk/rec1/3-4096-512" });
  assert.equal(REC.pieceOf("rec-tail/abc-defg-hjk/rec1/3-4096-512", s, 511), null, "the object is not the length its key says");
  assert.equal(REC.pieceOf("rec-tail/abc-defg-hjk/rec1/3-4096-512", undefined, 512), null, "no checksum, no use");
  assert.equal(REC.pieceOf("rec-tail/abc-defg-hjk/rec1/notes.txt", s), null);
});
test("checkpoints: what the server holds is parts first, then checkpoints up to one whole part ahead", () => {
  const p = (n) => ({ partNumber: n, etag: "e" + n, size: PART });
  const full = (part) => ({ part, pos: 0, len: PART, sha256: "x", key: `k${part}` });
  assert.deepEqual(REC.heldOf([], []), { next: 1, held: 0 });
  assert.deepEqual(REC.heldOf([], [piece(1, 0, bytes(300))]), { next: 1, held: 300 });
  assert.deepEqual(REC.heldOf([p(1), p(2)], [piece(3, 0, bytes(300)), piece(3, 300, bytes(200, 2))]), { next: 3, held: 2 * PART + 500 });
  assert.deepEqual(REC.heldOf([p(1)], [full(2), piece(3, 0, bytes(40))]), { next: 2, held: 2 * PART + 40 }, "part 2 is on its way; its checkpoints and the start of part 3 are held");
  assert.deepEqual(REC.heldOf([p(1)], [piece(2, 0, bytes(10)), piece(3, 0, bytes(40))]), { next: 2, held: PART + 10 }, "part 3 does not count while part 2 is unfinished");
  assert.deepEqual(REC.heldOf([p(1)], [piece(1, 0, bytes(10))]), { next: 2, held: PART }, "checkpoints of a part that has arrived are ignored");
  assert.deepEqual(REC.heldOf([p(1), p(3)], []), { next: 2, held: PART }, "a part after a missing one is not held");
});
test("recording checksum: one value for the file, made from the parts' own SHA-256s", async () => {
  const a = bytes(5000, 1), b = bytes(123, 2);
  const want = `${sha(Buffer.concat([Buffer.from(sha(a), "hex"), Buffer.from(sha(b), "hex")]))}-2`;
  assert.equal(await REC.checksumOfParts([sha(a), sha(b)]), want);
  assert.notEqual(await REC.checksumOfParts([sha(b), sha(a)]), want, "order matters");
  assert.equal(await REC.checksumOfParts([sha(a), undefined]), "", "no value when a part has none");
  assert.equal(await REC.checksumOfParts([]), "");
  assert.equal(await REC.sha256Hex(a), sha(a));
});

// ---------------------------------------------------------------- storage and database stand-ins
/** A bucket in memory, with the multipart upload of one recording. Reads and writes are counted. */
function bucket() {
  const objects = new Map(), parts = new Map(), ops = { get: 0, put: 0, list: 0, del: 0 };
  const view = (key, o) => ({ key, size: o.body.length, customMetadata: o.meta, uploaded: new Date(o.at) });
  const b = {
    objects, parts, ops, completed: null, aborted: false, clock: Date.now(),
    async put(key, body, opts = {}) { ops.put++; objects.set(key, { body: new Uint8Array(body.buffer ? body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) : body), meta: opts.customMetadata || {}, at: b.clock }); },
    async get(key, opts = {}) { ops.get++; const o = objects.get(key); if (!o) return null; const r = opts.range; const body = r ? o.body.slice(r.offset, r.offset + r.length) : o.body.slice(); return { arrayBuffer: async () => body.buffer, size: o.body.length }; },
    async list({ prefix = "" } = {}) { ops.list++; return { objects: [...objects].filter(([k]) => k.startsWith(prefix)).map(([k, o]) => view(k, o)), truncated: false }; },
    async delete(keys) { ops.del++; for (const k of [].concat(keys)) objects.delete(k); },
    resumeMultipartUpload: (key) => ({
      uploadPart: async (n, body) => { parts.set(n, new Uint8Array(body)); return { partNumber: n, etag: `etag-${n}-${body.byteLength}` }; },
      complete: async (list) => { if (b.refuse) throw new Error(b.refuse); const all = Buffer.concat(list.map((p) => { const x = parts.get(p.partNumber); if (!x || p.etag !== `etag-${p.partNumber}-${x.length}`) throw new Error("no such part"); return x; })); objects.set(key, { body: new Uint8Array(all), meta: {}, at: b.clock }); b.completed = list.map((p) => p.partNumber); },
      abort: async () => { b.aborted = true; },
    }),
  };
  return b;
}
/** The one recording row, and the three statements closing a recording uses on it. */
function database(row) {
  return { row, prepare: (q) => ({ bind: (...a) => ({
    first: async () => ({ ...row }),
    run: async () => {
      if (/SET finishing_at = \?1/.test(q)) { if (row.status !== "recording" || row.finishing_at) return { meta: { changes: 0 } }; row.finishing_at = a[0]; return { meta: { changes: 1 } }; }
      if (/SET status = \?1/.test(q)) { if (row.status !== "recording") return { meta: { changes: 0 } }; Object.assign(row, { status: a[0], ended_at: a[1], finishing_at: null, ended_how: a[2], complete: a[3], tail_bytes: a[4], container: a[5], checksum: a[6], note: a[7], size: a[8], parts: a[9] }); }
      if (/SET finishing_at = NULL/.test(q)) row.finishing_at = null;
      return { meta: { changes: 1 } };
    },
  }) }) };
}
const recording = (over = {}) => ({ id: "r", meeting_id: "m", r2_key: "recordings/m/x.webm", upload_id: "u", parts: "[]", status: "recording", mime: "video/webm;codecs=vp9,opus", started_at: new Date().toISOString(), ...over });
const world = (over = {}) => { const row = recording(over), REC_ = bucket(), DB = database(row); return { row, env: { REC: REC_, DB }, store: REC_ }; };
/** Sends one checkpoint the way the route does. */
const checkpoint = (w, part, pos, body, sum = sha(body)) => REC.addCheckpoint(w.env, w.row, part, pos, body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength), sum);
/** Stores one part the way the route does (the upload itself, and the list in the row). */
const uploadPart = async (w, n, body, last = false) => {
  const p = await w.env.REC.resumeMultipartUpload(w.row.r2_key, w.row.upload_id).uploadPart(n, body);
  w.row.parts = JSON.stringify([...JSON.parse(w.row.parts), { ...p, size: body.length, sha256: sha(body), ...(last ? { last: true } : {}) }]);
  await REC.dropCheckpoints(w.env, w.row, n);
};
const stored = (w) => Buffer.from(w.store.objects.get(w.row.r2_key).body);
const tails = (w) => [...w.store.objects.keys()].filter((k) => k.startsWith("rec-tail/"));

// ---------------------------------------------------------------- checkpoints as they arrive
test("a checkpoint is stored only where the server's copy ends, and sent twice it is accepted twice", async () => {
  const w = world(), A = bytes(4000, 1, WEBM), B = bytes(3000, 2);
  let r = await checkpoint(w, 1, 0, A);
  assert.deepEqual(r, { ok: true, next: 1, held: 4000 });
  r = await checkpoint(w, 1, 4000, B);
  assert.deepEqual(r, { ok: true, next: 1, held: 7000 });
  assert.deepEqual(tails(w), ["rec-tail/m/r/1-0-4000", "rec-tail/m/r/1-4000-3000"]);
  r = await checkpoint(w, 1, 4000, B); // the answer was lost, so the page sent it again
  assert.equal(r.ok, true); assert.equal(r.held, 7000); assert.equal(tails(w).length, 2);
  r = await checkpoint(w, 1, 9000, bytes(10, 3)); // 2,000 bytes are missing before it
  assert.deepEqual([r.status, r.code, r.next, r.held], [409, "rec_sync", 1, 7000], "a checkpoint that would leave a gap is refused, with where to carry on");
  r = await checkpoint(w, 1, 4000, bytes(3000, 9)); // different bytes for a place already held
  assert.equal(r.status, 409);
  assert.equal(tails(w).length, 2, "nothing refused was stored");
});
test("a checkpoint that crosses with its own part arriving is accepted: those bytes are already stored", async () => {
  const w = world(), P1 = bytes(PART, 1, WEBM);
  await checkpoint(w, 1, 0, P1.subarray(0, 4 * MiB));
  const sentWith = { ...w.row }; // the row as the checkpoint's request read it, before the part arrived
  await uploadPart(w, 1, P1);
  const late = P1.subarray(4 * MiB, 4 * MiB + 1000);
  const r = await REC.addCheckpoint(w.env, sentWith, 1, 4 * MiB, late.buffer.slice(late.byteOffset, late.byteOffset + late.length), sha(late));
  assert.deepEqual(r, { ok: true, next: 2, held: PART });
  assert.deepEqual(tails(w), [], "and nothing more is stored for a part that is already whole");
});
test("a checkpoint that arrives damaged, or without its checksum, is not stored", async () => {
  const w = world(), A = bytes(4000, 1, WEBM);
  const damaged = A.slice(); damaged[2000] ^= 0xff;
  let r = await checkpoint(w, 1, 0, damaged, sha(A));
  assert.deepEqual([r.status, r.code], [400, "rec_sum"]);
  r = await checkpoint(w, 1, 0, A, "");
  assert.deepEqual([r.status, r.code], [400, "rec_sum"]);
  r = await checkpoint(w, 1, 0, A, "not-a-checksum");
  assert.equal(r.code, "rec_sum");
  assert.deepEqual(tails(w), []);
  for (const [part, pos, body, status] of [[0, 0, A, 400], [1, -1, A, 400], [1.5, 0, A, 400], [1, PART, A, 400], [REC.REC_MAX_PARTS + 1, 0, A, 400], [1, 0, new Uint8Array(0), 400], [1, PART - 10, A, 413]]) {
    r = await checkpoint(w, part, pos, body);
    assert.deepEqual([r.status, r.code], [status, "rec_part"], `part ${part}, byte ${pos}, ${body.length} bytes`);
  }
});
test("the first bytes must be the kind of video the browser said it records", async () => {
  let w = world();
  let r = await checkpoint(w, 1, 0, bytes(4000, 1, MP4)); // said WebM, sent MP4
  assert.deepEqual([r.status, r.code], [400, "rec_type"]); assert.match(r.error, /said it was recording WebM video/);
  r = await checkpoint(w, 1, 0, bytes(4000, 1)); // said WebM, sent something else
  assert.equal(r.code, "rec_type");
  assert.deepEqual(tails(w), [], "nothing is stored under a type it does not have");
  w = world({ mime: "video/mp4" });
  assert.equal((await checkpoint(w, 1, 0, bytes(4000, 1, MP4))).ok, true);
  assert.equal((await checkpoint(w, 1, 4000, bytes(500, 2))).ok, true, "only the start of the file is looked at");
  assert.equal(REC.wrongType({ mime: "video/webm" }, 1, 0, bytes(4000, 1, WEBM).buffer), "");
  assert.equal(REC.wrongType({ mime: null }, 1, 0, new Uint8Array(100).buffer), "", "a page from before this check names no type; the file is examined when it is closed");
  assert.equal(REC.wrongType({ mime: "video/webm" }, 2, 0, new Uint8Array(100).buffer), "");
});
test("many small checkpoints of a part are merged into one object, and nothing is lost by it", async () => {
  const w = world(), sent = [];
  for (let i = 0, pos = 0; i < 30; i++) { const b = bytes(1000 + i, i + 1, i ? null : WEBM); sent.push(b); const r = await checkpoint(w, 1, pos, b); assert.equal(r.ok, true); pos += b.length; assert.equal(r.held, pos); }
  assert.ok(tails(w).length < REC.TAIL_MERGE, `no more than ${REC.TAIL_MERGE - 1} objects for the part at any time (${tails(w).length} now)`);
  const out = await REC.finishRecording(w.env, w.row, "salvaged");
  assert.equal(out.status, "ready");
  assert.equal(sha(stored(w)), sha(Buffer.concat(sent)), "the file is exactly what was sent, in order");
});
test("checkpoints may run one whole part ahead of the uploaded parts, and no further", async () => {
  const w = world(), P1 = bytes(PART, 1, WEBM), P2 = bytes(PART, 2);
  assert.equal((await checkpoint(w, 1, 0, P1)).held, PART);
  assert.equal((await checkpoint(w, 2, 0, P2.subarray(0, 1000))).held, PART + 1000, "part 1 is still on its way; part 2 is already being protected");
  assert.equal((await checkpoint(w, 2, 1000, P2.subarray(1000))).held, 2 * PART);
  const r = await checkpoint(w, 3, 0, bytes(10, 3));
  assert.deepEqual([r.status, r.code, r.next, r.held], [409, "rec_sync", 1, 2 * PART], "a third part waits until the first has arrived");
  await uploadPart(w, 1, P1);
  assert.deepEqual(tails(w), [`rec-tail/m/r/2-0-1000`, `rec-tail/m/r/2-1000-${PART - 1000}`], "part 1 arrived whole, so its checkpoints are gone");
  assert.equal((await checkpoint(w, 3, 0, bytes(10, 3))).held, 2 * PART + 10);
});

// ---------------------------------------------------------------- closing a recording
test("a short recording that never filled a part is saved from its checkpoints, not recorded as empty", async () => {
  const w = world(), A = bytes(90_000, 1, WEBM), B = bytes(70_000, 2), C = bytes(40_000, 3);
  await checkpoint(w, 1, 0, A); await checkpoint(w, 1, A.length, B); await checkpoint(w, 1, A.length + B.length, C);
  const out = await REC.finishRecording(w.env, w.row, "salvaged");
  assert.equal(out.status, "ready"); assert.equal(out.size, 200_000); assert.equal(out.container, "webm");
  assert.equal(out.how, "server"); assert.equal(out.complete, false, "closed by the server: the end may be missing");
  assert.equal(out.tailBytes, 200_000);
  assert.equal(sha(stored(w)), sha(Buffer.concat([A, B, C])));
  assert.deepEqual([w.row.status, w.row.ended_how, w.row.complete, w.row.container, w.row.size, w.row.tail_bytes], ["ready", "server", 0, "webm", 200_000, 200_000]);
  assert.equal(w.row.checksum, `${sha(Buffer.from(sha(Buffer.concat([A, B, C])), "hex"))}-1`);
  assert.deepEqual(tails(w), [], "no checkpoint is left in storage once the recording is closed");
  assert.equal(w.row.finishing_at, null);
});
test("the end of a longer recording is built from checkpoints after the uploaded parts", async () => {
  const w = world(), P1 = bytes(PART, 1, WEBM), P2 = bytes(PART, 2), T = bytes(123_456, 3);
  await uploadPart(w, 1, P1); await uploadPart(w, 2, P2);
  await checkpoint(w, 3, 0, T.subarray(0, 100_000)); await checkpoint(w, 3, 100_000, T.subarray(100_000));
  const out = await REC.finishRecording(w.env, w.row, "salvaged");
  assert.deepEqual([out.status, out.parts, out.size, out.tailBytes], ["ready", 3, 2 * PART + 123_456, 123_456]);
  assert.deepEqual(w.store.completed, [1, 2, 3]);
  assert.equal(sha(stored(w)), sha(Buffer.concat([P1, P2, T])));
  assert.deepEqual(JSON.parse(w.row.parts).map((p) => [p.partNumber, p.size, !!p.built]), [[1, PART, false], [2, PART, false], [3, 123_456, true]]);
});
test("a part that was still on its way is built from its checkpoints, and the one after it too", async () => {
  const w = world(), P1 = bytes(PART, 1, WEBM), P2 = bytes(PART, 2), T = bytes(50_000, 3);
  await uploadPart(w, 1, P1);
  await checkpoint(w, 2, 0, P2.subarray(0, 3 * MiB)); await checkpoint(w, 2, 3 * MiB, P2.subarray(3 * MiB)); // all of part 2, as checkpoints
  await checkpoint(w, 3, 0, T); // and the start of part 3: the browser died while part 2 was uploading
  const out = await REC.finishRecording(w.env, w.row, "salvaged");
  assert.deepEqual([out.status, out.parts, out.size], ["ready", 3, 2 * PART + 50_000]);
  assert.equal(sha(stored(w)), sha(Buffer.concat([P1, P2, T])));
});
test("a damaged checkpoint is not used: the recording is closed with what is good before it", async () => {
  const w = world(), A = bytes(60_000, 1, WEBM), B = bytes(50_000, 2), C = bytes(40_000, 3);
  await checkpoint(w, 1, 0, A); await checkpoint(w, 1, 60_000, B); await checkpoint(w, 1, 110_000, C);
  w.store.objects.get("rec-tail/m/r/1-60000-50000").body[7] ^= 1; // one bit changes in storage
  const out = await REC.finishRecording(w.env, w.row, "salvaged");
  assert.equal(out.status, "ready"); assert.equal(out.size, 60_000, "only the checkpoint before the damaged one is in the file");
  assert.equal(sha(stored(w)), sha(A));
  assert.equal(out.complete, false); assert.match(w.row.note, /byte 60000 of part 1 failed its checksum/);
  assert.deepEqual(tails(w), []);
});
test("when the first checkpoint itself is damaged, nothing is saved and the row says empty", async () => {
  const w = world(), A = bytes(60_000, 1, WEBM);
  await checkpoint(w, 1, 0, A); await checkpoint(w, 1, 60_000, bytes(10, 2));
  w.store.objects.get("rec-tail/m/r/1-0-60000").body[100] ^= 1;
  const out = await REC.finishRecording(w.env, w.row, "salvaged");
  assert.equal(out.status, "empty"); assert.equal(w.row.status, "empty"); assert.equal(w.store.aborted, true);
  assert.match(w.row.note, /byte 0 of part 1 failed its checksum/);
});
test("stopped by the host: complete when the browser's last part is there, or the bytes add up", async () => {
  let w = world(); const P1 = bytes(PART, 1, WEBM), L = bytes(77_000, 2);
  await uploadPart(w, 1, P1); await uploadPart(w, 2, L, true);
  let out = await REC.finishRecording(w.env, w.row, "stopped", { bytes: PART + 77_000 });
  assert.deepEqual([out.status, out.how, out.complete, out.tailBytes], ["ready", "stopped", true, 0]);
  assert.deepEqual([w.row.ended_how, w.row.complete], ["stopped", 1]);

  // The last part never arrived, but checkpoints cover all of it: the file is whole all the same.
  w = world(); await uploadPart(w, 1, P1); await checkpoint(w, 2, 0, L);
  out = await REC.finishRecording(w.env, w.row, "stopped", { bytes: PART + 77_000 });
  assert.deepEqual([out.status, out.complete, out.tailBytes, out.size], ["ready", true, 77_000, PART + 77_000]);

  // The browser recorded more than ever arrived: saved, and marked as missing its end.
  w = world(); await uploadPart(w, 1, P1); await checkpoint(w, 2, 0, L.subarray(0, 50_000));
  out = await REC.finishRecording(w.env, w.row, "stopped", { bytes: PART + 77_000 });
  assert.deepEqual([out.status, out.complete, out.size], ["ready", false, PART + 50_000]);
  assert.deepEqual([w.row.ended_how, w.row.complete], ["stopped", 0]);

  // The browser sent its last part and then vanished before asking to close: the server closes a whole file.
  w = world(); await uploadPart(w, 1, P1); await uploadPart(w, 2, L, true);
  out = await REC.finishRecording(w.env, w.row, "salvaged");
  assert.deepEqual([out.how, out.complete], ["server", true]);
});
test("checkpoints are not used when the browser's own last part arrived", async () => {
  const w = world(), L = bytes(77_000, 1, WEBM);
  await checkpoint(w, 1, 0, L.subarray(0, 50_000)); // an early checkpoint, then the page stopped and sent the whole last part
  const p = await w.env.REC.resumeMultipartUpload("k", "u").uploadPart(1, L);
  w.row.parts = JSON.stringify([{ ...p, size: L.length, sha256: sha(L), last: true }]);
  const out = await REC.finishRecording(w.env, w.row, "stopped", { bytes: 77_000 });
  assert.deepEqual([out.status, out.size, out.tailBytes, out.complete], ["ready", 77_000, 0, true]);
  assert.deepEqual(tails(w), [], "and the checkpoint is removed");
});
test("parts after a missing one are left out, and the row says why", async () => {
  const w = world(), P1 = bytes(PART, 1, WEBM), P3 = bytes(1000, 3);
  await uploadPart(w, 1, P1);
  const p = await w.env.REC.resumeMultipartUpload("k", "u").uploadPart(3, P3);
  w.row.parts = JSON.stringify([...JSON.parse(w.row.parts), { ...p, size: 1000, last: true }]);
  const out = await REC.finishRecording(w.env, w.row, "salvaged");
  assert.deepEqual([out.status, out.parts, out.size, out.complete], ["ready", 1, PART, false]);
  assert.deepEqual(w.store.completed, [1]);
  assert.match(w.row.note, /part 2 never arrived/);
});
test("a file that is neither WebM nor MP4 is never marked ready", async () => {
  const quiet = console.error; console.error = () => {};
  try {
    const w = world({ mime: null }); // a page from before the type was sent: nothing was checked on the way in
    await uploadPart(w, 1, bytes(5000, 1), true);
    const out = await REC.finishRecording(w.env, w.row, "stopped");
    assert.equal(out.status, "failed"); assert.equal(out.notVideo, true);
    assert.equal(w.row.status, "failed"); assert.match(w.row.note, /neither WebM nor MP4/); assert.equal(w.row.container, null);
  } finally { console.error = quiet; }
});
test("an MP4 recording is recorded as MP4, and one stored under the wrong name says so", async () => {
  let w = world({ mime: "video/mp4;codecs=avc1.42E01E,mp4a.40.2", r2_key: "recordings/m/x.mp4" });
  await uploadPart(w, 1, bytes(5000, 1, MP4), true);
  let out = await REC.finishRecording(w.env, w.row, "stopped");
  assert.deepEqual([out.status, out.container, out.note], ["ready", "mp4", ""]);
  // Safari on a page from before this change: MP4 bytes that were named .webm when the upload was created.
  w = world({ mime: null });
  await uploadPart(w, 1, bytes(5000, 1, MP4), true);
  out = await REC.finishRecording(w.env, w.row, "stopped");
  assert.deepEqual([out.status, out.container], ["ready", "mp4"]);
  assert.match(w.row.note, /stored under a WebM name, but the file is MP4; it is downloaded as MP4/);
  assert.equal(w.row.container, "mp4");
});
test("closing is done by one caller at a time, and closing again changes nothing", async () => {
  const w = world();
  await uploadPart(w, 1, bytes(5000, 1, WEBM), true);
  const [a, b] = await Promise.all([REC.finishRecording(w.env, w.row, "stopped"), REC.finishRecording(w.env, w.row, "salvaged")]);
  assert.deepEqual([a.status, b.status].sort(), ["busy", "ready"], "of two at the same moment, one closes it and the other is told it is being closed");
  const again = await REC.finishRecording(w.env, w.row, "salvaged");
  assert.equal(again.status, "busy", "an already closed recording is not closed again");
  assert.deepEqual([w.row.status, w.row.ended_how], ["ready", a.status === "ready" ? "stopped" : "server"]);
});
test("when storage refuses to join the parts: a host's Stop leaves it open to try again, a server close records the failure", async () => {
  const quiet = console.error; console.error = () => {};
  try {
    let w = world(); await uploadPart(w, 1, bytes(5000, 1, WEBM), true);
    w.store.refuse = "storage said no";
    let out = await REC.finishRecording(w.env, w.row, "stopped");
    assert.deepEqual([out.status, w.row.status, w.row.finishing_at], ["failed", "recording", null]); assert.match(out.error, /storage said no/);
    w.store.refuse = "";
    out = await REC.finishRecording(w.env, w.row, "stopped");
    assert.equal(out.status, "ready", "and the next attempt saves it");
    w = world(); await uploadPart(w, 1, bytes(5000, 1, WEBM), true);
    w.store.refuse = "storage said no";
    out = await REC.finishRecording(w.env, w.row, "salvaged");
    assert.deepEqual([out.status, w.row.status], ["failed", "failed"]); assert.match(w.row.note, /storage said no/);
  } finally { console.error = quiet; }
});
test("closing a recording reads only a bounded number of objects, however long the part took to fill", async () => {
  const w = world();
  for (let i = 0, pos = 0; i < 200; i++) { const b = bytes(3000, i + 1, i ? null : WEBM); await checkpoint(w, 1, pos, b); pos += b.length; }
  const before = w.store.ops.get;
  const out = await REC.finishRecording(w.env, w.row, "salvaged");
  assert.equal(out.size, 600_000);
  assert.ok(w.store.ops.get - before <= REC.TAIL_MERGE + 1, `${w.store.ops.get - before} reads to close it`);
});

// ---------------------------------------------------------------- checkpoints nobody owns any more
test("sweep: checkpoint objects older than a week are removed, newer ones and recordings are not", async () => {
  const b = bucket(), day = 86_400_000;
  b.clock = Date.now() - 8 * day; await b.put("rec-tail/m/old/1-0-10", bytes(10)); await b.put("recordings/m/old.webm", bytes(10));
  b.clock = Date.now() - 6 * day; await b.put("rec-tail/m/new/1-0-10", bytes(10));
  const out = await FMT.sweepTails(b);
  assert.deepEqual(out, { seen: 2, deleted: 1 });
  assert.deepEqual([...b.objects.keys()].sort(), ["rec-tail/m/new/1-0-10", "recordings/m/old.webm"]);
  assert.equal(FMT.TAIL_KEEP_MS, 7 * day);
});
