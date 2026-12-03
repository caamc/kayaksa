// Helpers for the recording suites: a host whose browser can be killed outright, playing a saved
// recording back in a browser, and looking into the local storage emulation (what is left behind, and
// damaging a stored object on purpose). Local use only, like everything in tests/e2e.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium, BASE, UA, REPO, sql, sleep, joinRoom, fakeScreens } from "./meet.mjs";

export const MiB = 1024 * 1024, PART = 5 * MiB;
export const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
// The first bytes of a WebM file as Chromium's recorder writes them, and the start of an MP4 file.
export const WEBM_HEAD = Buffer.from("1a45dfa39f4286810142f7810142f2810442f381084282847765626d4287810442858102", "hex");
export const MP4_HEAD = Buffer.from("0000002466747970 69736f6d 00000200 69736f6d 69736f32 61766331 6d703431".replace(/ /g, ""), "hex");
/** `n` bytes that differ from byte to byte, optionally starting as a video file of some kind does. */
export function bytes(n, seed = 1, head = null) {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + seed * 17) & 255;
  if (head) head.copy(b, 0, 0, Math.min(n, head.length));
  return b;
}
/** The checksum a recording's row carries: the SHA-256 of its parts' SHA-256s, then the number of parts. */
export function checksumOf(file) {
  const sums = [];
  for (let at = 0; at < file.length; at += PART) sums.push(crypto.createHash("sha256").update(file.subarray(at, Math.min(file.length, at + PART))).digest());
  return `${sha(Buffer.concat(sums))}-${sums.length}`;
}
export const until = async (fn, ms, every = 1000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(every); } };
export const recRow = (id) => sql(`SELECT * FROM recordings WHERE id = '${id}'`)[0];
export const recsOf = (room) => sql(`SELECT * FROM recordings WHERE meeting_id = '${room}' ORDER BY started_at`);
/** Copies a file out of the worker's local storage to `dest` (for files too large for r2get). False when it isn't there. */
export function r2file(key, dest) {
  const args = ["wrangler", "r2", "object", "get", `kayaksa-meet/${key}`, "--local", "-c", process.env.MEET_CONFIG || "wrangler.local.jsonc", "--file", dest];
  if (process.env.MEET_STATE) args.push("--persist-to", process.env.MEET_STATE);
  try { execFileSync("npx", args, { cwd: `${REPO}apps/meet`, stdio: "ignore", env: { ...process.env, CI: "1" } }); return fs.existsSync(dest); } catch { return false; }
}
/** checksumOf for a file on disk, read one part at a time. */
export function checksumOfFile(file) {
  const fd = fs.openSync(file, "r"), buf = Buffer.alloc(PART), sums = [];
  for (let n; (n = fs.readSync(fd, buf, 0, PART, null)) > 0; ) sums.push(crypto.createHash("sha256").update(buf.subarray(0, n)).digest());
  fs.closeSync(fd);
  return `${sha(Buffer.concat(sums))}-${sums.length}`;
}
/** Waits until a recording is no longer open and returns its row. */
export const closed = (id, ms = 40_000) => until(() => { const x = recRow(id); return x && x.status !== "recording" ? x : null; }, ms, 1500);

// ---------------------------------------------------------------- browsers
const ARGS = [`--user-agent=${UA}`, "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"];
/** A browser of its own for one host, so that it can be killed without warning: no page gets to say goodbye. */
export async function ownBrowser() {
  const server = await chromium.launchServer({ args: ARGS });
  const browser = await chromium.connect(server.wsEndpoint());
  return { browser, kill: () => server.kill().catch(() => {}) };
}
/** Notes when the page's recorder started, so a test can ask how long it has been recording (use as part of `before`). */
export const stampRecorder = (p) => p.addInitScript(() => {
  const start = MediaRecorder.prototype.start;
  MediaRecorder.prototype.start = function (...a) { window.__rec = { t0: performance.now(), type: this.mimeType, slice: a[0] }; return start.apply(this, a); };
});
export const recordedMs = (p) => p.evaluate(() => performance.now() - window.__rec.t0);
/**
 * A host in a meeting, ready to record. `scene`: "busy" (a shared screen full of moving noise, as hard to
 * encode as a real camera scene), "static" (a shared screen that barely changes, camera off) or "camera".
 * page.puts lists every upload the page sends: { kind: "part" | "tail", n, last, status }.
 */
