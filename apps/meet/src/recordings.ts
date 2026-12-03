// Recordings: made in the host's browser, uploaded in parts and joined in Kayak's own R2 storage.
//
// R2 joins the parts of an upload only when every part except the last is exactly the same size, of at
// least 5 MiB. So the browser cuts the recording into parts of exactly REC_PART bytes (the last one is
// whatever is left), and the server refuses anything else straight away instead of failing at the end.
//
// A part can take minutes to fill, and a browser can vanish at any moment. So the browser also sends the
// part it is still filling, a couple of seconds at a time, as small checkpoint objects beside the
// recording. They are deleted when their part arrives whole. When a recording is closed without the
// browser's last part, the end of the file is built from them: only bytes that follow on from each other
// without a gap, each checked against its SHA-256, at most one part (5 MiB) in memory at a time.
//
// A recording is closed and kept when the host never gets to press Stop: the meeting was ended, the host
// was disconnected, or the tab or the computer went away. The meeting room (room.ts) calls salvage() a
// little while after the person recording has gone.
import { containerOf, containerOfMime, fileOf, REC_HEAD, TAIL_PREFIX, type Container } from "../../../packages/core/src/recording";

export const REC_PART = 5 * 1024 * 1024;
export const REC_MAX_PARTS = 10_000;
export const REC_SLICE_MS = 2000;                 // the browser hands over, and checkpoints, what it has recorded this often
export const REC_MAX_HELD = 60 * 1024 * 1024;     // the most a browser may hold while uploads are behind; then it stops recording
export const TAIL_MERGE = 12;                     // a part's checkpoints are merged into one object when there are this many
const FINISH_CLAIM_MS = 120_000;                  // a finish that never reported back is given up on after this long

interface RecEnv { DB: D1Database; REC: R2Bucket }
/** One uploaded part. `last`: the browser sent it as its last part. `built`: made here from checkpoints. */
export interface Part { partNumber: number; etag: string; size?: number; sha256?: string; last?: boolean; built?: boolean }
/** One checkpoint: `len` bytes of part `part`, starting at byte `pos` of that part. */
export interface Piece { part: number; pos: number; len: number; sha256: string; key: string }
export interface Finished { status: "ready" | "empty" | "failed" | "busy"; parts: number; size?: number; how?: "stopped" | "server"; complete?: boolean; tailBytes?: number; container?: Container | ""; checksum?: string; note?: string; error?: string; notVideo?: boolean }

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const sha256Hex = async (b: ArrayBuffer | Uint8Array) => hex(await crypto.subtle.digest("SHA-256", b));
const iso = (ms = Date.now()) => new Date(ms).toISOString();

/** The uploaded parts in order, one per part number (a retried part replaces the first attempt). */
export function partsOf(raw: unknown): Part[] {
  let list: Part[] = [];
  try { list = JSON.parse(String(raw || "[]")); } catch {}
  const byNumber = new Map<number, Part>();
  for (const p of Array.isArray(list) ? list : []) if (p && Number.isInteger(p.partNumber) && typeof p.etag === "string") byNumber.set(p.partNumber, p);
  return [...byNumber.values()].sort((a, b) => a.partNumber - b.partNumber);
}
/** The parts that can be joined into a file that plays: 1, 2, 3 … up to the first one that is missing. */
export function unbroken(parts: Part[]): Part[] {
  const out: Part[] = [];
  for (const p of parts) { if (p.partNumber !== out.length + 1) break; out.push(p); }
  return out;
}

/** Why R2 would refuse to join these parts, or "" when it will accept them. */
export function partsProblem(parts: Part[]): string {
  for (let i = 0; i < parts.length - 1; i++) {
    const s = parts[i].size;
    if (s != null && s !== REC_PART) return `part ${parts[i].partNumber} is ${s} bytes; every part except the last must be exactly ${REC_PART}`;
  }
  const last = parts[parts.length - 1];
  if (last?.size != null && last.size > REC_PART) return `the last part is larger than ${REC_PART} bytes`;
  return "";
}

/** May this part be added? Returns a message for the host when it may not. */
export function partRefusal(n: number, size: number, last: boolean): string {
  if (!(Number.isInteger(n) && n >= 1 && n <= REC_MAX_PARTS)) return "Bad part.";
  if (size < 1) return "The part is empty.";
  if (size > REC_PART) return "Part too large.";
  if (!last && size !== REC_PART) return "This page is out of date for recording. Reload the meeting, then start the recording again.";
  return "";
}

