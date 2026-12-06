// SpeakUpSafe Academy courses on Kayak Learn.
//
// Each course is a SCORM 1.2 package (a zip) built by SpeakUpSafe Academy. The zip is kept, unopened, in a
// private R2 bucket under "<CODE>.zip". Its files are read straight out of the zip with ranged reads, so a
// package is uploaded once and nothing is unpacked: videos and fonts are stored in the zip uncompressed and are
// streamed as they are; everything else is inflated on the way out.
//
// The final assessment is held here, not in the package. The package's question bank (course.js) is read from the
// zip; ten questions are drawn for the learner, spread across the modules and favouring questions they have not
// seen, with the answer order shuffled; the draw is stored, marked here and counted as an attempt when it is drawn.

export interface AcademyMeta {
  code: string;
  version: string;
  partner: string;
  examSize: number;
  examPass: number;
  examAttempts: number;
  /** Seconds that must pass between opening a module and finishing it: the video's length and a little reading. */
  minSeconds: number[];
  badge: string;
}

export interface BankQuestion { id: string; m: number; q: string; o: string[]; x: string }
export interface PackageCourse { code: string; version: string; title: string; modules: { title: string }[]; bank: BankQuestion[] }
export interface DrawItem { id: string; perm: number[] }

// ------------------------------------------------------------------ zip reading

export interface ZipEntry { name: string; method: number; compressedSize: number; size: number; offset: number; crc: number }

const u16 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u32 = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

/** Finds the end-of-central-directory record in the last bytes of a zip. */
export function findEnd(tail: Uint8Array, fileSize: number): { cdOffset: number; cdSize: number; entries: number } {
  for (let i = tail.length - 22; i >= 0; i--) {
    if (u32(tail, i) !== 0x06054b50) continue;
    const entries = u16(tail, i + 10), cdSize = u32(tail, i + 12), cdOffset = u32(tail, i + 16);
    if (entries === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new Error("ZIP64 packages are not supported.");
    if (cdOffset + cdSize > fileSize) throw new Error("The package's directory is damaged.");
    return { cdOffset, cdSize, entries };
  }
  throw new Error("This is not a zip file.");
}

/** Reads the central directory: every file's name, compression and where its local header starts. */
export function parseDirectory(cd: Uint8Array, count: number): Map<string, ZipEntry> {
  const out = new Map<string, ZipEntry>();
  const dec = new TextDecoder();
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > cd.length || u32(cd, p) !== 0x02014b50) throw new Error("The package's directory is damaged.");
    const method = u16(cd, p + 10), crc = u32(cd, p + 16), compressedSize = u32(cd, p + 20), size = u32(cd, p + 24);
    const nameLen = u16(cd, p + 28), extraLen = u16(cd, p + 30), commentLen = u16(cd, p + 32), offset = u32(cd, p + 42);
    const name = dec.decode(cd.subarray(p + 46, p + 46 + nameLen));
    if (!name.endsWith("/")) out.set(name, { name, method, compressedSize, size, offset, crc });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** Where a file's data starts, from its local header (whose extra field can differ from the directory's). */
export function dataStart(local: Uint8Array, offset: number): number {
  if (u32(local, 0) !== 0x04034b50) throw new Error("The package is damaged.");
  return offset + 30 + u16(local, 26) + u16(local, 28);
}

/** A path inside a package, as a browser asks for it: no "..", no leading slash, no backslashes. */
export function cleanPath(p: string): string | null {
  let s: string;
  try { s = decodeURIComponent(p); } catch { return null; }
  s = s.replace(/^\/+/, "");
  if (!s || s.length > 200 || s.includes("\\") || s.includes("\0") || s.split("/").some((x) => x === ".." || x === ".")) return null;
  return s;
}

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", json: "application/json",
  xml: "application/xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", svg: "image/svg+xml", webp: "image/webp",
  woff2: "font/woff2", woff: "font/woff", mp4: "video/mp4", webm: "video/webm", vtt: "text/vtt; charset=utf-8", mp3: "audio/mpeg", txt: "text/plain; charset=utf-8",
};
export const contentType = (name: string) => TYPES[name.split(".").pop()!.toLowerCase()] || "application/octet-stream";

