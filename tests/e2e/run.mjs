// Runs the Meet by Kayak end-to-end suites against a fresh local copy of the Meet worker.
//
//   npm run e2e                         every Meet suite
//   npm run e2e -- meet-qc-room         only the suites named
//   npm run e2e -- --list               the suites, and what each covers
//   npm run e2e -- --keep               leave the worker running afterwards (for looking around)
//   npm run e2e -- --shots <folder>     keep screenshots
//   npm run e2e -- meet-qc-room --pin   after a passing run, record the checks each suite made
//
// Every check a suite makes is pinned by name in tests/e2e/inventory/<suite>.txt. A run in which a pinned
// check did not happen fails, even if everything that did run passed: removing or renaming a check has to
// be re-pinned (--pin) in the same change, where the difference is there for a reviewer to read. New
// checks are reported and do not fail the run.
//
// Every run starts clean: a new local database (all migrations applied, then the two seeded meetings the
// suites use), empty local storage, and a signing key made up for this run. Nothing here reads a real
// key, talks to production or deploys anything. Kayak AI is a stand-in (lib/mock-ai.mjs): captions,
// translation and minutes are exercised, but not the real models. Email is a stand-in too
// (lib/mock-mail.mjs): Meet's own sending code runs, and hands each email to a local server.
//
// The worker's settings are taken from apps/meet/wrangler.jsonc itself (with the production route removed),
// so a binding added there is also there in the tests.
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import crypto from "node:crypto";
import { startMail } from "./lib/mock-mail.mjs";
import { namesIn, tally, compare, read as pinnedFor, pin } from "./lib/inventory.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const MEET = join(ROOT, "apps/meet");
const INVENTORY = join(ROOT, "tests/e2e/inventory");
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36";

// Suites in the order they run. Each prints PASS/FAIL lines and exits non-zero when anything failed.
const SUITES = [
  ["meet", "the core meeting: lobby, admit, video both ways, chat, mute, captions notice, phone layout"],
  ["meet-features", "breakout rooms, webinar Q&A, voice changer, Kayak Avatar, the Notes.AI record"],
  ["meet-screens", "several people sharing several screens"],
  ["meet-usage", "the monthly limits on town halls and the relay"],
  ["meet-workspace", "accounts, privacy walls, conversations, tasks, meetings"],
  ["meet-suite", "activity, Meet Calls, status, profiles, settings, shortcuts, Studio, Cast"],
  ["meet-kayakers", "the Kayakers hub, whiteboard and games between colleagues"],
  ["meet-games", "the table games against Kayak AI"],
  ["meet-qc-captions", "a piece of speech is written to the transcript once: retries, replays, restarts, order, the readers"],
  ["meet-qc-recording", "recordings are saved: long ones, on ending the meeting, when the host's tab goes"],
  ["meet-qc-recording-recovery", "recordings survive a killed browser, failed uploads and a full browser; played back; WebM and MP4"],
  ["meet-qc-room", "reconnecting, removal, Q&A privacy, captions and the transcript, floods, error screens, phones"],
  ["meet-qc-connections", "stuck media connections: restart, rebuild, relay, giving up, offline and online, sound only"],
  ["meet-qc-privacy", "what one client can see of another; downloading and erasing your own data"],
  ["meet-qc-signin", "wrong sign-in codes: growing waits, known browsers, the emailed link, no lock-out, no flooding"],
  ["meet-qc-workspace", "live updates, archived conversations, links, translation, changing a meeting, calls, sign-in"],
  ["meet-qc-access", "who may join each class of meeting, by account and by link; the waiting room; the staff portal"],
  ["meet-qc-tour", "every screen on a computer and a phone: fits, named controls, no missing files, honest claims"],
];

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
const has = (name) => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
if (has("--list")) { for (const [n, what] of SUITES) console.log(`${n.padEnd(20)} ${what}`); process.exit(0); }
const PORT = Number(flag("--port") || process.env.MEET_PORT || 8704);
const SHOTS = flag("--shots") || process.env.SHOTS || "";
const KEEP = has("--keep");
const PIN = has("--pin");
const wanted = args.filter((a) => !a.startsWith("-"));
const unknown = wanted.filter((w) => !SUITES.some(([n]) => n === w));
if (unknown.length) { console.error(`No such suite: ${unknown.join(", ")}. Try --list.`); process.exit(2); }
const suites = SUITES.filter(([n]) => !wanted.length || wanted.includes(n));

// ---------------------------------------------------------------- a clean place to run
const RUN = join(ROOT, "tests/e2e/out/run");
const STATE = join(RUN, "state");
rmSync(RUN, { recursive: true, force: true });
mkdirSync(STATE, { recursive: true });
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
if (!existsSync(join(MEET, "public/_shared")) || !existsSync(join(MEET, "public/vendor/qrcode.js"))) {
  console.log("Building the shared brand files and browser libraries (npm run build)…");
  execFileSync("node", [join(ROOT, "scripts/build-assets.mjs")], { cwd: ROOT, stdio: "inherit" });
}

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

