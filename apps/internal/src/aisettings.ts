// Settings > AI connections. SuperAdmin only, enforced here on the server.
//
// One list of every AI use on Kayak's sites: who serves it now, whether a key is present (never the key),
// when it last worked, and a Test button. One "plug" per provider: a pasted key is sealed at rest, is never
// sent back to a browser, and is used in preference to the deployment secret. Each use can be given a plug
// and a model from the short lists in packages/core/src/aiplugs.ts; "as deployed" is the default.
// Every change is written to the audit log without the key.
import { Hono } from "hono";
import { audit } from "../../../packages/core/src/session";
import { readJson, str, rateLimit } from "../../../packages/core/src/http";
import { completeText, PROVIDERS, ProviderId } from "../../../packages/core/src/ai";
import {
  AI_USES, USE, USE_GROUPS, PLUGS, PLUG_KINDS, PlugKind, PlugEnv, PlugState, AiHub, loadPlugs, sealPlug, serving, plugged, hasKey, modelsFor,
  defaultModel, choiceProblem, fromPresence, presence,
} from "../../../packages/core/src/aiplugs";
import { Env, User } from "./env";
import { hub, publishToWebsite, websiteInStep } from "./aihub";

type V = { Bindings: Env; Variables: { user: User } };
export const settings = new Hono<V>();

settings.use("*", async (c, next) => {
  if (c.get("user").role !== "superadmin") return c.json({ error: "Only a SuperAdmin can open Settings." }, 403);
  return next();
});

const now = () => new Date().toISOString();
const rows = async (db: D1Database | undefined, sql: string): Promise<any[]> => (db ? (await db.prepare(sql).all<any>().catch(() => ({ results: [] as any[] }))).results : []);

/** The keys a site holds, as far as the portal can know: its own, the website's report, or nothing known. */
async function siteEnvs(env: Env): Promise<{ www: PlugEnv; wwwReported: string | null }> {
  const r = (await rows(env.WWW_DB, "SELECT at, report FROM ai_site_report WHERE site = 'www'"))[0];
  let www: PlugEnv | null = null;
  try { if (r) www = fromPresence(JSON.parse(r.report)); } catch {}
  // Until the website has reported, assume what the deploy workflow does: it gives both sites the same four provider keys.
  return { www: www || fromPresence(presence(env)), wwwReported: www ? r.at : null };
}
const envFor = (site: string, env: Env, www: PlugEnv): PlugEnv => (site === "internal" ? env : site === "www" ? www : site === "toolbar" ? { ANTHROPIC_API_KEY: "present" } : { AI: true });

settings.get("/ai", async (c) => {
  const env = c.env;
  const [state, plugRows, statusRows, wwwStatus, sites, inStep] = await Promise.all([
    loadPlugs(env.DB, env.AUTH_ENCRYPTION_KEY),
    rows(env.DB, "SELECT kind, url, model, last4, set_at, set_by FROM ai_plugs"),
    rows(env.DB, "SELECT * FROM ai_use_status"),
    rows(env.WWW_DB, "SELECT * FROM ai_use_status"),
    siteEnvs(env),
    websiteInStep(env),
  ]);
  const over = plugged(env, state);
  const uses = AI_USES.map((u) => {
    const e = envFor(u.site, env, sites.www), s = serving(u.id, e, state);
    const st = (u.site === "www" ? wwwStatus : u.site === "internal" ? statusRows : []).find((r) => r.use_id === u.id) || {};
    const test = statusRows.find((r) => r.use_id === u.id) || {};
    return {
      id: u.id, site: u.site, group: u.group, label: u.label, without: u.without,
      by: s.by, byLabel: s.by === "workers" ? "Cloudflare's own AI" : s.by === "none" ? "Nothing" : PLUGS[s.by].short, model: s.model, key: s.key, note: s.note,
      // "plug" only where a key saved here is the one in use; a plug for some other provider changes nothing for this row.
      via: s.via === "plug" && s.key !== "plug" ? "deployed" : s.via,
      // Runs on Cloudflare's own AI, which needs a connection to the worker and no key.
      keyless: u.cap === "fixed" && u.site !== "toolbar" && u.id !== "www.voice.engine",
      // Only the portal and the website record when a use last worked; the other sites are listed for completeness.
      tracked: u.site === "internal" || u.site === "www",
      lastWorked: st.ok_at || null, lastError: st.err_at ? { at: st.err_at, text: st.err } : null, fellBack: st.fell_at ? { at: st.fell_at, why: st.fell_why } : null,
      lastTest: test.test_at ? { at: test.test_at, ok: !!test.test_ok, text: test.test_msg } : null,
      choice: state.routes[u.id] || null,
      options: u.plugs.map((k) => ({ plug: k, label: PLUGS[k].label, ready: hasKey(plugged(e, state), k), models: modelsFor(k, u.cap, over.COMPATIBLE_MODEL), fallback: defaultModel(k, u.cap, over) })),
    };
  });
  const plugs = PLUG_KINDS.map((kind) => {
    const r = plugRows.find((x) => x.kind === kind);
    return { kind, label: PLUGS[kind].label, address: PLUGS[kind].address, ownModel: kind === "compatible", keyHint: PLUGS[kind].keyHint,
      set: r ? { at: r.set_at, by: r.set_by, last4: r.last4, url: r.url, model: r.model, readable: !!state.keys[kind] } : null,
      deployed: hasKey(env, kind) };
  });
  const wwwProblem = !env.WWW_DB ? "The website database is not connected to the portal." : !(env.KAY_VOICE_KEY || "").length ? "The secret shared with the website (KAY_VOICE_KEY) is not on the portal yet." : "";
  return c.json({
    groups: USE_GROUPS, uses, plugs, problem: state.problem,
    website: { connected: !!env.WWW_DB && !wwwProblem, inStep, problem: wwwProblem, reportedAt: sites.wwwReported },
  });
});

