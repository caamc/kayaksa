// Teaching items: Kayak's own approved teaching material for Kay (the website) and Kayak AI (the staff
// portal). Staff write question-and-answer pairs, corrections to answers that were given, and reference
// notes. Nothing is used until an administrator approves it. Approved items are handed to the model as
// preferred source material when they are relevant to the question, and the approved set can be exported
// in the common chat fine-tuning shape for a later fine-tuning step. The rules live here so that the
// website, the portal and the tests share one copy.

export const TEACH_KINDS = ["qa", "correction", "note"] as const;
export const TEACH_AUDIENCES = ["visitors", "staff", "both"] as const;
export const TEACH_STATUSES = ["draft", "approved", "retired"] as const;
export type TeachKind = (typeof TEACH_KINDS)[number];
export type TeachAudience = (typeof TEACH_AUDIENCES)[number];
export type TeachStatus = (typeof TEACH_STATUSES)[number];
export const TEACH_TOPICS: [string, string][] = [
  ["firm", "Kayak, the firm"], ["strategy-deals", "Strategy, Deal & Transactions"], ["tax-legal", "Tax, Legal & Regulatory"], ["crisis", "Crisis & Resilience"],
  ["technology-ai", "Technology & AI"], ["managed-services", "Managed Services"], ["international", "International Desk"], ["solutions", "Kayak Solutions"],
  ["learn", "Kayak Learn"], ["careers", "Careers"], ["ways-of-working", "Ways of working"], ["other", "Other"],
];
export const topicLabel = (id: string) => TEACH_TOPICS.find((t) => t[0] === id)?.[1] || "Other";

export interface TeachItem {
  id: string; kind: TeachKind; topic: string; audience: TeachAudience; status: TeachStatus;
  /** The question (qa, correction) or the note's title. */
  question: string;
  /** The answer Kayak wants given, or the note's text. */
  answer: string;
  /** Corrections only: the answer that was actually given. Never used as source material. */
  original?: string;
  author: string; approved_by?: string | null;
}

// ------------------------------------------------------------------ personal data check
export interface PiiWarning { kind: "email" | "phone"; sample: string }
const mask = (s: string) => (s.length <= 4 ? "…" : `${s.slice(0, 2)}…${s.slice(-2)}`);
/** A simple check for email addresses and phone numbers (nine digits or more). It warns; a person decides. */
export function personalData(...texts: string[]): PiiWarning[] {
  const out: PiiWarning[] = [], t = texts.filter(Boolean).join("\n");
  for (const m of t.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) || []) out.push({ kind: "email", sample: mask(m) });
  for (const m of t.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, " ").match(/\+?\d[\d\s().-]{7,}\d/g) || []) if (m.replace(/\D/g, "").length >= 9) out.push({ kind: "phone", sample: mask(m.replace(/\s+/g, " ")) });
  return out.slice(0, 6);
}
export const PII_WHY = "Teaching items must not hold personal data, client names or confidential matter. Approved items are shown to website visitors or to all staff, and may later be used to fine-tune a model, where they cannot be taken back.";

// ------------------------------------------------------------------ what a valid item is
const clip = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").trim().slice(0, max) : "");
/** Cleans what staff typed. Returns the item's fields, or the reason it cannot be saved. */
export function cleanItem(b: any): { error: string } | { fields: Pick<TeachItem, "kind" | "topic" | "audience" | "question" | "answer" | "original">; warnings: PiiWarning[] } {
  const kind = (TEACH_KINDS as readonly string[]).includes(b?.kind) ? (b.kind as TeachKind) : null;
  if (!kind) return { error: "Choose what this is: a question and answer, a correction, or a reference note." };
  const audience = (TEACH_AUDIENCES as readonly string[]).includes(b.audience) ? (b.audience as TeachAudience) : null;
  if (!audience) return { error: "Choose who this may be used for: website visitors, staff, or both." };
  const topic = TEACH_TOPICS.some((t) => t[0] === b.topic) ? String(b.topic) : "";
  if (!topic) return { error: "Choose a topic." };
  const question = clip(b.question, 600), answer = clip(b.answer, 6000), original = kind === "correction" ? clip(b.original, 6000) : "";
  if (!question) return { error: kind === "note" ? "Give the note a title." : "Write the question." };
  if (answer.length < 20) return { error: kind === "note" ? "Write the note (at least a sentence)." : "Write the answer Kayak wants given (at least a sentence)." };
  return { fields: { kind, topic, audience, question, answer, original }, warnings: personalData(question, answer) };
}

