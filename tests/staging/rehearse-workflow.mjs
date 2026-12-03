// Rehearses the staging workflow's own steps on this machine, against stand-ins for wrangler and Cloudflare.
//
//   npm run rehearse:staging
//
// Nobody can run .github/workflows/deploy-staging.yml without Cloudflare access, and a mistake in it would
// only show on the day. So this takes the shell of each step out of the workflow file, as written, and
// runs the steps in order with two stand-ins on the PATH: a pretend `npx wrangler` and a pretend `curl`,
// which keep a pretend Cloudflare account in a file and write down every command they are given.
//
// It then checks what matters: every command names staging resources only; no key that was made or
// received appears in any log or summary; a metered service is on only when its switch is; a wrong
// confirmation or a production name stops the run before anything is touched.
//
// Every result is PASS – SIMULATED at best: the stand-ins are not wrangler and not Cloudflare. What they
// cannot show (real permissions, real output formats, timing) is listed in docs/staging.md.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, chmodSync, cpSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const OUT = join(tmpdir(), `staging-rehearsal-${process.pid}`);
rmSync(OUT, { recursive: true, force: true }); mkdirSync(join(OUT, "bin"), { recursive: true });
const SIM = "PASS – SIMULATED";
let pass = 0, fail = 0; const fails = [];
const ok = (c, m, d = "") => { if (c) pass++; else { fail++; fails.push(m); } console.log(`${c ? SIM : "FAIL"}  ${m}${d ? `  (${d})` : ""}`); return !!c; };

// ---------------------------------------------------------------- the steps, as written in the workflow
function stepsOf(file) {
  const lines = readFileSync(join(ROOT, ".github/workflows", file), "utf8").split("\n"), steps = [];
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^ {6}- /.test(l)) { cur = { name: (/name: "?(.*?)"?$/.exec(l) || [])[1] || l.trim(), cond: "", run: "" }; steps.push(cur); }
    if (!cur) continue;
    const nm = /^ {8}name: "?(.*?)"?$/.exec(l); if (nm) cur.name = nm[1];
    const cd = /^ {8}if: (.*)$/.exec(l); if (cd) cur.cond = cd[1];
    if (/^ {8}run: \|$/.test(l)) { const body = []; while (i + 1 < lines.length && (/^ {10}/.test(lines[i + 1]) || lines[i + 1].trim() === "")) body.push(lines[++i].slice(10)); cur.run = body.join("\n"); }
    else { const one = /^ {8}run: (.+)$/.exec(l); if (one) cur.run = one[1]; }
  }
  return steps.filter((s) => s.run);
}

