// Receipts for captions. A browser sends its own microphone audio to /api/transcribe and gets the words
// back; it then hands those words to the meeting room, which shows them to everyone and writes them to
// the transcript. The room only accepts words that carry the receipt the transcription service signed
// for that meeting and speaker, so the transcript holds what Kayak's speech-to-text produced and nothing
// that a browser made up.
export interface CaptionLine { room: string; who: string; text: string; en?: string | null; lang?: string | null; conf?: number | null; exp: number }

const enc = new TextEncoder();
const canonical = (c: CaptionLine) => [c.room, c.who.toLowerCase(), String(c.exp), c.lang || "", c.conf == null ? "" : String(Math.round(c.conf * 1000) / 1000), c.text, c.en || ""].join("\n");
const b64u = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const key = (secret: string, usage: "sign" | "verify") => crypto.subtle.importKey("raw", enc.encode(secret + ":caption"), { name: "HMAC", hash: "SHA-256" }, false, [usage]);

/** How long a browser has to pass a transcribed line on to the room. */
export const RECEIPT_MS = 120_000;

export async function captionReceipt(secret: string | undefined, c: CaptionLine): Promise<string> {
  if (!secret) return "";
  return b64u(await crypto.subtle.sign("HMAC", await key(secret, "sign"), enc.encode(canonical(c))));
}
export async function captionReceiptOk(secret: string | undefined, c: CaptionLine, sig: string): Promise<boolean> {
  if (!secret || !sig || sig.length > 100 || !Number.isFinite(c.exp) || c.exp < Date.now() || c.exp > Date.now() + RECEIPT_MS + 60_000) return false;
  try {
    const raw = Uint8Array.from(atob(sig.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((sig.length + 3) % 4)), (ch) => ch.charCodeAt(0));
    return await crypto.subtle.verify("HMAC", await key(secret, "verify"), raw, enc.encode(canonical(c)));
  } catch { return false; }
}
