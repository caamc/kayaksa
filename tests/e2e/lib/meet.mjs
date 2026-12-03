// Shared helpers for the Meet by Kayak end-to-end suites: where the worker under test is, signed
// invitation links, the local database, a browser with a fake camera and microphone, and the journeys
// several suites start from (join a meeting, sign in as a Kayak employee, come in as an invited client).
//
// The suites run through tests/e2e/run.mjs, which starts a fresh worker and passes its address and this
// run's signing key in MEET_URL and MEET_KEY. Run by hand against your own `wrangler dev`, they fall back
// to http://localhost:8704 and the key in apps/meet/.dev.vars. Local use only: never point these at production.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import crypto from "node:crypto";

export const { chromium, devices } = createRequire(import.meta.url)("playwright");
export const REPO = fileURLToPath(new URL("../../../", import.meta.url));
export const BASE = process.env.MEET_URL || "http://localhost:8704";
export const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36";
export const SHOTS = process.env.SHOTS || process.argv[2] || "";
// The two meetings every fresh local database is seeded with (see run.mjs).
export const ROOM = "abc-defg-hjk", TOWNHALL = "tow-nhal-lxx";

function localKey() {
  try { return fs.readFileSync(`${REPO}apps/meet/.dev.vars`, "utf8").match(/MEET_SIGNING_KEY=(.*)/)[1].trim().replace(/^"|"$/g, ""); }
  catch { throw new Error("No signing key: run the suites with `npm run e2e`, or set MEET_KEY to the key your local worker uses."); }
}
export const KEY = process.env.MEET_KEY || localKey();
const b64u = (b) => Buffer.from(b).toString("base64url");
/** A signed invitation or single sign-on token, as Kayak Internal issues them. */
export const tok = (claims) => { const body = b64u(JSON.stringify(claims)); return body + "." + crypto.createHmac("sha256", KEY).update(body).digest("base64url"); };
export const link = (room, role, name, email, mins = 60) => tok({ r: room, role, ...(name ? { n: name } : {}), ...(email ? { e: email } : {}), x: Date.now() + mins * 60_000 });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0; const fails = [];
export const ok = (c, m) => { if (c) pass++; else { fail++; fails.push(m); } console.log((c ? "PASS " : "FAIL ") + m); return !!c; };
export const note = (m) => console.log("NOTE " + m);
/** Prints the totals and returns the number of failures (use as the exit code). */
export const summary = () => { console.log(`\n${pass} passed, ${fail} failed`); if (fails.length) console.log("FAILED:\n - " + fails.join("\n - ")); return fail ? 1 : 0; };

/** The local database of the worker under test, through wrangler (the worker shares the same file). */
export function sql(q) {
  const args = ["wrangler", "d1", "execute", "kayaksa-meet", "--local", "-c", process.env.MEET_CONFIG || "wrangler.local.jsonc", "--json", "--command", q];
  if (process.env.MEET_STATE) args.push("--persist-to", process.env.MEET_STATE);
  for (let attempt = 1; ; attempt++) {
    try {
      const out = execFileSync("npx", args, { cwd: `${REPO}apps/meet`, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1" } }).toString();
      const j = JSON.parse(out.slice(out.indexOf("[")));
      return j[j.length - 1]?.results || [];
    } catch (e) {
      const said = `${e.stdout || ""}${e.stderr || ""}`;
      // Now and then the local database tool cannot open its session while the worker has the file busy.
      // Nothing has run when that happens, so it is safe to ask again. A fault in the SQL itself is not retried.
      if (attempt < 4 && /session commit token|SQLITE_BUSY|database is locked/i.test(said)) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500 * attempt); continue; }
      throw new Error(`The local database command failed: ${said.replace(/\s+/g, " ").slice(0, 300) || e.message}\n  ${q.slice(0, 200)}`);
    }
  }
}

/** Chromium with a fake camera and microphone. The user agent is set for the whole browser, so audio
 *  worklets and workers send it too (the site's firewall refuses "HeadlessChrome"). */