const KEY = crypto.randomBytes(32).toString("base64url"); // for this run only
const AI_NAME = "kayaksa-meet-test-ai";
const cfg = jsonc(readFileSync(join(MEET, "wrangler.jsonc"), "utf8"));
delete cfg.routes; delete cfg.ai; delete cfg.$schema;
cfg.workers_dev = true;
cfg.main = join(MEET, cfg.main);
cfg.assets.directory = join(MEET, cfg.assets.directory);
for (const d of cfg.d1_databases || []) d.migrations_dir = join(MEET, d.migrations_dir);
cfg.services = [{ binding: "AI", service: AI_NAME }];
cfg.vars = {
  ...cfg.vars,
  MEET_SIGNING_KEY: KEY,
  // Any value switches town halls on locally; the meeting room never reaches Cloudflare Realtime in these suites.
  CF_REALTIME_APP_ID: "local-test-app", CF_REALTIME_APP_SECRET: "local-test-secret",
  // A recording whose host has gone is closed after 4 seconds instead of 150, so the suites don't wait minutes.
  REC_SALVAGE_MS: "4000",
  // Email goes to the local stand-in, not to the provider. The key is made up; the stand-in only checks one is sent.
  RESEND_API_KEY: "local-test-key", MAIL_API_URL: `http://127.0.0.1:${PORT + 1700}/emails`,
};
const CONFIG = join(RUN, "meet.wrangler.json"), AI_CONFIG = join(RUN, "ai.wrangler.json");
writeFileSync(CONFIG, JSON.stringify(cfg, null, 1));
writeFileSync(AI_CONFIG, JSON.stringify({ name: AI_NAME, main: join(ROOT, "tests/e2e/lib/mock-ai.mjs"), compatibility_date: cfg.compatibility_date }, null, 1));