// ---------------------------------------------------------------- the stand-ins
const ACCOUNT = join(OUT, "account.json"), CALLS = join(OUT, "calls.log");
writeFileSync(join(OUT, "fake-wrangler.mjs"), `
import { readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import crypto from "node:crypto";
const A = ${JSON.stringify(ACCOUNT)}, a = JSON.parse(readFileSync(A, "utf8")), v = process.argv.slice(2);
appendFileSync(${JSON.stringify(CALLS)}, "wrangler " + v.slice(1).join(" ") + "\\n");
const save = () => writeFileSync(A, JSON.stringify(a, null, 1));
const opt = (n) => { const i = v.indexOf(n); return i < 0 ? undefined : v[i + 1]; };
const die = (m) => { console.error(m); process.exit(1); };
if (v[0] !== "wrangler") die("only wrangler is pretended here");
const [, x, y, z] = v;
if (x === "d1" && y === "list") console.log(JSON.stringify(a.d1));
else if (x === "d1" && y === "create") { a.d1.push({ uuid: crypto.randomUUID(), name: z }); save(); console.log("created " + z); }
else if (x === "d1" && y === "migrations") { a.migrated.push(v[4]); save(); console.log("migrations applied to " + v[4]); }
else if (x === "d1" && y === "execute") {
  if (opt("--file")) { a.seeded = readFileSync(opt("--file"), "utf8").length; save(); }
  else if (/syn-/.test(opt("--command") || "")) console.log(JSON.stringify([{ results: [{ n: a.seeded ? 12 : 0 }] }]));
  else if (/sqlite_master/.test(opt("--command"))) console.log(JSON.stringify([{ results: [{ name: "members" }, { name: "messages" }] }]));
  else console.log(JSON.stringify([{ results: [{ t: "members", n: 12 }, { t: "messages", n: 300 }] }]));
}
else if (x === "d1" && y === "time-travel" && z === "info") console.log(JSON.stringify({ bookmark: "00000085-0000024c-00004c6d-8e61117bf38d7adb71b934ebbf891683" }));
else if (x === "d1" && y === "time-travel" && z === "restore") { a.restored.push(v.find((s) => s.startsWith("--timestamp=") || s.startsWith("--bookmark="))); save(); console.log(JSON.stringify({ bookmark: "00000080-ffffffff-00004c60-390376cb1c4dd679b74a19d19f5ca5be", previous_bookmark: "x", message: "restored" })); }
else if (x === "r2" && y === "bucket" && z === "list") console.log(a.buckets.map((b) => "name:           " + b + "\\ncreation_date:  2026-12-03").join("\\n\\n"));
else if (x === "r2" && y === "bucket" && z === "create") { a.buckets.push(v[4]); save(); }
else if (x === "r2" && y === "bucket" && z === "lifecycle" && v[4] === "list") console.log((a.lifecycle[v[5]] || []).map((n) => "name: " + n).join("\\n"));
else if (x === "r2" && y === "bucket" && z === "lifecycle" && v[4] === "add") { (a.lifecycle[v[5]] ||= []).push(v[6]); save(); }
else if (x === "deploy") { const c = JSON.parse(readFileSync(opt("-c"), "utf8")); (a.workers[c.name] ||= { secrets: {} }).config = c; save(); console.log("Deployed " + c.name + " https://" + c.name + "." + a.subdomain + ".workers.dev"); }
else if (x === "secret" && y === "list") { const w = a.workers[opt("--name")]; if (!w) die("worker not found"); console.log(JSON.stringify(Object.keys(w.secrets).map((name) => ({ name, type: "secret_text" })))); }
else if (x === "secret" && y === "bulk") { const w = a.workers[opt("--name")]; if (!w) die("worker not found"); Object.assign(w.secrets, JSON.parse(readFileSync(z, "utf8"))); save(); console.log("Finished processing secrets file"); }
else if (x === "secret" && y === "delete") { const w = a.workers[opt("--name")]; if (!w) die("worker not found"); delete w.secrets[z]; save(); }
else die("the pretend wrangler does not know: " + v.join(" "));
`);
writeFileSync(join(OUT, "fake-curl.mjs"), `
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
const a = JSON.parse(readFileSync(${JSON.stringify(ACCOUNT)}, "utf8")), v = process.argv.slice(2);
const url = v.findLast((s) => /^https:/.test(s)), opt = (n) => { const i = v.indexOf(n); return i < 0 ? undefined : v[i + 1]; };
appendFileSync(${JSON.stringify(CALLS)}, "curl " + (opt("-X") || "GET") + " " + url.replace(a.accountId, "ACCOUNT") + (opt("-d") ? " " + opt("-d") : "") + "\\n");
let body = "", headers = "HTTP/2 200\\ncontent-type: text/html\\n";
const site = (w) => "https://" + w + "." + a.subdomain + ".workers.dev";
const M = site("kayaksa-meet-staging"), P = site("kayaksa-internal-staging");
if (url.includes("api.cloudflare.com")) {
  if (/tokens\\/verify/.test(url)) body = JSON.stringify({ result: { status: "active" } });
  else if (/workers\\/subdomain/.test(url)) body = JSON.stringify({ result: { subdomain: a.subdomain } });
  else if (/calls\\/turn_keys/.test(url)) { body = JSON.stringify({ success: true, result: { uid: "turn-id-1", key: a.gives.turn } }); a.made.push(JSON.parse(opt("-d")).name); }
  else if (/calls\\/apps/.test(url)) { body = JSON.stringify({ success: true, result: { uid: "app-id-1", secret: a.gives.app } }); a.made.push(JSON.parse(opt("-d")).name); }
  else body = JSON.stringify({ success: false, errors: [{ message: "unknown" }] });
  writeFileSync(${JSON.stringify(ACCOUNT)}, JSON.stringify(a, null, 1));
} else if (url === M + "/healthz" || url === P + "/healthz") body = '{"ok":true}';
else if (url === M + "/login" || url === P + "/login") { body = '<body><div id="staging-ribbon" role="note">Staging: test data only</div></body>'; headers += "x-robots-tag: noindex, nofollow\\n"; }
else if (url === M + "/robots.txt") body = "User-agent: *\\nDisallow: /\\n";
else if (url === M + "/auth/sso/start") body = "";
else if (url === P + "/api/auth/state") body = JSON.stringify({ mode: "none", setup: !!a.workers["kayaksa-internal-staging"]?.secrets.BOOTSTRAP_TOKEN });
else { console.error("curl: (22) the pretend site has no " + url); process.exit(22); }
if (opt("-D")) writeFileSync(opt("-D"), headers);
if (opt("-w")) body = url === M + "/auth/sso/start" ? P + "/sso/meet" : "";
if (opt("-o") && opt("-o") !== "/dev/null") writeFileSync(opt("-o"), body); else if (opt("-o") !== "/dev/null" || opt("-w")) process.stdout.write(body);
`);
for (const [name, script] of [["npx", "fake-wrangler.mjs"], ["curl", "fake-curl.mjs"]]) { writeFileSync(join(OUT, "bin", name), `#!/usr/bin/env bash\nexec node "${join(OUT, script)}" "$@"\n`); chmodSync(join(OUT, "bin", name), 0o755); }
writeFileSync(join(OUT, "bin", "sleep"), "#!/usr/bin/env bash\nexit 0\n"); chmodSync(join(OUT, "bin", "sleep"), 0o755);

