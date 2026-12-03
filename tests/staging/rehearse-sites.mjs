// Starts the two STAGING workers on this machine, from their staging settings, and checks what makes a
// staging copy safe: the ribbon, no indexing, links and hand-offs that stay on staging, staging's share
// of the monthly limits, and the staff portal's first-run set-up (closed until a token is placed, and
// then usable once, by the named address only). It ends with the whole staff sign-in: set-up, the
// authenticator, single sign-on from the staging portal into staging Meet.
//
//   npm run rehearse:staging-sites
//
// Every result is PASS – SIMULATED at best: local workerd over http on one machine, local SQLite, made-up
// keys. Not Cloudflare, not a browser, not the internet. See docs/staging.md.
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import crypto from "node:crypto";
import { jsonc, resolveConfig, checkConfig } from "../../scripts/staging-guard.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const OUT = join(tmpdir(), `staging-sites-${process.pid}`), STATE = join(OUT, "state");
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36";
const wrangler = join(ROOT, "node_modules/.bin/wrangler");
const PORTS = { meet: 8784, internal: 8785 };
rmSync(OUT, { recursive: true, force: true }); mkdirSync(STATE, { recursive: true });
if (!existsSync(join(ROOT, "apps/meet/public/_shared")) || !existsSync(join(ROOT, "apps/internal/public/_shared"))) {
  console.log("Building the shared brand files and browser libraries (npm run build)…");
  execFileSync("node", [join(ROOT, "scripts/build-assets.mjs")], { cwd: ROOT, stdio: "inherit" });
}
const SIM = "PASS – SIMULATED";
let pass = 0, fail = 0; const fails = [];
const ok = (c, m, d = "") => { if (c) pass++; else { fail++; fails.push(m); } console.log(`${c ? SIM : "FAIL"}  ${m}${d ? `  (${d})` : ""}`); return !!c; };

