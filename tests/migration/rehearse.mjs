// Rehearses the Meet database migrations on throwaway local databases, the way tests/e2e/run.mjs builds one.
//
//   npm run rehearse:migrations                     every scenario (the large one takes several minutes)
//   npm run rehearse:migrations -- --quick          without the large data set
//   npm run rehearse:migrations -- --only large     one scenario: empty, representative, interrupted, large
//   npm run rehearse:migrations -- --out <folder>   where the working files and the report go
//
// What it does:
//   empty           every migration, in one go, on a new database.
//   representative  migrations 0001 to 0011, then synthetic data in every state migration 0012 has to deal
//                   with (scripts/seed-synthetic.mjs), then 0012 and every later migration in the folder.
//                   Checks: row counts and the columns that must not change are identical; every backfill
//                   is right, row by row; the new indexes exist and are used; the database is sound; and the
//                   Meet worker starts on the migrated database and answers read requests.
//   interrupted     a copy of 0012 that fails half-way: what state is the database left in, and does the
//                   real migration then apply? And a 0012 that really was left half-done (some statements
//                   run by hand): what happens, and the forward repair that finishes it.
//   large           the same checks on the large data set, and how long 0012 takes.
//
// Every result here is PASS – SIMULATED at best: this is local SQLite driven through wrangler, with made-up
// data. It is not Cloudflare's D1 and it is not production's data. See docs/meet/migrations.md.
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, copyFileSync, cpSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import crypto from "node:crypto";
import { generate } from "../../scripts/seed-synthetic.mjs";
import { jsonc } from "../../scripts/staging-guard.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const MEET = join(ROOT, "apps/meet");
const MIGRATIONS = join(MEET, "migrations");
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36";
const wrangler = join(ROOT, "node_modules/.bin/wrangler");

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
const has = (name) => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const OUT = flag("--out") || join(ROOT, "tests/migration/out");
const ONLY = flag("--only");
const QUICK = has("--quick");
const PORT = Number(flag("--port") || 8774);
const SCENARIOS = ["empty", "representative", "interrupted", "large"].filter((s) => (ONLY ? s === ONLY : !(QUICK && s === "large")));
if (!SCENARIOS.length) { console.error("No such scenario. Use empty, representative, interrupted or large."); process.exit(2); }

