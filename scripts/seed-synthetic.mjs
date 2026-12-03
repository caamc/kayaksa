// Synthetic data for Meet by Kayak: SQL for people, conversations, messages, meetings, calls and recording
// rows that are obviously made up. For staging and for the migration rehearsal. Never for production.
//
//   node scripts/seed-synthetic.mjs --size small            > seed.sql
//   node scripts/seed-synthetic.mjs --size representative --out seed.sql
//   node scripts/seed-synthetic.mjs --size large --out seed.sql        (local rehearsal only: see below)
//   node scripts/seed-synthetic.mjs --size small --counts              (prints the row counts, no SQL)
//
// Every person is "Sample Staff 0001" or "Sample Client 0001" at @example.com (a domain reserved for
// examples, which can never receive mail), every organisation is "Example Org 001", and every id starts
// with "syn-" or "sy". There is no real name, address, key or secret in the output. Nobody in it can sign
// in: no authenticator secret or session is written. Recording rows have no stored file behind them.
//
// The same seed always gives the same SQL (a fixed starting number and a fixed clock), so two runs can be
// compared. The columns are those of the schema at migration 0011, so the file loads both before migration
// 0012 (the rehearsal does that on purpose) and on any later schema.
//
// Sizes. "large" is for the local rehearsal: on Cloudflare's free plan a day's database writes are limited
// for the whole account, production included, so the staging workflow offers only the first two.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const SIZES = {
  small: { employees: 6, clients: 6, channels: 8, messages: 300, meetings: 12, calls: 12, transcript: 120, activity: 80 },
  representative: { employees: 25, clients: 35, channels: 60, messages: 2500, meetings: 150, calls: 60, transcript: 800, activity: 600 },
  large: { employees: 150, clients: 850, channels: 1500, messages: 200000, meetings: 12000, calls: 8000, transcript: 60000, activity: 80000 },
};
export const MARK = "syn-"; // every seeded member id starts with this; the staging workflow looks for it before seeding
const CLOCK = Date.parse("2026-11-30T12:00:00.000Z"); // a fixed "now", so the output never changes
const MSG_BASE = 1_000_000; // ids for the numbered tables start here, clear of anything typed in by hand

// A small repeatable random number source (mulberry32).
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const q = (v) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const pad = (n, w) => String(n).padStart(w, "0");
const iso = (ms) => new Date(ms).toISOString();
const b36 = (n, w) => n.toString(36).padStart(w, "0");
/** A meeting id in the shape the site expects (xxx-xxxx-xxx), made from a counter. */
export const roomId = (prefix, n) => `${prefix}-${b36(Math.floor(n / 46656), 4)}-${b36(n % 46656, 3)}`;

const WORDS = ["review", "draft", "schedule", "figures", "ledger", "sample", "update", "checklist", "note", "summary", "question", "timeline", "version", "table", "section", "appendix", "meeting", "call", "list", "plan", "status", "outline", "request", "reply"];
const LANGS = ["en", "en", "en", "en", "en", "en", "en", "hi", "hi", "te", "ta", "fil", "fil", "tl", "es", "fr"];

/**
 * The seed as a stream of SQL statements (each ends in a semicolon, none longer than about 60 KB),
 * plus the number of rows written to each table.
 */