/** One checksum for the whole file without reading it again: the SHA-256 of the parts' SHA-256s, in order,
 *  then the number of parts. "" when a part has none. To check a downloaded file, cut it into REC_PART pieces. */
export async function checksumOfParts(sums: (string | undefined)[]): Promise<string> {
  if (!sums.length || sums.some((s) => !/^[0-9a-f]{64}$/.test(s || ""))) return "";
  const all = new Uint8Array(sums.length * 32);
  sums.forEach((s, i) => { for (let j = 0; j < 32; j++) all[i * 32 + j] = parseInt(s!.slice(j * 2, j * 2 + 2), 16); });
  return `${await sha256Hex(all)}-${sums.length}`;
}

// ---------------------------------------------------------------- checkpoints of the part still being filled
export const tailKey = (room: string, id: string, part: number, pos: number, len: number) => `${TAIL_PREFIX}${room}/${id}/${part}-${pos}-${len}`;

/** The checkpoints of one part that can be used, in order: they start at byte 0 and each begins where the
 *  one before ended. A copy of bytes already covered is skipped; a gap ends the run. */
export function tailRun(pieces: Piece[], part: number): Piece[] {
  const mine = pieces.filter((p) => p && p.part === part && Number.isInteger(p.pos) && p.pos >= 0 && Number.isInteger(p.len) && p.len > 0).sort((a, b) => a.pos - b.pos || b.len - a.len);
  const run: Piece[] = [];
  let reach = 0;
  for (const p of mine) {
    if (p.pos > reach) break;
    if (p.pos < reach || reach + p.len > REC_PART) continue;
    run.push(p); reach += p.len;
  }
  return run;
}
export const reachOf = (run: Piece[]) => run.reduce((a, p) => a + p.len, 0);

/** Joins a run of checkpoints into the bytes of one part. Each is read, and used only when it has the
 *  length and the SHA-256 it was stored with; the first that is missing or damaged ends the part there. */
export async function assemblePart(run: Piece[], read: (key: string) => Promise<ArrayBuffer | null>): Promise<{ bytes: Uint8Array; used: number; stopped: string }> {
  const out = new Uint8Array(Math.min(reachOf(run), REC_PART));
  let at = 0, used = 0, stopped = "";
  for (const p of run) {
    const b = await read(p.key).catch(() => null);
    if (!b) { stopped = `the checkpoint at byte ${p.pos} of part ${p.part} was not in storage`; break; }
    if (b.byteLength !== p.len || (await sha256Hex(b)) !== p.sha256) { stopped = `the checkpoint at byte ${p.pos} of part ${p.part} failed its checksum`; break; }
    out.set(new Uint8Array(b), at); at += p.len; used++;
  }
  return { bytes: out.subarray(0, at), used, stopped };
}

