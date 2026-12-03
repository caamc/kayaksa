// Receipts for captions. A browser sends its own microphone audio to /api/transcribe and gets the words
// back; it then hands those words to the meeting room, which shows them to everyone and writes them to
// the transcript. The room only accepts words that carry the receipt the transcription service signed
// for that meeting and speaker, so the transcript holds what Kayak's speech-to-text produced and nothing
// that a browser made up.
//
// A piece of speech goes into the transcript once. The browser names each piece it sends: the run of
// captions on that page (st, a random id), the piece's number in the run (seq) and how long ago it ended.
// The receipt signs those with the words, so the same piece transcribed again (a retry after a slow
// answer) or handed in again (a replay) is known for the piece it is. The room keeps the pieces it has
// taken in its own storage, which outlives a restart, for as long as a receipt could still be used; the
// transcript table refuses a second line for the same piece whatever the room remembers. Nothing here
// compares words: the same sentence said twice is two pieces, and two lines.
export interface CaptionLine { room: string; who: string; text: string; en?: string | null; lang?: string | null; conf?: number | null; exp: number; st?: string | null; seq?: number | null; at?: number | null }
/** A piece of speech as its speaker's browser named it: the run of captions, its number in the run, and when it was spoken (server clock, ms). */
export interface Segment { st: string; seq: number; at: number }
/** What a committed piece is known by: `stream` is a fingerprint of the speaker and their run of captions (no name or address in it). */
export interface SegmentId { stream: string; seq: number }
/** What the room keeps about a piece it has taken: when to forget it (x) and when it was spoken (a). */
interface Taken { x: number; a: number }
/** The part of a Durable Object's storage used here. A Map serves in the unit tests. */
export interface CaptionStore {
  list<T = unknown>(o: { prefix: string; limit?: number }): Promise<Map<string, T>>;
  put<T>(key: string, value: T): Promise<void>;
  delete(keys: string[]): Promise<number>;
}

const enc = new TextEncoder();
const STREAM = /^[A-Za-z0-9_-]{8,40}$/;
const segmentOk = (c: { st?: unknown; seq?: unknown; at?: unknown }) => typeof c.st === "string" && STREAM.test(c.st) && Number.isInteger(c.seq) && (c.seq as number) >= 1 && (c.seq as number) <= 1_000_000 && Number.isFinite(c.at);
const conf3 = (c: CaptionLine) => (c.conf == null ? "" : Math.round(c.conf * 1000) / 1000);
// Two forms. A line with no piece of speech named (a page loaded before pieces were named) is signed as
// it always was, so receipts issued either side of a deploy still fit. A line that names its piece is
// signed with it, in a form the first can never produce.
const canonical = (c: CaptionLine) => c.st
  ? JSON.stringify(["caption/2", c.room, c.who.toLowerCase(), c.exp, c.st, c.seq, c.at, c.lang || "", conf3(c), c.text, c.en || ""])
  : [c.room, c.who.toLowerCase(), String(c.exp), c.lang || "", String(conf3(c)), c.text, c.en || ""].join("\n");
const b64u = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const key = (secret: string, usage: "sign" | "verify") => crypto.subtle.importKey("raw", enc.encode(secret + ":caption"), { name: "HMAC", hash: "SHA-256" }, false, [usage]);

/** How long a browser has to pass a transcribed line on to the room. */
export const RECEIPT_MS = 120_000;
/** How long the room remembers a piece it has taken: the life of a receipt and a minute over. After that only the transcript table's own rule stands, which never lapses. */
export const TAKEN_MS = RECEIPT_MS + 60_000;
/** The oldest a browser may say a piece of speech is when it sends it. */
const MAX_AGE_MS = RECEIPT_MS;
/** Where a line is put after an earlier line by the same speaker when the times alone would have put it before. */
const STEP_MS = 250;

export async function captionReceipt(secret: string | undefined, c: CaptionLine): Promise<string> {
  if (!secret) return "";
  return b64u(await crypto.subtle.sign("HMAC", await key(secret, "sign"), enc.encode(canonical(c))));
}
export async function captionReceiptOk(secret: string | undefined, c: CaptionLine, sig: string): Promise<boolean> {
  if (!secret || !sig || sig.length > 100 || !Number.isFinite(c.exp) || c.exp < Date.now() || c.exp > Date.now() + RECEIPT_MS + 60_000) return false;
  if (c.st != null && !segmentOk(c)) return false;
  try {
    const raw = Uint8Array.from(atob(sig.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((sig.length + 3) % 4)), (ch) => ch.charCodeAt(0));
    return await crypto.subtle.verify("HMAC", await key(secret, "verify"), raw, enc.encode(canonical(c)));
  } catch { return false; }
}