// ------------------------------------------------------------------ plugs
const KEY_OK = /^[\x21-\x7e]{8,400}$/; // printable, no spaces
function address(c: any, raw: unknown): { url: string } | { error: string } {
  let u: URL;
  try { u = new URL(str(raw, 300)); } catch { return { error: "Enter the full address, starting with https://." }; }
  // Plain http is accepted only when the portal itself is being run on a local address (development and tests).
  const local = new URL(c.req.url).protocol === "http:";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) return { error: "The address must start with https://." };
  if (u.username || u.password || u.search || u.hash) return { error: "The address must not hold a user name, a password, a question mark or a # part. Put the key in the key box." };
  return { url: (u.origin + u.pathname).replace(/\/+$/, "") };
}

settings.post("/ai/plugs/:kind", async (c) => {
  const u = c.get("user"), kind = c.req.param("kind") as PlugKind;
  if (!PLUGS[kind]) return c.json({ error: "No such connection." }, 404);
  const b = await readJson<any>(c, 4096);
  const old = await c.env.DB.prepare("SELECT sealed FROM ai_plugs WHERE kind = ?").bind(kind).first<any>();
  const key = typeof b.key === "string" ? b.key.trim() : "";
  // The address and model of a saved connection can be changed without pasting the key again; otherwise a key is needed.
  if (!key && (!old || !PLUGS[kind].address)) return c.json({ error: "Paste the key." }, 400);
  if (key && !KEY_OK.test(key)) return c.json({ error: "That does not look like a key: it should be 8 to 400 characters with no spaces." }, 400);
  let url = "", model = "";
  if (PLUGS[kind].address) { const a = address(c, b.url); if ("error" in a) return c.json({ error: a.error }, 400); url = a.url; }
  if (kind === "compatible") { model = str(b.model, 80); if (!/^[\w.:/@-]{1,80}$/.test(model)) return c.json({ error: "Give the model's name as your server knows it (letters, numbers, . : / @ - only)." }, 400); }
  const at = now();
  if (key) await c.env.DB.prepare("INSERT INTO ai_plugs (kind, sealed, url, model, last4, set_at, set_by) VALUES (?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(kind) DO UPDATE SET sealed = ?2, url = ?3, model = ?4, last4 = ?5, set_at = ?6, set_by = ?7")
    .bind(kind, await sealPlug(kind, key, c.env.AUTH_ENCRYPTION_KEY), url, model, key.slice(-4), at, u.email).run();
  else await c.env.DB.prepare("UPDATE ai_plugs SET url = ?, model = ?, set_at = ?, set_by = ? WHERE kind = ?").bind(url, model, at, u.email, kind).run();
  // The audit entry says what changed and never holds the key or any part of it.
  await audit(c, c.env.DB, u.id, old ? (key ? "settings.ai_key_replaced" : "settings.ai_connection_changed") : "settings.ai_key_added", { connection: kind, ...(url ? { address: new URL(url).host } : {}), ...(model ? { model } : {}) });
  return c.json({ ok: true, website: await publishToWebsite(c.env) });
});