export const launch = (extra = []) => chromium.launch({ args: [`--user-agent=${UA}`, "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required", ...extra] });
export const ctx = (browser, opts = {}) => browser.newContext({ userAgent: UA, viewport: { width: 1280, height: 800 }, permissions: ["camera", "microphone"], ...opts });
/** Collects script errors from a page (not failed requests, which the suites check for themselves). */
export function watch(p, name, errs) {
  p.on("pageerror", (e) => errs.push(`${name}: ${e.message}`));
  p.on("console", (m) => { if (m.type() === "error" && !/favicon|ERR_|404|Failed to load resource/.test(m.text())) errs.push(`${name} console: ${m.text().slice(0, 200)}`); });
}
/** Opens a meeting with a signed link and joins it. Returns the page; page.tokn is the link's token. */
export async function joinRoom(browser, room, role, name, email, { opts = {}, errs = [], wait = "#grid .tile", before } = {}) {
  const c = await ctx(browser, opts);
  const p = await c.newPage(); watch(p, name, errs);
  p.tokn = tok({ r: room, role, ...(role === "guest" ? {} : { n: name }), ...(email ? { e: email } : {}), x: Date.now() + 3600e3 });
  if (before) await before(p);
  await p.goto(`${BASE}/${room}?t=${p.tokn}`);
  await p.waitForSelector("#join");
  if (role === "guest") await p.fill("#nm", name);
  await p.click("#join");
  if (wait) await p.waitForSelector(wait, { timeout: 20000 });
  return p;
}
/** Signs a Kayak employee in to the workspace (a single sign-on ticket, as Kayak Internal issues it). */
export async function employee(browser, name, email, { opts = {}, errs = [] } = {}) {
  const c = await ctx(browser, { viewport: { width: 1360, height: 860 }, ...opts });
  const p = await c.newPage(); watch(p, name, errs);
  await p.goto(`${BASE}/auth/sso?t=${encodeURIComponent(tok({ r: "sso", role: "member", n: name, e: email, x: Date.now() + 60000, j: crypto.randomUUID() }))}`);
  await p.waitForSelector(".rail");
  return p;
}
/** Calls the site's own API from inside a page, with that page's session. */
export const api = (p, path, method = "GET", body, headers = {}) => p.evaluate(async ([path, method, body, headers]) => {
  const r = await fetch(path, { method, headers: { ...(body !== undefined && typeof body !== "object" ? {} : { "Content-Type": "application/json" }), ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { status: r.status, j, t: t.slice(0, 4000), h: Object.fromEntries(r.headers) };
}, [path, method, body, headers]);

/** The 6-digit code an authenticator app shows for a secret (RFC 6238), for client sign-in. */
export function totp(secret, at = Date.now()) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, val = 0; const out = [];
  for (const ch of secret.toUpperCase().replace(/[^A-Z2-7]/g, "")) { val = (val << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const h = crypto.createHmac("sha1", Buffer.from(out)).update(msg).digest(); const o = h[h.length - 1] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, "0");
}
/** Invites a client into a conversation (as the employee page `emp`) and completes their sign-up.
 *  Returns { page, id, secret }: secret is their authenticator secret, for signing in again. */
export async function client(browser, emp, channelId, name, email, org, { opts = {}, errs = [] } = {}) {
  const r = await api(emp, `/api/ws/channels/${channelId}/members`, "POST", { members: [{ email, name, org }] });
  const invite = r.j?.invites?.[0]?.link; if (!invite) throw new Error("no invite link: " + r.t);
  const token = invite.split("/join/")[1];
  const c = await ctx(browser, { viewport: { width: 1360, height: 860 }, ...opts });
  const p = await c.newPage(); watch(p, name, errs);
  await p.goto(`${BASE}/login`);
  const chk = await api(p, "/api/auth/invite/check", "POST", { token });
  const acc = await api(p, "/api/auth/invite/accept", "POST", { token, code: totp(chk.j.secret), name, accept: true });
  if (!acc.j?.ok) throw new Error("accept failed: " + acc.t);
  await p.goto(`${BASE}/app`); await p.waitForSelector(".rail");
  const me = await api(p, "/api/ws/boot");
  return { page: p, id: me.j.me.id, secret: chk.j.secret };
}
/** A stand-in for screen sharing (headless Chromium has no screen picker). `noisy` fills the screen with
 *  moving noise, which a recording has to work as hard to encode as a real camera scene. */
export const fakeScreens = (p, { noisy = false } = {}) => p.addInitScript((noisy) => {
  let n = 0;
  navigator.mediaDevices.getDisplayMedia = async () => {
    const c = document.createElement("canvas"); c.width = 1280; c.height = 720; const g = c.getContext("2d"); const id = ++n; let t = 0;
    if (noisy) {
      const small = document.createElement("canvas"); small.width = 320; small.height = 180; const sg = small.getContext("2d"); const img = sg.createImageData(320, 180);
      setInterval(() => { const d = img.data; for (let i = 0; i < d.length; i += 4) { d[i] = Math.random() * 255; d[i + 1] = Math.random() * 255; d[i + 2] = Math.random() * 255; d[i + 3] = 255; } sg.putImageData(img, 0, 0); g.imageSmoothingEnabled = false; g.drawImage(small, 0, 0, 1280, 720); }, 50);
      return c.captureStream(20);
    }
    setInterval(() => { g.fillStyle = ["#143A4A", "#17807E", "#EE9B1E", "#5E4B78"][id % 4]; g.fillRect(0, 0, 1280, 720); g.fillStyle = "#fff"; g.font = "80px sans-serif"; g.fillText(`Screen ${id} · ${t++}`, 80, 380); }, 100);
    return c.captureStream(10);
  };
}, noisy);
/** The toasts on a page right now. */
export const toasts = (p) => p.evaluate(() => [...document.querySelectorAll(".kt")].map((t) => t.textContent));
/** A raw signalling connection to a meeting room, for what a browser page can't easily do. */
export function socket(room, token, { name = "", rejoin = "" } = {}) {
  const u = `${BASE.replace(/^http/, "ws")}/ws/${room}?t=${token}${name ? `&name=${encodeURIComponent(name)}` : ""}${rejoin ? `&rejoin=${encodeURIComponent(rejoin)}` : ""}`;
  const ws = new WebSocket(u, { headers: { "User-Agent": UA, Origin: BASE } });
  const got = []; const waiters = [];
  ws.addEventListener("message", (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } got.push(m); for (const w of [...waiters]) if (w.test(m)) { waiters.splice(waiters.indexOf(w), 1); w.done(m); } });
  ws.got = got;
  ws.opened = new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", () => rej(new Error("socket refused"))); });
  ws.closed = new Promise((res) => ws.addEventListener("close", (e) => res({ code: e.code, reason: e.reason })));
  /** Resolves with the first message of type `t` (already received or yet to come), or null after `ms`. */
  ws.next = (t, ms = 5000, also = () => true) => { const test = (m) => m.t === t && also(m); const had = got.find(test); if (had) return Promise.resolve(had); return new Promise((done) => { const w = { test, done }; waiters.push(w); setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); done(null); } }, ms); }); };
  ws.say = (m) => ws.send(JSON.stringify(m));
  return ws;
}