// ---------------------------------------------------------------- one run of a workflow
const TOKEN = "cf-token-MUST-NOT-APPEAR-0001", ACCOUNT_ID = "acct0000000000000000000000000001";
const GIVES = { turn: "turn-key-MUST-NOT-APPEAR-0002", app: "app-secret-MUST-NOT-APPEAR-0003" };
const newAccount = (extra = {}) => writeFileSync(ACCOUNT, JSON.stringify({ accountId: ACCOUNT_ID, subdomain: "pretend-acct", d1: [{ uuid: "99999999-1111-4222-8333-444455556666", name: "kayaksa-meet" }, { uuid: "88888888-1111-4222-8333-444455556666", name: "kayaksa-internal" }], buckets: ["kayaksa-meet", "kayaksa-brand"], lifecycle: {}, workers: { "kayaksa-meet": { secrets: { MEET_SIGNING_KEY: "production-key" } }, "kayaksa-internal": { secrets: {} } }, migrated: [], restored: [], made: [], seeded: 0, gives: GIVES, ...extra }));
const account = () => JSON.parse(readFileSync(ACCOUNT, "utf8"));
const SKIP = /^(Install dependencies|Build the shared files|Add the background and face-tracking models)/; // npm and the network: not rehearsed here
function run(file, inputs, envOver = {}, tamper = null) {
  const work = join(OUT, "work"); rmSync(work, { recursive: true, force: true }); mkdirSync(join(work, "tmp"), { recursive: true });
  // The steps run in a copy of the files they read, so a rehearsal never writes into the working copy.
  for (const p of ["scripts", "apps/meet/wrangler.staging.jsonc", "apps/internal/wrangler.staging.jsonc", ".github/workflows"]) cpSync(join(ROOT, p), join(work, p), { recursive: true });
  if (tamper) tamper(work);
  writeFileSync(CALLS, "");
  const ghEnv = join(work, "github-env"), summary = join(work, "summary.md");
  writeFileSync(ghEnv, ""); writeFileSync(summary, "");
  const wf = readFileSync(join(ROOT, ".github/workflows", file), "utf8");
  const top = Object.fromEntries([...(/^env:\n((?: {2}.*\n)+)/m.exec(wf)?.[1] || "").matchAll(/^ {2}([A-Z_]+): (.*)$/gm)].map((m) => [m[1], m[2]]));
  const env = { PATH: `${join(OUT, "bin")}:${process.env.PATH}`, HOME: process.env.HOME, GITHUB_ENV: ghEnv, GITHUB_STEP_SUMMARY: summary, RUNNER_TEMP: join(work, "tmp"), GITHUB_WORKSPACE: work, EVENT: "workflow_dispatch", ACTOR: "rehearsal", SHA: "0123456789abcdef", REF: "main" };
  for (const [k, raw] of Object.entries(top)) {
    const expr = /^\$\{\{\s*(.*?)\s*\}\}$/.exec(raw);
    if (!expr) env[k] = raw.replace(/^"|"$/g, "");
    else if (expr[1] === "secrets.CLOUDFLARE_STAGING_API_TOKEN") env[k] = TOKEN;
    else if (expr[1] === "secrets.CLOUDFLARE_STAGING_ACCOUNT_ID") env[k] = ACCOUNT_ID;
    else if (expr[1].startsWith("inputs.")) env[k] = String(inputs[expr[1].slice(7)] ?? "");
    else throw new Error(`The rehearsal does not know how to fill in ${raw}`);
  }
  Object.assign(env, envOver);
  let log = "", stopped = null;
  for (const s of stepsOf(file)) {
    if (SKIP.test(s.name)) continue;
    if (s.cond) { // the two conditions the workflow uses
      const c1 = /contains\(inputs\.apps, '(\w+)'\)/.exec(s.cond), c2 = /inputs\.seed != 'none'/.test(s.cond);
      if ((c1 && !String(inputs.apps).includes(c1[1])) || (c2 && inputs.seed === "none")) continue;
    }
    for (const l of readFileSync(ghEnv, "utf8").split("\n")) { const i = l.indexOf("="); if (i > 0) env[l.slice(0, i)] = l.slice(i + 1); }
    const r = spawnSync("bash", ["-c", s.run], { cwd: work, env, encoding: "utf8" });
    log += `\n### ${s.name}\n${r.stdout}${r.stderr}`;
    if (r.status !== 0) { stopped = s.name; break; }
  }
  return { log, stopped, summary: readFileSync(summary, "utf8"), calls: readFileSync(CALLS, "utf8").split("\n").filter(Boolean), acct: account(), cfg: (app) => { const f = join(work, `apps/${app}/wrangler.staging.resolved.json`); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null; } };
}
/** Every key the pretend account holds or handed out, plus the token. None may be in a log or a summary. */
const secretsIn = (acct) => [TOKEN, GIVES.turn, GIVES.app, ...Object.entries(acct.workers).filter(([w]) => w.endsWith("-staging")).flatMap(([, w]) => Object.values(w.secrets))].filter((v) => typeof v === "string" && v.length >= 12);
const leaks = (r) => secretsIn(r.acct).filter((v) => r.log.includes(v) || r.summary.includes(v) || r.calls.join("\n").includes(v));
/** The resource names a list of commands touched (workers, databases, buckets). */
const touched = (calls) => calls.flatMap((c) => [...c.matchAll(/(?:--name |d1 (?:create|execute|migrations apply|time-travel \w+) |r2 bucket (?:create|lifecycle \w+) )([^\s]+)/g)].map((m) => m[1]));
const OFF = { confirm: "staging", apps: "meet+internal", seed: "none", kayak_ai: false, townhall_media: false, turn_relay: false, real_email: false };