settings.post("/ai/plugs/:kind/remove", async (c) => {
  const u = c.get("user"), kind = c.req.param("kind") as PlugKind;
  if (!PLUGS[kind]) return c.json({ error: "No such connection." }, 404);
  const r = await c.env.DB.prepare("DELETE FROM ai_plugs WHERE kind = ?").bind(kind).run();
  if (!r.meta.changes) return c.json({ error: "No key is saved for this connection." }, 404);
  await audit(c, c.env.DB, u.id, "settings.ai_key_removed", { connection: kind });
  return c.json({ ok: true, website: await publishToWebsite(c.env) });
});

settings.post("/ai/publish", async (c) => {
  const website = await publishToWebsite(c.env);
  await audit(c, c.env.DB, c.get("user").id, "settings.ai_sent_to_website", { ok: !website });
  return c.json({ ok: !website, website });
});

// ------------------------------------------------------------------ which plug and model serve a use
settings.post("/ai/uses/:id", async (c) => {
  const u = c.get("user"), use = USE[c.req.param("id")];
  if (!use) return c.json({ error: "No such AI use." }, 404);
  const b = await readJson<any>(c, 1024);
  const plug = str(b.plug, 20) as PlugKind | "", model = str(b.model, 80);
  if (!plug) {
    await c.env.DB.prepare("DELETE FROM ai_routes WHERE use_id = ?").bind(use.id).run();
    await audit(c, c.env.DB, u.id, "settings.ai_use_as_deployed", { use: use.id });
    return c.json({ ok: true, website: use.site === "www" ? await publishToWebsite(c.env) : "" });
  }
  if (!use.plugs.length) return c.json({ error: "This one always runs as deployed." }, 400);
  const state = await loadPlugs(c.env.DB, c.env.AUTH_ENCRYPTION_KEY);
  const e = plugged(envFor(use.site, c.env, (await siteEnvs(c.env)).www), state);
  const why = PLUGS[plug] ? choiceProblem(use.id, { plug, model }, e) : "No such connection.";
  if (why) return c.json({ error: /No key is set/.test(why) ? `${why} Add its key first.` : why }, 400);
  await c.env.DB.prepare("INSERT INTO ai_routes (use_id, plug, model, set_at, set_by) VALUES (?1,?2,?3,?4,?5) ON CONFLICT(use_id) DO UPDATE SET plug = ?2, model = ?3, set_at = ?4, set_by = ?5").bind(use.id, plug, model, now(), u.email).run();
  await audit(c, c.env.DB, u.id, "settings.ai_use_changed", { use: use.id, connection: plug, model: model || "its usual model" });
  return c.json({ ok: true, website: use.site === "www" ? await publishToWebsite(c.env) : "" });
});

// ------------------------------------------------------------------ Test: one tiny real call, no personal data
const TEST_PROMPT = { system: "This is a connection test.", messages: [{ role: "user" as const, content: "Reply with the single word: ready" }], maxTokens: 16 };
const within = <T>(p: Promise<T>, ms = 20_000): Promise<T> => Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error("No answer within 20 seconds.")), ms))]);

