import { api, esc, ico, toast, dialog, confirmDialog, fmtDateTime } from "/_shared/js/ui.js";

// Settings > AI connections (SuperAdmin only; the server enforces it).
// One list of every AI feature on Kayak's sites: who serves it now, whether a key is present (never the
// key itself), when it last worked, and a Test button. One connection per provider: a pasted key is sealed,
// is never shown again, and is used in preference to the key set at deployment.
const KEY = { plug: ["From a connection here", "ok"], deployed: ["Set at deployment", ""], "not needed": ["No key needed", ""], missing: ["No key", "danger"] };
const VIA = { choice: "Chosen here", plug: "As deployed, with a key from here", deployed: "As deployed" };

export async function render(main, ctx) {
  if (!ctx.me.isSuperadmin) { main.innerHTML = `<div class="page"><div class="stack-sm"><span class="eyebrow">Administration</span><h1>Settings</h1></div><div class="note warn">Only a SuperAdmin can open Settings.</div></div>`; return; }
  const d = await api("/api/settings/ai");
  const reload = () => render(main, ctx);

  const plugRow = (p) => {
    const s = p.set;
    const state = s
      ? `<b>Key saved</b> on ${esc(fmtDateTime(s.at))} by ${esc(s.by)}, ending <code>••••${esc(s.last4)}</code>${s.url ? `<br><span class="small muted">Address: ${esc(s.url)}${s.model ? ` · model ${esc(s.model)}` : ""}</span>` : ""}${s.readable ? "" : `<br><span class="small" style="color:var(--danger)">This key cannot be opened any more. Paste it again.</span>`}`
      : `<span class="muted">No key saved here.</span>`;
    const dep = p.kind === "compatible" ? "" : `<br><span class="small faint">${p.deployed ? (s ? "A key is also set at deployment; the one saved here is used first." : "Running on the key set at deployment.") : "No key is set at deployment."}</span>`;
    return `<div data-plug="${p.kind}"><span class="badge ${s ? "ok" : p.deployed ? "" : "warn"}">${s ? "Connected here" : p.deployed ? "Deployed" : "Not set"}</span>
      <span><b>${esc(p.label)}</b><br><span class="small">${state}${dep}</span><span class="small" data-plugtest="${p.kind}"></span></span>
      <span class="row">${s || p.deployed ? `<button class="btn btn-ghost btn-sm" data-testplug="${p.kind}">Test</button>` : ""}<button class="btn btn-${s ? "ghost" : "primary"} btn-sm" data-setplug="${p.kind}">${s ? "Replace" : "Add a key"}</button>${s ? `<button class="btn btn-quiet btn-sm" data-rmplug="${p.kind}" aria-label="Remove the key for ${esc(p.label)}">${ico("trash")}</button>` : ""}</span></div>`;
  };

  const choiceSelect = (u) => {
    if (!u.options.length) return `<span class="small faint">Always as deployed</span>`;
    const cur = u.choice ? `${u.choice.plug}|${u.choice.model}` : "";
    let known = !cur;
    const opts = u.options.map((o) => {
      const models = o.models.length ? o.models : [""];
      return models.map((m) => { const v = `${o.plug}|${m}`; if (v === cur) known = true; return `<option value="${esc(v)}"${v === cur ? " selected" : ""}${o.ready || v === cur ? "" : " disabled"}>${esc(o.label)}${m ? ` · ${esc(m)}` : ""}${o.ready ? "" : " (add its key first)"}</option>`; }).join("");
    }).join("");
    return `<select class="select" data-choose="${u.id}" aria-label="Who serves ${esc(u.label)}" style="min-height:36px;max-width:280px"><option value=""${cur ? "" : " selected"}>As deployed</option>${known ? "" : `<option value="${esc(cur)}" selected disabled>${esc(cur.replace("|", " · "))} (not usable)</option>`}${opts}</select>`;
  };

  const useRow = (u) => {
    const k = u.keyless && u.key === "missing" ? ["Not connected", "danger"] : KEY[u.key];
    const worked = !u.tracked ? `<span class="faint">Not recorded for this site</span>` : u.lastWorked ? esc(fmtDateTime(u.lastWorked)) : `<span class="faint">Not used yet</span>`;
    const fell = u.fellBack ? `<div class="small" style="color:var(--warn)" data-fell="${u.id}">Fell back ${esc(fmtDateTime(u.fellBack.at))}: ${esc(u.fellBack.why)}</div>` : "";
    const err = u.lastError && (!u.lastWorked || u.lastError.at > u.lastWorked) ? `<div class="small" style="color:var(--danger)">Failed ${esc(fmtDateTime(u.lastError.at))}: ${esc(u.lastError.text)}</div>` : "";
    const test = u.lastTest ? `<span style="color:var(--${u.lastTest.ok ? "ok" : "danger"})">${u.lastTest.ok ? "Passed" : "Failed"} ${esc(fmtDateTime(u.lastTest.at))}: ${esc(u.lastTest.text)}</span>` : "";
    return `<tr data-use="${u.id}"><td><b>${esc(u.label)}</b><br><span class="small faint">${u.keyless ? "When it is not connected" : "Without a key"}: ${esc(u.without)}</span></td>
      <td><b>${esc(u.byLabel)}</b>${u.model ? `<br><span class="small muted">${esc(u.model)}</span>` : ""}<br><span class="small faint">${esc(VIA[u.via])}</span>${u.note ? `<div class="small" style="color:var(--warn)" data-note="${u.id}">${esc(u.note)}</div>` : ""}</td>
      <td><span class="badge ${k[1]}">${esc(k[0])}</span></td>
      <td class="small">${worked}${fell}${err}</td>
      <td>${choiceSelect(u)}</td>
      <td><button class="btn btn-ghost btn-sm" data-test="${u.id}">Test</button><div class="small" data-result="${u.id}" style="max-width:260px">${test}</div></td></tr>`;
  };

  const group = (g) => {
    const uses = d.uses.filter((u) => u.group === g);
    if (!uses.length) return `<div class="panel2"><h3>${esc(g)}</h3><p class="small muted">${g === "Kayak Learn" ? "Kayak Learn does not call an AI model today, so there is nothing to connect." : "Nothing here yet."}</p></div>`;
    const hint = uses[0].site === "meet" || uses[0].site === "graphiq" || uses[0].site === "toolbar" ? `<p class="small muted">Listed so the picture is complete. These run as deployed in this version and cannot be switched from here.</p>` : "";
    return `<div class="panel2"><h3>${esc(g)}</h3>${hint}<div class="table-wrap"><table class="table"><thead><tr><th>AI feature</th><th>Served now by</th><th>Key</th><th>Last worked</th><th>Who should serve it</th><th>Test</th></tr></thead><tbody>${uses.map(useRow).join("")}</tbody></table></div></div>`;
  };

  const w = d.website;
  main.innerHTML = `<div class="page">
    <div class="page-head"><div class="stack-sm"><span class="eyebrow">Settings</span><h1>AI connections</h1><p class="lead">Which provider and model serve each AI feature on Kayak's sites. A key saved here is sealed, is never shown again, and is used in preference to the key set at deployment. With nothing saved here, everything runs exactly as deployed.</p></div></div>
    ${d.problem ? `<div class="note warn">${esc(d.problem)} Everything runs as deployed until this is put right.</div>` : ""}
    <div class="note"><b>Keeping keys safe.</b> Paste a key only here, never into a chat or an email. Only SuperAdmins can open this page. Every change is written to the audit log, without the key. A test sends the words “Reply with the single word: ready” and nothing else.</div>
    <div class="panel2" id="plugs"><h3>Connections <small>one per provider</small></h3><div class="tlist">${d.plugs.map(plugRow).join("")}</div>
      <div class="row between wrap-row"><span class="small ${w.connected && w.inStep ? "muted" : ""}" id="wwwstate" ${w.connected && w.inStep ? "" : `style="color:var(--warn)"`}>${w.connected ? (w.inStep ? "The website can read these connections." : "The website's copy is out of step. Send it again.") : esc(w.problem) + " Until then the website runs as deployed."}${w.reportedAt ? ` It last reported its own deployed keys ${esc(fmtDateTime(w.reportedAt))}.` : " The website has not reported its own deployed keys yet, so its rows assume the same keys as the portal."}</span>
      <button class="btn btn-ghost btn-sm" id="resend">${ico("refresh")} Send to the website again</button></div></div>
    ${d.groups.map(group).join("")}
  </div>`;

  const say = (r) => { if (r.website) toast(`Saved. ${r.website}`, "err", 9000); else toast("Saved."); };
  main.querySelectorAll("[data-setplug]").forEach((b) => b.addEventListener("click", () => {
    const p = d.plugs.find((x) => x.kind === b.dataset.setplug);
    dialog({
      title: p.set ? `Replace the key for ${p.label}` : `Add a key for ${p.label}`,
      body: `<div class="stack-sm"><p class="small muted">The key is sealed when you save it and is never shown again. Afterwards this page shows only when it was saved, by whom, and its last four characters.</p>
        ${p.address ? `<div class="field"><label for="pu">Address</label><input class="input" id="pu" placeholder="https://…${p.ownModel ? "/v1" : ""}" value="${esc(p.set?.url || "")}" autocomplete="off"><span class="hint">${p.ownModel ? "The address of your model server, up to and including /v1. It must speak the OpenAI chat format." : "The address of the language engine."}</span></div>` : ""}
        ${p.ownModel ? `<div class="field"><label for="pm">Model name</label><input class="input" id="pm" value="${esc(p.set?.model || "")}" autocomplete="off"><span class="hint">The name your server knows the model by.</span></div>` : ""}
        <div class="field"><label for="pk">Key</label><input class="input" id="pk" type="password" autocomplete="off" spellcheck="false" placeholder="${p.set && p.address ? "Leave empty to keep the saved key" : ""}"><span class="hint">${esc(p.keyHint)}.${p.set && p.address ? " To change the address, paste the key again: a saved key is only ever sent to the address it was saved for." : ""}</span></div></div>`,
      actions: [{ id: "c", label: "Cancel" }, { id: "s", label: "Save", kind: "primary", handler: async (dl) => {
        const r = await api(`/api/settings/ai/plugs/${p.kind}`, { body: { key: dl.querySelector("#pk").value, url: dl.querySelector("#pu")?.value, model: dl.querySelector("#pm")?.value } });
        dl.querySelector("#pk").value = "";
        say(r); reload();
      } }],
    });
  }));
  main.querySelectorAll("[data-rmplug]").forEach((b) => b.addEventListener("click", async () => {
    const p = d.plugs.find((x) => x.kind === b.dataset.rmplug);
    if (!(await confirmDialog(`Remove the key for ${p.label}?`, p.deployed ? "The key set at deployment will be used again." : "Features that need this key will stop until a key is added here or at deployment.", "Remove", true))) return;
    try { say(await api(`/api/settings/ai/plugs/${p.kind}/remove`, { body: {} })); reload(); } catch (e) { toast(e.message, "err"); }
  }));
  main.querySelectorAll("[data-testplug]").forEach((b) => b.addEventListener("click", async () => {
    const out = main.querySelector(`[data-plugtest="${b.dataset.testplug}"]`);
    b.setAttribute("aria-busy", "true"); out.innerHTML = `<br>Testing…`;
    try { const r = await api(`/api/settings/ai/plugs/${b.dataset.testplug}/test`, { body: {} }); out.innerHTML = `<br><span style="color:var(--${r.ok ? "ok" : "danger"})">${r.ok ? "Passed" : "Failed"}: ${esc(r.text)}</span>`; }
    catch (e) { out.innerHTML = `<br><span style="color:var(--danger)">${esc(e.message)}</span>`; }
    b.removeAttribute("aria-busy");
  }));
  main.querySelector("#resend").addEventListener("click", async () => {
    try { const r = await api("/api/settings/ai/publish", { body: {} }); toast(r.ok ? "Sent. The website can read these connections." : r.website, r.ok ? "ok" : "err", 9000); reload(); } catch (e) { toast(e.message, "err"); }
  });
  main.querySelectorAll("[data-choose]").forEach((s) => s.addEventListener("change", async () => {
    const [plug, model = ""] = s.value.split("|");
    try { say(await api(`/api/settings/ai/uses/${s.dataset.choose}`, { body: { plug, model } })); } catch (e) { toast(e.message, "err"); }
    reload();
  }));
  main.querySelectorAll("[data-test]").forEach((b) => b.addEventListener("click", async () => {
    const out = main.querySelector(`[data-result="${b.dataset.test}"]`);
    b.setAttribute("aria-busy", "true"); out.textContent = "Testing…";
    try { const r = await api(`/api/settings/ai/uses/${b.dataset.test}/test`, { body: {} }); out.innerHTML = `<span style="color:var(--${r.ok ? "ok" : "danger"})">${r.ok ? "Passed" : "Failed"}: ${esc(r.text)}</span>`; }
    catch (e) { out.innerHTML = `<span style="color:var(--danger)">${esc(e.message)}</span>`; }
    b.removeAttribute("aria-busy");
  }));
}
