// Unit tests for the teaching-item rules (packages/core/src/teach.ts): what a valid item is, who may
// approve it, who it may be used for, how relevant items are found, the personal-data warning and the
// fine-tuning export. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { tmpdir } from "node:os";
import { join } from "node:path";

const out = join(tmpdir(), `teach-${process.pid}.mjs`);
buildSync({ entryPoints: [new URL("../../packages/core/src/teach.ts", import.meta.url).pathname], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
const T = await import(out);

const item = (o = {}) => ({ id: "1", kind: "qa", topic: "firm", audience: "both", status: "approved", question: "How does Kayak scope a vendor risk review?", answer: "Kayak starts with a two-page scoping note that sets the approach, the team and the timeline.", author: "a@kayaksa.com", ...o });

test("an item needs a kind, a topic, an audience, a question and a real answer", () => {
  const good = { kind: "qa", topic: "firm", audience: "visitors", question: "  What is Confluence?  ", answer: "Confluence is Kayak's monthly magazine on strategy and risk." };
  const r = T.cleanItem(good);
  assert.equal(r.fields.question, "What is Confluence?");
  assert.deepEqual(r.warnings, []);
  assert.match(T.cleanItem({ ...good, kind: "essay" }).error, /Choose what this is/);
  assert.match(T.cleanItem({ ...good, audience: "everyone" }).error, /who this may be used for/);
  assert.match(T.cleanItem({ ...good, topic: "gossip" }).error, /Choose a topic/);
  assert.match(T.cleanItem({ ...good, question: " " }).error, /Write the question/);
  assert.match(T.cleanItem({ ...good, answer: "Too short." }).error, /at least a sentence/);
  assert.match(T.cleanItem({ ...good, kind: "note", question: "" }).error, /title/);
  // The answer that was given is kept only for a correction.
  assert.equal(T.cleanItem({ ...good, original: "An old answer." }).fields.original, "");
  assert.equal(T.cleanItem({ ...good, kind: "correction", original: "An old answer." }).fields.original, "An old answer.");
  assert.equal(T.cleanItem({ ...good, answer: "x".repeat(9000) }).fields.answer.length, 6000);
});

test("the personal-data check warns about email addresses and phone numbers, and not about ordinary numbers", () => {
  const w = T.personalData("Write to rohan.mehta@example.com", "or call +91 98765 43210 after 6 pm");
  assert.deepEqual(w.map((x) => x.kind), ["email", "phone"]);
  assert.ok(!JSON.stringify(w).includes("rohan.mehta@example.com") && !JSON.stringify(w).includes("98765 43210"), "the warning shows a masked sample, not the value");
  for (const fine of ["Call helpline 1930 or Tele-MANAS on 14416.", "Courses are ₹15,000, or ₹10,000 plus 18% GST.", "Our office is in Mumbai 400013.", "The rule applies from 2026-12-03 to 2027-03-31.", "Section 138 of the NI Act, 1881."])
    assert.deepEqual(T.personalData(fine), [], fine);
  assert.equal(T.personalData("Aadhaar 1234 5678 9012").length, 1, "a long identity number is caught as a number too");
  assert.equal(T.cleanItem({ kind: "note", topic: "firm", audience: "staff", question: "Contact", answer: "Ask Priya on priya@kayaksa.com about this matter." }).warnings.length, 1);
  assert.match(T.PII_WHY, /personal data, client names or confidential matter/);
});

test("approval: another administrator approves; the author may only where there is nobody else", () => {
  const draft = { status: "draft", author: "a@kayaksa.com" };
  assert.deepEqual(T.mayApprove(draft, "b@kayaksa.com", 2), { ok: true, why: "", self: false });
  assert.equal(T.mayApprove(draft, "A@Kayaksa.com", 2).ok, false);
  assert.match(T.mayApprove(draft, "a@kayaksa.com", 3).why, /Another administrator must approve/);
  assert.deepEqual(T.mayApprove(draft, "a@kayaksa.com", 1), { ok: true, why: "", self: true });
  assert.equal(T.mayApprove({ status: "approved", author: "a@kayaksa.com" }, "b@kayaksa.com", 2).ok, false);
  assert.equal(T.mayApprove({ status: "retired", author: "a@kayaksa.com" }, "b@kayaksa.com", 2).ok, false);
});

test("an item moves draft -> approved -> retired, can be reopened, and never jumps from retired to approved", () => {
  const yes = [["draft", "approved"], ["draft", "retired"], ["approved", "retired"], ["approved", "draft"], ["retired", "draft"]];
  for (const from of T.TEACH_STATUSES) for (const to of T.TEACH_STATUSES)
    assert.equal(T.mayMove(from, to), yes.some(([a, b]) => a === from && b === to), `${from} -> ${to}`);
});

test("only approved items are used, and website visitors only ever get items marked for them", () => {
  assert.equal(T.mayUse(item({ audience: "visitors" }), "visitors"), true);
  assert.equal(T.mayUse(item({ audience: "both" }), "visitors"), true);
  assert.equal(T.mayUse(item({ audience: "staff" }), "visitors"), false);
  assert.equal(T.mayUse(item({ audience: "visitors" }), "staff"), false);
  assert.equal(T.mayUse(item({ audience: "staff" }), "staff"), true);
  for (const status of ["draft", "retired"]) for (const who of ["visitors", "staff"]) assert.equal(T.mayUse(item({ status }), who), false);
  const items = [item({ id: "s", audience: "staff" }), item({ id: "d", status: "draft" }), item({ id: "r", status: "retired" }), item({ id: "v", audience: "visitors" })];
  assert.deepEqual(T.relevant(items, "How does Kayak scope a vendor risk review?", "visitors").map((i) => i.id), ["v"]);
  assert.deepEqual(T.relevant(items, "How does Kayak scope a vendor risk review?", "staff").map((i) => i.id), ["s"]);
});

test("relevant: items that fit the question come back best first; unrelated questions get nothing", () => {
  const items = [
    item({ id: "scope" }),
    item({ id: "fees", question: "How does Kayak set its fees?", answer: "The fee is agreed in a clear proposal before any work begins." }),
    item({ id: "note", kind: "note", question: "Vendor risk tiers", answer: "A vendor risk review sorts vendors into three tiers by how much harm a failure would cause, and scopes the diligence to the tier." }),
  ];
  assert.deepEqual(T.relevant(items, "how do you scope a vendor risk review", "staff").map((i) => i.id), ["scope", "note"]);
  assert.deepEqual(T.relevant(items, "What are your fees?", "staff").map((i) => i.id), ["fees"]);
  assert.deepEqual(T.relevant(items, "Who won the cricket yesterday?", "staff"), []);
  assert.deepEqual(T.relevant(items, "hello", "staff"), []);
  assert.equal(T.relevant(Array.from({ length: 9 }, (_, n) => item({ id: String(n) })), "scope a vendor risk review", "staff").length, 4, "at most four items go to the model");
  assert.ok(T.fit("vendor risk review scope", items[0]) > T.fit("vendor risk review scope", items[1]));
});

test("teachPrompt: Kayak's answer is handed over; the answer that was given is not", () => {
  const p = T.teachPrompt([item({ kind: "correction", original: "A WRONG ANSWER THAT WAS GIVEN" }), item({ kind: "note", question: "Offices", answer: "Kayak works from Mumbai and Thane." })]);
  assert.match(p, /^APPROVED BY KAYAK/);
  assert.match(p, /Asked: How does Kayak scope a vendor risk review\?\n  Kayak's answer: Kayak starts with/);
  assert.match(p, /- Note, Offices: Kayak works from Mumbai and Thane\./);
  assert.ok(!p.includes("WRONG ANSWER"));
  assert.equal(T.teachPrompt([]), "");
});

test("export: one JSON line per approved item, in the chat fine-tuning shape", () => {
  const text = T.toJsonl([item(), item({ status: "draft", question: "Draft?" }), item({ kind: "note", audience: "staff", question: "Offices.", answer: "Kayak works from Mumbai and Thane." }), item({ status: "retired", question: "Retired?" })]);
  assert.ok(text.endsWith("\n"));
  const lines = text.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  for (const l of lines) {
    assert.deepEqual(Object.keys(l), ["messages"]);
    assert.deepEqual(l.messages.map((m) => m.role), ["system", "user", "assistant"]);
    assert.ok(l.messages.every((m) => typeof m.content === "string" && m.content));
  }
  assert.equal(lines[0].messages[1].content, "How does Kayak scope a vendor risk review?");
  assert.match(lines[0].messages[0].content, /You are Kay,/);
  assert.equal(lines[1].messages[1].content, "What should I know about Offices?");
  assert.match(lines[1].messages[0].content, /You are Kayak AI,/);
  assert.equal(T.toJsonl([item({ status: "draft" })]), "");
});
