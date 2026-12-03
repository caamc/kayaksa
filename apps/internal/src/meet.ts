// Kayak Meet in the staff portal: schedule meetings, issue signed invitation links, email invitations,
// and review attendance, transcripts, minutes, recordings, feedback and the improvement log.
//
// Who sees what follows the rule Meet itself uses (packages/core/src/meetaccess.ts):
//   - A way in is given only to someone who could join: a host link to the host or whoever scheduled the
//     meeting, a member link to staff who are invited or whom the meeting's class lets in, nothing otherwise.
//   - Attendance, transcript, minutes, recordings and feedback are for the host, whoever scheduled the
//     meeting, and invited staff.
//   - Administrators get no way in and none of that because they are administrators. They keep a plain
//     view for running the service: title, host, time and counts. The title of a Highly confidential
//     meeting is withheld from them too.
import { Hono } from "hono";
import { audit } from "../../../packages/core/src/session";
import { readJson, str } from "../../../packages/core/src/http";
import { mailEnabled, mailHtml, sendMail } from "../../../packages/core/src/mail";
import { signMeet, newRoomId, type MeetRole } from "../../../packages/core/src/meettoken";
import { decideAccess, accessFacts, accessOf, defaultAccess, isAccess, isParty, mayJoin, hostOf, ACCESS_LABEL, type Decision } from "../../../packages/core/src/meetaccess";
import { meetUrl, siteOrigin, PRODUCTION } from "../../../packages/core/src/site";
import { containerOf, downloadHeaders, endedNote, fileOf, REC_HEAD } from "../../../packages/core/src/recording";
import { Env, User, atLeast } from "./env";

type V = { Bindings: Env; Variables: { user: User } };
export const meet = new Hono<V>();
const DAY = 86_400_000;

const db = (c: any): D1Database => {
  if (!c.env.MEET_DB) throw Object.assign(new Error("Kayak Meet is not connected to the portal yet. It will be after the next deploy."), { status: 503 });
  return c.env.MEET_DB;
};
const key = (c: any): string => {
  if (!c.env.MEET_SIGNING_KEY) throw Object.assign(new Error("Kayak Meet's signing key is missing. Run the deploy workflow once with meet included."), { status: 503 });
  return c.env.MEET_SIGNING_KEY;
};
const same = (a: unknown, b: unknown) => !!a && String(a).trim().toLowerCase() === String(b || "").trim().toLowerCase();
/** The host, or whoever scheduled the meeting. Being an administrator is not on this list. */
const owns = (u: User, m: any) => m.created_by === u.id || same(m.host_email, u.email);
const staff = (u: User) => ({ email: u.email, kind: "employee" as const });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** How this staff user stands towards a meeting, with their own account and no link: the rule Meet uses. */
async function standing(c: any, m: any, u: User): Promise<Decision> {
  const f = await accessFacts(db(c), m, { email: u.email });
  return decideAccess(m, f.parent, { account: staff(u), inConversation: f.inConversation, host: f.host });
}
/**
 * This person's way in to a meeting, or null when they have none. The host or whoever scheduled it gets
 * a host link; other staff a member link, and only where they could join with their own account. Links
 * last 12 hours (the page makes a fresh one each time it is opened). No link opens a Highly confidential
 * meeting: its people go through single sign-on into Meet and join as themselves.
 */
async function staffLink(c: any, m: any, u: User, d: Decision) {
  const owner = owns(u, m);
  if (!owner && !mayJoin(d)) return null;
  if (d.access === "confidential") return `/sso/meet?next=${encodeURIComponent("/" + m.id)}`;
  const role: MeetRole = owner ? "host" : "member";
  const t = await signMeet(key(c), { r: m.id, role, n: u.name || u.email, e: u.email, x: Date.now() + 12 * 3_600_000 });
  return `${meetUrl(c.env)}/${m.id}?t=${t}`;
}
async function guestLink(c: any, m: any, email?: string) {
  const until = Math.max(Date.now(), m.starts_at ? Date.parse(m.starts_at) : 0) + 14 * DAY;
  const t = await signMeet(key(c), { r: m.id, role: "guest", e: email, x: until });
  return `${meetUrl(c.env)}/${m.id}?t=${t}`;
}
/** What anyone who may see a meeting in a list is shown. `restricted`: an administrator's plain view of a meeting they could not join. */
const card = (m: any, restricted = false) => ({
  id: m.id, title: restricted && accessOf(m.access) === "confidential" ? null : m.title, kind: m.kind, access: accessOf(m.access), status: m.status,
  starts_at: m.starts_at, duration_min: m.duration_min, host_name: m.host_name, started_at: m.started_at, ended_at: m.ended_at, peak: m.peak, ...(restricted ? { restricted: true } : {}),
});