// ---------------------------------------------------------------- 1. the first run, everything off
console.log("\n━━ first run: both apps, synthetic data, every switch off");
newAccount();
let r = run("deploy-staging.yml", { ...OFF, seed: "small" });
ok(!r.stopped, "every step finishes", r.stopped ? `stopped at: ${r.stopped}\n${r.log.slice(-1500)}` : `${r.calls.length} commands`);
const names = touched(r.calls);
ok(names.length > 10 && names.every((n) => n.endsWith("-staging")), "every worker, database and bucket named in a command ends in -staging", `${names.length} uses of ${[...new Set(names)].join(", ")}`);
ok(JSON.stringify(r.acct.workers["kayaksa-meet"]) === JSON.stringify({ secrets: { MEET_SIGNING_KEY: "production-key" } }) && r.acct.d1.filter((d) => !d.name.endsWith("-staging")).length === 2 && !r.acct.migrated.some((n) => !n.endsWith("-staging")), "production's workers, databases and keys in the same account are exactly as they were");
ok(["kayaksa-meet-staging", "kayaksa-internal-staging"].every((n) => r.acct.d1.some((d) => d.name === n) && r.acct.migrated.includes(n)), "the two staging databases are created and migrated");
ok(r.acct.buckets.includes("kayaksa-meet-staging") && r.acct.buckets.includes("kayaksa-brand-staging") && (r.acct.lifecycle["kayaksa-meet-staging"] || []).includes("staging-expiry"), "the two staging buckets are created, with the 14-day expiry rule on the Meet bucket");
const sm = r.acct.workers["kayaksa-meet-staging"]?.secrets || {}, si = r.acct.workers["kayaksa-internal-staging"]?.secrets || {};
ok(sm.MEET_SIGNING_KEY && sm.MEET_SIGNING_KEY === si.MEET_SIGNING_KEY && sm.MEET_SIGNING_KEY.length >= 40 && sm.MEET_SIGNING_KEY !== "production-key", "one new signing key is shared by the two staging workers, and it is not production's");
ok(si.AUTH_ENCRYPTION_KEY && si.PII_ENCRYPTION_KEY && si.AUTH_ENCRYPTION_KEY !== si.PII_ENCRYPTION_KEY, "the staff portal gets its own two encryption keys");
ok(!("BOOTSTRAP_TOKEN" in si), "no first-run set-up token is placed: set-up stays closed");
ok(JSON.stringify(Object.keys(sm)) === JSON.stringify(["MEET_SIGNING_KEY"]), "staging Meet holds no relay, town-hall or email key", Object.keys(sm).join(", "));
ok(!r.cfg("meet").ai && !r.cfg("internal").ai && !r.acct.made.length, "Kayak AI is not bound, and no Realtime resource is created");
ok(r.acct.seeded > 1000 && /Synthetic data loaded/.test(r.summary), "the synthetic data is loaded");
ok(leaks(r).length === 0, "no token or key appears in any log, summary or command line", `${secretsIn(r.acct).length} values searched for`);
ok(/::add-mask::pretend-acct/.test(r.log) && r.log.indexOf("::add-mask::pretend-acct") === r.log.indexOf("pretend-acct") - "::add-mask::".length, "GitHub is asked to hide the account's workers.dev name before it is used anywhere", "the hiding itself is GitHub's and is not rehearsed here");
ok(/First-run set-up is closed/.test(r.summary) && /shows the ribbon/.test(r.summary), "the closing check reports the ribbon and closed set-up");
const firstKey = sm.MEET_SIGNING_KEY;