const wrangler = join(ROOT, "node_modules/.bin/wrangler");
const d1 = (...more) => execFileSync(wrangler, ["d1", ...more, "--local", "-c", CONFIG, "--persist-to", STATE], { cwd: MEET, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1" } }).toString();
console.log("Preparing a fresh local database…");
const applied = d1("migrations", "apply", "kayaksa-meet");
const count = new Set(applied.match(/\b\d{4}_[\w-]+\.sql(?=\s*│\s*✅)/g) || []).size; // wrangler repeats the table as it goes
writeFileSync(join(RUN, "seed.sql"), `
INSERT INTO meetings (id, title, kind, host_email, host_name, starts_at, duration_min, lobby, invitees, status, created_by, created_at, access) VALUES
 ('abc-defg-hjk', 'Client review', 'client', 'anuj@kayaksa.com', 'Anuj Agarwal', NULL, 30, 1, '[]', 'scheduled', 'seed', '${new Date().toISOString()}', 'open'),
 ('tow-nhal-lxx', 'Town hall', 'townhall', 'anuj@kayaksa.com', 'Anuj Agarwal', NULL, 60, 1, '[]', 'scheduled', 'seed', '${new Date().toISOString()}', 'open');
`);
d1("execute", "kayaksa-meet", "--file", join(RUN, "seed.sql"));
console.log(`  ${count} migrations applied; 2 meetings seeded.`);

// ---------------------------------------------------------------- the worker
const MAIL = `http://127.0.0.1:${PORT + 1700}`;
await startMail(PORT + 1700); // closed until a suite opens it, so no email goes out in the other suites
const log = join(RUN, "worker.log");
const server = spawn(wrangler, ["dev", "-c", CONFIG, "-c", AI_CONFIG, "--port", String(PORT), "--inspector-port", String(PORT + 1600), "--persist-to", STATE, "--log-level", "info"],
  { cwd: MEET, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } });
let serverLog = "";
for (const s of [server.stdout, server.stderr]) s.on("data", (d) => { serverLog += d; });
const flush = () => writeFileSync(log, serverLog);
const stop = () => { flush(); try { process.kill(-server.pid, "SIGTERM"); } catch {} };
process.on("SIGINT", () => { stop(); process.exit(130); });
process.on("SIGTERM", () => { stop(); process.exit(143); });

const BASE = `http://localhost:${PORT}`;
const up = async () => { try { return (await fetch(`${BASE}/healthz`, { headers: { "User-Agent": UA } })).status === 200; } catch { return false; } };
let ready = false;
for (let i = 0; i < 90 && !ready; i++) { if (server.exitCode !== null) break; ready = await up(); if (!ready) await new Promise((r) => setTimeout(r, 1000)); }
if (!ready) { flush(); console.error(`The Meet worker did not start on ${BASE}. See ${log}\n${serverLog.slice(-1500)}`); stop(); process.exit(1); }
console.log(`Meet worker ready on ${BASE} (Kayak AI: simulated; email: simulated).\n`);

// ---------------------------------------------------------------- the suites
const env = { ...process.env, MEET_URL: BASE, MEET_KEY: KEY, MEET_CONFIG: CONFIG, MEET_STATE: STATE, MEET_MAIL: MAIL, SHOTS };
const results = [];
for (const [name] of suites) {
  const file = join(ROOT, "tests/e2e", `${name}.mjs`);
  console.log(`━━ ${name}`);
  const started = Date.now();
  const r = await new Promise((done) => {
    const p = spawn(process.execPath, [file, ...(SHOTS ? [SHOTS] : [])], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const timer = setTimeout(() => { out += "\nFAIL the suite did not finish in 15 minutes and was stopped\n"; p.kill("SIGKILL"); }, 15 * 60_000);
    for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { out += d; process.stdout.write(d); });
    p.on("close", (code) => { clearTimeout(timer); done({ code, out }); });
  });
  // The suites mark each check "PASS …" / "FAIL …" or "✓ …" / "✗ …".
  const pass = (r.out.match(/^\s*(?:PASS |✓ )/gm) || []).length, fail = (r.out.match(/^\s*(?:FAIL |✗ )/gm) || []).length;
  // Against the pinned list. Only a suite that ran to its end can be said to have dropped a check:
  // one that stopped early has failed already, and what it did not reach is not news.
  const seen = tally(namesIn(r.out)), pinned = pinnedFor(INVENTORY, name);
  const inv = pinned ? compare(pinned, seen) : { missing: [], added: [] };
  const missing = r.code === 0 && !PIN ? inv.missing : [];
  // A suite that stops early (a crash, a missing element) has failed, whatever it printed before that.
  const outcome = r.code === 0 && !fail && !missing.length ? "PASS" : "FAIL";
  const repinned = PIN && r.code === 0 && !fail;
  if (repinned) pin(INVENTORY, name, seen);
  results.push({ name, outcome, pass, fail, exit: r.code, seconds: Math.round((Date.now() - started) / 1000), failed: (r.out.match(/^\s*(?:FAIL |✗ ).*/gm) || []).map((l) => l.trim().replace(/^(?:FAIL|✗)\s+/, "").slice(0, 300)),
    pinned: pinned ? [...pinned.values()].reduce((a, n) => a + n, 0) : null, missing, unpinned: pinned ? inv.added : [] });
  writeFileSync(join(RUN, `${name}.log`), r.out);
  console.log(`   ${outcome}: ${pass} passed, ${fail} failed${r.code && !fail ? ` (stopped early, exit ${r.code})` : ""}, ${results.at(-1).seconds} s`);
  if (missing.length) console.log(`   MISSING: ${missing.length} pinned check${missing.length === 1 ? "" : "s"} did not run:\n${missing.map((m) => `     - ${m}`).join("\n")}\n   If that is intended, run this suite again with --pin and commit tests/e2e/inventory/${name}.txt.`);
  if (repinned) console.log(`   Pinned ${pass} check${pass === 1 ? "" : "s"} in tests/e2e/inventory/${name}.txt${pinned && (inv.missing.length || inv.added.length) ? ` (${inv.added.length} new, ${inv.missing.length} gone)` : ""}.`);
  else if (PIN) console.log("   Not pinned: the suite did not pass.");
  else if (!pinned) console.log("   No pinned list for this suite yet (--pin makes one).");
  else if (inv.added.length) console.log(`   ${inv.added.length} check${inv.added.length === 1 ? " is" : "s are"} not pinned yet. Pin with --pin once reviewed.`);
  console.log("");
}

const total = results.reduce((a, r) => ({ pass: a.pass + r.pass, fail: a.fail + r.fail }), { pass: 0, fail: 0 });
const bad = results.filter((r) => r.outcome !== "PASS");
writeFileSync(join(RUN, "results.json"), JSON.stringify({ at: new Date().toISOString(), ai: "simulated", migrations: count, suites: results, total }, null, 1));
console.log("Suite".padEnd(22) + "Outcome  Passed  Failed  Time");
for (const r of results) console.log(r.name.padEnd(22) + r.outcome.padEnd(9) + String(r.pass).padStart(6) + String(r.fail).padStart(8) + String(r.seconds).padStart(5) + " s");
console.log(`\n${total.pass} checks passed, ${total.fail} failed, in ${results.length} suite${results.length === 1 ? "" : "s"}. ${bad.length ? "FAILED: " + bad.map((r) => r.name).join(", ") : "All suites passed."}`);
const gone = results.reduce((a, r) => a + r.missing.length, 0), fresh = results.reduce((a, r) => a + r.unpinned.length, 0);
console.log(`Pinned checks that did not run: ${gone}. Checks not pinned yet: ${fresh}.`);
console.log(`Logs: ${RUN}`);
if (KEEP) {
  // Stay up until Ctrl+C, so the worker (and this run's database) can be looked at.
  console.log(`\nThe worker is still running on ${BASE} (--keep). Press Ctrl+C to stop it.\n  MEET_URL=${BASE} MEET_KEY=${KEY} MEET_CONFIG=${CONFIG} MEET_STATE=${STATE}`);
  writeFileSync(join(RUN, "env.json"), JSON.stringify({ MEET_URL: BASE, MEET_KEY: KEY, MEET_CONFIG: CONFIG, MEET_STATE: STATE }));
  setInterval(flush, 5000);
  await new Promise(() => {});
}
stop();
process.exit(bad.length ? 1 : 0);