export async function recordingHost(browser, room, { scene = "busy", errs = [], opts = {}, before } = {}) {
  const p = await joinRoom(browser, room, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs, opts, before: async (p) => { await stampRecorder(p); await fakeScreens(p, { noisy: scene === "busy" }); if (before) await before(p); } });
  p.puts = [];
  p.on("response", (res) => {
    const q = res.request(); if (q.method() !== "PUT") return;
    const part = q.url().match(/\/api\/rec\/[^/]+\/[^/]+\/(\d+)(\?last=1)?$/), tail = q.url().match(/\/api\/rec\/[^/]+\/[^/]+\/tail\/(\d+)\/(\d+)$/);
    if (part) p.puts.push({ kind: "part", n: +part[1], last: !!part[2], status: res.status() });
    if (tail) p.puts.push({ kind: "tail", n: +tail[1], pos: +tail[2], status: res.status() });
  });
  if (scene !== "camera" && !opts.isMobile) { await p.click("#bscr"); await p.waitForSelector(".tile.screen"); }
  if (scene === "static") await p.click("#bcam");
  return p;
}
export const startRec = async (p) => { await p.click("#brec"); await p.waitForSelector("#recpill:not([hidden])"); return p.evaluate(() => sessionStorage.getItem("km:rec:" + location.pathname.slice(1))); };
/** Presses Stop and waits for the page to say how it went. Returns what it said. */
export async function stopRec(p, ms = 90_000) {
  const said = /Recording saved|NOT saved|could not reach Kayak/;
  await p.evaluate(() => document.querySelectorAll(".kt").forEach((t) => (t.dataset.old = "1"))); // what was said about an earlier recording doesn't count
  await p.click("#brec");
  await p.waitForFunction((re) => [...document.querySelectorAll(".kt:not([data-old])")].some((t) => new RegExp(re).test(t.textContent)), said.source, { timeout: ms }).catch(() => {});
  return (await p.evaluate(() => [...document.querySelectorAll(".kt:not([data-old])")].map((t) => t.textContent))).filter((t) => said.test(t)).at(-1) || "";
}

// ---------------------------------------------------------------- playing a saved file back
const RANGE = 4 * MiB; // the most of a file handed to the player in one answer
/** A page that plays files handed to it (no meeting, no server: the bytes come straight from the test).
 *  A file is always handed over in ranges of a few MiB, as a video server does. Handing a whole file over in
 *  one answer closes the page once the file is larger than about 75 MiB (the browser's remote-control
 *  channel takes no single message over about 100 MB), which a two-minute busy recording can be. */
export async function player(browser) {
  const c = await browser.newContext({ viewport: { width: 800, height: 500 } });
  const p = await c.newPage(); const files = new Map();
  await p.route("http://recordings.test/**", (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Playback</title><body style='margin:0;background:#000'></body>" });
    const f = files.get(u.pathname);
    if (!f) return route.fulfill({ status: 404, body: "" });
    const size = f.path ? fs.statSync(f.path).size : f.body.length, m = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || "bytes=0-") || [0, 0, ""];
    if (!size) return route.fulfill({ status: 200, contentType: f.type, body: "" });
    const from = Math.min(+m[1], size - 1), to = Math.min(m[2] ? +m[2] : size - 1, from + RANGE - 1, size - 1);
    let chunk;
    if (f.path) { chunk = Buffer.alloc(to - from + 1); const fd = fs.openSync(f.path, "r"); fs.readSync(fd, chunk, 0, chunk.length, from); fs.closeSync(fd); }
    else chunk = f.body.subarray(from, to + 1);
    return route.fulfill({ status: 206, contentType: f.type, headers: { "Content-Range": `bytes ${from}-${to}/${size}`, "Accept-Ranges": "bytes" }, body: chunk });
  });
  await p.goto("http://recordings.test/");
  p.files = files; p.n = 0;
  return p;
}
/**
 * Loads a file into a video element and plays it to the end (fast, muted). Returns:
 *   width, height   of the picture          picture  how much a frame varies from dark to light (0 is a blank frame):
 *                                                    the first frame, or one a second into the file, whichever varies more
 *   ended           the player reached the end by itself
 *   seconds         how much played: the playable length of the file
 *   error           what the player reported, or ""
 * `body` is the file's bytes, or { path } for a file on disk that is too large to hold in memory.
 */