// ---------------------------------------------------------------- 2. again, with every switch on
console.log("\n━━ second run: every metered switch on");
r = run("deploy-staging.yml", { ...OFF, kayak_ai: true, townhall_media: true, turn_relay: true, real_email: true });
ok(!r.stopped, "every step finishes", r.stopped ? `stopped at: ${r.stopped}\n${r.log.slice(-1500)}` : "");
const m2 = r.acct.workers["kayaksa-meet-staging"].secrets;
ok(m2.TURN_KEY_API_TOKEN === GIVES.turn && m2.CF_REALTIME_APP_SECRET === GIVES.app && m2.TURN_KEY_ID && m2.CF_REALTIME_APP_ID, "the relay key and the town-hall app are created and stored on staging Meet");
ok(r.acct.made.length === 2 && r.acct.made.every((n) => n.endsWith("-staging")), "both Realtime resources carry staging names", r.acct.made.join(", "));
ok(r.cfg("meet").ai?.binding === "AI" && r.cfg("internal").ai?.binding === "AI", "Kayak AI is bound on both workers");
ok(m2.MEET_SIGNING_KEY === firstKey, "the signing key is kept, not replaced");
ok(/Email stays off/.test(r.log) && !("RESEND_API_KEY" in m2), "email stays off: the owner has not placed a key and an approved list");
ok(/already in staging Meet/.test(run("deploy-staging.yml", { ...OFF, seed: "small" }).summary), "synthetic data is not loaded twice");
ok(leaks(r).length === 0, "no token or key appears in any log, summary or command line", `${secretsIn(r.acct).length} values searched for`);

