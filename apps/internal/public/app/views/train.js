import { api, esc, ico, toast, dialog, confirmDialog, fmtDateTime } from "/_shared/js/ui.js";

// Train Kayak AI. Staff build Kayak's own teaching material: question-and-answer pairs, corrections to
// answers that were actually given, and reference notes. Nothing is used until an administrator other than
// the author approves it. Approved items are given to Kay (website visitors) and to Kayak AI (staff) as
// preferred source material at once, and can be exported for a later fine-tuning step.
// This page adds to the Kayak AI memory and answer store; it does not replace them.
const KIND = { qa: "Question and answer", correction: "Correction", note: "Reference note" };
const AUD = { visitors: "Website visitors", staff: "Staff", both: "Visitors and staff" };

export async function render(main, ctx) {
  const d = await api("/api/train");
  const reload = () => render(main, ctx);
  const r = d.readiness;
  const by = (st) => d.items.filter((i) => i.status === st);
  const drafts = by("draft"), approved = by("approved"), retired = by("retired");
  const used = d.items.reduce((a, i) => a + i.uses, 0);
  const top = Math.max(1, ...r.topics.map((t) => t.approved));
  const excerpt = (t, n = 240) => esc(t.length > n ? t.slice(0, n) + "…" : t);

  const row = (i) => {
    const mine = i.author === d.me, needOther = i.status === "draft" && mine && d.administrators > 1;
    const meta = `${esc(i.topicLabel)} · for ${esc(AUD[i.audience].toLowerCase())} · written by ${esc(i.author)}${i.approved_by ? ` · approved by ${esc(i.approved_by)}` : ""} · ${esc(fmtDateTime(i.updated_at))}`;
    const uses = i.status === "approved" ? `<br><span class="small" data-uses="${i.id}">${i.onWebsite ? `<span class="badge accent">With Kay on the website</span> ` : ""}<b>Used ${i.uses} time${i.uses === 1 ? "" : "s"}</b>${i.uses ? ` (staff ${i.usesStaff}, visitors ${i.usesVisitors})${i.lastUsed ? `, last ${esc(fmtDateTime(i.lastUsed))}` : ""}` : ""}</span>` : "";
    const actions = i.status === "draft"
      ? `<button class="btn btn-primary btn-sm" data-approve="${i.id}" ${needOther ? `disabled title="Another administrator must approve what you wrote."` : ""}>Approve</button><button class="btn btn-ghost btn-sm" data-edit="${i.id}">Edit</button><button class="btn btn-quiet btn-sm" data-retire="${i.id}">Retire</button>`
      : i.status === "approved" ? `<button class="btn btn-ghost btn-sm" data-edit="${i.id}">Edit</button><button class="btn btn-quiet btn-sm" data-retire="${i.id}">Retire</button>`
      : `<button class="btn btn-ghost btn-sm" data-reopen="${i.id}">Reopen as a draft</button>`;
    return `<div data-item="${i.id}"><span class="badge ${i.status === "approved" ? "ok" : i.status === "draft" ? "warn" : ""}">${esc(KIND[i.kind])}</span>
      <span><b>${esc(i.question)}</b>${i.flagged ? ` <span class="badge danger" title="The check found what looks like an email address or a phone number.">Check for personal data</span>` : ""}<br><span class="small muted">${excerpt(i.answer)}</span>
        <br><span class="small faint">${meta}</span>${needOther ? `<br><span class="small faint">Waiting for another administrator: you wrote this one.</span>` : ""}${uses}</span>
      <span class="row">${actions}</span></div>`;
  };
  const list = (items, empty) => (items.length ? `<div class="tlist">${items.map(row).join("")}</div>` : `<p class="small muted">${empty}</p>`);

  main.innerHTML = `<div class="page">
    <div class="page-head"><div class="stack-sm"><span class="eyebrow">Kayak AI</span><h1>Train Kayak AI</h1><p class="lead">Build Kayak's own approved teaching material. Approved items are given to Kay and to Kayak AI as preferred source material straight away, so answers depend less on any one outside model, and a model can be fine-tuned from them later.</p></div>
      <button class="btn btn-primary" id="write">${ico("plus")} Write an item</button></div>
    <section class="kpis"><div class="kpi2"><span class="t">Approved</span><b>${r.approved}</b></div><div class="kpi2"><span class="t">Waiting for approval</span><b>${r.drafts}</b></div><div class="kpi2"><span class="t">For website visitors</span><b>${r.forVisitors}</b></div><div class="kpi2"><span class="t">For staff</span><b>${r.forStaff}</b></div><div class="kpi2"><span class="t">Times used</span><b>${used}</b></div></section>
    <div class="note"><b>Kayak's own words only.</b> Write it yourself; do not paste other people's published text. No personal data, client names or confidential matter. ${esc(d.why)} ${d.administrators > 1 ? "Nothing is used until an administrator other than the author approves it." : "The portal has one administrator today, so that administrator approves their own items; once there is a second, a different administrator must approve."}</div>
    ${d.website.connected && d.website.ready ? "" : `<div class="note warn">${d.website.connected ? "The website's database does not have the teaching table yet, so Kay cannot use items until the website is next published." : "The website database is not connected to the portal, so Kay cannot use items yet."} Items for staff work now.</div>`}
    <div class="panel2" id="ready"><h3>Ready for fine-tuning <small>approved items by topic</small></h3>
      <div class="tlist">${r.topics.map((t) => `<div><span class="badge ${t.approved ? "ok" : ""}">${t.approved}</span><span>${esc(t.label)}<div style="height:6px;background:var(--surface-2);margin-top:4px"><div style="height:6px;width:${Math.round((t.approved / top) * 100)}%;background:var(--accent)"></div></div></span><span class="small faint">${t.drafts ? `${t.drafts} waiting` : ""}</span></div>`).join("")}</div>
      <p class="small"><b>Fine-tuning itself is a later step.</b> It needs a model host and a budget, which are not in place yet. Nothing on this page starts a training job. What you build here is used today as source material, and the export below is the file a fine-tuning service would ask for: one line per approved item, in the common chat format (a system, a user and an assistant message).</p>
      <div class="row"><a class="btn btn-ghost btn-sm" id="exp-all" href="/api/train/export.jsonl" download>${ico("download")} Export all approved (JSONL)</a><a class="btn btn-ghost btn-sm" href="/api/train/export.jsonl?audience=visitors" download>For visitors only</a><a class="btn btn-ghost btn-sm" href="/api/train/export.jsonl?audience=staff" download>For staff only</a><span class="small faint">Each export is written to the audit log.</span></div></div>
    <div class="panel2" id="drafts"><h3>Waiting for approval</h3>${list(drafts, "Nothing is waiting.")}</div>
    <div class="panel2" id="approved"><h3>Approved and in use</h3>${list(approved, "Nothing is approved yet. Write an item, then ask another administrator to approve it.")}</div>
    ${retired.length ? `<div class="panel2" id="retired"><h3>Retired <small>no longer used</small></h3>${list(retired, "")}</div>` : ""}
    <p class="small muted">One-line facts Kayak AI should always know, and answers it repeats word for word, are on <a href="#/brain">Kayak AI memory</a>. Kay's own vetted answers are under <a href="#/website/kay">Website</a>.</p>
  </div>`;

  const act = async (path, body = {}) => { const x = await api(path, { body }); if (x.website) toast(x.website, "err", 9000); return x; };
  main.querySelectorAll("[data-approve]").forEach((b) => b.addEventListener("click", async () => {
    const i = d.items.find((x) => x.id === b.dataset.approve);
    try {
      if (i.flagged && !(await confirmDialog("Approve an item the check flagged?", `The check found what looks like an email address or a phone number in this item. ${d.why} Approve only if it is Kayak's own public address or number.`, "It is not personal data. Approve"))) return;
      await act(`/api/train/${i.id}/approve`, { confirm: !!i.flagged }); toast("Approved. It is in use now."); reload();
    } catch (e) { toast(e.message, "err"); }
  }));
  main.querySelectorAll("[data-retire]").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog("Retire this item?", "Kay and Kayak AI stop using it straight away. It stays here and can be reopened as a draft.", "Retire", true))) return;
    try { await act(`/api/train/${b.dataset.retire}/retire`); toast("Retired."); reload(); } catch (e) { toast(e.message, "err"); }
  }));
  main.querySelectorAll("[data-reopen]").forEach((b) => b.addEventListener("click", async () => { try { await act(`/api/train/${b.dataset.reopen}/reopen`); reload(); } catch (e) { toast(e.message, "err"); } }));
  main.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => write(d.items.find((x) => x.id === b.dataset.edit))));
  main.querySelector("#write").addEventListener("click", () => write(null));

  function write(item) {
    let acknowledged = false;
    const v = item || { kind: "qa", topic: "firm", audience: "visitors", question: "", answer: "", original: "" };
    dialog({
      title: item ? "Edit the item" : "Write an item", wide: true,
      body: `<div class="stack-sm">
        ${item && item.status === "approved" ? `<div class="note warn">This item is approved and in use. Saving a change takes it out of use until it is approved again.</div>` : ""}
        <div class="form-grid"><div class="field"><label for="tk">What is it?</label><select class="select" id="tk">${Object.entries(KIND).map(([k, l]) => `<option value="${k}"${v.kind === k ? " selected" : ""}>${l}${k === "correction" ? " to an answer that was given" : ""}</option>`).join("")}</select></div>
          <div class="field"><label for="tt">Topic</label><select class="select" id="tt">${d.topics.map(([k, l]) => `<option value="${k}"${v.topic === k ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></div>
          <div class="field"><label for="ta">Who may it be used for?</label><select class="select" id="ta">${Object.entries(AUD).map(([k, l]) => `<option value="${k}"${v.audience === k ? " selected" : ""}>${l}</option>`).join("")}</select><span class="hint">Website visitors only ever get items marked for them.</span></div></div>
        <div id="pick" hidden><button class="btn btn-ghost btn-sm" type="button" id="pickbtn">${ico("search")} Pick an answer that was given</button> <span class="small faint">From your own Kayak AI conversations, or from Kay's answers that visitors rated.</span><div id="picklist"></div></div>
        <div class="field"><label for="tq" id="tql">Question</label><input class="input" id="tq" maxlength="600" value="${esc(v.question)}"></div>
        <div class="field" id="origf" hidden><label for="to">The answer that was given</label><textarea class="input" id="to" rows="4" maxlength="6000">${esc(v.original || "")}</textarea><span class="hint">Kept for the record. It is never given to the model.</span></div>
        <div class="field"><label for="tans" id="tal">The answer Kayak wants given</label><textarea class="input" id="tans" rows="7" maxlength="6000">${esc(v.answer)}</textarea><span class="hint">In Kayak's own words. Do not paste other people's published text.</span></div>
        <div class="note warn" id="pii" hidden></div></div>`,
      onOpen: (dl) => {
        const q = (s) => dl.querySelector(s);
        let source = "";
        const shape = () => {
          const k = q("#tk").value;
          q("#tql").textContent = k === "note" ? "Title of the note" : "Question";
          q("#tal").textContent = k === "note" ? "The note" : k === "correction" ? "The better answer" : "The answer Kayak wants given";
          q("#origf").hidden = k !== "correction"; q("#pick").hidden = k !== "correction";
        };
        q("#tk").addEventListener("change", shape); shape();
        const check = async () => {
          const c = await api("/api/train/check", { body: { question: q("#tq").value, answer: q("#tans").value } }).catch(() => ({ warnings: [] }));
          const box = q("#pii");
          box.hidden = !c.warnings.length;
          if (c.warnings.length) box.innerHTML = `<b>This looks as if it holds ${c.warnings.map((w) => `${w.kind === "email" ? "an email address" : "a phone number"} (${esc(w.sample)})`).join(" and ")}.</b> ${esc(c.why)} Take it out, or, if it is Kayak's own public address or number, press Save again to keep it. The approver will be asked to confirm.`;
          return c.warnings.length;
        };
        q("#tans").addEventListener("blur", check); q("#tq").addEventListener("blur", check);
        q("#pickbtn").addEventListener("click", async () => {
          const s = await api("/api/train/sources");
          const all = [...s.assistant.map((x) => ({ ...x, from: "Kayak AI, your conversation" })), ...s.kayRated.map((x) => ({ ...x, from: `Kay, rated ${x.rating > 0 ? "helpful" : "not helpful"} by a visitor` })), ...s.kayAsked.map((x) => ({ ...x, answer: "", from: "Kay was asked (the answer is not kept)" }))];
          q("#picklist").innerHTML = all.length
            ? `<div class="tlist" style="max-height:220px;overflow:auto;margin-top:8px">${all.map((x, n) => `<div><span class="badge">${esc(x.from.split(",")[0])}</span><span><b>${esc(x.question.slice(0, 160))}</b><br><span class="small muted">${x.answer ? excerpt(x.answer, 160) : esc(x.from)}</span></span><button class="btn btn-ghost btn-sm" type="button" data-use="${n}">Use</button></div>`).join("")}</div>
               <p class="small faint">Kay keeps a visitor's question for 90 days with personal details removed, and keeps the answer only where the visitor rated it. Colleagues' conversations with Kayak AI are private to them, so you see only your own.</p>`
            : `<p class="small muted" style="margin-top:8px">Nothing to pick from yet. Kay keeps an answer only where a visitor rated it, and Kayak AI shows only your own conversations. You can still type the question and both answers.</p>`;
          q("#picklist").querySelectorAll("[data-use]").forEach((u) => u.addEventListener("click", () => { const x = all[Number(u.dataset.use)]; q("#tq").value = x.question; q("#to").value = x.answer; source = x.id; dl._source = source; q("#picklist").innerHTML = ""; q("#tans").focus(); }));
        });
      },
      actions: [{ id: "c", label: "Cancel" }, { id: "s", label: "Save as a draft", kind: "primary", handler: async (dl) => {
        const q = (s) => dl.querySelector(s);
        const body = { id: item?.id, kind: q("#tk").value, topic: q("#tt").value, audience: q("#ta").value, question: q("#tq").value, answer: q("#tans").value, original: q("#to").value, source: dl._source || "" };
        if (!acknowledged) {
          const c = await api("/api/train/check", { body });
          if (c.warnings.length) {
            acknowledged = true;
            q("#pii").hidden = false;
            q("#pii").innerHTML = `<b>This looks as if it holds ${c.warnings.map((w) => `${w.kind === "email" ? "an email address" : "a phone number"} (${esc(w.sample)})`).join(" and ")}.</b> ${esc(c.why)} Take it out, or, if it is Kayak's own public address or number, press Save again to keep it. The approver will be asked to confirm.`;
            return false;
          }
        }
        const x = await api("/api/train", { body: { ...body, acknowledge: acknowledged } });
        toast(d.administrators > 1 ? "Saved as a draft. Ask another administrator to approve it." : "Saved as a draft. Approve it to put it to use.");
        if (x.website) toast(x.website, "err", 9000);
        reload();
      } }],
    });
  }
}
