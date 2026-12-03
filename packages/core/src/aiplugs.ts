// AI connections ("plugs"): the one place that decides which key, address and model serve each AI use
// on Kayak's sites.
//
// A SuperAdmin can paste a provider key in the staff portal (Settings > AI connections). It is sealed at
// rest, never sent back to a browser, and used in preference to the deployment secret. Each AI use can
// also be given a provider and a model from the short lists below. With nothing set there, every use
// behaves exactly as it does from the deployment secrets alone.
//
// Call sites do not read a key from the environment. They ask the hub:
//   const ai = await connect(env, { db, secret, site });
//   ai.has("anthropic")                           is there a key, plugged or deployed?
//   await ai.run("internal.cards", (way) => ...)  what Settings chose first, then the deployed set-up
//   await ai.claude("internal.briefs", body)      the same, for requests in Anthropic's own shape
// A choice that is unknown or fails falls back to the deployed behaviour, and the fallback is recorded
// so the Settings page can say so.
import { seal, unseal } from "./crypto";
import { AiEnv, ProviderId, PROVIDERS, modelFor, pickProvider, providerOn } from "./ai";

export type PlugKind = ProviderId | "kay_engine";
export type AiSite = "www" | "internal" | "meet" | "learn" | "graphiq" | "toolbar";
/** What a use needs from a provider. "claude" is a request in Anthropic's own shape (web search, documents). */
export type Capability = "chat" | "claude" | "speak" | "listen" | "fixed";

/** The environment fields the hub reads. Nothing else in the code base reads the key fields. */
export interface PlugEnv extends AiEnv {
  KAY_LANGUAGE_ENGINE_URL?: string;
  KAY_LANGUAGE_ENGINE_TOKEN?: string;
  KAY_LITE_MODEL?: string;
  KAY_TTS_MODEL?: string;
  KAY_TRANSLATE_MODEL?: string;
  AI?: unknown; // Cloudflare's own AI binding (no key)
}