meet.get("/", async (c) => {
  const u = c.get("user");
  const D = db(c);
  const now = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const [up, recent, stats, chans] = await D.batch<any>([
    D.prepare("SELECT * FROM meetings WHERE status IN ('scheduled','live') AND kind != 'call' AND (starts_at IS NULL OR starts_at >= ? OR status = 'live') ORDER BY COALESCE(starts_at, created_at) LIMIT 400").bind(now),
    D.prepare("SELECT * FROM meetings WHERE status = 'ended' AND kind != 'call' ORDER BY ended_at DESC LIMIT 300"),
    D.prepare("SELECT COUNT(*) n, ROUND(AVG(overall),2) avg FROM feedback WHERE at >= ?").bind(new Date(Date.now() - 30 * DAY).toISOString()),
    D.prepare("SELECT cm.channel_id FROM channel_members cm JOIN members mb ON mb.id = cm.member_id WHERE mb.email = ? AND mb.status = 'active'").bind(u.email),
  ]);
  // A meeting is listed for someone who could join it. Administrators also see the rest, as a plain card.
  const mine = new Set(chans.results.map((r: any) => r.channel_id));
  const hosts = new Map<string, Awaited<ReturnType<typeof hostOf>>>();
  const admin = atLeast(u, "admin");
  const seen = async (rows: any[], max: number) => {
    const out: ReturnType<typeof card>[] = [];
    for (const m of rows) {
      if (out.length >= max) break;
      let d: Decision;
      if (m.parent_id) d = await standing(c, m, u);
      else {
        if (accessOf(m.access) === "org" && !hosts.has(m.host_email)) hosts.set(m.host_email, await hostOf(D, m.host_email));
        d = decideAccess(m, null, { account: staff(u), inConversation: !!m.channel_id && mine.has(m.channel_id), host: hosts.get(m.host_email) });
      }
      if (owns(u, m) || mayJoin(d)) out.push(card(m)); else if (admin) out.push(card(m, true));
    }
    return out;
  };
  return c.json({ upcoming: await seen(up.results, 50), recent: await seen(recent.results, 30), feedback: stats.results[0] });
});

meet.post("/", async (c) => {
  const u = c.get("user");
  const b = await readJson<any>(c, 8192);
  const title = str(b.title, 140) || "Kayak meeting";
  const kind = ["meeting", "client", "webinar"].includes(b.kind) ? b.kind : "meeting";
  const starts = b.startsAt ? new Date(b.startsAt) : null;
  if (starts && isNaN(+starts)) return c.json({ error: "Check the date and time." }, 400);
  if (b.access !== undefined && b.access !== "" && !isAccess(b.access)) return c.json({ error: "Choose who can join: Open, Organisation, Private or Highly confidential." }, 400);
  const access = isAccess(b.access) ? b.access : defaultAccess(kind);
  const invitees = (Array.isArray(b.invitees) ? b.invitees : String(b.invitees || "").split(/[\s,;]+/)).map((e: string) => e.trim().toLowerCase()).filter((e: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)).slice(0, 50);
  const id = newRoomId();
  await db(c).prepare("INSERT INTO meetings (id, title, kind, host_email, host_name, starts_at, duration_min, lobby, invitees, status, created_by, created_at, access) VALUES (?,?,?,?,?,?,?,?,?,'scheduled',?,?,?)")
    .bind(id, title, kind, u.email, u.name || u.email, starts ? starts.toISOString() : null, Math.min(480, Math.max(15, Number(b.duration) || 30)), kind === "client" || b.lobby ? 1 : 0, JSON.stringify(invitees), u.id, new Date().toISOString(), access).run();
  // The title of a Highly confidential meeting stays out of the portal's audit log, which administrators read.
  await audit(c, c.env.DB, u.id, "meet.created", { id, ...(access === "confidential" ? {} : { title }), kind, access, invitees: invitees.length });
  return c.json({ id });
});

