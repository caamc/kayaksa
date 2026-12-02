// Recordings: made in the host's browser, uploaded in parts and joined in Kayak's own R2 storage.
//
// R2 joins the parts of an upload only when every part except the last is exactly the same size, of at
// least 5 MiB. So the browser cuts the recording into parts of exactly REC_PART bytes (the last one is
// whatever is left), and the server refuses anything else straight away instead of failing at the end.
//
// A recording is also closed and kept when the host never gets to press Stop: the meeting was ended, the
// host was disconnected, or the tab or the computer went away. The meeting room (room.ts) calls
// salvage() a little while after the person recording has gone.
export const REC_PART = 5 * 1024 * 1024;
export const REC_MAX_PARTS = 10_000;

interface RecEnv { DB: D1Database; REC: R2Bucket }
interface Part { partNumber: number; etag: string; size?: number }

/** The uploaded parts in order, one per part number (a retried part replaces the first attempt). */
export function partsOf(raw: unknown): Part[] {
  let list: Part[] = [];
  try { list = JSON.parse(String(raw || "[]")); } catch {}
  const byNumber = new Map<number, Part>();
  for (const p of Array.isArray(list) ? list : []) if (p && Number.isInteger(p.partNumber) && typeof p.etag === "string") byNumber.set(p.partNumber, p);
  return [...byNumber.values()].sort((a, b) => a.partNumber - b.partNumber);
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

/**
 * Joins the uploaded parts into the finished recording. Used when the host stops recording and when a
 * recording is closed for a host who has gone. Never throws: the outcome is in the returned status.
 *   ready  - saved          empty - nothing had been uploaded          failed - storage refused the parts
 */
export async function finishRecording(env: RecEnv, r: { id: string; meeting_id: string; r2_key: string; upload_id: string; parts: string }, how: "stopped" | "salvaged"): Promise<{ status: "ready" | "empty" | "failed"; parts: number; error?: string }> {
  const parts = partsOf(r.parts);
  const up = env.REC.resumeMultipartUpload(r.r2_key, r.upload_id);
  const done = async (status: string) => { await env.DB.prepare("UPDATE recordings SET status = ?, ended_at = COALESCE(ended_at, ?) WHERE id = ? AND status = 'recording'").bind(status, new Date().toISOString(), r.id).run(); };
  try {
    if (!parts.length) { await up.abort().catch(() => {}); await done("empty"); return { status: "empty", parts: 0 }; }
    const why = partsProblem(parts);
    if (why) throw new Error(why);
    await up.complete(parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag })));
    await done("ready");
    return { status: "ready", parts: parts.length };
  } catch (e: any) {
    const error = String(e?.message || e).slice(0, 300);
    console.error("meet.recording finish failed", JSON.stringify({ room: r.meeting_id, recording: r.id, how, parts: parts.length, sizes: parts.slice(0, 6).map((p) => p.size ?? null), error }));
    // When the host pressed Stop, the upload is kept open so nothing is thrown away; a salvage is the last
    // attempt, so the record says plainly that it failed instead of showing "recording" for ever.
    if (how === "salvaged") await done("failed");
    return { status: "failed", parts: parts.length, error };
  }
}

/**
 * Closes recordings of a meeting that nobody is making any more. `activeId` is the recording a connected
 * host is still making (left alone); `graceMs` protects one that only just started.
 */
export async function salvage(env: RecEnv, meetingId: string, activeId: string | null, graceMs: number): Promise<{ saved: number; pending: number }> {
  const { results } = await env.DB.prepare("SELECT * FROM recordings WHERE meeting_id = ? AND status = 'recording'").bind(meetingId).all<any>();
  let saved = 0, pending = 0;
  for (const r of results) {
    if (r.id === activeId) continue;
    const last = Date.parse(r.last_part_at || r.started_at) || 0;
    if (Date.now() - last < graceMs) { pending++; continue; }
    const out = await finishRecording(env, r, "salvaged");
    if (out.status === "ready") saved++;
    await env.DB.prepare("INSERT INTO audit_log (at, user_id, action, detail) VALUES (?,?,?,?)").bind(new Date().toISOString(), null, "meet.recording_closed", JSON.stringify({ room: meetingId, recording: r.id, outcome: out.status, parts: out.parts })).run().catch(() => {});
  }
  return { saved, pending };
}