/** The piece of speech a browser named when it sent audio, with the time it was spoken: now, on the
 *  server's clock, less how long the browser says it has had it (so a retry keeps the time of the speech,
 *  and the browser's own clock is never trusted). Null when it named none, or not as Meet's pages do:
 *  the speech is then transcribed and signed on the earlier rules rather than turned away. */
export function segmentAsked(st: unknown, seq: unknown, age: unknown, now: number): Segment | null {
  const s = { st, seq: Number(seq), at: now - Math.floor(Math.min(Math.max(Number(age) || 0, 0), MAX_AGE_MS)) };
  return segmentOk(s) ? (s as Segment) : null;
}
/** The piece of speech a caption message carries. Undefined when it carries none (a page loaded before
 *  pieces were named); null when what it carries is not a piece of speech. */
export function segmentOf(m: { st?: unknown; seq?: unknown; at?: unknown }): Segment | null | undefined {
  if (m.st == null && m.seq == null && m.at == null) return undefined;
  return segmentOk(m) ? { st: m.st as string, seq: m.seq as number, at: m.at as number } : null;
}

const print = async (...parts: string[]) => b64u(await crypto.subtle.digest("SHA-256", enc.encode(parts.join("\n")))).slice(0, 22);
/** What a line is known by once it is in the transcript. With a piece of speech named: the speaker and
 *  their run of captions, and the piece's number. Without: the receipt itself, so that at least the same
 *  receipt cannot be used twice. */
export async function segmentId(who: string, seg: Segment | undefined, sig: string): Promise<SegmentId> {
  return seg ? { stream: "s" + (await print(who.toLowerCase(), seg.st)), seq: seg.seq } : { stream: "r" + (await print(sig)), seq: 0 };
}
/** The identity as the transcript table stores it. */
export const segmentName = (id: SegmentId) => `${id.stream}.${id.seq}`;
const takenKey = (id: SegmentId) => `cap:${id.stream}:${id.seq}`;

/** When a line was spoken, for the order of the transcript: the time on its receipt, moved if need be so
 *  that it falls after every earlier piece of the same run and before every later one. (Two pieces can
 *  reach the server the wrong way round, a long one uploading slower than the short one after it; the
 *  speaker's own numbering then decides.) */
export function spokenAt(at: number, seq: number, run: Iterable<{ seq: number; at: number }>): number {
  let lo = -Infinity, hi = Infinity;
  for (const r of run) { if (r.seq < seq) lo = Math.max(lo, r.at); else if (r.seq > seq) hi = Math.min(hi, r.at); }
  if (at <= lo) at = lo + STEP_MS;
  if (at >= hi) at = Math.max(lo + 1, hi - 1);
  return at;
}

/** Takes a piece of speech once. Returns when it was spoken (see spokenAt), or null when this piece has
 *  been taken before. The answer comes from the store alone, so it is the same after the room object has
 *  been restarted. In a Durable Object nothing else runs between the read and the write (no other message
 *  is delivered while storage is being read), so two connections handing in one piece cannot both win. */
export async function takeOnce(store: CaptionStore, id: SegmentId, at: number, now: number): Promise<number | null> {
  const prefix = `cap:${id.stream}:`;
  const run = await store.list<Taken>({ prefix });
  if (run.has(takenKey(id))) return null;
  const when = spokenAt(at, id.seq, [...run].map(([k, v]) => ({ seq: Number(k.slice(prefix.length)), at: v.a })));
  const written = store.put<Taken>(takenKey(id), { x: now + TAKEN_MS, a: when });
  // Tidy on the way: pieces of this run whose receipts can no longer be used.
  const old = [...run].filter(([, v]) => !(v.x > now)).map(([k]) => k).slice(0, 128);
  await Promise.all([written, old.length ? store.delete(old) : 0]);
  return when;
}
/** Undoes takeOnce when the line could not be written to the transcript, so the piece can be handed in again. */
export const giveBack = (store: CaptionStore, id: SegmentId) => store.delete([takenKey(id)]);
/** Forgets the pieces whose receipts can no longer be used. Returns when to look again, or null when none are left. */
export async function forgetOld(store: CaptionStore, now: number): Promise<number | null> {
  const LIMIT = 2000;
  const all = await store.list<Taken>({ prefix: "cap:", limit: LIMIT });
  const old = [...all].filter(([, v]) => !(v?.x > now)).map(([k]) => k);
  for (let i = 0; i < old.length; i += 128) await store.delete(old.slice(i, i + 128));
  let next = all.size >= LIMIT ? now + 10_000 : Infinity;
  for (const [, v] of all) if (v?.x > now) next = Math.min(next, v.x);
  return next < Infinity ? next : null;
}