// ---------------------------------------------------------------- 3. switches off again; the owner had placed email keys
console.log("\n━━ third run: switches off again, after the owner placed an email key by hand");
{ const a = account(); Object.assign(a.workers["kayaksa-meet-staging"].secrets, { TURN_KEY_ID: "turn-id-1", TURN_KEY_API_TOKEN: GIVES.turn, CF_REALTIME_APP_ID: "app-id-1", CF_REALTIME_APP_SECRET: GIVES.app, RESEND_API_KEY: "email-key-MUST-NOT-APPEAR-0004", MAIL_ONLY_TO: "tester@example.com" }); a.workers["kayaksa-internal-staging"].secrets.RESEND_API_KEY = "email-key-MUST-NOT-APPEAR-0004"; writeFileSync(ACCOUNT, JSON.stringify(a)); }
r = run("deploy-staging.yml", { ...OFF, real_email: true });
ok(!r.stopped && /Email from kayaksa-meet-staging: ON/.test(r.summary) && /Email stays off on kayaksa-internal-staging/.test(r.log), "with the email switch on, email is on only where both the key and the approved list are in place");
ok(!("TURN_KEY_ID" in r.acct.workers["kayaksa-meet-staging"].secrets) && !("CF_REALTIME_APP_SECRET" in r.acct.workers["kayaksa-meet-staging"].secrets), "the relay and town-hall keys are removed when their switches are off");
r = run("deploy-staging.yml", OFF);
const m3 = r.acct.workers["kayaksa-meet-staging"].secrets, i3 = r.acct.workers["kayaksa-internal-staging"].secrets;
ok(!r.stopped && !("RESEND_API_KEY" in m3) && !("MAIL_ONLY_TO" in m3) && !("RESEND_API_KEY" in i3), "with the email switch off, the email key and list are removed from both workers");
ok(!r.cfg("meet").ai && JSON.stringify(Object.keys(m3)) === JSON.stringify(["MEET_SIGNING_KEY"]), "everything metered is off again", Object.keys(m3).join(", "));
ok(leaks(r).length === 0 && !r.log.includes("email-key-MUST-NOT-APPEAR"), "no token or key appears in any log, summary or command line");