meet.get("/:id", async (c) => {
  const u = c.get("user");
  const D = db(c);
  const id = c.req.param("id");
  const m = await D.prepare("SELECT * FROM meetings WHERE id = ?").bind(id).first<any>();
  if (!m) return c.json({ error: "Meeting not found." }, 404);
  const d = await standing(c, m, u);
  const owner = owns(u, m), join = owner || mayJoin(d), party = owner || isParty(d), access = d.access;
  // Highly confidential: every look, allowed or refused, is kept with its reason (never the title).
  if (access === "confidential") await audit(c, c.env.DB, u.id, "meet.access", { room: id, access, outcome: join ? d.outcome : "R", reason: owner && !mayJoin(d) ? "creator" : d.reason, at: "portal" });
  // Someone who could not join is told nothing, not even that the meeting exists. An administrator is shown
  // what running the service needs and no more: no way in, no names, nothing that was said.
  if (!join && !atLeast(u, "admin")) return c.json({ error: "Meeting not found." }, 404);
  if (!join) {
    const n = await D.batch<any>([
      D.prepare("SELECT COUNT(*) n FROM attendance WHERE meeting_id = ?").bind(id),
      D.prepare("SELECT COUNT(*) n FROM transcript WHERE meeting_id = ?").bind(id),
      D.prepare("SELECT COUNT(*) n FROM recordings WHERE meeting_id = ?").bind(id),
      D.prepare("SELECT COUNT(*) n FROM feedback WHERE meeting_id = ?").bind(id),
    ]);
    return c.json({
      meeting: { ...card(m, true), invitees: [] }, restricted: true, manage: false, owner: false, party: false, accessLabel: ACCESS_LABEL[access], links: { mine: null, guest: null, staff: null },
      counts: { invited: JSON.parse(m.invitees || "[]").length, attended: n[0].results[0]?.n || 0, transcript: n[1].results[0]?.n || 0, recordings: n[2].results[0]?.n || 0, feedback: n[3].results[0]?.n || 0 },
      attendance: [], transcript: [], minutes: null, recordings: [], feedback: [],
    });
  }
  const none = { results: [] as any[] };
  const [att, tr, mi, rec, fb] = party ? await D.batch<any>([
    D.prepare("SELECT name, email, role, joined_at, left_at FROM attendance WHERE meeting_id = ? ORDER BY id").bind(id),
    // `at` is when a line was spoken, so this reads in spoken order. (Only columns Meet has always had are
    // named here, so the portal can be published before or after Meet's own database change.)
    D.prepare("SELECT at, speaker, text, text_en, lang FROM transcript WHERE meeting_id = ? ORDER BY at, id LIMIT 5000").bind(id),
    D.prepare("SELECT summary, created_at FROM minutes WHERE meeting_id = ?").bind(id),
    // Every column, so this page works whether or not Meet's newest columns (how it ended, its type) are there yet.
    D.prepare("SELECT * FROM recordings WHERE meeting_id = ? ORDER BY started_at").bind(id),
    D.prepare("SELECT name, role, overall, audio, video, ease, issues, comment, at FROM feedback WHERE meeting_id = ? ORDER BY id").bind(id),
  ]) : [none, none, none, none, none];
  return c.json({
    meeting: party ? { ...m, access, invitees: JSON.parse(m.invitees || "[]") } : { ...card(m), invitees: [] }, manage: owner, owner, party, accessLabel: ACCESS_LABEL[access],
    // No guest link for a Highly confidential meeting: nobody joins it on a link.
    links: { mine: await staffLink(c, m, u, d), guest: owner && access !== "confidential" ? await guestLink(c, m) : null, staff: `${meetUrl(c.env)}/${m.id}` },
    attendance: att.results, transcript: tr.results, minutes: mi.results[0] || null, recordings: rec.results.map(recordingView), feedback: fb.results,
  });
});