// ---------------------------------------------------------------- the staging settings, made runnable here
const ID = { meetDb: "5a5a5a5a-1111-4222-8333-000000000003", internalDb: "5a5a5a5a-1111-4222-8333-000000000000" };
const KEY = crypto.randomBytes(32).toString("base64url"), AUTH = crypto.randomBytes(32).toString("base64url"); // for this run only
const MEET_AT = "https://kayaksa-meet-staging.rehearsal.workers.dev", PORTAL_AT = "https://kayaksa-internal-staging.rehearsal.workers.dev";
function settings(app, extraVars = {}) {
  const cfg = resolveConfig(jsonc(readFileSync(join(ROOT, `apps/${app}/wrangler.staging.jsonc`), "utf8")), { subdomain: "rehearsal", ...ID });
  const problems = checkConfig(cfg);
  ok(!problems.length, `${app}: the staging settings pass the guard before they are used`, problems.join("; "));
  delete cfg.$schema;
  cfg.main = join(ROOT, "apps", app, cfg.main);
  cfg.assets.directory = join(ROOT, "apps", app, cfg.assets.directory);
  for (const d of cfg.d1_databases) if (d.migrations_dir) d.migrations_dir = join(ROOT, "apps", app, d.migrations_dir);
  cfg.vars = { ...cfg.vars, MEET_SIGNING_KEY: KEY, ...extraVars }; // locally, keys ride as plain variables
  const file = join(OUT, `${app}.json`);
  writeFileSync(file, JSON.stringify(cfg, null, 1));
  return file;
}
const d1 = (app, cfg, ...more) => execFileSync(wrangler, ["d1", ...more, "--local", "-c", cfg, "--persist-to", STATE], { cwd: join(ROOT, "apps", app), stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } }).toString();
async function start(app, cfg) {
  const p = spawn(wrangler, ["dev", "-c", cfg, "--port", String(PORTS[app]), "--inspector-port", String(PORTS[app] + 1600), "--persist-to", STATE, "--log-level", "info"], { cwd: join(ROOT, "apps", app), detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } });
  let said = ""; for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { said += d; });
  const base = `http://localhost:${PORTS[app]}`;
  let up = false;
  for (let i = 0; i < 90 && !up && p.exitCode === null; i++) { try { up = (await fetch(`${base}/healthz`, { headers: { "User-Agent": UA } })).status === 200; } catch {} if (!up) await new Promise((r) => setTimeout(r, 1000)); }
  if (!up) console.log(said.slice(-1200));
  return { up, base, stop: async () => { try { process.kill(-p.pid, "SIGTERM"); } catch {} await new Promise((r) => setTimeout(r, 1500)); }, said: () => said };
}
/** One request, with the session cookies a browser would hold for that site. */
const jar = () => { const c = new Map(); return { set: (r) => { for (const s of r.headers.getSetCookie?.() || []) { const [kv] = s.split(";"), i = kv.indexOf("="); const v = kv.slice(i + 1); if (v) c.set(kv.slice(0, i), v); else c.delete(kv.slice(0, i)); } }, header: () => [...c].map(([k, v]) => `${k}=${v}`).join("; ") }; };
async function req(base, path, { method = "GET", body, cookies } = {}) {
  const r = await fetch(base + path, { method, redirect: "manual", headers: { "User-Agent": UA, ...(method === "GET" ? {} : { Origin: base, "Content-Type": "application/json" }), ...(cookies?.header() ? { Cookie: cookies.header() } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  cookies?.set(r);
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { status: r.status, t, j, h: r.headers, loc: r.headers.get("Location") || "" };
}
function totp(secret, at = Date.now()) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, val = 0; const out = [];
  for (const ch of secret.toUpperCase().replace(/[^A-Z2-7]/g, "")) { val = (val << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const h = crypto.createHmac("sha1", Buffer.from(out)).update(msg).digest(); const o = h[h.length - 1] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, "0");
}
const RIBBON = /<div id="staging-ribbon" role="note"[^>]*>Staging: test data only<\/div>/;
const running = [];
const done = async (code) => { for (const s of running) await s.stop(); rmSync(OUT, { recursive: true, force: true }); process.exit(code); };
process.on("SIGINT", () => done(130)); process.on("SIGTERM", () => done(143));

try {
  // ---------------------------------------------------------------- staging Meet
  console.log("\n━━ staging Meet");
  const meetCfg = settings("meet");
  d1("meet", meetCfg, "migrations", "apply", "kayaksa-meet-staging");
  const meet = await start("meet", meetCfg); running.push(meet);
  if (!ok(meet.up, "staging Meet starts from its staging settings")) await done(1);
  const M = meet.base;
  for (const [path, what] of [["/login", "the sign-in page"], ["/", "the product page"], ["/cast", "the cast page"]]) {
    const r = await req(M, path);
    ok(r.status === 200 && RIBBON.test(r.t) && r.h.get("X-Robots-Tag") === "noindex, nofollow", `${what} shows the ribbon and is closed to search engines`, `${r.status}, X-Robots-Tag: ${r.h.get("X-Robots-Tag")}`);
    ok(/default-src 'self'/.test(r.h.get("Content-Security-Policy") || "") && (r.t.match(/staging-ribbon/g) || []).length === 1, `${what} keeps its security headers, and the ribbon is there once`);
  }
  const robots = await req(M, "/robots.txt"), sitemap = await req(M, "/sitemap.xml");
  ok(robots.t === "User-agent: *\nDisallow: /\n" && sitemap.status === 404, "robots.txt refuses every crawler and there is no sitemap", `${sitemap.status}`);
  const js = await req(M, "/assets/login.js");
  ok(js.status === 200 && !js.t.includes("staging-ribbon") && js.t.includes("/auth/sso/start") && !/internal\.kayaksa\.com/.test(js.t), "scripts are served untouched, and the sign-in script no longer names the live staff portal");
  let r = await req(M, "/auth/sso/start?next=/app");
  ok(r.status === 302 && r.loc === `${PORTAL_AT}/sso/meet?next=%2Fapp`, "'Continue with Kayak Internal' goes to the staging staff portal", r.loc);
  r = await req(M, "/auth/sso/start?next=//evil.example");
  ok(r.status === 302 && r.loc === `${PORTAL_AT}/sso/meet`, "an outside address in 'next' is dropped", r.loc);
  // A staff member, as the staging portal would hand them over.
  const tok = (claims) => { const body = Buffer.from(JSON.stringify(claims)).toString("base64url"); return body + "." + crypto.createHmac("sha256", KEY).update(body).digest("base64url"); };
  const staff = jar();
  r = await req(M, `/auth/sso?t=${encodeURIComponent(tok({ r: "sso", role: "member", n: "Sample Staff 0001", e: "staff0001@example.com", x: Date.now() + 60_000, j: crypto.randomUUID() }))}`, { cookies: staff });
  ok(r.status === 302 && r.loc === "/app", "a staff member with a ticket signed by staging's key is signed in", `${r.status} ${r.loc}`);
  r = await req(M, "/app", { cookies: staff });
  ok(r.status === 200 && RIBBON.test(r.t), "the workspace shows the ribbon");
  const ch = await req(M, "/api/ws/channels", { method: "POST", cookies: staff, body: { name: "Staging rehearsal", private: true, members: [{ email: "client0001@example.com", name: "Sample Client 0001", org: "Example Org 001" }] } });
  const invite = ch.j?.invites?.[0]?.link || "";
  ok(ch.status === 200 && invite.startsWith(`${MEET_AT}/join/`) && (ch.j?.emailed || []).length === 0, "a client invitation link starts with the staging address, and nothing is emailed", invite.replace(/\/join\/.*/, "/join/…"));
  const mt = await req(M, "/api/ws/meetings", { method: "POST", cookies: staff, body: { title: "Staging rehearsal", startsAt: new Date(Date.now() + 86_400_000).toISOString(), channel_id: ch.j?.id } });
  const one = await req(M, `/api/ws/meetings/${mt.j?.id}`, { cookies: staff });
  ok(one.status === 200 && one.j?.url === `${MEET_AT}/${mt.j?.id}` && String(one.j?.guestLink).startsWith(`${MEET_AT}/${mt.j?.id}?t=`), "a meeting's own link and its guest link start with the staging address", one.j?.url);
  const ics = await req(M, `/api/ws/meetings/${mt.j?.id}/ics`, { cookies: staff });
  const flat = ics.t.replace(/\r\n /g, "");
  ok(ics.status === 200 && flat.includes(`UID:${mt.j?.id}@kayaksa-meet-staging.rehearsal.workers.dev`) && flat.includes(`URL:${MEET_AT}/${mt.j?.id}`) && !/kayaksa\.com/.test(flat.replace(/mailto:[^\r\n]*/g, "")), "the calendar file names the staging site and never the live one");
  const usage = await req(M, "/api/ws/usage", { cookies: staff });
  const bytes = usage.j?.meters?.find((m) => m.id === "bytes"), av = usage.j?.meters?.find((m) => m.id === "av_min");
  ok(bytes?.limit === 47.5 && bytes?.stopsAt === 44.5 && av?.limit === 475, "staging's Realtime limits are 5% of production's", `${bytes?.limit} GB, stops at ${bytes?.stopsAt} GB; ${av?.limit} minutes`);
  const room = await req(M, `/api/room/${mt.j?.id}`, { cookies: staff });
  ok(room.status === 200 && room.j?.ai === false, "Kayak AI is off: the meeting room is told there is no AI", `ai: ${room.j?.ai}`);
  const ice = await req(M, `/api/ice/${mt.j?.id}`, { cookies: staff });
  ok(ice.status === 200 && ice.j?.relay === false, "the TURN relay is off: only the free address lookup is handed out", `relay: ${ice.j?.relay}`);

  // ---------------------------------------------------------------- the staging staff portal
  console.log("\n━━ staging staff portal: first-run set-up closed");
  let portalCfg = settings("internal", { AUTH_ENCRYPTION_KEY: AUTH });
  d1("internal", portalCfg, "migrations", "apply", "kayaksa-internal-staging");
  let portal = await start("internal", portalCfg); running.push(portal);
  if (!ok(portal.up, "the staging staff portal starts from its staging settings, without the bindings it leaves out")) await done(1);
  const P = portal.base;
  r = await req(P, "/login");
  ok(r.status === 200 && RIBBON.test(r.t) && r.h.get("X-Robots-Tag") === "noindex, nofollow", "the portal's sign-in page shows the ribbon and is closed to search engines");
  r = await req(P, "/api/auth/state");
  ok(r.j?.mode === "none" && r.j?.setup === false, "with no token placed, the portal reports first-run set-up as closed", JSON.stringify(r.j));
  const guess = crypto.randomBytes(24).toString("base64url"), password = crypto.randomBytes(15).toString("base64url") + "-9z";
  r = await req(P, "/api/auth/setup", { method: "POST", body: { email: "staging-admin@example.com", token: guess, name: "First Visitor", password } });
  ok(r.status === 403 && /switched off/.test(r.j?.error || ""), "the first visitor cannot claim SuperAdmin: set-up answers that it is switched off", `${r.status} ${r.j?.error}`);
  r = await req(P, "/sso/meet");
  ok(r.status === 302 && r.loc.startsWith("/login"), "the sign-on hand-off needs a signed-in staff member", r.loc);
  running.splice(running.indexOf(portal), 1); await portal.stop();

  console.log("\n━━ staging staff portal: the owner has placed a set-up token");
  const BOOT = crypto.randomBytes(24).toString("base64url"); // stands for the token the owner places by hand
  portalCfg = settings("internal", { AUTH_ENCRYPTION_KEY: AUTH, BOOTSTRAP_TOKEN: BOOT });
  portal = await start("internal", portalCfg); running.push(portal);
  if (!ok(portal.up, "the portal starts with the set-up token in place")) await done(1);
  r = await req(P, "/api/auth/setup", { method: "POST", body: { email: "staging-admin@example.com", token: guess, name: "First Visitor", password } });
  ok(r.status === 403 && /not correct/.test(r.j?.error || ""), "a wrong token is refused", `${r.status}`);
  r = await req(P, "/api/auth/setup", { method: "POST", body: { email: "someone-else@example.com", token: BOOT, name: "Someone Else", password } });
  ok(r.status === 403, "the right token with any other address is refused", `${r.status}`);
  const admin = jar();
  r = await req(P, "/api/auth/setup", { method: "POST", cookies: admin, body: { email: "staging-admin@example.com", token: BOOT, name: "Staging Admin", password } });
  ok(r.status === 200 && r.j?.next === "enrol", "the named address with the right token starts set-up, and must still add an authenticator", `${r.status} ${JSON.stringify(r.j)}`);
  r = await req(P, "/app", { cookies: admin });
  ok(r.status === 302 && r.loc.startsWith("/login"), "the portal stays shut until the authenticator is set up", `${r.status} ${r.loc}`);
  const enrol = await req(P, "/api/auth/enrol", { cookies: admin });
  r = await req(P, "/api/auth/enrol", { method: "POST", cookies: admin, body: { code: totp(enrol.j?.secret || "") } });
  ok(r.status === 200 && r.j?.ok && r.j?.recoveryCodes?.length === 10, "the authenticator is set up and recovery codes are given", `${r.status}`);
  r = await req(P, "/app", { cookies: admin });
  ok(r.status === 200 && RIBBON.test(r.t), "the SuperAdmin is in, and the portal shows the ribbon");
  r = await req(P, "/api/auth/setup", { method: "POST", body: { email: "staging-admin@example.com", token: BOOT, name: "Second Try", password } });
  ok(r.status === 409, "the token cannot be used again for that account", `${r.status} ${r.j?.error}`);

  console.log("\n━━ staff sign-in, end to end, between the two staging workers");
  r = await req(P, "/sso/meet?next=/app", { cookies: admin });
  const ticket = new URL(r.loc || "http://x/").searchParams.get("t") || "";
  ok(r.status === 302 && r.loc.startsWith(`${MEET_AT}/auth/sso?t=`), "the staging portal hands the staff member to staging Meet, never to the live Meet", r.loc.replace(/\?t=.*/, "?t=…"));
  // The ticket rides in the address. Either policy keeps it out of the Referer header sent to another site.
  ok(["no-referrer", "strict-origin-when-cross-origin"].includes(r.h.get("Referrer-Policy")) && r.h.get("Cache-Control") === "private, no-store", "the hand-off is not cached and does not pass the ticket on in a Referer header", `Referrer-Policy: ${r.h.get("Referrer-Policy")}; Cache-Control: ${r.h.get("Cache-Control")}`);
  const viaPortal = jar();
  r = await req(M, `/auth/sso?t=${encodeURIComponent(ticket)}&next=/app`, { cookies: viaPortal });
  ok(r.status === 302 && r.loc === "/app", "staging Meet accepts the staging portal's ticket", `${r.status} ${r.loc}`);
  r = await req(M, "/api/ws/boot", { cookies: viaPortal });
  ok(r.status === 200 && r.j?.me?.email === "staging-admin@example.com" && r.j?.me?.kind === "employee", "the staff member arrives in staging Meet as a Kayak employee", r.j?.me?.email);
  r = await req(M, `/auth/sso?t=${encodeURIComponent(ticket)}`, { cookies: jar() });
  ok(r.status === 302 && r.loc === "/login?e=sso", "the same ticket does not work a second time", r.loc);
  // The portal's own Meet module writes staging links too.
  const made = await req(P, "/api/meet", { method: "POST", cookies: admin, body: { title: "Portal rehearsal", invitees: "client0002@example.com" } });
  const seen = await req(P, `/api/meet/${made.j?.id}`, { cookies: admin });
  ok(seen.status === 200 && [seen.j?.links?.mine, seen.j?.links?.guest, seen.j?.links?.staff].every((l) => String(l).startsWith(`${MEET_AT}/${made.j?.id}`)), "meeting links made in the staging portal start with the staging Meet address", seen.j?.links?.staff);
  const inv = await req(P, `/api/meet/${made.j?.id}/invite`, { method: "POST", cookies: admin });
  ok(inv.status === 503 && /Email is not set up/.test(inv.j?.error || ""), "the portal sends no invitation email: it says email is not set up and to copy the link", `${inv.status}`);
} catch (e) {
  ok(false, `the rehearsal stopped early: ${e?.message || e}`);
}
console.log(`\n${pass} checks ${SIM}, ${fail} FAIL. Local workerd over http, local SQLite, made-up keys: not Cloudflare, not a browser, not the internet.`);
if (fails.length) console.log("FAILED:\n - " + fails.join("\n - "));
await done(fail ? 1 : 0);