interface Index { etag: string; size: number; entries: Map<string, ZipEntry>; starts: Map<string, number>; at: number }
const INDEX = new Map<string, Index>();
const FRESH_MS = 60_000;

export const packageKey = (code: string) => `${code}.zip`;

/** The zip's directory, cached for a minute per Worker instance and re-read when the package is replaced. */
export async function zipIndex(bucket: R2Bucket, key: string): Promise<Index | null> {
  const have = INDEX.get(key);
  if (have && Date.now() - have.at < FRESH_MS) return have;
  const head = await bucket.head(key);
  if (!head) { INDEX.delete(key); return null; }
  if (have && have.etag === head.etag) { have.at = Date.now(); return have; }
  const tailLen = Math.min(head.size, 65_557);
  const tail = await bucket.get(key, { range: { offset: head.size - tailLen, length: tailLen } });
  if (!tail) return null;
  const end = findEnd(new Uint8Array(await tail.arrayBuffer()), head.size);
  const cd = await bucket.get(key, { range: { offset: end.cdOffset, length: end.cdSize } });
  if (!cd) return null;
  const idx: Index = { etag: head.etag, size: head.size, entries: parseDirectory(new Uint8Array(await cd.arrayBuffer()), end.entries), starts: new Map(), at: Date.now() };
  INDEX.set(key, idx);
  return idx;
}

async function startOf(bucket: R2Bucket, key: string, idx: Index, e: ZipEntry): Promise<number> {
  const known = idx.starts.get(e.name);
  if (known !== undefined) return known;
  const local = await bucket.get(key, { range: { offset: e.offset, length: 30 } });
  if (!local) throw new Error("The package could not be read.");
  const s = dataStart(new Uint8Array(await local.arrayBuffer()), e.offset);
  idx.starts.set(e.name, s);
  return s;
}

/** One file of a package as a stream, optionally a byte range of it (stored files only). */
export async function readMember(bucket: R2Bucket, key: string, name: string, range?: { start: number; end: number }) {
  const idx = await zipIndex(bucket, key);
  const e = idx?.entries.get(name);
  if (!idx || !e) return null;
  if (e.method !== 0 && e.method !== 8) throw new Error("Unsupported compression in the package.");
  const start = await startOf(bucket, key, idx, e);
  if (e.method === 0) {
    const r = range && range.start < e.size ? { start: range.start, end: Math.min(range.end, e.size - 1) } : null;
    const obj = await bucket.get(key, { range: { offset: start + (r ? r.start : 0), length: r ? r.end - r.start + 1 : e.compressedSize } });
    if (!obj) return null;
    return { body: obj.body, size: e.size, range: r, etag: `"${idx.etag.replace(/"/g, "")}-${e.crc.toString(16)}"` };
  }
  const obj = await bucket.get(key, { range: { offset: start, length: e.compressedSize } });
  if (!obj) return null;
  return { body: obj.body.pipeThrough(new DecompressionStream("deflate-raw")), size: e.size, range: null, etag: `"${idx.etag.replace(/"/g, "")}-${e.crc.toString(16)}"` };
}

/** Parses `window.COURSE = {...};` as the Academy build writes it. */
export function parseCourseJs(text: string): PackageCourse {
  const m = text.match(/^\s*window\.COURSE\s*=\s*([\s\S]*?);?\s*$/);
  if (!m) throw new Error("The package has no course data.");
  const c = JSON.parse(m[1]);
  if (!Array.isArray(c.bank) || !Array.isArray(c.modules)) throw new Error("The package's course data is incomplete.");
  return { code: String(c.code), version: String(c.version), title: String(c.title), modules: c.modules.map((x: any) => ({ title: String(x.title) })), bank: c.bank };
}