// ------------------------------------------------------------------ the plugs and their model lists
// The ONE place the model lists live. They hold only names the code already uses as defaults; the owner
// decides what is added. An OpenAI-compatible connection carries its own model name instead.
export interface PlugDef { label: string; short: string; address: boolean; keyHint: string; models: Partial<Record<"chat" | "speak" | "listen", string[]>> }
export const PLUGS: Record<PlugKind, PlugDef> = {
  anthropic: { label: "Anthropic (Claude)", short: "Claude", address: false, keyHint: "Starts with sk-ant-", models: { chat: ["claude-sonnet-5-5", "claude-haiku-5-5"] } },
  openai: { label: "OpenAI", short: "OpenAI", address: false, keyHint: "Starts with sk-", models: { chat: ["gpt-5"], speak: ["gpt-4o-mini-tts"], listen: ["gpt-4o-mini-transcribe"] } },
  google: { label: "Google Gemini", short: "Gemini", address: false, keyHint: "A Gemini API key from Google AI Studio", models: { chat: ["gemini-flash-latest", "gemini-flash-lite-latest"], speak: ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts", "gemini-2.5-flash-preview-tts"], listen: ["gemini-flash-lite-latest"] } },
  xai: { label: "xAI (Grok)", short: "Grok", address: false, keyHint: "Starts with xai-", models: { chat: ["grok-4"] } },
  kay_engine: { label: "Kay language engine", short: "Kay language engine", address: true, keyHint: "The engine's access token", models: {} },
  compatible: { label: "OpenAI-compatible model (your own address)", short: "Kayak's own model", address: true, keyHint: "The key or token your model server expects", models: {} },
};
export const PLUG_KINDS = Object.keys(PLUGS) as PlugKind[];
const DEPLOYED_CHAT: PlugKind[] = ["anthropic", "openai", "google", "xai"];
const CHAT: PlugKind[] = [...DEPLOYED_CHAT, "compatible"]; // what a SuperAdmin may choose for a chat use

/** The models a plug offers for one kind of work. An OpenAI-compatible connection offers its own model name. */
export function modelsFor(kind: PlugKind, cap: Capability, own = ""): string[] {
  if (kind === "compatible") return cap === "chat" && own ? [own] : [];
  return PLUGS[kind].models[cap === "claude" ? "chat" : (cap as "chat")] || [];
}

// ------------------------------------------------------------------ every AI use on Kayak's sites
type Serves = { by: PlugKind | "workers" | "none"; model: string };
const NONE: Serves = { by: "none", model: "" };
const LLAMA = "Llama 3.3 70B", WHISPER = "Whisper large-v3-turbo";
const chat = (e: PlugEnv, prefer?: ProviderId, model?: string): Serves => { const p = pickProvider(e, prefer); return p ? { by: p, model: (p === prefer && model) || modelFor(e, p) } : NONE; };
const claudeOnly = (e: PlugEnv, model?: string): Serves => (e.ANTHROPIC_API_KEY ? { by: "anthropic", model: model || modelFor(e, "anthropic") } : NONE);
const workers = (e: PlugEnv, model: string): Serves => (e.AI ? { by: "workers", model } : NONE);

export interface UseDef {
  id: string; site: AiSite; group: string; label: string; cap: Capability;
  /** The plugs a SuperAdmin may choose for this use. Empty: it always runs as deployed. */
  plugs: PlugKind[];
  /** Who serves it when nothing is chosen, given the keys that are present. */
  deployed: (e: PlugEnv) => Serves;
  /** What people see when no key is present. */
  without: string;
}
const G = { kay: "Kay on the website", voice: "Kay's voice", www: "The website's other features", internal: "The staff portal", meet: "Meet by Kayak", other: "Other Kayak tools" };
const fixed = (id: string, site: AiSite, group: string, label: string, model: string, without: string): UseDef => ({ id, site, group, label, cap: "fixed", plugs: [], deployed: (e) => workers(e, model), without });
const claudeUse = (id: string, label: string, without: string, model?: string): UseDef => ({ id, site: "internal", group: G.internal, label, cap: "claude", plugs: ["anthropic"], deployed: (e) => claudeOnly(e, model), without });

export const AI_USES: UseDef[] = [
  { id: "www.kay.chat", site: "www", group: G.kay, label: "Kay's answers", cap: "chat", plugs: CHAT, deployed: (e) => { const s = chat(e); return s.by === "none" ? workers(e, LLAMA) : s; }, without: "Kay answers with Kayak's own model on Cloudflare. If that is not connected either, Kay says it is not connected yet." },
  { id: "www.kay.smalltalk", site: "www", group: G.kay, label: "Kay's small talk (greetings and thanks)", cap: "chat", plugs: CHAT, deployed: (e) => (e.GEMINI_API_KEY ? { by: "google", model: e.KAY_LITE_MODEL || "gemini-flash-lite-latest" } : chat(e)), without: "Small talk goes to the same model as Kay's other answers." },
  fixed("www.kay.own", "www", G.kay, "Kay in Kayak AI mode (Kayak's own model)", LLAMA, "Visitors are answered in Kayak AI+ mode when a provider key is present."),
  { id: "www.voice.listen", site: "www", group: G.voice, label: "Hearing visitors (speech to text)", cap: "listen", plugs: ["google", "openai", "kay_engine"], deployed: (e) => (e.KAY_LANGUAGE_ENGINE_URL ? { by: "kay_engine", model: "Whisper large-v3" } : e.AI ? { by: "workers", model: WHISPER } : e.GEMINI_API_KEY ? { by: "google", model: "gemini-flash-lite-latest" } : e.OPENAI_API_KEY ? { by: "openai", model: "gpt-4o-mini-transcribe" } : NONE), without: "Voice input is switched off and visitors are asked to type." },
  { id: "www.voice.speak", site: "www", group: G.voice, label: "Kay's spoken replies", cap: "speak", plugs: ["google", "openai", "kay_engine"], deployed: (e) => (e.GEMINI_API_KEY ? { by: "google", model: e.KAY_TTS_MODEL || "gemini-3.8-flash-tts" } : e.KAY_LANGUAGE_ENGINE_URL ? { by: "kay_engine", model: "Indic Parler-TTS" } : e.OPENAI_API_KEY ? { by: "openai", model: "gpt-4o-mini-tts" } : workers(e, "MeloTTS")), without: "The visitor's own device reads the reply aloud." },
  { id: "www.voice.translate", site: "www", group: G.voice, label: "Translation and transliteration by Claude (language pairs the open models do not cover)", cap: "claude", plugs: ["anthropic"], deployed: (e) => claudeOnly(e, e.KAY_TRANSLATE_MODEL || "claude-haiku-5-5"), without: "Those language pairs are not translated. Transliteration uses Kayak's own model." },
  fixed("www.voice.own", "www", G.voice, "Speech, translation and transliteration on Kayak's own models", "Whisper, IndicTrans2, M2M-100, MeloTTS, Llama 3.3", "Kay's voice relies on the provider keys above, or on the visitor's device."),
  { id: "www.voice.engine", site: "www", group: G.voice, label: "Kay language engine (self-hosted speech and translation)", cap: "fixed", plugs: [], deployed: (e) => (e.KAY_LANGUAGE_ENGINE_URL ? { by: "kay_engine", model: "Whisper large-v3, IndicTrans2, MADLAD-400, Indic Parler-TTS" } : NONE), without: "Kay uses Kayak's own models on Cloudflare instead." },
  fixed("www.kay.memory", "www", G.www, "Kay's answer memory (finding approved answers by meaning)", "BGE-M3 embeddings with Vectorize", "Approved answers are found by matching words instead."),
  { id: "www.kay.learning", site: "www", group: G.www, label: "Weekly draft answers from visitors' questions", cap: "chat", plugs: CHAT, deployed: (e) => chat(e, "anthropic"), without: "No drafts are written that week." },

  { id: "internal.assistant", site: "internal", group: G.internal, label: "Kayak AI assistant", cap: "chat", plugs: CHAT, deployed: (e) => chat(e), without: "The assistant says no provider is connected." },
  { id: "internal.memory", site: "internal", group: G.internal, label: "What Kayak AI proposes to remember", cap: "chat", plugs: CHAT, deployed: (e) => chat(e, "anthropic", "claude-haiku-5-5"), without: "Nothing is proposed." },
  { id: "internal.cards", site: "internal", group: G.internal, label: "Business cards: reading details from a request", cap: "chat", plugs: CHAT, deployed: (e) => chat(e), without: "Staff fill in the card fields by hand." },
  { id: "internal.decks", site: "internal", group: G.internal, label: "Presentations: planning a deck", cap: "chat", plugs: CHAT, deployed: (e) => chat(e), without: "Staff start from the service outline instead." },
  claudeUse("internal.footprint", "Digital footprint report (with web search)", "The report cannot run."),
  claudeUse("internal.briefs", "Briefing studio research (with web search)", "Research cannot run."),
  claudeUse("internal.confluence", "Confluence drafting (with web search)", "Issues are not drafted."),
  claudeUse("internal.triage", "Website enquiry triage", "Enquiries are not summarised.", "claude-haiku-5-5"),
  claudeUse("internal.competitors", "Competitor brief", "The brief cannot be written."),
  claudeUse("internal.ocr", "Document Drive: reading documents", "Documents are stored and the details are typed by hand."),
  fixed("internal.voice", "internal", G.internal, "Voice input in the assistant", WHISPER, "Voice input is not available."),
  fixed("internal.meetideas", "internal", G.internal, "Meet feedback: improvement proposals", LLAMA, "The issues people reported are ranked without AI."),

  fixed("meet.captions", "meet", G.meet, "Live captions and transcripts", WHISPER, "Captions are switched off."),
  fixed("meet.translate", "meet", G.meet, "Translation of captions and messages", "M2M-100 and Llama 3.3 70B", "Translation is switched off."),
  fixed("meet.minutes", "meet", G.meet, "Meeting minutes and conversation summaries", LLAMA, "Minutes and summaries are not written."),

  fixed("graphiq.assist", "graphiq", G.other, "GraphIQ: questions to filters, and report drafts", LLAMA, "A template draft is returned and filters are set by hand."),
  { id: "toolbar.assistant", site: "toolbar", group: G.other, label: "KSA Office Toolbar Assistant", cap: "fixed", plugs: [], deployed: (e) => claudeOnly(e), without: "The Assistant says it is not connected." },
];
export const USE: Record<string, UseDef> = Object.fromEntries(AI_USES.map((u) => [u.id, u]));
/** The groups in the order the Settings page shows them. Kayak Learn calls no AI model today. */
export const USE_GROUPS = [G.kay, G.voice, G.www, G.internal, "Kayak Learn", G.meet, G.other];

// ------------------------------------------------------------------ stored state
export interface PlugState {
  keys: Partial<Record<PlugKind, { key: string; url: string; model: string }>>;
  routes: Record<string, { plug: PlugKind; model: string }>;
  /** Why some or all of it could not be read; the caller then runs as deployed. */
  problem: string;
}
export const NO_PLUGS: PlugState = { keys: {}, routes: {}, problem: "" };

/** The sealing secret for plugs, kept apart from whatever else the shared secret protects. */
export const plugSecret = (shared: string) => `kayak-ai-plugs.v1|${shared}`;
export const sealable = (shared: string | undefined): shared is string => !!shared && shared.length >= 16;
/**
 * Seals a key for one connection and, where the connection has an address of Kayak's choosing (a
 * self-hosted model, the language engine), for that address. The key is only ever sent to the address
 * it was saved for: changing the address beside it makes the key unreadable instead of sending it to
 * the new place. Providers whose address is fixed in the code are sealed with no address.
 */
export async function sealPlug(kind: PlugKind, key: string, shared: string, url = ""): Promise<string> {
  return seal(JSON.stringify({ k: kind, key, u: url }), plugSecret(shared));
}
export async function openPlug(kind: PlugKind, sealed: string, shared: string, url = ""): Promise<string> {
  const j = JSON.parse(await unseal(sealed, plugSecret(shared)));
  if (j.k !== kind || typeof j.key !== "string") throw new Error("sealed for a different connection");
  if (String(j.u || "") !== url) throw new Error("sealed for a different address");
  return j.key;
}

// ------------------------------------------------------------------ the address of a connection
const ON_THIS_MACHINE = new Set(["localhost", "127.0.0.1"]);
/**
 * Checks an address typed for a self-hosted model or the language engine. It must be https://, with no
 * user name, password, query or fragment. Plain http:// is accepted only when the portal itself is being
 * run on this machine (development and tests) AND the address is on this machine too. The request's
 * scheme alone is not proof of that: the live portal can be reached over http as well.
 */
export function plugAddress(raw: unknown, requestUrl: string): { url: string } | { error: string } {
  let u: URL, at: URL;
  try { u = new URL(String(raw ?? "").trim().slice(0, 300)); at = new URL(requestUrl); } catch { return { error: "Enter the full address, starting with https://." }; }
  const local = at.protocol === "http:" && ON_THIS_MACHINE.has(at.hostname) && ON_THIS_MACHINE.has(u.hostname);
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) return { error: "The address must start with https://." };
  if (u.username || u.password || u.search || u.hash) return { error: "The address must not hold a user name, a password, a question mark or a # part. Put the key in the key box." };
  return { url: (u.origin + u.pathname).replace(/\/+$/, "") };
}
/** True when two checked addresses are the same place (the form `plugAddress` returns). */
export const sameAddress = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

/** Reads the plugs and choices a site may use. Never throws: on any problem the site runs as deployed. */
export async function loadPlugs(db: D1Database | undefined, shared: string | undefined): Promise<PlugState> {
  if (!db) return NO_PLUGS;
  let plugs: any[], routes: any[];
  try {
    const [p, r] = await db.batch([db.prepare("SELECT kind, sealed, url, model FROM ai_plugs"), db.prepare("SELECT use_id, plug, model FROM ai_routes")]);
    plugs = p.results as any[]; routes = r.results as any[];
  } catch { return { ...NO_PLUGS, problem: "The AI connections tables are not in this database yet." }; }
  const state: PlugState = { keys: {}, routes: {}, problem: "" };
  for (const r of routes) if (USE[r.use_id] && PLUGS[r.plug as PlugKind]) state.routes[r.use_id] = { plug: r.plug, model: String(r.model || "") };
  if (plugs.length && !sealable(shared)) return { ...state, problem: "The sealing secret is missing, so the saved keys cannot be opened." };
  for (const p of plugs) {
    if (!PLUGS[p.kind as PlugKind]) continue;
    // The key opens only for the address stored beside it when it was sealed (see sealPlug).
    try { state.keys[p.kind as PlugKind] = { key: await openPlug(p.kind, p.sealed, shared!, String(p.url || "")), url: String(p.url || ""), model: String(p.model || "") }; }
    catch { state.problem = "A saved key could not be opened (it was sealed with a different secret, or for a different address)."; }
  }
  return state;
}

// ------------------------------------------------------------------ the decision (pure)
export const hasKey = (e: PlugEnv, kind: PlugKind) => (kind === "kay_engine" ? !!e.KAY_LANGUAGE_ENGINE_URL : providerOn(e, kind));

/** The environment with plugged keys laid over the deployed ones. */
export function plugged(env: PlugEnv, state: PlugState): PlugEnv {
  const k = state.keys, out: PlugEnv = { ...env };
  if (k.anthropic) out.ANTHROPIC_API_KEY = k.anthropic.key;
  if (k.openai) out.OPENAI_API_KEY = k.openai.key;
  if (k.google) out.GEMINI_API_KEY = k.google.key;
  if (k.xai) out.XAI_API_KEY = k.xai.key;
  if (k.kay_engine) { out.KAY_LANGUAGE_ENGINE_URL = k.kay_engine.url; out.KAY_LANGUAGE_ENGINE_TOKEN = k.kay_engine.key; }
  if (k.compatible) { out.COMPATIBLE_API_KEY = k.compatible.key; out.COMPATIBLE_URL = k.compatible.url; out.COMPATIBLE_MODEL = k.compatible.model || undefined; }
  return out;
}

/** One way of serving a use. A call site tries them in order. */
export interface Way {
  /** "choice": the plug and model chosen in Settings. "plug": the deployed logic with plugged keys. "deployed": the deployment alone. */
  via: "choice" | "plug" | "deployed";
  /** The keys this attempt may use. Hand it to the functions in ai.ts. */
  env: PlugEnv;
  provider?: PlugKind;
  model?: string;
}

/** Why a saved choice cannot be used, or "" when it can. */
export function choiceProblem(useId: string, r: { plug: PlugKind; model: string }, e: PlugEnv): string {
  const use = USE[useId], plug = PLUGS[r.plug];
  if (!use || !plug) return "The saved choice names something this version does not know.";
  if (!use.plugs.includes(r.plug)) return `${plug.label} cannot serve this.`;
  if (!hasKey(e, r.plug)) return `No key is set for ${plug.label}.`;
  if (r.model && !modelsFor(r.plug, use.cap, e.COMPATIBLE_MODEL).includes(r.model)) return `"${r.model}" is not on the model list for ${plug.label}.`;
  return "";
}

/**
 * The ways to serve one use, best first: the Settings choice (when valid), then the deployed logic with
 * plugged keys, then the deployment alone. With nothing set in Settings there is exactly one way: the
 * deployment alone, as before this feature existed.
 */
export function decide(env: PlugEnv, state: PlugState, useId: string): { ways: Way[]; notes: string[] } {
  const kinds = Object.keys(state.keys) as PlugKind[];
  const over = kinds.length ? plugged(env, state) : env;
  const ways: Way[] = [], notes: string[] = [];
  const r = state.routes[useId];
  if (r) {
    const why = choiceProblem(useId, r, over);
    if (why) notes.push(`${why} Using the deployed set-up instead.`);
    else ways.push({ via: "choice", env: over, provider: r.plug, model: r.model || (r.plug === "compatible" ? over.COMPATIBLE_MODEL : undefined) });
  }
  if (kinds.length) ways.push({ via: "plug", env: over });
  // The deployment alone is worth a try only where a plugged key replaced a deployed one.
  if (!kinds.length || kinds.some((k) => hasKey(env, k))) ways.push({ via: "deployed", env });
  return { ways, notes };
}

/** The model a plug uses when the choice names the plug but no model. */
export function defaultModel(kind: PlugKind, cap: Capability, e: PlugEnv): string {
  if (kind === "kay_engine") return "as hosted";
  return cap === "speak" || cap === "listen" ? modelsFor(kind, cap)[0] || "" : modelFor(e, kind);
}

/** Who serves a use right now, for the Settings page. Never holds a key. */
export function serving(useId: string, env: PlugEnv, state: PlugState): { by: Serves["by"]; model: string; key: "plug" | "deployed" | "not needed" | "missing"; via: Way["via"]; note: string } {
  const { ways, notes } = decide(env, state, useId);
  const w = ways[0], use = USE[useId];
  const s: Serves = w.via === "choice" ? { by: w.provider!, model: w.model || defaultModel(w.provider!, use.cap, w.env) } : use.deployed(w.env);
  const key = s.by === "workers" ? "not needed" : s.by === "none" ? "missing" : state.keys[s.by] ? "plug" : "deployed";
  return { ...s, key, via: w.via, note: notes[0] || "" };
}

// ------------------------------------------------------------------ the hub
export class NotConnected extends Error { constructor(what = "An AI provider") { super(`${what} is not connected.`); } }

/** For uses served through ai.ts: the provider and model one way gives. `prefer` is the deployed logic's own preference. */
export function chatOf(w: Way, prefer?: string): { id: ProviderId; model?: string } {
  if (w.via === "choice") return { id: w.provider as ProviderId, model: w.model };
  const id = pickProvider(w.env, prefer);
  if (!id) throw new NotConnected();
  return { id };
}
export interface HubOpts {
  db?: D1Database; // where this site's copy of the plugs, and its "last worked" record, live
  secret?: string; // the secret the copy is sealed with
  site: AiSite;
  /** Runs record-keeping after the response (ctx.waitUntil). Without it the hub waits for the write. */
  defer?: (p: Promise<unknown>) => void;
}
const lastWrite = new Map<string, number>(); // per worker instance: keeps "it worked" writes to one a minute per use

export class AiHub {
  /** Plugged keys over deployed ones. For the functions in ai.ts; never for a response or a log. */
  readonly keys: PlugEnv;
  constructor(readonly env: PlugEnv, readonly state: PlugState, private o: HubOpts) { this.keys = plugged(env, state); }
  has(kind: PlugKind) { return hasKey(this.keys, kind); }
  /** True when one of the four chat providers has a key, which is what the deployed logic picks from. */
  any() { return DEPLOYED_CHAT.some((k) => this.has(k)); }
  /** True when this use can be served: Settings chose a usable connection for it, or the deployed logic has a provider. */
  serves(useId: string) { return !!this.choice(useId) || this.any(); }
  key(kind: PlugKind): string { return String((kind === "kay_engine" ? this.keys.KAY_LANGUAGE_ENGINE_TOKEN : this.keys[PROVIDERS[kind].key]) || ""); }
  url(kind: "kay_engine" | "compatible"): string { return String((kind === "kay_engine" ? this.keys.KAY_LANGUAGE_ENGINE_URL : this.keys.COMPATIBLE_URL) || "").replace(/\/+$/, ""); }
  ways(useId: string): Way[] { return decide(this.env, this.state, useId).ways; }
  /** The plug and model chosen in Settings for this use, when the choice is valid. */
  choice(useId: string): Way | null { const w = this.ways(useId)[0]; return w.via === "choice" ? w : null; }

  /** Removes every key this worker knows from a message before it is shown, logged or stored. */
  clean(e: unknown): string {
    let m = String((e as any)?.message || e || "The AI service failed.");
    for (const env of [this.env, this.keys]) for (const k of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY", "COMPATIBLE_API_KEY", "KAY_LANGUAGE_ENGINE_TOKEN"] as const) {
      const v = env[k]; if (v && v.length >= 6) m = m.split(v).join("[key hidden]");
    }
    return m.replace(/\b(sk|xai|AIza)[-_A-Za-z0-9]{16,}/g, "[key hidden]").slice(0, 300);
  }

  /**
   * Runs one AI use. `fn` is tried with each way in turn; the first that succeeds wins. When an earlier
   * way failed, the fallback and its reason are recorded. When all fail, the last provider error is thrown
   * (with nothing set in Settings that is the deployed behaviour, as it was before this feature).
   */
  async run<T>(useId: string, fn: (w: Way) => Promise<T>): Promise<T> {
    const { ways, notes } = decide(this.env, this.state, useId);
    let why = notes[0] || "", last: unknown = null, real: unknown = null;
    for (const w of ways) {
      let out: T;
      try { out = await fn(w); }
      catch (e) {
        last = e;
        if (!(e instanceof NotConnected)) { real = e; if (!why && w.via !== "deployed") why = this.fellWhy(e); }
        continue;
      }
      await this.record(useId, { ok: true, via: w.via, fell: why });
      return out;
    }
    // A provider's own failure says more than "not connected", so it is the one reported when both happened.
    await this.record(useId, { ok: false, via: "deployed", fell: why, error: this.clean(real ?? last) });
    throw real ?? last;
  }
  /** For call sites that stream: they walk `ways()` themselves and report the outcome here. */
  fellWhy(e: unknown) { return `${this.clean(e)} Using the deployed set-up instead.`; }
  worked(useId: string, w: Pick<Way, "via">, fell = "") { return this.record(useId, { ok: true, via: w.via, fell }); }
  /** How a call that follows no choice is being served: with plugged keys, or by the deployment alone. */
  get base(): Pick<Way, "via"> { return { via: Object.keys(this.state.keys).length ? "plug" : "deployed" }; }
  failed(useId: string, e: unknown, fell = "") { return this.record(useId, { ok: false, via: "deployed", fell, error: this.clean(e) }); }

  /** A request in Anthropic's own shape. Returns the last answer, good or bad; the caller words the error. */
  async claude(useId: string, body: Record<string, unknown>, o: { model?: string } = {}): Promise<{ ok: boolean; status: number; json: any; model: string }> {
    let last = { ok: false, status: 0, json: { error: { message: "Claude is not connected." } } as any, model: "" };
    try {
      return await this.run(useId, async (w) => {
        const key = w.env.ANTHROPIC_API_KEY;
        if (!key) throw new NotConnected("Claude");
        const model = (w.provider === "anthropic" && w.model) || o.model || modelFor(w.env, "anthropic");
        const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: JSON.stringify({ ...body, model }) });
        const json: any = await r.json().catch(() => ({}));
        if (json?.error?.message) json.error.message = this.clean(json.error.message);
        last = { ok: r.ok, status: r.status, json, model };
        if (!r.ok) throw new Error(`Claude: ${json?.error?.message || r.status}`);
        return last;
      });
    } catch { return last; }
  }

  private async record(useId: string, r: { ok: boolean; via: Way["via"]; fell: string; error?: string }) {
    const db = this.o.db;
    if (!db) return;
    // "It worked, nothing unusual" is written at most once a minute per use; fallbacks and failures once every 20 seconds.
    const quiet = r.ok && !r.fell, tag = `${this.o.site}|${useId}|${quiet ? "ok" : "x"}`, now = Date.now();
    if (now - (lastWrite.get(tag) || 0) < (quiet ? 60_000 : 20_000)) return;
    lastWrite.set(tag, now);
    const at = new Date(now).toISOString();
    const p = (r.ok
      ? db.prepare("INSERT INTO ai_use_status (use_id, ok_at, ok_via, fell_at, fell_why) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(use_id) DO UPDATE SET ok_at = ?2, ok_via = ?3, fell_at = ?4, fell_why = ?5").bind(useId, at, r.via, r.fell ? at : null, r.fell || null)
      : db.prepare("INSERT INTO ai_use_status (use_id, err_at, err, fell_at, fell_why) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(use_id) DO UPDATE SET err_at = ?2, err = ?3, fell_at = COALESCE(?4, fell_at), fell_why = COALESCE(?5, fell_why)").bind(useId, at, r.error || "", r.fell ? at : null, r.fell || null)
    ).run().catch(() => {});
    if (this.o.defer) this.o.defer(p); else await p;
  }

  /** Tells the staff portal which deployed keys this site holds (yes or no, never the key), about every ten minutes. */
  async report() {
    const db = this.o.db, tag = `${this.o.site}|report`, now = Date.now();
    if (!db || now - (lastWrite.get(tag) || 0) < 600_000) return;
    lastWrite.set(tag, now);
    const p = db.prepare("INSERT INTO ai_site_report (site, at, report) VALUES (?1, ?2, ?3) ON CONFLICT(site) DO UPDATE SET at = ?2, report = ?3")
      .bind(this.o.site, new Date(now).toISOString(), JSON.stringify(presence(this.env))).run().catch(() => {});
    if (this.o.defer) this.o.defer(p); else await p;
  }
}