// Who may join: set by the host or whoever scheduled the meeting, and only before it starts.
meet.post("/:id/access", async (c) => {
  const u = c.get("user");
  const m = await db(c).prepare("SELECT * FROM meetings WHERE id = ?").bind(c.req.param("id")).first<any>();
  if (!m || !owns(u, m)) return c.json({ error: "Only the host can change who can join." }, 403);
  if (m.status !== "scheduled") return c.json({ error: m.status === "live" ? "This meeting has already started, so who can join can't be changed now." : "This meeting is over." }, 409);
  const b = await readJson<any>(c, 512);
  if (!isAccess(b.access)) return c.json({ error: "Choose who can join: Open, Organisation, Private or Highly confidential." }, 400);
  const was = accessOf(m.access);
  if (b.access !== was) {
    await db(c).prepare("UPDATE meetings SET access = ? WHERE id = ? AND status = 'scheduled'").bind(b.access, m.id).run();
    await audit(c, c.env.DB, u.id, "meet.access_changed", { id: m.id, from: was, to: b.access });
  }
  return c.json({ ok: true, access: b.access });
});

meet.post("/:id/invite", async (c) => {
  const u = c.get("user");
  const m = await db(c).prepare("SELECT * FROM meetings WHERE id = ?").bind(c.req.param("id")).first<any>();
  if (!m || !owns(u, m)) return c.json({ error: "Only the host can send invitations." }, 403);
  if (!mailEnabled(c.env)) return c.json({ error: "Email is not set up yet (RESEND_API_KEY). Copy the guest link and send it yourself." }, 503);
  const list: string[] = JSON.parse(m.invitees || "[]");
  if (!list.length) return c.json({ error: "Add invitees to the meeting first." }, 400);
  const when = m.starts_at ? new Date(m.starts_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "full", timeStyle: "short" }) + " IST" : "now";
  // The title and the sender's name are people's own words: escaped before they go into the email's HTML.
  // A Highly confidential meeting has no personal links: each invited person signs in to Meet as themselves.
  const closed = accessOf(m.access) === "confidential";
  let sent = 0;
  const failed: string[] = [];
  for (const e of list) {
    const link = e.endsWith("@kayaksa.com") || closed ? `${meetUrl(c.env)}/${m.id}` : await guestLink(c, m, e);
    const intro = `${esc(u.name || u.email)} invites you to <b>${esc(m.title)}</b> on Kayak Meet.<br><br><b>When:</b> ${when}<br><b>Length:</b> ${m.duration_min} minutes<br><br>Open the link in Chrome, Edge, Safari or Firefox on a computer or phone; nothing to install. Audio and video are encrypted.${e.endsWith("@kayaksa.com") ? "<br><br>Kayak colleagues: open the meeting from Kayak Meet in the internal portal to join with your own link." : closed ? "<br><br>This meeting is Highly confidential. Sign in to Meet by Kayak with this email address to join; the link alone does not open it." : ""}`;
    // sendMail answers { sent, error }: count an invitation only when the email provider accepted it.
    const r = await sendMail(c.env, e, `Invitation: ${m.title}`, mailHtml({ site: "MEET", title: m.title, intro, action: { label: "Join the meeting", url: e.endsWith("@kayaksa.com") ? `${siteOrigin(c.env.SITE_URL, PRODUCTION.internal)}/app#/meet/${m.id}` : link }, outro: closed ? "Only the people invited can join, each signed in to their own account." : "This link is personal to you. Please don't forward it." }));
    if (r.sent) sent++; else failed.push(e);
  }
  await audit(c, c.env.DB, u.id, "meet.invited", { id: m.id, sent, failed: failed.length });
  if (!sent) return c.json({ error: "None of the invitations could be sent. Copy the guest link and send it yourself.", sent, failed }, 502);
  return c.json({ ok: true, sent, failed });
});

