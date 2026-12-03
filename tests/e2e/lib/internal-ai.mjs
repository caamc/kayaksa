// Checks for the staff portal's AI connections (Settings) and Train Kayak AI, called from tests/e2e/internal.mjs.
//
// No real AI provider is reachable from a test run. The provider here is a STAND-IN: a tiny HTTP server on
// this machine that speaks the OpenAI chat format, plugged in through the "OpenAI-compatible model"
// connection. Every check that depends on it says "[SIMULATED: stand-in provider]". The website's database
// is the local copy the portal is bound to; checks that read it say "[SIMULATED: local databases]".
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";

/** The stand-in model server. It answers only when the request carries the key it was told to expect. */
export async function standIn() {
  const seen = [], s = { key: "", down: false };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      let j = {};
      try { j = JSON.parse(body); } catch {}
      seen.push({ path: req.url, auth: req.headers.authorization || "", body: j });
      const send = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") return send(404, { error: { message: "not found" } });
      if (req.headers.authorization !== `Bearer ${s.key}`) return send(401, { error: { message: "wrong key" } });
      if (s.down) return send(500, { error: { message: "the stand-in is switched off" } });
      const system = String(j.messages?.[0]?.content || "");
      const text = /business card/i.test(system) ? JSON.stringify({ name: "Asha Rao", title: "Manager", company: "ksa" }) : /connection test/i.test(system) ? "ready" : "This answer came from the stand-in model.";
      if (!j.stream) return send(200, { choices: [{ message: { role: "assistant", content: text } }] });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const part of text.match(/.{1,12}/g)) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, seen, set: (o) => Object.assign(s, o), close: () => new Promise((r) => server.close(r)) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SIM = "[SIMULATED: stand-in provider]", LOCAL = "[SIMULATED: local databases]";