/** Which deployed keys a site holds, and the model names it was deployed with. Holds no key. */
export function presence(e: PlugEnv) {
  return {
    has: { anthropic: !!e.ANTHROPIC_API_KEY, openai: !!e.OPENAI_API_KEY, google: !!e.GEMINI_API_KEY, xai: !!e.XAI_API_KEY, kay_engine: !!e.KAY_LANGUAGE_ENGINE_URL, workers: !!e.AI },
    models: { ANTHROPIC_MODEL: e.ANTHROPIC_MODEL, OPENAI_MODEL: e.OPENAI_MODEL, XAI_MODEL: e.XAI_MODEL, GEMINI_MODEL: e.GEMINI_MODEL, KAY_LITE_MODEL: e.KAY_LITE_MODEL, KAY_TTS_MODEL: e.KAY_TTS_MODEL, KAY_TRANSLATE_MODEL: e.KAY_TRANSLATE_MODEL, AI_DEFAULT_PROVIDER: e.AI_DEFAULT_PROVIDER },
  };
}
/** A stand-in environment built from another site's report, for describing who serves its uses. It holds no key and must never be used for a call. */
export function fromPresence(r: ReturnType<typeof presence>): PlugEnv {
  const y = (b: boolean) => (b ? "present" : undefined);
  return { ...r.models, ANTHROPIC_API_KEY: y(r.has.anthropic), OPENAI_API_KEY: y(r.has.openai), GEMINI_API_KEY: y(r.has.google), XAI_API_KEY: y(r.has.xai), KAY_LANGUAGE_ENGINE_URL: y(r.has.kay_engine), AI: r.has.workers || undefined };
}

export async function connect(env: PlugEnv, o: HubOpts): Promise<AiHub> {
  const hub = new AiHub(env, await loadPlugs(o.db, o.secret), o);
  if (o.site !== "internal") await hub.report();
  return hub;
}