meet.post("/:id/cancel", async (c) => {
  const u = c.get("user");
  const m = await db(c).prepare("SELECT * FROM meetings WHERE id = ?").bind(c.req.param("id")).first<any>();
  // Cancelling shows nothing of a meeting and gives no way in, so an administrator may still do it (a host who has left).
  if (!m || !(owns(u, m) || atLeast(u, "admin"))) return c.json({ error: "Only the host can cancel this meeting." }, 403);
  // Only a meeting that has not started can be cancelled. One in progress is ended from inside the meeting,
  // and one that has finished keeps its record (attendance, transcript, minutes, recordings).
  if (m.status !== "scheduled") return c.json({ error: m.status === "live" ? "This meeting is in progress. End it from inside the meeting." : m.status === "cancelled" ? "This meeting is already cancelled." : "This meeting has finished, so it can't be cancelled. Its record is kept." }, 409);
  await db(c).prepare("UPDATE meetings SET status = 'cancelled' WHERE id = ? AND status = 'scheduled'").bind(m.id).run();
  await audit(c, c.env.DB, u.id, "meet.cancelled", { id: m.id });
  return c.json({ ok: true });
});

meet.get("/:id/rec/:rid", async (c) => {
  const u = c.get("user");
  const D = db(c);
  const m = await D.prepare("SELECT * FROM meetings WHERE id = ?").bind(c.req.param("id")).first<any>();
  // A recording is what was said: for the host, whoever scheduled the meeting, and invited staff. Nobody else.
  if (!m || !(owns(u, m) || isParty(await standing(c, m, u)))) return c.json({ error: "Only the host and the people invited can download recordings." }, 403);
  const r = await D.prepare("SELECT * FROM recordings WHERE id = ? AND meeting_id = ? AND status = 'ready'").bind(c.req.param("rid"), m.id).first<any>();
  if (!r || !c.env.MEET_REC) return c.json({ error: "Recording not found." }, 404);
  // The type and the extension come from what the file is: recorded when it was closed or, for a recording
  // made before that was kept, read now from its first bytes. (Safari records MP4; older recordings were
  // all named .webm.) A file that is neither is handed over as a plain file, never as a video it is not.
  let kind = r.container || "";
  if (!kind) { const head = await c.env.MEET_REC.get(r.r2_key, { range: { offset: 0, length: REC_HEAD } }); kind = containerOf(head ? await head.arrayBuffer() : null); }
  const o = await c.env.MEET_REC.get(r.r2_key);
  if (!o) return c.json({ error: "Recording not found." }, 404);
  await audit(c, c.env.DB, u.id, "meet.recording_downloaded", { id: m.id, recording: r.id });
  return new Response(o.body, { headers: downloadHeaders(kind, m.title, r.started_at) });
});

/** A recording as the portal lists it: what it is, and plainly how it ended. Never the storage details. */
const recordingView = (r: any) => ({ id: r.id, size: r.size, by_name: r.by_name, started_at: r.started_at, ended_at: r.ended_at, status: r.status, type: r.container ? fileOf(r.container).label : "", ended: endedNote(r), checksum: r.checksum || "" });

