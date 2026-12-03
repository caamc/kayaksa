// What a Meet recording file is, and what it may be called. Shared by meet.kayaksa.com, which stores
// recordings, and the staff portal, which lists and downloads them.
//
// A browser records WebM (Chrome, Edge, Firefox) or MP4 (Safari). The type a browser reports is only a
// claim, so the answer always comes from the file's own first bytes, and a file is never given a type
// or an extension it does not have.
export type Container = "webm" | "mp4";
export const REC_HEAD = 64; // bytes from the start of a file that are enough to tell

const FILE: Record<Container, { type: string; ext: string; label: string }> = {
  webm: { type: "video/webm", ext: "webm", label: "WebM" },
  mp4: { type: "video/mp4", ext: "mp4", label: "MP4" },
};

/** "webm", "mp4", or "" when the bytes are neither. WebM is an EBML file (1A 45 DF A3) whose document
 *  type is "webm"; an MP4 file has "ftyp" at bytes 4 to 7. */
export function containerOf(head: ArrayBuffer | Uint8Array | null | undefined): Container | "" {
  const b = head instanceof Uint8Array ? head : head ? new Uint8Array(head) : new Uint8Array(0);
  if (b.length >= 8 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return "mp4";
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    // The document type is the element 42 82 inside the EBML header: its length, then the name in ASCII.
    const end = Math.min(b.length, REC_HEAD);
    for (let i = 4; i + 2 < end; i++) {
      if (b[i] !== 0x42 || b[i + 1] !== 0x82) continue;
      const n = b[i + 2] & 0x7f;
      return String.fromCharCode(...b.subarray(i + 3, Math.min(i + 3 + n, b.length))) === "webm" ? "webm" : "";
    }
  }
  return "";
}

/** The container a recorder's reported type names ("video/webm;codecs=vp9,opus" is "webm"), or "". */
export function containerOfMime(mime: unknown): Container | "" {
  const m = /^\s*video\/(webm|mp4)\s*(;|$)/i.exec(String(mime || ""));
  return m ? (m[1].toLowerCase() as Container) : "";
}

/** The content type, extension and plain name of a container. An unknown one is offered as a plain file. */
export function fileOf(container: unknown): { type: string; ext: string; label: string } {
  return FILE[container as Container] || { type: "application/octet-stream", ext: "bin", label: "Unknown type" };
}

/** The headers a recording is downloaded with: its real type, and a file name with the matching extension. */
export function downloadHeaders(container: unknown, title: string, startedAt: string): Record<string, string> {
  const f = fileOf(container);
  const name = `${String(title || "").replace(/[^\w -]+/g, "").slice(0, 60).trim() || "meeting"} ${String(startedAt || "").slice(0, 10)}`.trim();
  return { "Content-Type": f.type, "Content-Disposition": `attachment; filename="${name}.${f.ext}"`, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" };
}

/** What to tell someone looking at a saved recording about how it ended, or "" when it ended the ordinary
 *  way: the host stopped it and all of it is there. */
export function endedNote(r: { status?: string; ended_how?: string | null; complete?: number | null }): string {
  if (r.status !== "ready") return "";
  if (r.ended_how === "server") return r.complete ? "Closed by Kayak after the host left." : "Closed by Kayak after the host was lost. The last few seconds may be missing.";
  return r.ended_how === "stopped" && r.complete === 0 ? "The end could not be uploaded. The last few seconds may be missing." : "";
}

// ---------------------------------------------------------------- checkpoints left behind
// Checkpoints live under this prefix in the recordings bucket. They are deleted when their part arrives
// and when the recording is closed. Anything still there after a week belongs to nothing (storage itself
// abandons an unfinished upload after 7 days), so it can be removed.
export const TAIL_PREFIX = "rec-tail/";
export const TAIL_KEEP_MS = 7 * 86_400_000;

/** Deletes checkpoint objects older than `olderThanMs`. Looks at no more than `max` objects in one call. */
export async function sweepTails(bucket: R2Bucket, olderThanMs = TAIL_KEEP_MS, max = 5000): Promise<{ seen: number; deleted: number }> {
  const cut = Date.now() - olderThanMs;
  let seen = 0, deleted = 0, cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: TAIL_PREFIX, cursor, limit: 500 });
    const old = page.objects.filter((o) => o.uploaded.getTime() < cut).map((o) => o.key);
    if (old.length) { await bucket.delete(old); deleted += old.length; }
    seen += page.objects.length;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor && seen < max);
  return { seen, deleted };
}