const files = readdirSync(MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
const upTo = (n) => files.filter((f) => Number(f.slice(0, 4)) <= n);
const LATER = files.filter((f) => Number(f.slice(0, 4)) > 12);
const TARGET = "0012_qc_fixes.sql";
if (!files.includes(TARGET)) { console.error(`${TARGET} is not in ${MIGRATIONS}.`); process.exit(2); }

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------- results
const results = [];
let scenario = "";
const SIM = "PASS – SIMULATED";
const ok = (cond, what, detail = "") => { results.push({ scenario, label: cond ? SIM : "FAIL", what, detail }); console.log(`${cond ? SIM : "FAIL"}  ${what}${detail ? `  (${detail})` : ""}`); return !!cond; };
const finding = (what) => { results.push({ scenario, label: "FINDING", what, detail: "" }); console.log(`FINDING  ${what}`); };
const say = (m) => console.log(m);

// ---------------------------------------------------------------- a throwaway database
/** A folder holding the given migration files (copies), so a database can be stopped at any point. */
function folder(name, list, replace = {}) {
  const dir = join(OUT, name);
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  for (const f of list) (replace[f] ? writeFileSync(join(dir, f), replace[f]) : copyFileSync(join(MIGRATIONS, f), join(dir, f)));
  return dir;
}
/** One local database: its own state folder, and the Meet worker's settings pointed at a migrations folder. */
function database(name) {
  const state = join(OUT, name, "state");
  mkdirSync(state, { recursive: true });
  const db = { name, state, config: join(OUT, name, "wrangler.json"), key: crypto.randomBytes(32).toString("base64url") };
  db.use = (migrationsDir) => {
    const cfg = jsonc(readFileSync(join(MEET, "wrangler.jsonc"), "utf8"));
    delete cfg.routes; delete cfg.ai; delete cfg.$schema;
    cfg.workers_dev = true;
    cfg.main = join(MEET, cfg.main);
    cfg.assets.directory = join(MEET, cfg.assets.directory);
    for (const d of cfg.d1_databases || []) d.migrations_dir = migrationsDir;
    cfg.vars = { ...cfg.vars, MEET_SIGNING_KEY: db.key }; // made up for this run
    writeFileSync(db.config, JSON.stringify(cfg, null, 1));
    return db;
  };
  const run = (more, opts = {}) => execFileSync(wrangler, ["d1", ...more, "--local", "-c", db.config, "--persist-to", db.state], { cwd: MEET, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 30, env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" }, ...opts }).toString();
  /** Applies whatever is not yet applied. Returns { ok, ms, said, applied }. Never throws. */
  db.migrate = () => {
    const t = Date.now();
    try { const said = run(["migrations", "apply", "kayaksa-meet"]); return { ok: true, ms: Date.now() - t, said, applied: [...new Set(said.match(/\b\d{4}_[\w-]+\.sql(?=\s*│\s*✅)/g) || [])] }; }
    catch (e) { return { ok: false, ms: Date.now() - t, said: `${e.stdout || ""}${e.stderr || ""}`, applied: [] }; }
  };
  /** Runs SQL (several statements allowed) and gives back the rows of each statement. */
  db.sql = (q) => { const out = run(["execute", "kayaksa-meet", "--json", "--command", q]); return JSON.parse(out.slice(out.indexOf("["))).map((r) => r.results || []); };
  db.one = (q) => db.sql(q).at(-1);
  db.file = (path) => run(["execute", "kayaksa-meet", "--file", path]);
  /** A copy of this database as it is now, under another name. */
  db.copy = (to) => { const d = database(to); rmSync(d.state, { recursive: true, force: true }); cpSync(db.state, d.state, { recursive: true }); d.key = db.key; return d; };
  return db;
}
/** Loads synthetic data in files of a few megabytes each. Returns the row counts written per table. */
function seed(db, size) {
  const g = generate(size);
  let n = 0, part = [], bytes = 0;
  const flush = () => { if (!part.length) return; const f = join(OUT, db.name, `seed-${String(++n).padStart(3, "0")}.sql`); writeFileSync(f, part.join("\n") + "\n"); db.file(f); rmSync(f); part = []; bytes = 0; };
  for (const s of g.statements) { part.push(s); bytes += s.length; if (bytes > 4_000_000) flush(); }
  flush();
  return g;
}

// ---------------------------------------------------------------- reading a database
const q = (s) => `"${s}"`;
const tablesOf = (db) => db.one("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations' ORDER BY name").map((r) => r.name);
const columnsOf = (db, tables) => { const r = db.sql(tables.map((t) => `PRAGMA table_info(${q(t)})`).join("; ")); return Object.fromEntries(tables.map((t, i) => [t, r[i].map((c) => c.name)])); };
const countsOf = (db, tables) => { const r = db.sql(tables.map((t) => `SELECT COUNT(*) n FROM ${q(t)}`).join("; ")); return Object.fromEntries(tables.map((t, i) => [t, r[i][0].n])); };
const PAGE = 20_000;
/** Every row of a table, the named columns only, in rowid order, a page at a time. */
function* rowsOf(db, table, cols, total) {
  const sel = (after) => `SELECT rowid AS __r, ${cols.map(q).join(", ")} FROM ${q(table)} WHERE rowid > ${after} ORDER BY rowid LIMIT ${PAGE}`;
  for (let after = 0, got = 0; got < total || total === undefined;) {
    const page = db.one(sel(after));
    yield* page;
    got += page.length;
    if (page.length < PAGE) break;
    after = page.at(-1).__r;
  }
}
// What migration 0012 is meant to change. Every other column of every table must come out identical.
const CHANGES = { messages: ["edited_at", "touched_at"], meetings: ["kind", "status", "ended_at"], members: ["lang"] };
/** Row counts, and a SHA-256 per table over the columns that must not change. */
function snapshot(db) {
  const tables = tablesOf(db), cols = columnsOf(db, tables), counts = countsOf(db, tables), sums = {};
  for (const t of tables) {
    const keep = cols[t].filter((c) => !(CHANGES[t] || []).includes(c));
    const h = crypto.createHash("sha256");
    for (const r of rowsOf(db, t, keep, counts[t])) h.update(JSON.stringify(keep.map((c) => r[c])) + "\n");
    sums[t] = h.digest("hex");
  }
  return { tables, cols, counts, sums };
}
/** The values 0012 works on, read before it runs. */
function before0012(db, counts) {
  const messages = new Map();
  for (const r of rowsOf(db, "messages", ["id", "edited_at", "touched_at", "reactions", "deleted"], counts.messages)) messages.set(r.id, r);
  const meetings = new Map();
  for (const r of rowsOf(db, "meetings", ["id", "kind", "status", "ended_at", "created_at"], counts.meetings)) meetings.set(r.id, r);
  const calls = new Map();
  for (const r of rowsOf(db, "calls", ["room", "state"], counts.calls)) calls.set(r.room, [...(calls.get(r.room) || []), r.state]);
  const members = new Map();
  for (const r of rowsOf(db, "members", ["id", "lang"], counts.members)) members.set(r.id, r.lang);
  return { messages, meetings, calls, members };
}
const ORPHANS = `SELECT
  (SELECT COUNT(*) FROM channel_members x WHERE NOT EXISTS (SELECT 1 FROM channels c WHERE c.id = x.channel_id)) + (SELECT COUNT(*) FROM channel_members x WHERE NOT EXISTS (SELECT 1 FROM members m WHERE m.id = x.member_id)) AS channel_members,
  (SELECT COUNT(*) FROM messages x WHERE NOT EXISTS (SELECT 1 FROM channels c WHERE c.id = x.channel_id)) + (SELECT COUNT(*) FROM messages x WHERE x.member_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM members m WHERE m.id = x.member_id)) AS messages,
  (SELECT COUNT(*) FROM messages x WHERE x.parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM messages p WHERE p.id = x.parent_id)) AS replies,
  (SELECT COUNT(*) FROM recordings x WHERE NOT EXISTS (SELECT 1 FROM meetings m WHERE m.id = x.meeting_id)) AS recordings,
  (SELECT COUNT(*) FROM calls x WHERE NOT EXISTS (SELECT 1 FROM meetings m WHERE m.id = x.room)) AS calls,
  (SELECT COUNT(*) FROM call_parties x WHERE NOT EXISTS (SELECT 1 FROM calls c WHERE c.id = x.call_id)) AS call_parties,
  (SELECT COUNT(*) FROM attendance x WHERE NOT EXISTS (SELECT 1 FROM meetings m WHERE m.id = x.meeting_id)) AS attendance`;

// ---------------------------------------------------------------- the checks after 0012 (and anything later)
const INDEXES = {
  msg_touched: ["messages", /WHERE touched_at IS NOT NULL/i, "SELECT id FROM messages WHERE touched_at > '2026-01-01'"],
  activity_unread: ["activity", /WHERE read = 0/i, "SELECT COUNT(*), MAX(id) FROM activity WHERE member_id = 'x' AND read = 0"],
  meetings_status: ["meetings", null, "SELECT id FROM meetings WHERE status = 'live'"],
  members_invite: ["members", /WHERE invite_hash IS NOT NULL/i, "SELECT id FROM members WHERE invite_hash = 'x'"],
  calls_room: ["calls", null, "SELECT id FROM calls WHERE room = 'x'"],
};
function verify(db, pre, was, orphansBefore) {
  const post = snapshot(db);
  // 1. Nothing lost, nothing gained, nothing else touched.
  const lost = pre.tables.filter((t) => !post.tables.includes(t)), added = post.tables.filter((t) => !pre.tables.includes(t));
  ok(!lost.length, "every table is still there", lost.length ? `missing: ${lost.join(", ")}` : `${pre.tables.length} tables`);
  if (added.length) say(`NOTE     tables added by later migrations: ${added.join(", ")}`);
  const countDiff = pre.tables.filter((t) => post.counts[t] !== pre.counts[t]);
  ok(!countDiff.length, "row counts are unchanged in every table", countDiff.length ? countDiff.map((t) => `${t}: ${pre.counts[t]} → ${post.counts[t]}`).join("; ") : `${Object.values(pre.counts).reduce((a, b) => a + b, 0)} rows in ${pre.tables.length} tables`);
  // Later migrations may add columns; the checksum is taken over the columns that existed before.
  const again = {};
  for (const t of pre.tables.filter((x) => post.tables.includes(x))) {
    const keep = pre.cols[t].filter((c) => !(CHANGES[t] || []).includes(c)), gone = keep.filter((c) => !post.cols[t].includes(c));
    if (gone.length) { again[t] = `columns removed: ${gone.join(", ")}`; continue; }
    const h = crypto.createHash("sha256");
    for (const r of rowsOf(db, t, keep, post.counts[t])) h.update(JSON.stringify(keep.map((c) => r[c])) + "\n");
    again[t] = h.digest("hex");
  }
  const sumDiff = Object.keys(again).filter((t) => again[t] !== pre.sums[t]);
  ok(!sumDiff.length, "the columns 0012 does not own are identical, row for row (SHA-256 per table)", sumDiff.length ? `differs: ${sumDiff.join(", ")}` : `${Object.keys(again).length} tables`);

  // 2. Each backfill, against an independent statement of the rule (not the migration's own SQL).
  let bad = [], n = { touchedMoved: 0, editedCleared: 0, kept: 0 };
  for (const r of rowsOf(db, "messages", ["id", "edited_at", "touched_at"], post.counts.messages)) {
    const b = was.messages.get(r.id);
    const touched = b.edited_at !== null && (b.touched_at === null || b.touched_at < b.edited_at) ? b.edited_at : b.touched_at;
    const reacted = b.reactions !== null && b.reactions !== "" && b.reactions !== "{}";
    const edited = b.deleted === 0 && b.edited_at !== null && reacted ? null : b.edited_at;
    if (r.touched_at !== touched || r.edited_at !== edited) bad.push(r.id);
    if (touched !== b.touched_at) n.touchedMoved++;
    if (edited !== b.edited_at) n.editedCleared++; else if (b.edited_at !== null) n.kept++;
  }
  ok(!bad.length, "messages: 'last changed' is filled from the edit time, and only reacted-to messages lose the edited mark", bad.length ? `${bad.length} wrong, first id ${bad[0]}` : `${n.touchedMoved} given a last-changed time, ${n.editedCleared} edited marks cleared, ${n.kept} edited marks kept`);
  bad = []; n = { rooms: 0, cancelled: 0, ended: 0, left: 0, other: 0 };
  for (const r of rowsOf(db, "meetings", ["id", "kind", "status", "ended_at"], post.counts.meetings)) {
    const b = was.meetings.get(r.id), states = was.calls.get(r.id);
    let kind = b.kind, status = b.status, ended = b.ended_at;
    if (states) {
      kind = "call"; n.rooms++;
      if (status === "scheduled" && states.some((s) => ["missed", "declined", "cancelled"].includes(s))) { status = "cancelled"; ended = ended ?? b.created_at; n.cancelled++; }
      else if (status === "scheduled" && states.includes("ended")) { status = "ended"; ended = ended ?? b.created_at; n.ended++; }
      else n.left++;
    } else n.other++;
    if (r.kind !== kind || r.status !== status || r.ended_at !== ended) bad.push(r.id);
  }
  ok(!bad.length, "meetings: call rooms become kind 'call' and finished ones are closed; every other meeting is untouched", bad.length ? `${bad.length} wrong, first ${bad[0]}` : `${n.rooms} call rooms (${n.cancelled} cancelled, ${n.ended} ended, ${n.left} left as they were), ${n.other} other meetings untouched`);
  bad = []; let fil = 0;
  for (const r of rowsOf(db, "members", ["id", "lang"], post.counts.members)) { const b = was.members.get(r.id); if (b === "fil") fil++; if (r.lang !== (b === "fil" ? "tl" : b)) bad.push(r.id); }
  ok(!bad.length, "members: 'fil' is stored as 'tl', every other language is untouched", bad.length ? `${bad.length} wrong` : `${fil} changed`);
  const rec = db.one("SELECT COUNT(*) n, SUM(last_part_at IS NOT NULL) filled, SUM(status = 'recording') open FROM recordings")[0];
  ok(post.cols.recordings.includes("last_part_at") && !rec.filled, "recordings: the new last_part_at column is there and empty; a recording in mid-upload keeps its state", `${rec.n} recordings, ${rec.open} still 'recording' (the worker falls back to started_at for those)`);

  // 3. Indexes: present, on the right table, with the right condition, and chosen by the query planner.
  const idx = Object.fromEntries(db.one("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index'").map((r) => [r.name, r]));
  for (const [name, [table, where, query]] of Object.entries(INDEXES)) {
    const i = idx[name];
    let plan = "";
    try { plan = db.one(`EXPLAIN QUERY PLAN ${query}`).map((r) => r.detail).join(" | "); } catch (e) { plan = `could not read the plan: ${e.message.slice(0, 80)}`; }
    ok(!!i && i.tbl_name === table && (!where || where.test(i.sql)) && plan.includes(name), `index ${name} exists on ${table} and the planner uses it`, plan.slice(0, 120));
  }

  // 4. The database is sound.
  let sound = "";
  try { sound = db.one("PRAGMA integrity_check").map((r) => Object.values(r)[0]).join(","); } catch { sound = db.one("PRAGMA quick_check").map((r) => Object.values(r)[0]).join(","); }
  ok(sound === "ok", "SQLite's own check finds nothing wrong (structure, NOT NULL and CHECK rules, indexes)", sound.slice(0, 100));
  const fk = db.one("PRAGMA foreign_key_check");
  ok(fk.length === 0, "no foreign-key violations", "the schema declares none; references are checked by hand below");
  const orphans = db.one(ORPHANS)[0];
  ok(JSON.stringify(orphans) === JSON.stringify(orphansBefore) && Object.values(orphans).every((v) => v === 0), "references still resolve: no message, member, recording, call or attendance row points at nothing", JSON.stringify(orphans));
  const dupes = db.one("SELECT (SELECT COUNT(*) FROM (SELECT email FROM members GROUP BY email HAVING COUNT(*) > 1)) AS emails, (SELECT COUNT(*) FROM (SELECT dm_key FROM channels WHERE dm_key IS NOT NULL GROUP BY dm_key HAVING COUNT(*) > 1)) AS dms")[0];
  ok(dupes.emails === 0 && dupes.dms === 0, "unique rules still hold (one account per email, one direct message per pair)");
  const applied = db.one("SELECT name FROM d1_migrations ORDER BY id").map((r) => r.name);
  ok(JSON.stringify(applied) === JSON.stringify(files), "every migration is recorded once, in order", `${applied.length} of ${files.length}`);
  return post;
}

// ---------------------------------------------------------------- the worker on a migrated database
async function workerReads(db) {
  if (!existsSync(join(MEET, "public/_shared")) || !existsSync(join(MEET, "public/vendor/qrcode.js"))) {
    console.log("Building the shared brand files and browser libraries (npm run build)…");
    execFileSync("node", [join(ROOT, "scripts/build-assets.mjs")], { cwd: ROOT, stdio: "inherit" });
  }
  db.use(MIGRATIONS);
  const log = join(OUT, db.name, "worker.log");
  const server = spawn(wrangler, ["dev", "-c", db.config, "--port", String(PORT), "--inspector-port", String(PORT + 1600), "--persist-to", db.state, "--log-level", "info"],
    { cwd: MEET, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } });
  let said = "";
  for (const s of [server.stdout, server.stderr]) s.on("data", (d) => { said += d; });
  const stop = () => { writeFileSync(log, said); try { process.kill(-server.pid, "SIGTERM"); } catch {} };
  const BASE = `http://localhost:${PORT}`;
  try {
    let ready = false;
    for (let i = 0; i < 90 && !ready && server.exitCode === null; i++) { try { ready = (await fetch(`${BASE}/healthz`, { headers: { "User-Agent": UA } })).status === 200; } catch {} if (!ready) await new Promise((r) => setTimeout(r, 1000)); }
    if (!ok(ready, "the Meet worker starts on the migrated database and answers /healthz")) { say(said.slice(-800)); return; }
    const tok = (claims) => { const body = Buffer.from(JSON.stringify(claims)).toString("base64url"); return body + "." + crypto.createHmac("sha256", db.key).update(body).digest("base64url"); };
    const get = async (path, cookie) => { const r = await fetch(BASE + path, { headers: { "User-Agent": UA, ...(cookie ? { Cookie: cookie } : {}) }, redirect: "manual" }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, j, t, h: r.headers }; };
    // A guest's signed link to a seeded meeting that is still scheduled.
    const room = db.one("SELECT id, title FROM meetings WHERE status = 'scheduled' AND kind = 'meeting' ORDER BY id LIMIT 1")[0];
    const r1 = await get(`/api/room/${room.id}?t=${tok({ r: room.id, role: "guest", x: Date.now() + 600_000 })}`);
    ok(r1.status === 200 && r1.j?.title === room.title, "a guest's signed link opens a meeting that existed before the migration", `${r1.status} ${r1.j?.title || r1.t.slice(0, 80)}`);
    // A seeded Kayak employee signs in the way the staff portal hands them over, then reads their workspace.
    const who = db.one("SELECT m.id, m.email, m.name FROM members m WHERE m.kind = 'employee' AND EXISTS (SELECT 1 FROM channel_members c WHERE c.member_id = m.id) AND EXISTS (SELECT 1 FROM call_parties p WHERE p.member_id = m.id) ORDER BY m.id LIMIT 1")[0];
    const sso = await get(`/auth/sso?t=${encodeURIComponent(tok({ r: "sso", role: "member", n: who.name, e: who.email, x: Date.now() + 60_000, j: crypto.randomUUID() }))}`);
    const cookie = (sso.h.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
    ok(sso.status === 302 && cookie.includes("kmeet_sid"), "an existing member signs in through single sign-on", `${sso.status}`);
    const boot = await get("/api/ws/boot", cookie);
    ok(boot.status === 200 && boot.j?.me?.email === who.email && boot.j?.channels?.length > 0, "the workspace opens with that member's existing conversations", `${boot.status}, ${boot.j?.channels?.length ?? 0} conversations`);
    const ch = boot.j?.channels?.[0]?.id;
    const msgs = await get(`/api/ws/channels/${ch}/messages`, cookie);
    ok(msgs.status === 200 && Array.isArray(msgs.j?.messages), "existing messages in a conversation are read", `${msgs.status}, ${msgs.j?.messages?.length ?? 0} messages`);
    const poll = await get(`/api/ws/poll?since=${boot.j?.since || 0}&at=${encodeURIComponent("2026-01-01T00:00:00.000Z")}`, cookie);
    ok(poll.status === 200 && Array.isArray(poll.j?.edits) && poll.j.edits.length > 0, "the live-update check finds changed messages through the new 'last changed' index", `${poll.status}, ${poll.j?.edits?.length ?? 0} changed`);
    const mt = await get("/api/ws/meetings", cookie);
    const listed = [...(mt.j?.upcoming || []), ...(mt.j?.recent || [])];
    ok(mt.status === 200 && listed.every((m) => m.kind !== "call"), "the meetings list opens and shows no call rooms", `${mt.status}, ${listed.length} meetings`);
    const calls = await get("/api/wsx/calls", cookie);
    ok(calls.status === 200 && calls.j?.calls?.length > 0, "the member's call history is still there", `${calls.status}, ${calls.j?.calls?.length ?? 0} calls`);
    const usage = await get("/api/ws/usage", cookie);
    ok(usage.status === 200 && usage.j?.meters?.length === 6, "the usage meters are read", `${usage.status}`);
  } finally { stop(); await new Promise((r) => setTimeout(r, 1500)); }
}

// ---------------------------------------------------------------- scenarios
const timings = {};
const at0011 = folder("migrations-0011", upTo(11));
const at0012 = folder("migrations-0012", upTo(12));

/** 0001 to 0011, synthetic data, a snapshot; then 0012 (timed), then anything later; then every check. */
function populated(name, size) {
  const db = database(name).use(at0011);
  const first = db.migrate();
  ok(first.ok && first.applied.length === 11, "migrations 0001 to 0011 apply to a new database", `${first.applied.length} applied`);
  const t0 = Date.now(), g = seed(db, size);
  say(`         ${g.total} synthetic rows loaded (${size}) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const pre = snapshot(db), was = before0012(db, pre.counts), orphans = db.one(ORPHANS)[0];
  ok(Object.entries(g.counts).every(([t, n]) => pre.counts[t] === n), "the synthetic data is all there before the migration", `${Object.values(pre.counts).reduce((a, b) => a + b, 0)} rows`);
  db.use(at0012);
  const run = db.migrate(), idle = db.migrate(); // the second finds nothing to do: what the tool itself costs
  ok(run.ok && run.applied.join() === TARGET, `${TARGET} applies to the populated database`, run.ok ? "" : run.said.replace(/\s+/g, " ").slice(-200));
  timings[name] = { size, rows: g.total, counts: g.counts, wallMs: run.ms, toolMs: idle.ms, migrationMs: Math.max(0, run.ms - idle.ms) };
  say(`         0012 took ${(run.ms / 1000).toFixed(1)} s by the clock; the tool alone takes ${(idle.ms / 1000).toFixed(1)} s, so about ${(Math.max(0, run.ms - idle.ms) / 1000).toFixed(1)} s is the migration`);
  db.use(MIGRATIONS);
  const rest = db.migrate();
  ok(rest.ok && rest.applied.length === LATER.length, LATER.length ? `the ${LATER.length} later migration${LATER.length === 1 ? "" : "s"} apply on top (${LATER.join(", ")})` : "there is no migration after 0012 in the folder yet; nothing more to apply", rest.ok ? "" : rest.said.replace(/\s+/g, " ").slice(-200));
  verify(db, pre, was, orphans);
  return { db, pre, was, orphans };
}

for (scenario of SCENARIOS) {
  say(`\n━━ ${scenario}`);
  if (scenario === "empty") {
    const db = database("empty").use(MIGRATIONS);
    const r = db.migrate();
    ok(r.ok && r.applied.length === files.length, "every migration applies, in one go, to a new database", `${r.applied.length} of ${files.length}`);
    const names = db.one("SELECT name FROM sqlite_master WHERE type = 'index'").map((x) => x.name);
    ok(Object.keys(INDEXES).every((i) => names.includes(i)), "the indexes 0012 adds are there", Object.keys(INDEXES).join(", "));
    ok(db.migrate().applied.length === 0, "applying again finds nothing to do");
    // An existing but empty schema: stop at 0011, then go on.
    const d2 = database("empty-at-0011").use(at0011);
    d2.migrate(); d2.use(MIGRATIONS);
    const r2 = d2.migrate();
    ok(r2.ok && r2.applied.length === files.length - 11, "a database already at 0011, with no data, takes 0012 and everything later", r2.applied.join(", "));
  }
  if (scenario === "representative") {
    const { db } = populated("representative", "representative");
    await workerReads(db);
  }
  if (scenario === "large") populated("large", "large");
  if (scenario === "interrupted") {
    // A database at 0011 with data, copied for each experiment.
    const base = database("interrupted-base").use(at0011);
    base.migrate(); seed(base, "small");
    const whole = (db) => { const t = tablesOf(db), c = columnsOf(db, t), n = countsOf(db, t), h = crypto.createHash("sha256"); for (const x of t) for (const r of rowsOf(db, x, c[x], n[x])) h.update(x + JSON.stringify(r) + "\n"); return { sum: h.digest("hex"), schema: JSON.stringify(db.one("SELECT name, sql FROM sqlite_master WHERE name NOT LIKE '_cf_%' AND name != 'd1_migrations' AND name NOT LIKE 'sqlite_%' ORDER BY name")) }; };
    const pre = snapshot(base), was = before0012(base, pre.counts), orphans = base.one(ORPHANS)[0], untouched = whole(base);

    // Experiment 1. The migration tool meets an error half-way through 0012.
    const real = readFileSync(join(MIGRATIONS, TARGET), "utf8");
    const cut = real.indexOf("-- Unread notifications");
    // The added statement breaks the "one account per email" rule, which SQLite refuses while it runs.
    const broken = real.slice(0, cut) + "INSERT INTO members (id, email, name, kind, created_at) SELECT 'rehearsal-duplicate', email, 'Rehearsal', 'employee', created_at FROM members LIMIT 1;\n\n" + real.slice(cut);
    const a = base.copy("interrupted-tool").use(folder("migrations-broken", upTo(12), { [TARGET]: broken }));
    const failed = a.migrate();
    ok(!failed.ok, "a 0012 with an error half-way through is refused by the migration tool", failed.said.replace(/\s+/g, " ").match(/UNIQUE[^.│]*|SQLITE_[A-Z_]+[^│]*/)?.[0]?.slice(0, 120) || "");
    const after = whole(a), recorded = a.one("SELECT name FROM d1_migrations ORDER BY id").map((r) => r.name);
    const clean = after.sum === untouched.sum && after.schema === untouched.schema && !recorded.includes(TARGET);
    ok(clean, "locally, the failed migration left nothing behind: same rows, same tables and indexes, and 0012 is not recorded as applied", clean ? "the statements before the error were rolled back" : "the database was left half-changed");
    finding(clean ? "Local wrangler runs one migration file, and the note that it was applied, as one all-or-nothing batch. A failure part-way changes nothing." : "Local wrangler left a half-applied migration behind.");
    a.use(MIGRATIONS);
    const retry = a.migrate();
    ok(retry.ok && retry.applied[0] === TARGET, "after the failure, the corrected migration applies with no clean-up needed", retry.applied.join(", "));
    verify(a, pre, was, orphans);

    // Experiment 2. 0012 really is half-done: its first statements were run by hand, outside the tool.
    const b = base.copy("interrupted-by-hand").use(MIGRATIONS);
    const stmts = real.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").split(";").map((s) => s.trim()).filter(Boolean);
    b.sql(stmts.slice(0, 4).join("; "));
    const stuck = b.migrate();
    const why = stuck.said.replace(/\s+/g, " ").match(/duplicate column name: \w+|index \w+ already exists/)?.[0] || stuck.said.replace(/\s+/g, " ").slice(-160);
    ok(!stuck.ok, "a half-done 0012 cannot simply be applied again: the tool stops at the first thing that already exists", why.slice(0, 100));
    finding("A half-done 0012 is not repaired by running it again. The forward repair below finishes it; nothing is dropped.");
    // Forward repair: skip columns that exist, create indexes only if missing, run the data fixes again
    // (each gives the same result however often it runs), then record the migration.
    const have = Object.fromEntries(Object.entries(columnsOf(b, ["recordings", "messages", "meetings", "members"])).map(([t, c]) => [t, new Set(c)]));
    const repair = stmts.filter((s) => { const m = /^ALTER TABLE (\w+) ADD COLUMN (\w+)/i.exec(s); return !(m && have[m[1]]?.has(m[2])); }).map((s) => s.replace(/^CREATE INDEX (?!IF NOT EXISTS)/i, "CREATE INDEX IF NOT EXISTS "));
    const file = join(OUT, "interrupted-by-hand", "repair-0012.sql");
    writeFileSync(file, repair.join(";\n") + `;\nINSERT INTO d1_migrations (name) VALUES ('${TARGET}');\n`);
    let repaired = true; try { b.file(file); } catch (e) { repaired = false; say(String(e.stderr || e.message).slice(-300)); }
    ok(repaired, "the forward repair runs: the remaining statements, then the record that 0012 is applied", `${repair.length} of ${stmts.length} statements`);
    const rest = b.migrate();
    ok(rest.ok && !rest.applied.includes(TARGET), "the tool then treats 0012 as done and carries on with anything later", rest.applied.join(", ") || "nothing more to apply");
    verify(b, pre, was, orphans);
  }
}

// ---------------------------------------------------------------- report
const failed = results.filter((r) => r.label === "FAIL"), passed = results.filter((r) => r.label === SIM);
writeFileSync(join(OUT, "report.json"), JSON.stringify({ at: new Date().toISOString(), label: "PASS – SIMULATED means: local SQLite through wrangler, synthetic data. Not Cloudflare D1, not production data.", wrangler: execFileSync(wrangler, ["--version"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1" } }).toString().trim().split("\n").pop(), migrations: files, scenarios: SCENARIOS, timings, passed: passed.length, failed: failed.length, results }, null, 1));
say("\nScenario".padEnd(18) + "Checks  Failed");
for (const s of SCENARIOS) say(s.padEnd(17) + String(results.filter((r) => r.scenario === s && r.label !== "FINDING").length).padStart(6) + String(results.filter((r) => r.scenario === s && r.label === "FAIL").length).padStart(8));
for (const [name, t] of Object.entries(timings)) say(`\n0012 on the ${name} data (${t.rows} rows; ${t.counts.messages} messages, ${t.counts.meetings} meetings, ${t.counts.members} members, ${t.counts.calls} calls): ${(t.wallMs / 1000).toFixed(1)} s by the clock, of which about ${(t.migrationMs / 1000).toFixed(1)} s is the migration itself.`);
say(`\n${passed.length} checks ${SIM}, ${failed.length} FAIL. Local SQLite through wrangler with synthetic data: not Cloudflare D1, not production data.`);
if (failed.length) say("FAILED:\n - " + failed.map((r) => `${r.scenario}: ${r.what}`).join("\n - "));
say(`Report: ${join(OUT, "report.json")}`);
process.exit(failed.length ? 1 : 0);