// A checkpoint is one object in storage and nothing else: its key says which bytes it holds
// (rec-tail/<meeting>/<recording>/<part>-<pos>-<len>) and its metadata carries their SHA-256. So there is
// no second record to fall out of step with it, and no database write for each one.
type Stored = Piece & { at: number };
const tailPrefix = (r: { id: string; meeting_id: string }) => `${TAIL_PREFIX}${r.meeting_id}/${r.id}/`;
export function pieceOf(key: string, sha256: string | undefined, size?: number): Piece | null {
  const m = /\/(\d+)-(\d+)-(\d+)$/.exec(key);
  return m && /^[0-9a-f]{64}$/.test(sha256 || "") && (size == null || size === +m[3]) ? { part: +m[1], pos: +m[2], len: +m[3], sha256: sha256!, key } : null;
}
async function piecesOf(env: RecEnv, r: { id: string; meeting_id: string }): Promise<Stored[]> {
  const out: Stored[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.REC.list({ prefix: tailPrefix(r), cursor, include: ["customMetadata"] });
    for (const o of page.objects) { const p = pieceOf(o.key, o.customMetadata?.sha256, o.size); if (p) out.push({ ...p, at: o.uploaded.getTime() }); }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}
const readPiece = (env: RecEnv) => async (key: string) => { const o = await env.REC.get(key); return o ? o.arrayBuffer() : null; };

/** What the server holds of a recording still being made: the next part to upload, and how far into the
 *  recording (in bytes from its start) parts and gap-free checkpoints reach together. */
export function heldOf(parts: Part[], pieces: Piece[]): { next: number; held: number } {
  const stored = unbroken(parts).length;
  const first = reachOf(tailRun(pieces, stored + 1));
  return { next: stored + 1, held: stored * REC_PART + first + (first === REC_PART ? reachOf(tailRun(pieces, stored + 2)) : 0) };
}
/** The uploaded parts as they are now. Always read after the checkpoints have been listed: a part that
 *  arrives in between is then counted, and its checkpoints (which it replaces) are simply not needed. */
const partsNow = async (env: RecEnv, r: { id: string; parts: string; last_part_at?: string | null }) =>
  (await env.DB.prepare("SELECT parts, last_part_at FROM recordings WHERE id = ?").bind(r.id).first<{ parts: string; last_part_at: string | null }>()) || r;
/** The same, read from storage, with when the recording last received anything (a part or a checkpoint). */
export async function recordingState(env: RecEnv, r: { id: string; meeting_id: string; parts: string; last_part_at?: string | null; started_at: string }) {
  const pieces = await piecesOf(env, r), now = await partsNow(env, r);
  return { ...heldOf(partsOf(now.parts), pieces), fedAt: Math.max(Date.parse(now.last_part_at || r.started_at) || 0, ...pieces.map((p) => p.at)) };
}

type Refusal = { status: 400 | 409 | 413; code: string; error: string; next?: number; held?: number };
/**
 * Stores one checkpoint. It must carry on exactly where the server's copy ends (checkpoints may run up to
 * one whole part ahead of the uploaded parts, so nothing is unprotected while a part is on its way). The
 * same checkpoint sent twice is accepted again, and so is one whose part has meanwhile arrived whole.
 * Anything else is answered with where the server's copy ends, so the page can carry on from there.
 */
export async function addCheckpoint(env: RecEnv, r: any, part: number, pos: number, body: ArrayBuffer, sum: string): Promise<{ ok: true; next: number; held: number } | Refusal> {
  const len = body.byteLength;
  if (!(Number.isInteger(part) && part >= 1 && part <= REC_MAX_PARTS && Number.isInteger(pos) && pos >= 0 && pos < REC_PART)) return { status: 400, code: "rec_part", error: "Bad checkpoint." };
  if (len < 1) return { status: 400, code: "rec_part", error: "The checkpoint is empty." };
  if (pos + len > REC_PART) return { status: 413, code: "rec_part", error: "Checkpoint too large." };
  if (!/^[0-9a-f]{64}$/.test(sum) || (await sha256Hex(body)) !== sum) return { status: 400, code: "rec_sum", error: "A piece of the recording did not arrive intact. It is being sent again." };
  const no = wrongType(r, part, pos, body);
  if (no) return { status: 400, code: "rec_type", error: no };
  const pieces = await piecesOf(env, r);
  const at = heldOf(partsOf((await partsNow(env, r)).parts), pieces), abs = (part - 1) * REC_PART + pos;
  if (abs !== at.held || part > at.next + 1) {
    // Held already: the very same checkpoint, or bytes of a part that has arrived whole since the page sent them.
    const same = abs + len <= (at.next - 1) * REC_PART || (abs < at.held && pieces.some((p) => p.part === part && p.pos === pos && p.len === len && p.sha256 === sum));
    return same ? { ok: true, ...at } : { status: 409, code: "rec_sync", error: "The recording is being brought back in step.", ...at };
  }
  const key = tailKey(r.meeting_id, r.id, part, pos, len);
  await env.REC.put(key, body, { customMetadata: { sha256: sum } });
  const run = tailRun([...pieces, { part, pos, len, sha256: sum, key }], part);
  if (run.length >= TAIL_MERGE) await mergeTail(env, r, part, run).catch((e) => console.error("meet.recording checkpoint merge failed", String(e?.message || e).slice(0, 200)));
  return { ok: true, next: at.next, held: at.held + len };
}
/** Many small checkpoints of one part become one object, so closing a recording never has to read more
 *  than a handful. The new object is stored before the old ones are deleted; until they are, the longer
 *  one is the one used. */
async function mergeTail(env: RecEnv, r: any, part: number, run: Piece[]) {
  const { bytes, stopped } = await assemblePart(run, readPiece(env));
  if (stopped) return; // left as they are: closing the recording uses what is good
  const key = tailKey(r.meeting_id, r.id, part, 0, bytes.length);
  await env.REC.put(key, bytes, { customMetadata: { sha256: await sha256Hex(bytes) } });
  await env.REC.delete(run.map((p) => p.key).filter((k) => k !== key));
}
/** A part has arrived whole: its checkpoints, and those of the parts before it, are no longer needed. */
export async function dropCheckpoints(env: RecEnv, r: { id: string; meeting_id: string }, uptoPart: number) {
  const keys = (await piecesOf(env, r)).filter((p) => p.part <= uptoPart).map((p) => p.key);
  if (keys.length) await env.REC.delete(keys);
}
/** A closed recording keeps no checkpoints: everything under its prefix goes. */
async function clearTails(env: RecEnv, r: { id: string; meeting_id: string }) {
  let cursor: string | undefined;
  do {
    const page = await env.REC.list({ prefix: tailPrefix(r), cursor });
    if (page.objects.length) await env.REC.delete(page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

/** The first bytes of a recording must be the kind of file the browser said it was recording. Returns a
 *  message for the host when they are not (nothing is stored under a type it does not have). */
export function wrongType(r: { mime?: string | null }, part: number, pos: number, body: ArrayBuffer): string {
  const said = containerOfMime(r.mime);
  if (!said || part !== 1 || pos !== 0) return ""; // a page loaded before this check sends no type: the file is examined when it is closed
  return containerOf(body.slice(0, REC_HEAD)) === said ? "" : `This browser said it was recording ${fileOf(said).label} video, but what it sent is not. Nothing was saved. Try another browser.`;
}

/**
 * Closes a recording: joins the uploaded parts into the finished file. Used when the host stops recording
 * (`said.bytes` is how much their browser recorded) and when a recording is closed for a host who has gone.
 * When the browser's last part is not there, the end is built from checkpoints. Only one caller at a time
 * closes a recording, and closing one that is already closed changes nothing. Never throws.
 *   ready  - saved; `complete` says whether everything the browser recorded is in it
 *   empty  - nothing had been uploaded        failed - storage refused, or the file is not a video
 *   busy   - another request is closing it right now
 */
export async function finishRecording(env: RecEnv, r: { id: string; meeting_id: string }, how: "stopped" | "salvaged", said: { bytes?: number } = {}): Promise<Finished> {
  const claim = await env.DB.prepare("UPDATE recordings SET finishing_at = ?1 WHERE id = ?2 AND status = 'recording' AND (finishing_at IS NULL OR finishing_at < ?3)").bind(iso(), r.id, iso(Date.now() - FINISH_CLAIM_MS)).run();
  if (!claim.meta?.changes) return { status: "busy", parts: 0 };
  const row = await env.DB.prepare("SELECT * FROM recordings WHERE id = ?").bind(r.id).first<any>();
  const all = partsOf(row.parts), parts = unbroken(all);
  const held = () => parts.reduce((a, p) => a + (p.size || 0), 0);
  // Everything the browser recorded is here when it sent its last part, or when the bytes add up to what it says it recorded.
  const whole = () => parts.at(-1)?.last === true || (Number.isInteger(said.bytes) && said.bytes! > 0 && held() === said.bytes);
  const by = how === "stopped" ? "stopped" : "server";
  let tailBytes = 0, note = all.length > parts.length ? `part ${parts.length + 1} never arrived, so the recording ends before it` : "";
  const close = (status: string, f: Partial<Finished> = {}) => env.DB.prepare("UPDATE recordings SET status = ?1, ended_at = COALESCE(ended_at, ?2), finishing_at = NULL, ended_how = ?3, complete = ?4, tail_bytes = ?5, container = ?6, checksum = ?7, note = ?8, size = ?9, parts = ?10 WHERE id = ?11 AND status = 'recording'")
    .bind(status, iso(), by, f.complete == null ? null : f.complete ? 1 : 0, tailBytes, f.container || null, f.checksum || null, (f.note ?? note) || null, held(), JSON.stringify(parts), row.id).run();
  try {
    const up = env.REC.resumeMultipartUpload(row.r2_key, row.upload_id);
    if (!whole()) {
      // The end of the recording, from checkpoints: the part after the last uploaded one, and the one after
      // that when checkpoints had run ahead. One part is in memory at a time.
      const pieces = await piecesOf(env, row);
      for (let n = parts.length + 1; n <= REC_MAX_PARTS; n++) {
        const { bytes, stopped } = await assemblePart(tailRun(pieces, n), readPiece(env));
        if (stopped) note = [note, stopped].filter(Boolean).join("; ");
        if (!bytes.length) break;
        const no = wrongType(row, n, 0, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + REC_HEAD) as ArrayBuffer);
        if (no) { note = [note, "the checkpoints were not the kind of video the browser named"].filter(Boolean).join("; "); break; }
        const p = await up.uploadPart(n, bytes);
        parts.push({ partNumber: n, etag: p.etag, size: bytes.length, sha256: await sha256Hex(bytes), built: true });
        tailBytes += bytes.length;
        if (bytes.length < REC_PART || stopped) break;
      }
    }
    if (!parts.length) {
      await up.abort().catch(() => {});
      await clearTails(env, row).catch(() => {});
      await close("empty");
      return { status: "empty", parts: 0, how: by, note };
    }
    const why = partsProblem(parts);
    if (why) throw new Error(why);
    await up.complete(parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag })));
    // What the file is comes from the stored file itself, not from what the browser called it.
    const head = await env.REC.get(row.r2_key, { range: { offset: 0, length: REC_HEAD } }).then((o) => (o ? o.arrayBuffer() : null)).catch(() => null);
    const container = containerOf(head), complete = whole();
    const checksum = await checksumOfParts(parts.map((p) => p.sha256));
    await clearTails(env, row).catch((e) => console.error("meet.recording checkpoints not cleared", String(e?.message || e).slice(0, 200)));
    if (!container) {
      // Stored, but not a video anyone can play: it is never offered as a recording.
      note = [note, "the stored file is neither WebM nor MP4"].filter(Boolean).join("; ");
      await close("failed", { container, checksum, complete });
      console.error("meet.recording is not a video", JSON.stringify({ room: row.meeting_id, recording: row.id, how, parts: parts.length }));
      return { status: "failed", parts: parts.length, size: held(), how: by, note, error: "the stored file is neither WebM nor MP4", notVideo: true };
    }
    const named = containerOfMime(row.mime) || "webm"; // a page from before this check always called its file WebM
    if (container !== named) note = [note, `stored under a ${fileOf(named).label} name, but the file is ${fileOf(container).label}; it is downloaded as ${fileOf(container).label}`].filter(Boolean).join("; ");
    await close("ready", { container, checksum, complete });
    return { status: "ready", parts: parts.length, size: held(), how: by, complete, tailBytes, container, checksum, note };
  } catch (e: any) {
    const error = String(e?.message || e).slice(0, 300);
    console.error("meet.recording finish failed", JSON.stringify({ room: row.meeting_id, recording: row.id, how, parts: parts.length, sizes: parts.slice(0, 6).map((p) => p.size ?? null), error }));
    // When the host pressed Stop, the upload is kept open so nothing is thrown away; a salvage is the last
    // attempt, so the record says plainly that it failed instead of showing "recording" for ever.
    if (how === "salvaged") await close("failed", { note: [note, error].filter(Boolean).join("; ") }).catch(() => {});
    else await env.DB.prepare("UPDATE recordings SET finishing_at = NULL WHERE id = ? AND status = 'recording'").bind(row.id).run().catch(() => {});
    return { status: "failed", parts: parts.length, how: by, error };
  }
}

