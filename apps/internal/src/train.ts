// Train Kayak AI: Kayak's own approved teaching material, built by staff and used at once.
//
// This extends the Kayak AI memory and answer store (assistant.ts); it does not replace it. Memories are
// one-line facts and the answer store repeats exact questions. Teaching items are fuller: question-and-
// answer pairs, corrections to answers that were actually given, and reference notes, each with a topic
// and an audience. Nothing is used until an administrator other than the author approves it. Approved
// items are handed to Kay and to the portal assistant as preferred source material when they fit the
// question, and the approved set can be exported for a later fine-tuning step. No training job runs here.
import { Hono } from "hono";
import { audit } from "../../../packages/core/src/session";
import { readJson, str } from "../../../packages/core/src/http";
import { cleanItem, mayApprove, mayMove, relevant, teachPrompt, toJsonl, personalData, PII_WHY, TEACH_TOPICS, topicLabel, TeachItem } from "../../../packages/core/src/teach";
import { Env, User, atLeast, uid } from "./env";

type V = { Bindings: Env; Variables: { user: User } };
export const train = new Hono<V>();

train.use("*", async (c, next) => {
  if (!atLeast(c.get("user"), "admin")) return c.json({ error: "Administrators only." }, 403);
  return next();
});

const now = () => new Date().toISOString();
const forVisitors = (i: { status: string; audience: string }) => i.status === "approved" && (i.audience === "visitors" || i.audience === "both");

/**
 * Keeps the website's copy right: an approved item for visitors is written there; anything else is blanked
 * there (its use count stays). Items for staff only never leave the portal's database. Returns "" or why
 * the website could not be updated.
 */
async function syncWebsite(env: Env, i: TeachItem & { updated_at: string }): Promise<string> {
  if (!env.WWW_DB) return forVisitors(i) ? "The website database is not connected to the portal, so Kay does not have this item yet." : "";
  try {
    if (forVisitors(i)) await env.WWW_DB.prepare("INSERT INTO kay_teach (id, kind, topic, question, answer, status, updated_at) VALUES (?1,?2,?3,?4,?5,'approved',?6) ON CONFLICT(id) DO UPDATE SET kind = ?2, topic = ?3, question = ?4, answer = ?5, status = 'approved', updated_at = ?6")
      .bind(i.id, i.kind, i.topic, i.question, i.answer, i.updated_at).run();
    else await env.WWW_DB.prepare("UPDATE kay_teach SET status = 'retired', question = '', answer = '', updated_at = ? WHERE id = ?").bind(i.updated_at, i.id).run();
    return "";
  } catch { return "The website's database does not have the teaching table yet. Publish the website from the deploy workflow, then save this item again."; }
}

/** The approved items that fit a staff question, as a section for the assistant's instructions. Counts the use. */
export async function teachingFor(env: Env, question: string): Promise<string> {
  const { results } = await env.DB.prepare("SELECT id, kind, question, answer, status, audience FROM ai_teach WHERE status = 'approved' AND audience IN ('staff','both') ORDER BY updated_at DESC LIMIT 400").all<any>().catch(() => ({ results: [] as any[] }));
  const picked = relevant(results as any[], question, "staff");
  if (picked.length) await env.DB.batch(picked.map((p: any) => env.DB.prepare("UPDATE ai_teach SET uses = uses + 1, last_used = ? WHERE id = ?").bind(now(), p.id))).catch(() => {});
  return teachPrompt(picked);
}

const administrators = async (env: Env) => (await env.DB.prepare("SELECT COUNT(*) n FROM users WHERE status = 'active' AND role IN ('admin','superadmin')").first<{ n: number }>())?.n || 1;

