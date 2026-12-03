// The staff portal (apps/internal) beside the Meet worker under test, for the suites that need both.
//
// It runs as a second local worker on the same local state as Meet: the portal's MEET_DB binding and the
// Meet worker's DB binding are one database, and its MEET_REC bucket is Meet's recordings bucket, as in
// production. The portal's own database is new for the run. Staff are signed in by adding a user and a
// session to that database (the portal's password and two-factor sign-in has its own suite, internal.mjs).
// Local use only: nothing here reads a real key or reaches a real service.
import { spawn, execFileSync } from "node:child_process";
import { writeFileSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import crypto from "node:crypto";
import http from "node:http";
import { REPO, BASE, UA, KEY } from "./meet.mjs";

/**
 * One HTTP request on a connection of its own, redirects returned and not followed. (Node's fetch keeps
 * connections open and reuses them; a local worker closes an idle one after a few seconds, and a POST sent
 * down a connection that has just been closed fails instead of being sent again.)
 */
export const request = (url, { method = "GET", headers = {}, body } = {}) => new Promise((done, fail) => {
  const u = new URL(url);
  const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, agent: false,
    headers: { "User-Agent": UA, ...(data && !Buffer.isBuffer(body) && typeof body !== "string" ? { "Content-Type": "application/json" } : {}), ...(data ? { "Content-Length": data.length } : {}), ...headers } }, (res) => {
    const chunks = []; res.on("data", (c) => chunks.push(c));
    res.on("end", () => { const buf = Buffer.concat(chunks), t = buf.toString("utf8"); let j = null; try { j = JSON.parse(t); } catch {} done({ status: res.statusCode, j, t: t.slice(0, 4000), bytes: buf.length, location: res.headers.location || null, cookies: (res.headers["set-cookie"] || []).map((c) => c.split(";")[0]) }); });
  });
  req.on("error", fail);
  req.end(data || undefined);
});

const APP = join(REPO, "apps/internal");
const wrangler = join(REPO, "node_modules/.bin/wrangler");

/** JSON with comments and trailing commas (wrangler.jsonc), read without a dependency. */
function jsonc(text) {
  let out = "", i = 0, inStr = false;
  while (i < text.length) {
    const ch = text[i], next = text[i + 1];
    if (inStr) { out += ch; if (ch === "\\") out += text[++i]; else if (ch === '"') inStr = false; i++; continue; }
    if (ch === '"') { inStr = true; out += ch; i++; continue; }
    if (ch === "/" && next === "/") { while (i < text.length && text[i] !== "\n") i++; continue; }
    if (ch === "/" && next === "*") { i = text.indexOf("*/", i + 2) + 2; continue; }
    out += ch; i++;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

/**
 * Starts the portal and returns { base, signIn, call, sql, stop }. Needs the run's state folder
 * (MEET_STATE, set by tests/e2e/run.mjs); returns null with a reason when it cannot start.
 */
export async function startPortal() {
  const STATE = process.env.MEET_STATE;
  if (!STATE) return { error: "the staff portal needs the run's state folder (run through `npm run e2e`)" };
  const RUN = dirname(STATE);
  const port = Number(new URL(BASE).port || 8704) + 23;
  const cfg = jsonc(readFileSync(join(APP, "wrangler.jsonc"), "utf8"));
  delete cfg.routes; delete cfg.ai; delete cfg.triggers; delete cfg.$schema; delete cfg.observability;
  cfg.workers_dev = true;
  cfg.main = join(APP, cfg.main);
  cfg.assets.directory = join(APP, cfg.assets.directory);
  for (const d of cfg.d1_databases || []) if (d.migrations_dir) d.migrations_dir = join(APP, d.migrations_dir);
  // MEET_URL: the links and the sign-in hand-over the portal writes point at the Meet worker under test.
  cfg.vars = { ...cfg.vars, MEET_SIGNING_KEY: KEY, AUTH_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"), SITE_URL: `http://localhost:${port}`, MEET_URL: BASE };
  const CONFIG = join(RUN, "internal.wrangler.json");
  writeFileSync(CONFIG, JSON.stringify(cfg, null, 1));
  const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
  const d1 = (...more) => execFileSync(wrangler, ["d1", ...more, "--local", "-c", CONFIG, "--persist-to", STATE], { cwd: APP, stdio: ["ignore", "pipe", "pipe"], env }).toString();
  try { d1("migrations", "apply", "kayaksa-internal"); } catch (e) { return { error: `the portal's database could not be prepared: ${String(e.stderr || e.message).replace(/\s+/g, " ").slice(0, 200)}` }; }

  const server = spawn(wrangler, ["dev", "-c", CONFIG, "--port", String(port), "--inspector-port", String(port + 1600), "--persist-to", STATE, "--log-level", "info"], { cwd: APP, detached: true, stdio: ["ignore", "pipe", "pipe"], env });
  let log = "";
  for (const s of [server.stdout, server.stderr]) s.on("data", (d) => { log += d; });
  const stop = () => { try { writeFileSync(join(RUN, "portal.log"), log); } catch {} try { process.kill(-server.pid, "SIGTERM"); } catch {} };
  process.on("exit", stop);
  const base = `http://localhost:${port}`;
  let ready = false;
  for (let i = 0; i < 120 && !ready && server.exitCode === null; i++) {
    try { ready = (await fetch(`${base}/healthz`, { headers: { "User-Agent": UA } })).status === 200; } catch {}
    if (!ready) await new Promise((r) => setTimeout(r, 1000));
  }
  if (!ready) { stop(); return { error: `the portal did not start on ${base}: ${log.replace(/\s+/g, " ").slice(-300)}` }; }

  /** The portal's own database (users, sessions, its audit log). */
  const sql = (q) => { const out = d1("execute", "kayaksa-internal", "--json", "--command", q); const j = JSON.parse(out.slice(out.indexOf("["))); return j[j.length - 1]?.results || []; };
  /** Adds a staff user with a live session. Returns what a request needs to be that person. */
  const signIn = (email, name, role = "employee") => {
    const id = crypto.randomUUID(), token = crypto.randomBytes(24).toString("base64url"), now = new Date().toISOString();
    sql(`INSERT INTO users (id, email, name, role, status, totp_enabled, created_at) VALUES ('${id}','${email}','${name}','${role}','active',1,'${now}');
      INSERT INTO sessions (id, user_id, kind, created_at, expires_at, last_seen) VALUES ('${crypto.createHash("sha256").update(token).digest("hex")}','${id}','full','${now}','${new Date(Date.now() + 3_600_000).toISOString()}','${now}')`);
    return { id, email, name, role, cookie: `dev_ksa_sid=${token}` };
  };
  /**
   * A request to the portal as a signed-in staff user. Redirects are returned, not followed.
   * Two local workers on one database file is something only this test set-up has (in production the
   * database is a service both reach). Now and then the local file is locked by the other worker for a
   * moment and the portal answers 500; when its log says that is what happened, the request is made again.
   * `retries` counts how often, so a run can say so.
   */
  const LOCKED = /database is locked|SQLITE_BUSY|session commit token/;
  const out = { base, sql, signIn, stop, retries: 0 };
  out.call = async (who, path, method = "GET", body) => {
    for (let attempt = 1; ; attempt++) {
      const mark = log.length;
      const r = await request(base + path, { method, body, headers: { Origin: base, ...(who ? { Cookie: who.cookie } : {}) } });
      if (r.status !== 500 || attempt >= 4) return r;
      await new Promise((res) => setTimeout(res, 400));
      if (!LOCKED.test(log.slice(mark))) return r;
      out.retries++;
    }
  };
  return out;
}