/**
 * Closes recordings of a meeting that nobody is making any more. `activeId` is the recording a connected
 * host is still making (left alone); `graceMs` protects one that only just started or was fed a moment ago.
 */
export async function salvage(env: RecEnv, meetingId: string, activeId: string | null, graceMs: number): Promise<{ saved: number; pending: number }> {
  const { results } = await env.DB.prepare("SELECT * FROM recordings WHERE meeting_id = ? AND status = 'recording'").bind(meetingId).all<any>();
  let saved = 0, pending = 0;
  for (const r of results) {
    if (r.id === activeId) continue;
    if (Date.now() - (Date.parse(r.last_part_at || r.started_at) || 0) < graceMs) { pending++; continue; }
    if (Date.now() - (await recordingState(env, r)).fedAt < graceMs) { pending++; continue; } // checkpoints count as being fed
    const out = await finishRecording(env, r, "salvaged");
    if (out.status === "busy") { pending++; continue; } // the host's own page is closing it this moment
    if (out.status === "ready") saved++;
    await env.DB.prepare("INSERT INTO audit_log (at, user_id, action, detail) VALUES (?,?,?,?)").bind(iso(), null, "meet.recording_closed", JSON.stringify({ room: meetingId, recording: r.id, outcome: out.status, parts: out.parts, complete: !!out.complete, fromCheckpoints: out.tailBytes || 0 })).run().catch(() => {});
  }
  return { saved, pending };
}