export async function play(p, body, type) {
  const name = `/file-${++p.n}`, size = body.path ? fs.statSync(body.path).size : body.length;
  p.files.set(name, body.path ? { path: body.path, type } : { body, type });
  const out = await p.evaluate(async ([src, limit]) => {
    const v = document.createElement("video"); v.muted = true; v.src = src; document.body.append(v);
    const out = { width: 0, height: 0, picture: 0, ended: false, seconds: 0, error: "" };
    const said = () => (v.error ? `${v.error.code} ${v.error.message}` : "");
    try {
      await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = () => no(new Error(said() || "the file would not load")); setTimeout(() => no(new Error("no picture within 20 seconds")), 20000); });
      out.width = v.videoWidth; out.height = v.videoHeight;
      const c = document.createElement("canvas"); c.width = 160; c.height = 90; const g = c.getContext("2d", { willReadFrequently: true });
      const look = () => {
        g.drawImage(v, 0, 0, 160, 90);
        const d = g.getImageData(0, 0, 160, 90).data; let lo = 255, hi = 0;
        for (let i = 0; i < d.length; i += 4) { const y = (d[i] + d[i + 1] + d[i + 2]) / 3; if (y < lo) lo = y; if (y > hi) hi = y; }
        out.picture = Math.max(out.picture, Math.round(hi - lo));
      };
      look();
      v.ontimeupdate = () => { if (v.currentTime >= 1) { v.ontimeupdate = null; look(); } };
      v.playbackRate = 16; await v.play();
      await new Promise((ok) => { v.onended = ok; v.onerror = ok; setTimeout(ok, limit); });
      out.ended = v.ended; out.seconds = Math.round(v.currentTime * 100) / 100; out.error = said();
    } catch (e) { out.error = e.message; }
    v.removeAttribute("src"); v.load(); v.remove();
    return out;
  }, [`http://recordings.test${name}`, Math.max(60_000, size / 20_000)]);
  p.files.delete(name);
  return out;
}
/** One line for the log about a playback. */
export const played = (x) => `${x.width}x${x.height}, dark to light ${x.picture} of 255, played ${x.seconds} s${x.ended ? " to the end" : ", did NOT reach the end"}${x.error ? `, error: ${x.error}` : ""}`;

// ---------------------------------------------------------------- inside the local storage emulation
// The runner's worker keeps its storage in files (Miniflare's R2 emulation): a small SQLite index of the
// objects and one file per object. Reading the index answers "what is left in storage", and changing one
// object's file is how a test damages a stored checkpoint. This is the emulator's own layout, not Cloudflare's.
async function storage() {
  const root = path.join(process.env.MEET_STATE || "", "v3/r2");
  const dir = path.join(root, "miniflare-R2BucketObject");
  const file = fs.readdirSync(dir).find((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite");
  const { DatabaseSync } = await import("node:sqlite");
  return { db: new DatabaseSync(path.join(dir, file), { readOnly: true }), blobs: path.join(root, "kayaksa-meet/blobs") };
}
/** Keys in local storage that start with `prefix`, or null when the emulator's files can't be read. */
export async function stored(prefix) {
  try { const s = await storage(); const rows = s.db.prepare("SELECT key, size FROM _mf_objects WHERE key >= ? AND key < ? ORDER BY key").all(prefix, prefix + "￿"); s.db.close(); return rows.map((r) => ({ key: r.key, size: Number(r.size) })); }
  catch (e) { return null; }
}
/** Uploads to local storage that were started and neither finished nor abandoned, or null when that can't be read. */
export async function openUploads() {
  try { const s = await storage(); const rows = s.db.prepare("SELECT key FROM _mf_multipart_uploads WHERE state = 0").all(); s.db.close(); return rows.map((r) => r.key); }
  catch (e) { return null; }
}
/** Flips one bit of a stored object, leaving its length and its recorded checksum as they were. False when it can't. */
export async function damage(key, at = 100) {
  try {
    const s = await storage(); const row = s.db.prepare("SELECT blob_id FROM _mf_objects WHERE key = ?").get(key); s.db.close();
    const file = path.join(s.blobs, row.blob_id);
    fs.chmodSync(file, 0o644); // the emulator keeps its files read-only
    const fd = fs.openSync(file, "r+"); const b = Buffer.alloc(1);
    fs.readSync(fd, b, 0, 1, at); b[0] ^= 1; fs.writeSync(fd, b, 0, 1, at); fs.closeSync(fd);
    return true;
  } catch (e) { return false; }
}

// ---------------------------------------------------------------- the recording API, as a script calls it
export const H = (t) => ({ "X-Meet-Token": t, "User-Agent": UA, Origin: BASE });
// The local server closes a connection that has been idle for five seconds. A request that happens to be
// sent on one at that moment never reaches it ("other side closed"), so it is sent once more.
const send = async (url, init) => { try { return await fetch(url, init); } catch (e) { if (!(e instanceof TypeError)) throw e; await sleep(300); return fetch(url, init); } };
export const post = (p, t, body = {}) => send(BASE + p, { method: "POST", headers: { ...H(t), "Content-Type": "application/json" }, body: JSON.stringify(body) });
export const get = (p, t) => send(BASE + p, { headers: H(t) });
export const put = (p, body, t, sum) => send(BASE + p, { method: "PUT", headers: { ...H(t), ...(sum === null ? {} : { "X-Rec-Sha256": sum || sha(body) }) }, body });