// ---------------------------------------------------------------- feedback and improvement log (admins)
meet.get("/x/quality", async (c) => {
  if (!atLeast(c.get("user"), "admin")) return c.json({ error: "Administrators only." }, 403);
  const D = db(c);
  const since = new Date(Date.now() - 90 * DAY).toISOString();
  const [agg, issues, recent, imp] = await D.batch([
    D.prepare("SELECT COUNT(*) n, ROUND(AVG(overall),2) overall, ROUND(AVG(audio),2) audio, ROUND(AVG(video),2) video, ROUND(AVG(ease),2) ease FROM feedback WHERE at >= ?").bind(since),
    D.prepare("SELECT j.value issue, COUNT(*) n FROM feedback, json_each(feedback.issues) j WHERE at >= ? GROUP BY j.value ORDER BY n DESC").bind(since),
    D.prepare("SELECT f.overall, f.issues, f.comment, f.stats, f.at, m.title, m.access, m.host_email, m.invitees, m.created_by FROM feedback f LEFT JOIN meetings m ON m.id = f.meeting_id ORDER BY f.id DESC LIMIT 40"),
    D.prepare("SELECT * FROM improvements ORDER BY CASE status WHEN 'proposed' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, id DESC LIMIT 100"),
  ]);
  // Feedback is about the product, but it names its meeting: the title of a Highly confidential one is left out
  // unless the reader is its host or was invited.
  const u = c.get("user");
  const named = (f: any) => accessOf(f.access) !== "confidential" || owns(u, f) || isParty(decideAccess(f, null, { account: staff(u) }));
  return c.json({ summary: agg.results[0], issues: issues.results, recent: recent.results.map(({ access, host_email, invitees, created_by, ...f }: any) => (named({ access, host_email, invitees, created_by }) ? f : { ...f, title: null, withheld: true })), improvements: imp.results });
});

// Turns recent feedback into proposed improvements. Nothing changes until an administrator approves.
meet.post("/x/improvements/draft", async (c) => {
  const u = c.get("user");
  if (!atLeast(u, "admin")) return c.json({ error: "Administrators only." }, 403);
  const D = db(c);
  const { results } = await D.prepare("SELECT overall, audio, video, ease, issues, comment, stats FROM feedback WHERE at >= ? ORDER BY id DESC LIMIT 300").bind(new Date(Date.now() - 30 * DAY).toISOString()).all<any>();
  if (results.length < 3) return c.json({ error: "Not enough feedback yet. Proposals need at least three responses from the last 30 days." }, 400);
  let items: { title: string; detail: string; evidence: string }[] = [];
  if (c.env.AI) {
    const r: any = await c.env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast" as any, {
      messages: [
        { role: "system", content: "You improve Kayak Meet, a browser video-meeting product. From user feedback, propose at most 5 concrete, testable product improvements, ordered by impact. Reply with JSON only: {\"items\":[{\"title\":\"...\",\"detail\":\"what to change and how to measure it\",\"evidence\":\"which feedback supports it, with counts\"}]}. Use British English. Do not invent feedback." },
        { role: "user", content: JSON.stringify(results).slice(0, 40_000) },
      ],
      max_tokens: 1200,
    } as any);
    try { const t = String(r?.response || ""); items = JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)).items || []; } catch {}
  }
  if (!items.length) {
    // Without AI: rank the issues people reported.
    const count: Record<string, number> = {};
    for (const f of results) for (const i of JSON.parse(f.issues || "[]")) count[i] = (count[i] || 0) + 1;
    items = Object.entries(count).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([i, n]) => ({ title: `Reduce "${i}"`, detail: `Investigate and fix the causes of "${i}", then compare its rate in the next 30 days.`, evidence: `${n} of ${results.length} responses in the last 30 days.` }));
  }
  const now = new Date().toISOString();
  for (const it of items.slice(0, 5)) await D.prepare("INSERT INTO improvements (created_at, title, detail, evidence) VALUES (?,?,?,?)").bind(now, str(it.title, 160), str(it.detail, 1500), str(it.evidence, 800)).run();
  await audit(c, c.env.DB, u.id, "meet.improvements_drafted", { count: items.length });
  return c.json({ ok: true, count: items.length });
});

meet.post("/x/improvements/:id", async (c) => {
  const u = c.get("user");
  if (!atLeast(u, "admin")) return c.json({ error: "Administrators only." }, 403);
  const b = await readJson<any>(c, 1024);
  if (!["approved", "rejected", "done"].includes(b.status)) return c.json({ error: "Bad status." }, 400);
  await db(c).prepare("UPDATE improvements SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?").bind(b.status, u.email, new Date().toISOString(), Number(c.req.param("id"))).run();
  await audit(c, c.env.DB, u.id, "meet.improvement_" + b.status, { id: c.req.param("id") });
  return c.json({ ok: true });
});