export async function aiChecks({ browser, page, employee, BASE, OUT, EMAIL, check, totp }) {
  // Kayak Shield blocks an address that makes more than 120 API requests in one clock minute. These checks
  // make many, so they start on a fresh minute and keep to 60 a minute.
  let minute = -1, made = 0;
  const pace = async () => {
    const m = Math.floor(Date.now() / 60000);
    if (m !== minute) { minute = m; made = 0; }
    if (++made > 60) { await sleep((m + 1) * 60000 - Date.now() + 400); minute = Math.floor(Date.now() / 60000); made = 1; }
  };
  await sleep((Math.floor(Date.now() / 60000) + 1) * 60000 - Date.now() + 400);
  const H = { Origin: BASE };
  const post = async (p, path, data = {}) => { await pace(); return p.request.post(BASE + path, { headers: H, data }); };
  const fetchGet = async (p, path) => { await pace(); return p.request.get(BASE + path); };
  const get = async (p, path) => (await fetchGet(p, path)).json();
  const settings = () => get(page, "/api/settings/ai");
  const use = (s, id) => s.uses.find((u) => u.id === id);
  const K1 = `standin-key-one-${randomBytes(12).toString("hex")}`, K2 = `standin-key-two-${randomBytes(12).toString("hex")}`;
  const MODEL = "kayak-standin-1";
  const ai = await standIn();

  // ------------------------------------------------------------------ who may see it
  check(!!(await page.$("#side a[href='#/settings']")) && !!(await page.$("#side a[href='#/train']")), "the SuperAdmin sees Settings and Train Kayak AI in the navigation");
  check(!(await employee.$("#side a[href='#/settings']")) && !(await employee.$("#side a[href='#/train']")), "an employee sees neither Settings nor Train Kayak AI");
  const e1 = await fetchGet(employee, "/api/settings/ai"), e2 = await post(employee, "/api/settings/ai/plugs/openai", { key: "sk-test-0000000000000000" }), e3 = await fetchGet(employee, "/api/train"), e4 = await fetchGet(employee, "/api/train/export.jsonl");
  check([e1, e2, e3, e4].every((r) => r.status() === 403), "the server refuses an employee: AI connections, teaching items and the export");

  // ------------------------------------------------------------------ the list of AI uses
  const s0 = await settings();
  const ids = s0.uses.map((u) => u.id);
  check(["www.kay.chat", "www.kay.smalltalk", "www.voice.listen", "www.voice.speak", "www.kay.learning", "internal.assistant", "internal.briefs", "internal.ocr", "meet.captions"].every((i) => ids.includes(i)) && ["Kay on the website", "Kay's voice", "The website's other features", "The staff portal", "Kayak Learn", "Meet by Kayak"].every((g) => s0.groups.includes(g)), "AI connections lists every AI use, grouped by where it runs");
  check(s0.uses.every((u) => u.via === "deployed" && !u.choice) && s0.plugs.every((p) => !p.set), "with nothing saved, every use runs as deployed");
  check(use(s0, "internal.assistant").key === "missing" && use(s0, "meet.captions").key === "not needed" && s0.uses.every((u) => u.byLabel && u.without), "each use says who serves it, whether a key is present and what happens without one");

  // ------------------------------------------------------------------ saving a key
  await pace();
  const csrf = await page.request.post(`${BASE}/api/settings/ai/plugs/compatible`, { headers: { Origin: "https://evil.example" }, data: { key: K1, url: ai.url, model: MODEL } });
  check(csrf.status() === 403, "a cross-site request cannot save a key");
  const bad = [{ key: "has a space in it", url: ai.url, model: MODEL }, { key: K1, url: "ftp://example.com/v1", model: MODEL }, { key: K1, url: "https://user:secret@example.com/v1", model: MODEL }, { key: K1, url: ai.url, model: "a bad model name" }, { key: "", url: ai.url, model: MODEL }];
  const codes = [];
  for (const b of bad) codes.push((await post(page, "/api/settings/ai/plugs/compatible", b)).status());
  check(codes.every((c) => c === 400), "a malformed key, address or model name is refused");

  ai.set({ key: K1 });
  const sv = await post(page, "/api/settings/ai/plugs/compatible", { key: K1, url: ai.url, model: MODEL });
  const svText = await sv.text();
  const s1 = await settings(), p1 = s1.plugs.find((p) => p.kind === "compatible");
  check(sv.ok() && !svText.includes(K1) && !JSON.stringify(s1).includes(K1), "a saved key is never sent back to the browser");
  check(!!p1.set && p1.set.last4 === K1.slice(-4) && p1.set.by === EMAIL && !!p1.set.at && p1.set.readable === true, "the list shows only when the key was saved, by whom, and its last four characters");
  check(s1.website.connected === true && s1.website.inStep === true, `${LOCAL} the website's copy opens with the secret it shares with the portal, and matches`);

  await page.goto(`${BASE}/app#/settings`);
  await page.reload(); // the invitation dialog from the step before is still open; a fresh page closes it
  await page.waitForSelector("[data-plug=compatible]", { timeout: 15000 });
  const html1 = await page.content();
  check(!html1.includes(K1) && html1.includes(`••••${K1.slice(-4)}`), "the Settings page holds the last four characters and not the key");
  await page.click("[data-testplug=compatible]");
  await page.waitForFunction(() => /Passed|Failed/.test(document.querySelector("[data-plugtest=compatible]")?.textContent || ""), null, { timeout: 30000 });
  const probe = ai.seen.at(-1);
  check(/Passed/.test(await page.textContent("[data-plugtest=compatible]")) && probe.auth === `Bearer ${K1}`, `${SIM} the Test button makes one small real call with the saved key and reports success`);
  check(JSON.stringify(probe.body.messages) === JSON.stringify([{ role: "system", content: "This is a connection test." }, { role: "user", content: "Reply with the single word: ready" }]), "the test call sends one fixed sentence and no personal data");

  // ------------------------------------------------------------------ choosing who serves a use
  const ch = await post(page, "/api/settings/ai/uses/internal.cards", { plug: "compatible", model: MODEL });
  const u2 = use(await settings(), "internal.cards");
  check(ch.ok() && u2.via === "choice" && u2.model === MODEL && u2.key === "plug" && u2.choice?.plug === "compatible", "a use can be given a connection and a model from the list");
  const n0 = ai.seen.length;
  const cf = await post(page, "/api/ai/card-fields", { prompt: "A card for Asha Rao, Manager" });
  const cfj = await cf.json();
  check(cf.ok() && cfj.fields?.name === "Asha Rao" && ai.seen.length === n0 + 1 && ai.seen.at(-1).body.model === MODEL && ai.seen.at(-1).auth === `Bearer ${K1}`, `${SIM} the chosen connection and model serve that use`);
  check(!!use(await settings(), "internal.cards").lastWorked, "the list shows when a use last worked");
  const wrong = [["internal.cards", { plug: "compatible", model: "some-other-model" }, 400], ["internal.cards", { plug: "kay_engine", model: "" }, 400], ["internal.cards", { plug: "openai", model: "gpt-5" }, 400], ["internal.voice", { plug: "compatible", model: "" }, 400], ["no.such.use", { plug: "compatible", model: "" }, 404]];
  const wcodes = [];
  for (const [id, body] of wrong) wcodes.push((await post(page, `/api/settings/ai/uses/${id}`, body)).status());
  check(wcodes.join() === wrong.map((w) => w[2]).join(), "a model that is not on the list, a connection that cannot serve the use, and a connection with no key are refused");

  await page.goto(`${BASE}/app#/home`); await page.goto(`${BASE}/app#/settings`);
  await page.waitForSelector("[data-choose='internal.cards']", { timeout: 15000 });
  check((await page.inputValue("[data-choose='internal.cards']")) === `compatible|${MODEL}` && (await page.inputValue("[data-choose='internal.decks']")) === "", "the page shows the choice, and “As deployed” everywhere else");
  await page.click("[data-test='internal.cards']");
  await page.waitForFunction(() => /Passed|Failed/.test(document.querySelector("[data-result='internal.cards']")?.textContent || ""), null, { timeout: 30000 });
  check(/Passed/.test(await page.textContent("[data-result='internal.cards']")), `${SIM} the Test button on a use tests the connection and model that serve it`);
  await page.locator("#main").screenshot({ path: OUT + "internal-settings-ai.png" });

  // ------------------------------------------------------------------ replacing a key
  ai.set({ key: K2 });
  const rp = await post(page, "/api/settings/ai/plugs/compatible", { key: K2, url: ai.url, model: MODEL });
  const s4 = await settings();
  check(rp.ok() && s4.plugs.find((p) => p.kind === "compatible").set.last4 === K2.slice(-4) && !JSON.stringify(s4).includes(K2) && !JSON.stringify(s4).includes(K1), "a key can be replaced, and neither the old nor the new one is sent back");
  const t2 = await (await post(page, "/api/settings/ai/plugs/compatible/test")).json();
  check(t2.ok === true && ai.seen.at(-1).auth === `Bearer ${K2}` && s4.website.inStep === true, `${SIM} the replaced key is the one used from then on, on the website's copy too`);

  // ------------------------------------------------------------------ a saved key stays with its address
  // A second server stands in for an address the key was never saved for. Changing the address while
  // keeping the saved key would send that key there on the next call, so the server must ask for the key again.
  const other = await standIn();
  other.set({ key: K2 });
  const mv = await post(page, "/api/settings/ai/plugs/compatible", { key: "", url: other.url, model: MODEL });
  await post(page, "/api/settings/ai/plugs/compatible/test");
  const sKept = await settings(), pKept = sKept.plugs.find((p) => p.kind === "compatible");
  check(mv.status() === 400 && other.seen.length === 0 && pKept.set.url === ai.url && pKept.set.readable === true && sKept.website.inStep === true, `${SIM} the address of a saved connection cannot be changed without pasting the key again, so the saved key is never sent to a new address`);
  const mm = await post(page, "/api/settings/ai/plugs/compatible", { key: "", url: `${ai.url}/`, model: MODEL });
  const tKept = await (await post(page, "/api/settings/ai/plugs/compatible/test")).json();
  check(mm.ok() && tKept.ok === true && ai.seen.at(-1).auth === `Bearer ${K2}` && other.seen.length === 0, `${SIM} with the address unchanged, the connection can be saved again without the key and still works`);
  await other.close();

  // ------------------------------------------------------------------ Train Kayak AI
  // The assistant is served by the stand-in from here on, so the instructions it is given can be read.
  await post(page, "/api/settings/ai/uses/internal.assistant", { plug: "compatible", model: MODEL });
  const prov = await get(page, "/api/ai/providers");
  check(prov.default === "compatible" && prov.providers.some((p) => p.id === "compatible" && p.model === MODEL), `${SIM} the assistant offers the chosen connection as its default`);
  const ask = async (q) => {
    const r = await post(page, "/api/ai/chat", { message: q, mode: "general" });
    // The answer arrives as a stream of small pieces; put them back together.
    const text = [...(await r.text()).matchAll(/^data: (\{.*\})$/gm)].map((m) => { try { return JSON.parse(m[1]).t || ""; } catch { return ""; } }).join("");
    return { text, sys: String(ai.seen.filter((x) => x.body.stream).at(-1)?.body.messages[0].content || "") };
  };
  const item = (p, o) => post(p, "/api/train", { kind: "qa", topic: "managed-services", audience: "both", ...o });
  const Q = "How does Kayak scope a vendor risk review?";
  const A = "Kayak starts a vendor risk review with a two-page scoping note: the vendors in scope, the risk tiers and the evidence each tier needs.";

  const t0 = await get(page, "/api/train");
  const solo = await (await item(page, { topic: "firm", audience: "staff", question: "Where does Kayak work from?", answer: "Kayak works from Mumbai and Thane, and travels to clients across India." })).json();
  const soloOk = await post(page, `/api/train/${solo.id}/approve`);
  check(t0.administrators === 1 && solo.status === "draft" && soloOk.ok(), "with one administrator in the portal, that administrator may approve their own item");

  // A second administrator joins, so approval now needs somebody other than the author.
  const inv = await (await post(page, "/api/admin/users", { email: "meera@kayaksa.com", name: "Meera Iyer", role: "admin" })).json();
  const ctxA = await browser.newContext();
  const admin = await ctxA.newPage();
  await admin.goto(inv.link.replace("https://internal.kayaksa.com", BASE));
  await admin.fill("#password", "A third long passphrase 55"); await admin.fill("#password2", "A third long passphrase 55");
  await admin.click("button[type=submit]");
  await admin.waitForSelector("text=Set-up key", { timeout: 15000 });
  const sec = (await admin.textContent("code")).replace(/\s/g, "");
  await admin.fill("#code", totp(sec)); await admin.click("button[type=submit]");
  await admin.waitForSelector(".codes"); await admin.check("#saved"); await admin.click("#go");
  await admin.waitForSelector(".dash-hero h1");
  check(!!(await admin.$("#side a[href='#/train']")) && !(await admin.$("#side a[href='#/settings']")) && (await fetchGet(admin, "/api/settings/ai")).status() === 403 && (await post(admin, "/api/settings/ai/plugs/compatible/remove")).status() === 403, "an administrator who is not a SuperAdmin can teach, and cannot see or change AI connections");

  const d1 = await (await item(page, { question: Q, answer: A })).json();
  const before = await ask(Q);
  check(d1.status === "draft" && /stand-in model/.test(before.text) && !before.sys.includes(A), `${SIM} a draft is not given to the model`);
  const selfNo = await post(page, `/api/train/${d1.id}/approve`);
  check(selfNo.status() === 403 && /Another administrator/.test((await selfNo.json()).error), "with more than one administrator, the author cannot approve their own item");
  check((await post(admin, `/api/train/${d1.id}/approve`)).ok(), "another administrator approves it");
  const after = await ask("How do you scope a vendor risk review?");
  check(after.sys.includes("APPROVED BY KAYAK") && after.sys.includes(A), `${SIM} an approved item is given to Kayak AI as preferred source material when it fits the question`);
  check(!(await ask("Which is the tallest mountain in the world?")).sys.includes(A), `${SIM} it is not handed over for an unrelated question`);
  const t1 = await get(page, "/api/train"), i1 = t1.items.find((i) => i.id === d1.id);
  check(i1.status === "approved" && i1.author === EMAIL && i1.approved_by === "meera@kayaksa.com" && i1.uses === 1 && i1.usesStaff === 1, "each item shows who wrote it, who approved it and how often it was used");
  check(i1.onWebsite === true && t1.items.find((i) => i.id === solo.id).onWebsite === false, `${LOCAL} an approved item for visitors reaches the website's database; an item for staff only never does`);

  // The personal-data warning
  const withPii = { question: "Who handles vendor reviews?", answer: "Write to rohan.mehta@example.com or call +91 98765 43210 about vendor reviews." };
  const pii = await item(page, withPii), piij = await pii.json();
  check(pii.status() === 422 && piij.code === "PERSONAL_DATA_WARNING" && piij.warnings.length === 2 && /personal data, client names or confidential matter/.test(piij.why), "an item that looks as if it holds an email address or a phone number is not saved without a warning that says why");
  const kept = await (await item(page, { ...withPii, acknowledge: true })).json();
  const unconfirmed = await post(admin, `/api/train/${kept.id}/approve`);
  check(kept.flagged === true && unconfirmed.status() === 409, "the writer may keep it after reading the warning; it stays marked, and the approver must confirm before it can be used");
  await post(page, `/api/train/${kept.id}/retire`);

  await page.goto(`${BASE}/app#/train`);
  await page.waitForSelector("#ready", { timeout: 15000 });
  const trainText = await page.textContent("#main");
  check(/Fine-tuning itself is a later step/.test(trainText) && /needs a model host and a budget/.test(trainText) && /do not paste other people's published text/.test(trainText) && /Used 1 time/.test(trainText), "the page says fine-tuning is a later step, asks for Kayak's own words, and shows how often an item was used");
  await page.screenshot({ path: OUT + "internal-train.png", fullPage: true });
  await page.click("#write");
  await page.fill("#tq", "Who should a visitor write to?");
  await page.fill("#tans", "They should write to rohan.mehta@example.com for a quick answer.");
  await page.click(".dlg [data-a=s]");
  await page.waitForSelector("#pii:not([hidden])", { timeout: 10000 });
  check(/an email address/.test(await page.textContent("#pii")) && /personal data/.test(await page.textContent("#pii")), "the writing form warns about personal data before anything is saved");
  await page.screenshot({ path: OUT + "internal-train-warning.png" });
  await page.click(".dlg [data-a=c]");

  // Editing, retiring, reopening
  const ed = await (await item(admin, { id: d1.id, question: Q, answer: `${A} The note is agreed before any work begins.` })).json();
  const i2 = (await get(page, "/api/train")).items.find((i) => i.id === d1.id);
  check(ed.status === "draft" && i2.status === "draft" && i2.author === "meera@kayaksa.com" && i2.onWebsite === false && !(await ask(Q)).sys.includes(A), `${SIM} editing an approved item takes it out of use, here and on the website, until it is approved again`);
  check((await post(admin, `/api/train/${d1.id}/approve`)).status() === 403 && (await post(page, `/api/train/${d1.id}/approve`)).ok(), "the editor is now the author, so the other administrator approves the new words");
  const rt = await post(page, `/api/train/${d1.id}/retire`);
  const i3 = (await get(page, "/api/train")).items.find((i) => i.id === d1.id);
  check(rt.ok() && i3.status === "retired" && i3.onWebsite === false && !(await ask(Q)).sys.includes(A), `${SIM} a retired item is no longer used, here or on the website`);
  check((await post(page, `/api/train/${d1.id}/approve`)).status() === 409 && (await post(admin, `/api/train/${d1.id}/reopen`)).ok() && (await post(page, `/api/train/${d1.id}/approve`)).ok(), "a retired item cannot be approved directly; it is reopened as a draft and approved again");

  // The export for a later fine-tuning step
  const ex = await fetchGet(page, "/api/train/export.jsonl"), exText = await ex.text();
  const lines = exText.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  check(ex.ok() && lines.length === 2 && lines.every((l) => l.messages.map((m) => m.role).join() === "system,user,assistant") && lines.some((l) => l.messages[1].content === Q) && /attachment; filename="kayak-teaching-all-/.test(ex.headers()["content-disposition"] || "") && !exText.includes("rohan.mehta"), "the approved set exports as JSONL in the chat fine-tuning shape, without drafts or retired items");
  const exV = await (await fetchGet(page, "/api/train/export.jsonl?audience=visitors")).text();
  check(exV.trim().split("\n").length === 1 && exV.includes(Q) && !exV.includes("Mumbai and Thane"), "the export for visitors leaves out items for staff only");
  const src = await get(page, "/api/train/sources");
  check(src.assistant.some((x) => x.question === Q && /stand-in model/.test(x.answer)) && Array.isArray(src.kayRated) && Array.isArray(src.kayAsked), `${SIM} a reviewer can pick an answer Kayak AI gave them, to write the better one`);

  // ------------------------------------------------------------------ fallback, the test limit, removal
  ai.set({ down: true });
  const fb = await post(page, "/api/ai/card-fields", { prompt: "A card for Asha Rao, Manager" }), fbText = await fb.text();
  const s5 = await settings(), u5 = use(s5, "internal.cards");
  check(!fb.ok() && !fbText.includes(K2) && !!u5.fellBack && /Using the deployed set-up instead/.test(u5.fellBack.why) && !JSON.stringify(s5).includes(K2), `${SIM} when the chosen connection fails, the deployed set-up is tried instead and the list says so (no provider is deployed here, so the request then fails as it did before)`);
  ai.set({ down: false });

  let limited = 0, passed = 0;
  for (let i = 0; i < 30 && !limited; i++) { const r = await post(page, "/api/settings/ai/uses/internal.voice/test"); if (r.status() === 429) limited = 1; else if (r.ok()) passed++; }
  check(limited === 1 && passed >= 1 && passed <= 24, "the Test button is rate-limited (twelve tests a minute)"); // up to 24 only if the loop crossed into a new clock minute

  const rm = await post(page, "/api/settings/ai/plugs/compatible/remove");
  const s6 = await settings(), u6 = use(s6, "internal.cards");
  check(rm.ok() && !s6.plugs.find((p) => p.kind === "compatible").set && s6.website.inStep === true, `${LOCAL} a key can be removed, from the website's copy too`);
  check(u6.via === "deployed" && /No key is set/.test(u6.note) && /Using the deployed set-up instead/.test(u6.note), "a saved choice that can no longer be used falls back to the deployed set-up, and the list says so");
  check((await post(page, "/api/ai/card-fields", { prompt: "A card for Asha Rao" })).status() === 503 && (await post(page, "/api/settings/ai/plugs/compatible/remove")).status() === 404, "with no connection left, the portal behaves as deployed (no provider here)");
  const back = await post(page, "/api/settings/ai/uses/internal.cards", { plug: "", model: "" });
  await post(page, "/api/settings/ai/uses/internal.assistant", { plug: "", model: "" });
  check(back.ok() && use(await settings(), "internal.cards").note === "", "a use can be set back to “As deployed”");

  // ------------------------------------------------------------------ the audit log
  const au = await get(page, "/api/admin/audit?limit=500"), acts = au.entries.map((e) => e.action), auText = JSON.stringify(au);
  check(["settings.ai_key_added", "settings.ai_key_replaced", "settings.ai_key_removed", "settings.ai_use_changed", "settings.ai_use_as_deployed", "settings.ai_tested", "train.item_written", "train.item_approved", "train.item_edited", "train.item_retired", "train.item_reopened", "train.exported"].every((a) => acts.includes(a)), "every change to a connection, a choice or a teaching item, and every export, is in the audit log");
  check(!auText.includes(K1) && !auText.includes(K2) && /approved_own_item/.test(auText) && /personal_data_warning/.test(auText), "no audit entry holds a key; a self-approval and an acknowledged warning are recorded");
  await ai.close();
  await ctxA.close();
}