/** Makes the smallest real call that proves the key and the model answer. Returns plain words; never a key. */
async function probe(env: Env, ai: AiHub, by: PlugKind | "workers" | "none", model: string, cap: string): Promise<{ ok: boolean; text: string }> {
  try {
    if (by === "none") return { ok: false, text: "No key is present for this, so there is nothing to test." };
    if (by === "workers") {
      if (!env.AI) return { ok: false, text: "Cloudflare's own AI is not connected to the staff portal here, so this cannot be tested from the portal." };
      if (/llama/i.test(model)) { await within(env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast" as any, { messages: TEST_PROMPT.messages, max_tokens: 8 } as any)); return { ok: true, text: "Cloudflare's own AI answered (Llama 3.3 70B)." }; }
      if (/bge/i.test(model)) { await within(env.AI.run("@cf/baai/bge-m3" as any, { text: ["ready"] } as any)); return { ok: true, text: "Cloudflare's own AI answered (BGE-M3)." }; }
      return { ok: true, text: "Cloudflare's own AI is connected. Speech and translation models are not exercised by this test." };
    }
    if (!ai.has(by)) return { ok: false, text: `The staff portal does not hold a key for ${PLUGS[by].label}, so it cannot test it from here.` };
    if (by === "kay_engine") {
      const r = await within(fetch(`${ai.url("kay_engine")}/v1/translate`, { method: "POST", headers: { "Content-Type": "application/json", ...(ai.key("kay_engine") ? { Authorization: `Bearer ${ai.key("kay_engine")}` } : {}) }, body: JSON.stringify({ text: "hello", source: "en", target: "hi" }) }));
      return r.ok ? { ok: true, text: "The Kay language engine answered." } : { ok: false, text: r.status === 401 || r.status === 403 ? "The Kay language engine rejected the token." : `The Kay language engine returned an error (${r.status}).` };
    }
    if (cap === "speak" || cap === "listen") {
      // Speech models take audio, which a test must not invent. Ask the provider about the model instead: that proves the key and the model name.
      const r = by === "google"
        ? await within(fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`, { headers: { "x-goog-api-key": ai.key("google") } }))
        : await within(fetch(`https://api.openai.com/v1/models/${encodeURIComponent(model)}`, { headers: { Authorization: `Bearer ${ai.key("openai")}` } }));
      const who = PROVIDERS[by as ProviderId].vendor;
      if (r.ok) return { ok: true, text: `${who} accepted the key and knows the model ${model}. The speech call itself is not exercised by this test.` };
      return { ok: false, text: r.status === 401 || r.status === 403 ? `${who} rejected the API key.` : r.status === 404 ? `${who} does not recognise the model "${model}".` : `${who} returned an error (${r.status}).` };
    }
    await within(completeText(ai.keys, by, { ...TEST_PROMPT, model: model || undefined }));
    return { ok: true, text: `${PROVIDERS[by].vendor} answered${model ? ` with ${model}` : ""}.` };
  } catch (e) { return { ok: false, text: ai.clean(e) }; }
}
const mayTest = (c: any) => rateLimit(c.env.DB, `aitest:${c.get("user").id}`, 12, 60);
const SLOW = "You have tested a lot in the last minute. Wait a minute, then try again.";

settings.post("/ai/uses/:id/test", async (c) => {
  const use = USE[c.req.param("id")];
  if (!use) return c.json({ error: "No such AI use." }, 404);
  if (!(await mayTest(c))) return c.json({ error: SLOW }, 429);
  const ai = await hub(c.env);
  const s = serving(use.id, envFor(use.site, c.env, (await siteEnvs(c.env)).www), ai.state);
  const r = await probe(c.env, ai, s.by, s.model, use.cap);
  const text = r.text + (use.site !== "internal" && r.ok ? " Tested from the staff portal with the same key and model." : "") + (s.by === "none" ? ` ${use.without}` : "");
  await c.env.DB.prepare("INSERT INTO ai_use_status (use_id, test_at, test_ok, test_msg) VALUES (?1,?2,?3,?4) ON CONFLICT(use_id) DO UPDATE SET test_at = ?2, test_ok = ?3, test_msg = ?4").bind(use.id, now(), r.ok ? 1 : 0, text).run();
  await audit(c, c.env.DB, c.get("user").id, "settings.ai_tested", { use: use.id, ok: r.ok });
  return c.json({ ok: r.ok, text });
});

settings.post("/ai/plugs/:kind/test", async (c) => {
  const kind = c.req.param("kind") as PlugKind;
  if (!PLUGS[kind]) return c.json({ error: "No such connection." }, 404);
  if (!(await mayTest(c))) return c.json({ error: SLOW }, 429);
  const ai = await hub(c.env);
  const r = await probe(c.env, ai, kind, kind === "kay_engine" ? "" : defaultModel(kind, "chat", ai.keys), "chat");
  await audit(c, c.env.DB, c.get("user").id, "settings.ai_tested", { connection: kind, ok: r.ok });
  return c.json(r);
});