train.get("/", async (c) => {
  const [{ results }, admins, site] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM ai_teach ORDER BY CASE status WHEN 'draft' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, updated_at DESC LIMIT 1000").all<any>(),
    administrators(c.env),
    c.env.WWW_DB ? c.env.WWW_DB.prepare("SELECT id, uses, last_used, status, answer != '' has_text FROM kay_teach").all<any>().then((r) => r.results).catch(() => null) : Promise.resolve(null),
  ]);
  const onSite = new Map((site || []).map((r: any) => [r.id, r]));
  const items = results.map((r: any) => {
    const w: any = onSite.get(r.id);
    // onWebsite: Kay holds this item's text now. True only for an approved item marked for visitors.
    return { ...r, flagged: !!r.flagged, onWebsite: !!w && w.status === "approved" && !!w.has_text, usesStaff: r.uses, usesVisitors: w?.uses || 0, uses: r.uses + (w?.uses || 0), lastUsed: [r.last_used, w?.last_used].filter(Boolean).sort().pop() || null, topicLabel: topicLabel(r.topic) };
  });
  const count = (f: (i: any) => boolean) => items.filter(f).length;
  return c.json({
    items, topics: TEACH_TOPICS, administrators: admins, me: c.get("user").email, why: PII_WHY,
    readiness: {
      approved: count((i) => i.status === "approved"), drafts: count((i) => i.status === "draft"), retired: count((i) => i.status === "retired"),
      forVisitors: count((i) => forVisitors(i)), forStaff: count((i) => i.status === "approved" && i.audience !== "visitors"),
      topics: TEACH_TOPICS.map(([id, label]) => ({ id, label, approved: count((i) => i.topic === id && i.status === "approved"), drafts: count((i) => i.topic === id && i.status === "draft") })),
    },
    website: { connected: !!c.env.WWW_DB, ready: site !== null },
  });
});

// Answers that were actually given, for a reviewer to correct.
// The portal assistant keeps each colleague's own conversations, so a reviewer picks from their own.
// Kay keeps a visitor's question (personal details removed) for 90 days, and keeps the answer only where
// the visitor rated it. Nothing more is stored for this page.
train.get("/sources", async (c) => {
  const u = c.get("user");
  const mine = await c.env.DB.prepare(`SELECT m.id, m.content answer, m.created_at at,
      (SELECT q.content FROM ai_messages q WHERE q.conv_id = m.conv_id AND q.id < m.id AND q.role = 'user' ORDER BY q.id DESC LIMIT 1) question
    FROM ai_messages m JOIN ai_conversations v ON v.id = m.conv_id WHERE v.user_id = ? AND m.role = 'assistant' ORDER BY m.id DESC LIMIT 30`).bind(u.id).all<any>();
  const w = c.env.WWW_DB;
  const [rated, asked] = w ? await Promise.all([
    w.prepare("SELECT id, at, rating, question, answer FROM kay_feedback WHERE answer != '' ORDER BY rating, id DESC LIMIT 40").all<any>().then((r) => r.results).catch(() => []),
    w.prepare("SELECT id, at, question FROM kay_questions ORDER BY id DESC LIMIT 60").all<any>().then((r) => r.results).catch(() => []),
  ]) : [[], []];
  return c.json({
    assistant: mine.results.filter((r: any) => r.question).map((r: any) => ({ id: `assistant:${r.id}`, at: r.at, question: String(r.question).slice(0, 600), answer: String(r.answer).slice(0, 6000) })),
    kayRated: rated.map((r: any) => ({ id: `kay-rated:${r.id}`, at: r.at, rating: r.rating, question: r.question, answer: r.answer })),
    kayAsked: asked.map((r: any) => ({ id: `kay-asked:${r.id}`, at: r.at, question: r.question })),
  });
});

train.post("/check", async (c) => {
  const b = await readJson<any>(c, 40_000);
  return c.json({ warnings: personalData(str(b.question, 600), str(b.answer, 6000)), why: PII_WHY });
});

train.post("/", async (c) => {
  const u = c.get("user");
  const b = await readJson<any>(c, 60_000);
  const r = cleanItem(b);
  if ("error" in r) return c.json({ error: r.error }, 400);
  // Warn on entry: the item is saved only once the writer has read the warning and says it is not personal data.
  if (r.warnings.length && !b.acknowledge) return c.json({ error: "This looks as if it holds an email address or a phone number.", warnings: r.warnings, why: PII_WHY, code: "PERSONAL_DATA_WARNING" }, 422);
  const f = r.fields, at = now(), flagged = r.warnings.length ? 1 : 0;
  const source = /^(assistant|kay-rated|kay-asked):\d+$/.test(str(b.source, 40)) ? str(b.source, 40) : "written";
  let id = str(b.id, 60), old: any = null;
  if (id) {
    old = await c.env.DB.prepare("SELECT * FROM ai_teach WHERE id = ?").bind(id).first<any>();
    if (!old) return c.json({ error: "No such item." }, 404);
    // An edit makes the editor the author and returns the item to draft, so somebody else approves the new words.
    await c.env.DB.prepare("UPDATE ai_teach SET kind = ?, topic = ?, audience = ?, question = ?, answer = ?, original = ?, flagged = ?, status = 'draft', author = ?, updated_at = ?, approved_by = NULL, approved_at = NULL WHERE id = ?")
      .bind(f.kind, f.topic, f.audience, f.question, f.answer, f.original || "", flagged, u.email, at, id).run();
  } else {
    id = uid();
    await c.env.DB.prepare("INSERT INTO ai_teach (id, kind, topic, audience, status, question, answer, original, source, flagged, author, created_at, updated_at) VALUES (?,?,?,?, 'draft', ?,?,?,?,?,?,?,?)")
      .bind(id, f.kind, f.topic, f.audience, f.question, f.answer, f.original || "", source, flagged, u.email, at, at).run();
  }
  const website = old && old.status === "approved" ? await syncWebsite(c.env, { ...f, id, status: "draft", author: u.email, updated_at: at }) : "";
  await audit(c, c.env.DB, u.id, old ? "train.item_edited" : "train.item_written", { id, kind: f.kind, topic: f.topic, audience: f.audience, ...(flagged ? { personal_data_warning: "acknowledged" } : {}) });
  return c.json({ id, status: "draft", flagged: !!flagged, website });
});