const COURSES = new Map<string, { etag: string; course: PackageCourse }>();
/** The package's course data (title, modules, question bank), cached with its zip. */
export async function packageCourse(bucket: R2Bucket, code: string): Promise<PackageCourse | null> {
  const key = packageKey(code);
  const idx = await zipIndex(bucket, key);
  if (!idx) return null;
  const have = COURSES.get(key);
  if (have && have.etag === idx.etag) return have.course;
  const m = await readMember(bucket, key, "course.js");
  if (!m) return null;
  const course = parseCourseJs(await new Response(m.body).text());
  COURSES.set(key, { etag: idx.etag, course });
  return course;
}

// ------------------------------------------------------------------ the final assessment

export type Rand = () => number;
export const cryptoRand: Rand = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;

export function shuffle<T>(a: T[], rnd: Rand = cryptoRand): T[] {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
  return b;
}

/**
 * Draws an exam: `size` questions spread as evenly as possible across the modules (the spare ones go to modules
 * picked at random), questions the learner has not seen first, then every option order shuffled. In the bank the
 * right answer is always option 0; `perm` is the order the options are shown in.
 */
export function drawExam(bank: BankQuestion[], modules: number, size: number, seen: Set<string>, rnd: Rand = cryptoRand): DrawItem[] {
  const n = Math.max(1, modules);
  const per = new Array(n).fill(Math.floor(size / n));
  shuffle([...Array(n).keys()], rnd).slice(0, size - per[0] * n).forEach((j) => per[j]++);
  const picked: BankQuestion[] = [];
  const taken = new Set<string>();
  const order = (qs: BankQuestion[]) => [...shuffle(qs.filter((q) => !seen.has(q.id)), rnd), ...shuffle(qs.filter((q) => seen.has(q.id)), rnd)];
  for (let j = 0; j < n; j++) for (const q of order(bank.filter((x) => x.m === j)).slice(0, per[j])) { picked.push(q); taken.add(q.id); }
  // A module with too few questions is topped up from the rest of the bank.
  if (picked.length < size) for (const q of order(bank.filter((x) => !taken.has(x.id))).slice(0, size - picked.length)) picked.push(q);
  return shuffle(picked, rnd).map((q) => ({ id: q.id, perm: shuffle([...q.o.keys()], rnd) }));
}

/** The drawn questions as the learner sees them: no answers. */
export function showExam(bank: BankQuestion[], items: DrawItem[]) {
  const by = new Map(bank.map((q) => [q.id, q]));
  return items.map((it) => { const q = by.get(it.id)!; return { q: q.q, options: it.perm.map((k) => q.o[k]) }; });
}

/** Marks a drawn exam. `answers[i]` is the position the learner chose among the options as shown. */
export function gradeExam(bank: BankQuestion[], items: DrawItem[], answers: number[], pass: number) {
  const by = new Map(bank.map((q) => [q.id, q]));
  const review = items.map((it, i) => {
    const q = by.get(it.id);
    const right = it.perm.indexOf(0);
    return { correct: !!q && answers[i] === right, answer: right, why: q?.x || "" };
  });
  const right = review.filter((r) => r.correct).length;
  const score = items.length ? Math.round((right / items.length) * 100) : 0;
  return { score, passed: score >= pass, right, total: items.length, review };
}

/** Short, unambiguous ID for an Academy certificate, such as SUA-7Q4M-X2PD. */
export function academyCertificateId(): string {
  const a = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const b = crypto.getRandomValues(new Uint8Array(8));
  const s = [...b].map((x) => a[x % a.length]).join("");
  return `SUA-${s.slice(0, 4)}-${s.slice(4)}`;
}

/** A SpeakUpSafe SafeLearn check code (20 characters of base32, printed in groups of five), or null. */
export function speakUpSafeCode(id: string): string | null {
  const plain = id.toUpperCase().replace(/[-\s]/g, "");
  return /^[A-Z2-7]{20}$/.test(plain) ? plain : null;
}