// ---------------------------------------------------------------- 4. the ways it must refuse
console.log("\n━━ refusals");
newAccount();
r = run("deploy-staging.yml", { ...OFF, confirm: "yes" });
ok(r.stopped && r.calls.length === 0, "a wrong confirmation word stops the run before any command", r.stopped || "DID NOT STOP");
r = run("deploy-staging.yml", { ...OFF, apps: "all" });
ok(r.stopped && r.calls.length === 0, "an app choice that is not on the list stops the run before any command");
r = run("deploy-staging.yml", OFF, { EVENT: "push" });
ok(r.stopped && r.calls.length === 0, "anything but a start by hand stops the run before any command");
r = run("deploy-staging.yml", OFF, { CLOUDFLARE_API_TOKEN: "" });
ok(r.stopped && r.calls.length === 0, "missing staging secrets stop the run before any command");
for (const [k, v] of [["MEET_WORKER", "kayaksa-meet"], ["MEET_DB", "kayaksa-meet"], ["INTERNAL_DB", "kayaksa-internal"], ["MEET_BUCKET", "kayaksa-meet"], ["REALTIME_APP_NAME", "kayak-meet-townhall"]]) {
  r = run("deploy-staging.yml", OFF, { [k]: v });
  ok(r.stopped && /Guard 1/.test(r.stopped) && r.calls.length === 0 && /REFUSED/.test(r.log), `a production name in ${k} is refused by the guard before any command`, r.stopped || "DID NOT STOP");
}
// Someone has written production's database id, or a production address, into the staging settings.
const edit = (app, from, to) => (work) => { const f = join(work, `apps/${app}/wrangler.staging.jsonc`); writeFileSync(f, readFileSync(f, "utf8").replaceAll(from, to)); };
for (const [what, tamper, said] of [
  ["production's database id in the staging settings", edit("meet", "STAGING-MEET-DATABASE-ID", "99999999-1111-4222-8333-444455556666"), /belongs to the database "kayaksa-meet"/],
  ["a production address in the staging settings", edit("meet", "https://kayaksa-internal-staging.STAGING-WORKERS-SUBDOMAIN.workers.dev", "https://internal.kayaksa.com"), /production address internal\.kayaksa\.com/],
  ["a kayaksa.com route in the staging settings", edit("internal", '"workers_dev": true,', '"workers_dev": true, "routes": [{ "pattern": "internal.kayaksa.com", "custom_domain": true }],'), /not one the staging guard knows/],
  ["a scheduled job in the staging settings", edit("internal", '"crons": []', '"crons": ["*/15 * * * *"]'), /must not run scheduled jobs/],
]) {
  newAccount();
  r = run("deploy-staging.yml", OFF, {}, tamper);
  ok(r.stopped && /Guard 2/.test(r.stopped) && said.test(r.log) && !r.calls.some((c) => /deploy|migrations|secret|bucket|execute/.test(c)), `${what} is refused before anything is published, migrated or keyed`, r.stopped || "DID NOT STOP");
}
newAccount({ subdomain: "" });
r = run("deploy-staging.yml", OFF);
ok(r.stopped && /Cloudflare access/.test(r.stopped) && !r.calls.some((c) => c.startsWith("wrangler")), "an account with no workers.dev name stops the run with instructions");
// Only one app on a first run: no signing key is made for one worker alone.
newAccount();
r = run("deploy-staging.yml", { ...OFF, apps: "meet" });
ok(!r.stopped && /Only one staging worker exists/.test(r.log) && !r.acct.workers["kayaksa-meet-staging"].secrets.MEET_SIGNING_KEY && !r.acct.workers["kayaksa-internal-staging"], "publishing one app first makes no signing key and says what to do");

// ---------------------------------------------------------------- 5. the restore rehearsal workflow
console.log("\n━━ restore rehearsal workflow");
newAccount({ d1: [{ uuid: "99999999-1111-4222-8333-444455556666", name: "kayaksa-meet" }, { uuid: "77777777-1111-4222-8333-444455556666", name: "kayaksa-meet-staging" }] });
const R = { confirm: "restore staging", database: "kayaksa-meet-staging", moment: "2026-12-05T09:30:00Z" };
r = run("staging-restore.yml", R);
ok(!r.stopped && r.acct.restored.join() === "--timestamp=2026-12-05T09:30:00Z" && /Time the restore took/.test(r.summary) && /Rows before: `\{"members":12,"messages":300\}`/.test(r.summary), "a staging database is restored to the chosen moment, and the time and row counts are reported", r.stopped ? r.log.slice(-800) : "");
ok(touched(r.calls).every((n) => n === "kayaksa-meet-staging") && leaks(r).length === 0, "only the chosen staging database is named, and no token appears");
r = run("staging-restore.yml", { ...R, moment: "00000085-0000024c-00004c6d-8e61117bf38d7adb71b934ebbf891683" });
ok(!r.stopped && r.acct.restored.at(-1).startsWith("--bookmark="), "a restore point from an earlier run is accepted, to undo that run");
for (const [what, inputs] of [["a wrong confirmation", { ...R, confirm: "staging" }], ["a production database name", { ...R, database: "kayaksa-meet" }], ["a moment that is not a time or a restore point", { ...R, moment: "yesterday; rm -rf /" }]]) {
  r = run("staging-restore.yml", inputs);
  ok(r.stopped && r.calls.length === 0, `${what} stops the restore before any command`, r.stopped || "DID NOT STOP");
}

console.log(`\n${pass} checks ${SIM}, ${fail} FAIL. Stand-ins for wrangler and Cloudflare: this shows the workflow's own logic, not Cloudflare's behaviour.`);
if (fails.length) console.log("FAILED:\n - " + fails.join("\n - "));
rmSync(OUT, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