async function move(c: any, to: "approved" | "retired" | "draft") {
  const u: User = c.get("user");
  const i = await c.env.DB.prepare("SELECT * FROM ai_teach WHERE id = ?").bind(c.req.param("id")).first();
  if (!i) return c.json({ error: "No such item." }, 404);
  if (!mayMove(i.status, to)) return c.json({ error: to === "approved" ? "Only a draft can be approved." : to === "retired" ? "This item is already retired." : "Only a retired item can be reopened." }, 409);
  const at = now();
  let self = false;
  if (to === "approved") {
    const b = await readJson<any>(c, 1024);
    const ok = mayApprove(i, u.email, await administrators(c.env));
    if (!ok.ok) return c.json({ error: ok.why }, 403);
    // A flagged item needs the approver to confirm they have read it and it holds no personal data.
    if (i.flagged && !b.confirm) return c.json({ error: "The check found what looks like an email address or a phone number in this item. Read it, then confirm it is not personal data.", warnings: personalData(i.question, i.answer), why: PII_WHY, code: "PERSONAL_DATA_WARNING" }, 409);
    self = ok.self;
    await c.env.DB.prepare("UPDATE ai_teach SET status = 'approved', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?").bind(u.email, at, at, i.id).run();
  } else if (to === "retired") await c.env.DB.prepare("UPDATE ai_teach SET status = 'retired', retired_by = ?, retired_at = ?, updated_at = ? WHERE id = ?").bind(u.email, at, at, i.id).run();
  else await c.env.DB.prepare("UPDATE ai_teach SET status = 'draft', approved_by = NULL, approved_at = NULL, updated_at = ? WHERE id = ?").bind(at, i.id).run();
  const website = await syncWebsite(c.env, { ...i, status: to, updated_at: at });
  await audit(c, c.env.DB, u.id, `train.item_${to === "draft" ? "reopened" : to}`, { id: i.id, topic: i.topic, audience: i.audience, ...(self ? { approved_own_item: "the portal has one administrator" } : {}), ...(to === "approved" && i.flagged ? { personal_data_warning: "confirmed by the approver" } : {}) });
  return c.json({ ok: true, status: to, website });
}
train.post("/:id/approve", (c) => move(c, "approved"));
train.post("/:id/retire", (c) => move(c, "retired"));
train.post("/:id/reopen", (c) => move(c, "draft"));

// The approved set in the common chat fine-tuning shape (one JSON object per line, each with "messages").
// Fine-tuning itself is a later step that needs a model host and a budget; this only prepares the material.
train.get("/export.jsonl", async (c) => {
  const a = c.req.query("audience");
  const who = a === "visitors" || a === "staff" ? a : "all";
  const { results } = await c.env.DB.prepare("SELECT kind, question, answer, status, audience FROM ai_teach WHERE status = 'approved' ORDER BY topic, created_at").all<any>();
  const items = (results as any[]).filter((i) => who === "all" || i.audience === "both" || i.audience === who);
  await audit(c, c.env.DB, c.get("user").id, "train.exported", { audience: who, items: items.length });
  return new Response(toJsonl(items), { headers: { "Content-Type": "application/jsonl; charset=utf-8", "Content-Disposition": `attachment; filename="kayak-teaching-${who}-${now().slice(0, 10)}.jsonl"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "X-Items": String(items.length) } });
});