export function generate(size = "small", seed = 20261203) {
  const S = SIZES[size];
  if (!S) throw new Error(`No such size: ${size}. Use small, representative or large.`);
  const R = rng(seed), pick = (a) => a[Math.floor(R() * a.length)], int = (lo, hi) => lo + Math.floor(R() * (hi - lo + 1));
  const counts = {}, out = [];
  let table = "", cols = "", rows = [], bytes = 0;
  const flush = () => { if (rows.length) out.push(`INSERT INTO ${table} (${cols}) VALUES\n${rows.join(",\n")};`); rows = []; bytes = 0; };
  const into = (t, c) => { flush(); table = t; cols = c; };
  const row = (...v) => { const r = `(${v.map(q).join(",")})`; rows.push(r); bytes += r.length + 2; counts[table] = (counts[table] || 0) + 1; if (rows.length >= 200 || bytes > 60_000) flush(); };
  const text = (n) => { const w = []; for (let i = 0; i < n; i++) w.push(pick(WORDS)); return w.join(" "); };
  const hex = (n) => { let s = ""; while (s.length < n) s += Math.floor(R() * 16).toString(16); return s; };

  // ---- people
  const members = [];
  into("members", "id, email, name, org, kind, status, lang, invited_by, invite_hash, invite_expires, notice_version, created_at, last_seen, title, presence");
  for (let i = 1; i <= S.employees; i++) {
    const m = { id: `${MARK}m-e${pad(i, 5)}`, email: `staff${pad(i, 4)}@example.com`, name: `Sample Staff ${pad(i, 4)}`, kind: "employee", status: "active" };
    members.push(m);
    row(m.id, m.email, m.name, null, "employee", "active", LANGS[i % LANGS.length], null, null, null, "KMEET-PN-2026-11", iso(CLOCK - int(30, 300) * 86_400_000), iso(CLOCK - int(0, 72) * 3_600_000), "Sample role", "auto");
  }
  const staff = members.slice();
  for (let i = 1; i <= S.clients; i++) {
    const status = i % 20 === 0 ? "disabled" : i % 7 === 0 ? "invited" : "active";
    const m = { id: `${MARK}m-c${pad(i, 5)}`, email: `client${pad(i, 4)}@example.com`, name: `Sample Client ${pad(i, 4)}`, kind: "client", status };
    members.push(m);
    row(m.id, m.email, m.name, `Example Org ${pad(1 + (i % 40), 3)}`, "client", status, LANGS[(i * 3) % LANGS.length], pick(staff).id, status === "invited" ? hex(64) : null, status === "invited" ? iso(CLOCK + 5 * 86_400_000) : null, status === "invited" ? null : "KMEET-PN-2026-11", iso(CLOCK - int(5, 200) * 86_400_000), status === "active" ? iso(CLOCK - int(0, 400) * 3_600_000) : null, null, "auto");
  }
  const usable = members.filter((m) => m.status !== "disabled");

  // ---- conversations and who is in them
  const channels = [];
  into("channels", "id, name, kind, topic, private, external, due, created_by, created_at, archived, dm_key");
  const dmSeen = new Set();
  for (let i = 1; i <= S.channels; i++) {
    const kind = i % 5 === 0 ? "dm" : i % 4 === 0 ? "project" : "channel";
    let people;
    if (kind === "dm") {
      let a, b, key, tries = 0;
      do { a = pick(usable); b = pick(usable); key = [a.id, b.id].sort().join(":"); } while ((a === b || dmSeen.has(key)) && ++tries < 50);
      if (a === b || dmSeen.has(key)) continue;
      dmSeen.add(key); people = [a, b];
    } else {
      people = [pick(staff)];
      for (let k = int(2, 7); k > 0; k--) { const p = pick(usable); if (!people.includes(p)) people.push(p); }
    }
    const c = { id: `${MARK}c-${pad(i, 5)}`, kind, people };
    channels.push(c);
    row(c.id, kind === "dm" ? "Direct message" : `sample-${kind}-${pad(i, 4)}`, kind, kind === "dm" ? null : `Sample topic ${i}`, i % 3 ? 1 : 0, people.some((p) => p.kind === "client") ? 1 : 0, kind === "project" ? iso(CLOCK + int(5, 90) * 86_400_000).slice(0, 10) : null, people[0].id, iso(CLOCK - int(20, 250) * 86_400_000), i % 25 === 0 ? 1 : 0, kind === "dm" ? people.map((p) => p.id).sort().join(":") : null);
  }
  into("channel_members", "channel_id, member_id, role, last_read, muted, added_at");
  for (const c of channels) c.people.forEach((p, k) => row(c.id, p.id, k === 0 ? "owner" : "member", MSG_BASE + int(0, S.messages), k % 9 === 0 ? 1 : 0, iso(CLOCK - int(1, 200) * 86_400_000)));

  // ---- messages, in every state migration 0012 has to deal with
  into("messages", "id, channel_id, member_id, parent_id, body, kind, meta, reactions, created_at, edited_at, deleted, pinned_by, pinned_at, touched_at");
  const lastRoot = new Map();
  const step = Math.max(1000, Math.floor((200 * 86_400_000) / S.messages));
  for (let i = 1; i <= S.messages; i++) {
    const id = MSG_BASE + i, c = channels[(i * 7 + Math.floor(R() * 3)) % channels.length], who = pick(c.people);
    const created = CLOCK - (S.messages - i) * step, later = iso(created + 90_000), muchLater = iso(created + 3_600_000), earlier = iso(created + 30_000);
    const react = JSON.stringify({ "👍": [pick(c.people).id], "🎉": [who.id] });
    const parent = i % 9 === 0 && lastRoot.has(c.id) ? lastRoot.get(c.id) : null;
    if (!parent) lastRoot.set(c.id, id);
    // [reactions, edited_at, deleted, pinned_by, pinned_at, touched_at]
    const state = [
      [null, later, 0, null, null, null], // edited, nothing else
      [react, later, 0, null, null, null], // reacted to: the old code marked it edited as well
      ["{}", later, 0, null, null, null], // reactions added and then all removed
      [react, later, 1, null, null, null], // deleted, with reactions
      [null, null, 0, who.name, later, later], // pinned only
      [react, muchLater, 0, who.name, earlier, earlier], // pinned first, reacted to afterwards
      [null, later, 0, who.name, muchLater, muchLater], // edited first, pinned afterwards
      ["", later, 0, null, null, null], // an empty reactions value
      [react, later, 0, who.name, muchLater, muchLater], // reacted to, then pinned afterwards
    ][i % 20] || [null, null, 0, null, null, null];
    const kind = i % 37 === 0 ? "system" : "text";
    row(id, c.id, kind === "system" ? null : who.id, parent, kind === "system" ? `Sample system note ${i}.` : `Synthetic message ${i}: ${text(int(3, 14))}.`, kind, null, state[0], iso(created), state[1], state[2], state[3], state[4], state[5]);
  }
  into("saved_messages", "member_id, message_id, at");
  for (let i = 1; i <= Math.ceil(S.messages / 50); i++) row(members[i % members.length].id, MSG_BASE + i * 50, iso(CLOCK - i * 60_000));

  // ---- tasks, to-dos, files (rows only), Kayakers spaces
  into("tasks", "id, channel_id, title, detail, status, priority, assignee, due, created_by, created_at, updated_at, done_at, sort");
  const projects = channels.filter((c) => c.kind !== "dm");
  for (let i = 1; i <= projects.length * 3; i++) { const c = projects[i % projects.length], st = ["todo", "doing", "review", "done"][i % 4]; row(`${MARK}t-${pad(i, 6)}`, c.id, `Sample task ${i}`, text(6), st, ["low", "normal", "high", "urgent"][i % 4], pick(c.people).id, iso(CLOCK + int(-10, 30) * 86_400_000).slice(0, 10), c.people[0].id, iso(CLOCK - int(1, 60) * 86_400_000), iso(CLOCK - int(0, 24) * 3_600_000), st === "done" ? iso(CLOCK - 3_600_000) : null, i); }
  into("todos", "id, member_id, text, note, kind, channel_id, due, priority, done, done_at, sort, created_at, updated_at");
  for (let i = 1; i <= members.length * 2; i++) row(`${MARK}d-${pad(i, 6)}`, members[i % members.length].id, `Sample to-do ${i}`, null, i % 3 ? "todo" : "deliverable", null, i % 3 ? null : iso(CLOCK + int(1, 40) * 86_400_000).slice(0, 10), "normal", i % 4 === 0 ? 1 : 0, i % 4 === 0 ? iso(CLOCK - 7_200_000) : null, i, iso(CLOCK - int(1, 30) * 86_400_000), iso(CLOCK - 3_600_000));
  into("files", "id, channel_id, member_id, name, type, size, r2_key, created_at, deleted");
  for (let i = 1; i <= projects.length; i++) { const c = projects[i % projects.length]; row(`${MARK}f-${pad(i, 6)}`, c.id, c.people[0].id, `sample-file-${i}.pdf`, "application/pdf", int(10_000, 900_000), `files/${c.id}/${MARK}f-${pad(i, 6)}`, iso(CLOCK - int(1, 90) * 86_400_000), i % 15 === 0 ? 1 : 0); }
  into("spaces", "id, kind, title, mode, created_by, created_by_name, created_at, updated_at, archived");
  for (let i = 1; i <= Math.max(3, Math.ceil(S.employees / 4)); i++) { const p = staff[i % staff.length]; row(`${MARK}s-${pad(i, 5)}`, ["board", "chess", "carrom", "four", "ludo", "ttt"][i % 6], `Sample space ${i}`, i % 3 ? "team" : "ai", p.id, p.name, iso(CLOCK - int(1, 60) * 86_400_000), iso(CLOCK - int(0, 48) * 3_600_000), i % 10 === 0 ? 1 : 0); }

  // ---- meetings, with what a finished one leaves behind
  const meetings = [];
  into("meetings", "id, title, kind, host_email, host_name, starts_at, duration_min, lobby, invitees, status, created_by, created_at, started_at, ended_at, peak, channel_id, parent_id");
  for (let i = 1; i <= S.meetings; i++) {
    const host = pick(staff), status = ["ended", "ended", "ended", "scheduled", "scheduled", "cancelled", "live", "ended"][i % 8], kind = ["meeting", "client", "meeting", "webinar", "meeting", "townhall"][i % 6];
    const start = status === "scheduled" ? CLOCK + int(1, 30) * 86_400_000 : CLOCK - int(1, 120) * 86_400_000;
    const m = { id: roomId("syn", i), host, status, kind, start };
    meetings.push(m);
    const inv = []; for (let k = int(0, 4); k > 0; k--) inv.push(pick(usable).email);
    row(m.id, `Sample ${kind} ${i}`, kind, host.email, host.name, i % 11 === 0 ? null : iso(start), [30, 45, 60][i % 3], kind === "client" ? 1 : 0, JSON.stringify([...new Set(inv)]), status, host.id, iso(start - 2 * 86_400_000), status === "ended" || status === "live" ? iso(start) : null, status === "ended" ? iso(start + 40 * 60_000) : null, status === "ended" ? int(2, 9) : 0, i % 4 === 0 && projects.length ? projects[i % projects.length].id : null, null);
  }
  const ended = meetings.filter((m) => m.status === "ended"), live = meetings.filter((m) => m.status === "live");
  into("attendance", "meeting_id, peer, name, email, role, joined_at, left_at");
  for (const m of ended) for (let k = 0; k < 3; k++) { const p = k === 0 ? m.host : pick(usable); row(m.id, `peer-${hex(8)}`, p.name, p.email, k === 0 ? "host" : p.kind === "employee" ? "member" : "guest", iso(m.start + k * 20_000), iso(m.start + 39 * 60_000)); }
  into("transcript", "meeting_id, at, speaker, text, text_en, lang, conf, room");
  for (let i = 1; i <= S.transcript && ended.length; i++) { const m = ended[i % ended.length], lang = ["en", "hi", "en", "te"][i % 4]; row(m.id, iso(m.start + i * 4_000), m.host.name, `Synthetic caption ${i}: ${text(8)}.`, lang === "en" ? null : `Synthetic caption ${i} in English.`, lang, 0.5 + (i % 50) / 100, null); }
  into("minutes", "meeting_id, summary, created_at, model");
  for (let i = 0; i < ended.length; i += 3) row(ended[i].id, `Synthetic minutes: ${text(30)}.`, iso(ended[i].start + 41 * 60_000), "synthetic");
  into("feedback", "meeting_id, name, role, overall, audio, video, ease, issues, comment, stats, at");
  for (let i = 0; i < ended.length; i += 4) row(ended[i].id, ended[i].host.name, "host", 3 + (i % 3), 4, 4, 5, "[]", "Synthetic feedback.", null, iso(ended[i].start + 42 * 60_000));
  into("qa", "meeting_id, name, text, votes, answered, at");
  for (const m of ended.filter((x) => x.kind === "webinar")) for (let k = 0; k < 2; k++) row(m.id, "Sample Guest", `Synthetic question ${k + 1}?`, "[]", k, iso(m.start + 600_000));

  // ---- recordings: saved, mid-upload (live, and left behind by a host who went), failed and empty
  into("recordings", "id, meeting_id, r2_key, upload_id, parts, size, by_name, started_at, ended_at, status");
  let rn = 0;
  const part = (n, sz) => ({ partNumber: n, etag: hex(32), size: sz });
  const rec = (m, status, parts, endedAt) => { const id = `${MARK}r-${pad(++rn, 6)}`; row(id, m.id, `rec/${m.id}/${id}.webm`, `syn-upload-${hex(24)}`, JSON.stringify(parts), parts.reduce((a, p) => a + p.size, 0), m.host.name, iso(m.start + 60_000), endedAt, status); };
  ended.forEach((m, i) => {
    if (i % 5 === 0) rec(m, "ready", [part(1, 5_242_880), part(2, 5_242_880), part(3, 1_234_567)], iso(m.start + 30 * 60_000));
    if (i % 17 === 1) rec(m, "recording", [part(1, 5_242_880), part(2, 5_242_880)], null); // the host left; it was never closed
    if (i % 23 === 2) rec(m, "failed", [part(1, 5_242_880)], iso(m.start + 10 * 60_000));
    if (i % 29 === 3) rec(m, "empty", [], iso(m.start + 2 * 60_000));
  });
  live.forEach((m, i) => { if (i % 2 === 0) rec(m, "recording", [part(1, 5_242_880), part(2, 5_242_880), part(3, 5_242_880)], null); });

  // ---- Meet Calls: each has a room in `meetings`, written the way the code before migration 0012 wrote it
  into("meetings", "id, title, kind, host_email, host_name, starts_at, duration_min, lobby, invitees, status, created_by, created_at, started_at, ended_at, peak, channel_id, parent_id");
  const calls = [];
  for (let i = 1; i <= S.calls; i++) {
    const a = pick(staff); let b = pick(usable), tries = 0; while (b === a && ++tries < 20) b = pick(usable);
    const state = ["ended", "missed", "declined", "cancelled", "ringing", "live"][i % 6], at = CLOCK - int(0, 90) * 86_400_000 - i * 1000;
    // Most rooms were left 'scheduled' for ever. A few had been opened, and a few of those ended properly.
    const status = state === "live" ? "live" : state === "ended" && i % 12 === 0 ? "ended" : "scheduled";
    const c = { id: `${MARK}k-${pad(i, 6)}`, room: roomId("syc", i), a, b, state, at };
    calls.push(c);
    row(c.room, `Call with ${b.name}`, "meeting", a.email, a.name, null, 60, 0, JSON.stringify([b.email]), status, a.id, iso(at), status === "scheduled" ? null : iso(at + 5_000), status === "ended" ? iso(at + 600_000) : null, status === "ended" ? 2 : 0, null, null);
  }
  into("calls", "id, room, caller_id, video, started_at, answered_at, ended_at, state");
  for (const [n, c] of calls.entries()) row(c.id, c.room, c.a.id, n % 2, iso(c.at), c.state === "ended" || c.state === "live" ? iso(c.at + 5_000) : null, c.state === "ringing" || c.state === "live" ? null : iso(c.at + 600_000), c.state);
  into("call_parties", "call_id, member_id, state");
  for (const c of calls) { row(c.id, c.a.id, c.state === "live" ? "joined" : "left"); if (c.b !== c.a) row(c.id, c.b.id, { ended: "left", missed: "missed", declined: "declined", cancelled: "missed", ringing: "ringing", live: "joined" }[c.state]); }

  // ---- notifications, last month's usage, and a note of what this is
  into("activity", "member_id, at, kind, actor_id, channel_id, ref, text, read");
  for (let i = 1; i <= S.activity; i++) { const c = channels[i % channels.length]; row(pick(c.people).id, iso(CLOCK - i * 45_000), ["mention", "reply", "reaction", "dm", "added", "task", "meeting", "call", "missed"][i % 9], c.people[0].id, c.id, String(MSG_BASE + 1 + (i % S.messages)), `Synthetic notification ${i}.`, i % 5 < 3 ? 1 : 0); }
  into("usage", "period, metric, amount");
  row("2026-11-01", "bytes", 12_500_000_000); row("2026-11-01", "av_min", 340); row("2026-11-01", "audio_min", 45);
  into("audit_log", "at, user_id, action, detail");
  row(iso(CLOCK), null, "synthetic.seed", JSON.stringify({ size, seed, note: "Synthetic test data. No real person appears in it." }));
  flush();
  return { statements: out, counts, total: Object.values(counts).reduce((a, b) => a + b, 0) };
}

// ---------------------------------------------------------------- command line
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const flag = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  const size = flag("--size") || "small";
  try {
    const g = generate(size, Number(flag("--seed")) || undefined);
    if (args.includes("--counts")) { console.log(JSON.stringify({ size, total: g.total, tables: g.counts }, null, 1)); process.exit(0); }
    const sql = `-- Synthetic test data for Meet by Kayak (${size}: ${g.total} rows). Made by scripts/seed-synthetic.mjs.\n-- No real person appears in it. Never load it into production.\n${g.statements.join("\n")}\n`;
    const file = flag("--out");
    if (file) { writeFileSync(file, sql); console.error(`${g.total} rows of synthetic data written to ${file} (${size}).`); }
    else process.stdout.write(sql);
  } catch (e) { console.error(e.message); process.exit(2); }
}