/** Adds a meeting straight to the local database and returns its address. It is an open meeting unless a
 *  suite asks otherwise: most suites test the room, not who may enter it, and sign people in with whatever
 *  link suits the check. A check about who may join passes the class it is about. */
export function newMeeting(kind = "meeting", lobby = 0, title = `QC ${kind}`, access = "open") {
  const part = (n) => Array.from(crypto.randomBytes(n), (b) => "abcdefghjkmnpqrstuvwxyz"[b % 23]).join("");
  const id = `${part(3)}-${part(4)}-${part(3)}`;
  sql(`INSERT INTO meetings (id,title,kind,host_email,host_name,duration_min,lobby,invitees,status,created_by,created_at,access) VALUES ('${id}','${title.replace(/'/g, "''")}','${kind}','anuj@kayaksa.com','Anuj Agarwal',30,${lobby ? 1 : 0},'[]','scheduled','qc','${new Date().toISOString()}','${access}')`);
  return id;
}
/** A file in the worker's local storage (recordings, photos), or null when it isn't there. */
export function r2get(key) {
  const args = ["wrangler", "r2", "object", "get", `kayaksa-meet/${key}`, "--local", "-c", process.env.MEET_CONFIG || "wrangler.local.jsonc", "--pipe"];
  if (process.env.MEET_STATE) args.push("--persist-to", process.env.MEET_STATE);
  try { return execFileSync("npx", args, { cwd: `${REPO}apps/meet`, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 512 * 1024 * 1024, env: { ...process.env, CI: "1" } }); } catch { return null; }
}
/** Lets a suite cut one person's live connection, as a network blip does: call page.cuts.at(-1)(). Use as `before`. */
export async function cuttable(p) {
  p.cuts = [];
  await p.routeWebSocket(/\/ws\//, (ws) => {
    const server = ws.connectToServer();
    // A routed connection has two parts: the one the page holds, and the real one to the server. Every
    // message the page sends travels from the page to this test and back to the page before it reaches the
    // real one, so at the moment of a cut some are still on their way. Left to be passed on by themselves,
    // they arrive at a real connection the cut has just closed, and the browser logs "WebSocket is already
    // in CLOSING or CLOSED state" on the page. That error is made by this helper, not by Meet: the page
    // checks that its connection is open before every send, and a real browser connection never shows it.
    // So this helper passes the page's messages on itself, and stops at the cut. Anything it passed on
    // before the cut is ahead of the close in the same queue, and reaches a connection that is still open.
    let cut = false;
    ws.onMessage((m) => { if (!cut) server.send(m); });
    // The page's side goes first, so the page also stops sending at once.
    p.cuts.push(() => { cut = true; try { ws.close({ code: 3001, reason: "test: connection lost" }); } catch {} try { server.close(); } catch {} });
  });
}
/** Keeps every signalling message a page receives in page.frames, and every one it sends in page.sent. Use as `before`. */
export function frames(p) {
  p.frames = []; p.sent = [];
  p.on("websocket", (w) => {
    w.on("framereceived", (f) => { try { p.frames.push(JSON.parse(f.payload)); } catch {} });
    w.on("framesent", (f) => { try { p.sent.push(JSON.parse(f.payload)); } catch {} });
  });
}
/** What a page gets wrong for a phone or a screen reader: its width, and controls with no name. */
export const audit = (p) => p.evaluate(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
  const named = (e) => e.getAttribute("aria-label") || e.getAttribute("aria-labelledby") || e.getAttribute("title") || e.textContent.trim() || e.getAttribute("placeholder") || (e.id && document.querySelector(`label[for="${e.id}"]`)) || e.closest("label") || e.querySelector("img[alt]:not([alt='']), svg[aria-label]");
  const unnamed = [...document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea")].filter((e) => vis(e) && !named(e)).slice(0, 5).map((e) => e.outerHTML.slice(0, 90));
  const hs = [...document.querySelectorAll("h1,h2,h3,h4")].filter(vis).map((h) => +h.tagName[1]); let skip = 0; for (let i = 1; i < hs.length; i++) if (hs[i] - hs[i - 1] > 1) skip++;
  return { sw: document.documentElement.scrollWidth, iw: innerWidth, unnamed, noAlt: document.querySelectorAll("img:not([alt])").length, h1: document.querySelectorAll("h1").length, skip, lang: document.documentElement.lang, title: document.title };
});
export const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
export const shot = (p, name, opts = {}) => (SHOTS ? p.screenshot({ path: `${SHOTS}/${name}.png`, ...opts }) : null);