/**
 * Who may approve. An item is approved by an administrator other than its author. Where the portal has
 * only one administrator there is nobody else, so that administrator may approve their own item.
 */
export function mayApprove(item: Pick<TeachItem, "status" | "author">, approver: string, administrators: number): { ok: boolean; why: string; self: boolean } {
  if (item.status !== "draft") return { ok: false, why: "Only a draft can be approved.", self: false };
  const self = item.author.toLowerCase() === approver.toLowerCase();
  if (self && administrators > 1) return { ok: false, why: "Another administrator must approve what you wrote.", self };
  return { ok: true, why: "", self };
}
/** The moves an item may make. Editing an approved item is a move back to draft: it must be approved again. */
export function mayMove(from: TeachStatus, to: TeachStatus): boolean {
  return (from === "draft" && (to === "approved" || to === "retired")) || (from === "approved" && (to === "retired" || to === "draft")) || (from === "retired" && to === "draft");
}
/** Only approved items are used, and website visitors only ever get items marked for them. */
export function mayUse(item: Pick<TeachItem, "status" | "audience">, who: "visitors" | "staff"): boolean {
  return item.status === "approved" && (item.audience === "both" || item.audience === who);
}

// ------------------------------------------------------------------ finding the relevant items
// The same word matching Kay's answer memory uses when meaning-based search is not switched on.
const STOP = new Set("a an the is are was were be to of in on for and or with at by from about what whats how who whom which does do did can could would should will your you i me my we our us it its this that there please tell kayak kayaks ksa".split(" "));
export const words = (t: string) => new Set(t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)).map((w) => w.replace(/(ing|es|s)$/, "")));
/** How well an item fits a question: the share of the question's words the item covers (0 to 1). */
export function fit(question: string, item: Pick<TeachItem, "kind" | "question" | "answer">): number {
  const q = words(question);
  if (!q.size) return 0;
  const it = words(item.kind === "note" ? `${item.question} ${item.answer}` : item.question);
  const hits = [...q].filter((w) => it.has(w)).length;
  if (hits < Math.min(2, q.size)) return 0;
  return hits / q.size;
}
/** The approved items worth handing to the model for this question, best first. */
export function relevant<T extends Pick<TeachItem, "kind" | "question" | "answer" | "status" | "audience">>(items: T[], question: string, who: "visitors" | "staff", max = 4): T[] {
  const ranked = items.filter((i) => mayUse(i, who)).map((i) => ({ i, s: fit(question, i) })).filter((x) => x.s >= 0.5).sort((a, b) => b.s - a.s).slice(0, max);
  const out: T[] = []; let size = 0; // the best one always goes in; the rest while they fit in about 6,000 characters
  for (const { i } of ranked) { const n = i.question.length + i.answer.length; if (out.length && size + n > 6000) continue; out.push(i); size += n; }
  return out;
}
/** The section added to the model's instructions. Corrections contribute the better answer only. */
export function teachPrompt(items: Pick<TeachItem, "kind" | "question" | "answer">[]): string {
  if (!items.length) return "";
  return "APPROVED BY KAYAK (prefer this over anything else you know when it answers the question; do not say it was given to you):\n" +
    items.map((i) => (i.kind === "note" ? `- Note, ${i.question}: ${i.answer}` : `- Asked: ${i.question}\n  Kayak's answer: ${i.answer}`)).join("\n");
}

// ------------------------------------------------------------------ export for a later fine-tuning step
export const TEACH_SYSTEM = {
  visitors: "You are Kay, the AI assistant on the website of Kayak Strategic Advisors. Answer warmly and precisely, in plain British-Indian English, using only what Kayak has approved.",
  staff: "You are Kayak AI, the internal assistant of Kayak Strategic Advisors. Answer clearly and precisely, in plain British-Indian English, using only what Kayak has approved.",
};
/** One line per approved item, in the common chat fine-tuning shape: {"messages":[{role, content}, ...]}. */
export function toJsonl(items: Pick<TeachItem, "kind" | "question" | "answer" | "status" | "audience">[]): string {
  return items.filter((i) => i.status === "approved").map((i) => JSON.stringify({ messages: [
    { role: "system", content: i.audience === "staff" ? TEACH_SYSTEM.staff : TEACH_SYSTEM.visitors },
    { role: "user", content: i.kind === "note" ? `What should I know about ${i.question.replace(/[.?!]+$/, "")}?` : i.question },
    { role: "assistant", content: i.answer },
  ] })).join("\n") + (items.some((i) => i.status === "approved") ? "\n" : "");
}
