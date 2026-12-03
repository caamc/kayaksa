// meet.kayaksa.com - Kayak Meet. Kayak's own meeting service: browser to browser audio and video
// (end-to-end encrypted by WebRTC), Kayak's own signalling (Durable Objects), live captions and
// minutes on Cloudflare Workers AI, recordings in Kayak's own R2 storage, and feedback that feeds an
// improvement log approved by administrators. No meeting vendor is involved.
import { Hono } from "hono";
import { securityHeaders, sameOrigin, str, rateLimit } from "../../../packages/core/src/http";
import { stagingRibbon, isStaging } from "../../../packages/core/src/site";
import { shield, auditFull } from "../../../packages/core/src/shield";
import { verifyMeet, type MeetClaims } from "../../../packages/core/src/meettoken";
import { decideAccess, accessFacts, accessOf, ACCESS_LABEL, type MeetAccess } from "../../../packages/core/src/meetaccess";
import { Room } from "./room";
import { Space } from "./space";
export { Room, Space };

import type { Env } from "./env";
import { auth, currentMember, needMember, employeeOnly } from "./auth";
import { ws, serveFile } from "./workspace";
import { people, castPublic } from "./people";
import { calApi, calPages } from "./calendar";
import { gate as usageGate } from "./usage";
import { REC_PART, REC_SLICE_MS, REC_MAX_HELD, partRefusal, partsOf, finishRecording, addCheckpoint, dropCheckpoints, recordingState, wrongType, sha256Hex } from "./recordings";
import { containerOfMime, fileOf } from "../../../packages/core/src/recording";
import { captionReceipt, segmentAsked, RECEIPT_MS, type Segment } from "./captions";
import { translate, langCode, langName } from "./translate";
import { desktopDownloadsOpen, olderThan, DESKTOP_SAFE_FROM } from "../public/assets/desktop-release.js";
type C = { Bindings: Env; Variables: { claims: RoomClaims; meeting: any; access: MeetAccess } };
const app = new Hono<C>();
const ROOM_RE = /^[a-z0-9]{3}-[a-z0-9]{4}-[a-z0-9]{3}$/;

// A staging copy says so on every page and keeps out of search engines. On production this does nothing.
app.use("*", stagingRibbon());
app.get("/healthz", (c) => c.json({ ok: true, site: "meet" }));
// Public pages (product, download, sign-in) may be indexed; everything else stays out of search engines.
const PUBLIC_PAGES = new Set(["/", "/download", "/robots.txt", "/sitemap.xml"]);
app.use("*", async (c, next) => { await next(); if (!PUBLIC_PAGES.has(c.req.path) && c.res.status !== 101) { c.res = new Response(c.res.body, c.res); c.res.headers.set("X-Robots-Tag", "noindex, nofollow"); } });
// 'wasm-unsafe-eval' lets the self-hosted MediaPipe model (backgrounds) compile its WebAssembly;
// it does not allow eval() of JavaScript.
app.use("*", securityHeaders({ noindex: false, script: ["'wasm-unsafe-eval'"], permissions: "camera=(self), microphone=(self), display-capture=(self), autoplay=(self), fullscreen=(self), geolocation=(), payment=(), usb=()" }));
// A client office or a Kayak floor shares one address: chat refreshes every 4 s and live captions
// post every few seconds per person, so Meet allows far more per address than the brochure sites.
app.use("*", shield("meet", (e) => e.DB, { allowGoodBots: false, burstLimit: 1500, botPaths: (p) => p === "/" || p === "/download" || p === "/robots.txt" || p === "/sitemap.xml" || p.startsWith("/assets/") || p.startsWith("/_shared/") || /^\/[0-9a-f]{32}\.txt$/.test(p) }));
app.use("/api/*", sameOrigin());

// ---------------------------------------------------------------- access
// Who may join is one decision, made in packages/core/src/meetaccess.ts from the meeting's class (open,
// organisation, private, highly confidential), the account signed in and any signed invitation link.
// Being a Kayak employee, an administrator or support opens nothing by itself. The same decision guards
// the join page, the live connection and every route below that reads or adds to a meeting.
type Refusal = { status: 401 | 403 | 404; code: string; error: string };
const REFUSE: Record<string, Refusal> = {
  link: { status: 401, code: "link", error: "This invitation link is not valid or has expired. Ask the host for a new one." },
  signin: { status: 401, code: "signin", error: "Sign in to join this meeting." },
  // A link was shown, but this meeting opens only to the people it was shared with, signed in as themselves.
  account: { status: 401, code: "account", error: "Sign in with the account this meeting was shared with. An invitation link can't open it." },
  not_invited: { status: 403, code: "not_invited", error: "This meeting hasn't been shared with your account. Ask the host to invite you, or open the guest link they sent you." },
  uninvited: { status: 403, code: "uninvited", error: "This invitation no longer opens this meeting. Ask the host to invite you again." },
  none: { status: 404, code: "none", error: "This meeting does not exist. Check the address with the host." },
  cancelled: { status: 404, code: "cancelled", error: "This meeting was cancelled." },
};
/** What the meeting room is told about someone: built here, never taken from the browser. `w`: must wait for the host. */
type RoomClaims = MeetClaims & { w?: boolean };
type Entry = { claims: RoomClaims; meeting: any; access: MeetAccess };
/** Who is asking, and may they join? Returns their claims and the meeting, or the reason they may not (so the page can say what to do). */
async function accessTo(c: any, roomId?: string): Promise<Entry | Refusal> {
  const id = roomId || c.req.param("room");
  const t = c.req.query("t") || c.req.header("X-Meet-Token");
  const cl = t ? await verifyMeet(c.env.MEET_SIGNING_KEY, t) : null;
  const link = cl && cl.r === id ? cl : null;
  const m = await currentMember(c);
  // Nothing about a meeting, not even whether it exists, is said to someone with neither a link nor a session.
  // (A knock like that on a Highly confidential meeting is still written down.)
  if (!link && !m) {
    if (id && ROOM_RE.test(id)) {
      const row: any = await c.env.DB.prepare("SELECT COALESCE(p.access, m.access) access FROM meetings m LEFT JOIN meetings p ON p.id = m.parent_id WHERE m.id = ? AND m.status != 'cancelled'").bind(id).first();
      if (row && accessOf(row.access) === "confidential") await auditAccess(c, id, { outcome: "R", reason: t ? "bad_link" : "no_credentials", via: null }, null, null);
    }
    return t ? REFUSE.link : REFUSE.signin;
  }
  if (!id || !ROOM_RE.test(id)) return REFUSE.none;
  const mt: any = await c.env.DB.prepare("SELECT * FROM meetings WHERE id = ?").bind(id).first();
  if (!mt) return REFUSE.none;
  if (mt.status === "cancelled") return REFUSE.cancelled;
  const f = await accessFacts(c.env.DB, mt, { email: m?.email, memberId: m?.id, linkEmail: link?.e });
  const d = decideAccess(mt, f.parent, { account: m, inConversation: f.inConversation, host: f.host, link: link ? { role: link.role, email: link.e, inConversation: f.linkInConversation } : null });
  if (d.access === "confidential") await auditAccess(c, id, d, m?.id || null, (d.via === "link" ? link?.e : m?.email) || null);
  if (d.outcome === "R") {
    if (t && !link) return REFUSE.link;
    if (m) return REFUSE.not_invited;
    return d.reason === "link_not_invited" ? REFUSE.uninvited : d.access === "confidential" ? REFUSE.account : REFUSE.link;
  }
  const who = d.via === "link" ? { n: link!.n, e: link!.e } : { n: m!.name, e: m!.email };
  return { claims: { r: id, role: d.role!, ...who, x: Date.now() + 12 * 3_600_000, ...(d.outcome === "W" ? { w: true } : {}) }, meeting: mt, access: d.access };
}
/** Highly confidential: every answer, yes or no, is kept with its reason. Never the title or anything said. */
const auditAccess = (c: any, room: string, d: { outcome: string; reason: string; via: string | null }, memberId: string | null, who: string | null) =>
  auditFull(c as any, c.env.DB, memberId, "meet.access", { room, access: "confidential", outcome: d.outcome, reason: d.reason, via: d.via, who, at: String(c.req.path).replace(room, ":room").slice(0, 60) });
const refused = (a: Entry | Refusal): a is Refusal => "status" in a;
async function needRoom(c: any, next: () => Promise<void>) {
  const a = await accessTo(c);
  if (refused(a)) return c.json({ error: a.error, code: a.code }, a.status);
  c.set("claims", a.claims);
  c.set("meeting", a.meeting);
  c.set("access", a.access);
  await next();
}
/** Highly confidential meetings are not recorded, captioned, transcribed or summarised. Refused here, whatever the page shows. */
const notConfidential = (what: string) => async (c: any, next: () => Promise<void>) =>
  c.get("access") === "confidential" ? c.json({ error: `This meeting is Highly confidential, so ${what}.`, code: "confidential" }, 403) : next();

app.get("/api/room/:room", needRoom, (c) => {
  const cl = c.get("claims"), m = c.get("meeting"), access = c.get("access");
  return c.json({ id: m.id, title: m.title, kind: m.kind, host: m.host_name, startsAt: m.starts_at, status: m.status, role: cl.role, name: cl.n || null, email: cl.e || null, lobby: !!m.lobby || !!cl.w, wait: !!cl.w, access, accessLabel: ACCESS_LABEL[access], ai: !!c.env.AI && access !== "confidential" });
});

// STUN tells each browser its public address; TURN relays media only when a firewall blocks direct paths.
app.get("/api/ice/:room", needRoom, async (c) => {
  const ice: any[] = [{ urls: ["stun:stun.cloudflare.com:3478"] }];
  // The relay is only handed out while the monthly Cloudflare Realtime data limit has room left.
  // Short-lived (1 hour), so a stop takes effect quickly even for credentials already issued.
  if (c.env.TURN_KEY_ID && c.env.TURN_KEY_API_TOKEN && (await usageGate(c.env)).turn) {
    const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${c.env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: "POST", headers: { Authorization: `Bearer ${c.env.TURN_KEY_API_TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ ttl: 3600 }),
    }).catch(() => null);
    const j: any = r && r.ok ? await r.json().catch(() => null) : null;
    if (j?.iceServers) return c.json({ iceServers: j.iceServers, relay: true });
  }
  return c.json({ iceServers: ice, relay: false });
});

app.get("/ws/:room", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") return c.text("Expected a WebSocket", 426);
  const origin = c.req.header("Origin");
  if (origin && origin !== new URL(c.req.url).origin) return c.text("Forbidden", 403);
  const id = c.req.param("room");
  const a = await accessTo(c, id);
  if (refused(a)) return c.text(a.error, a.status);
  const cl = a.claims, mt = a.meeting;
  // Only the name is the person's own to choose, and only when their account or link carries none. The
  // role and whether they must wait come from the decision above, whatever the address asks for.
  const claims = { ...cl, n: cl.n || str(c.req.query("name"), 60) || "Guest" };
  await auditFull(c as any, c.env.DB, cl.e || null, "meet.joined", { room: id, role: cl.role, name: claims.n, ...(cl.w ? { wait: true } : {}) });
  const stub = c.env.ROOMS.get(c.env.ROOMS.idFromName(id));
  const h = new Headers(c.req.raw.headers);
  h.set("X-Claims", JSON.stringify(claims));
  h.set("X-Meeting", JSON.stringify({ id: mt.id, title: mt.title, kind: mt.kind, lobby: mt.lobby, status: mt.status, access: a.access }));
  return stub.fetch(new Request(c.req.url, { headers: h }));
});

// ---------------------------------------------------------------- live captions (Workers AI Whisper)
app.post("/api/transcribe/:room", needRoom, notConfidential("nothing said in it is captioned or transcribed"), async (c) => {
  if (!c.env.AI) return c.json({ error: "Captions are not switched on for Meet (Kayak AI is not connected). Tell your Kayak administrator.", code: "ai_off" }, 503);
  const cl = c.get("claims");
  // The page names the piece of speech it is sending (its run of captions, the piece's number, how long
  // ago it ended), so the same piece sent again is known for what it is. The time is taken before the
  // audio is read, so a slow upload does not make the speech look later than it was.
  const seg = segmentAsked(c.req.query("st"), c.req.query("seq"), c.req.query("age"), Date.now());
  if (!(await rateLimit(c.env.DB, `cap:${cl.r}:${cl.e || cl.n || "g"}:${c.req.header("CF-Connecting-IP")}`, 40, 60))) return c.json({ error: "slow down" }, 429);
  const buf = await c.req.arrayBuffer();
  if (buf.byteLength < 2000 || buf.byteLength > 1_200_000) return c.json({ text: "" });
  const b = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
  try {
    // Notes.AI: Whisper detects the language of every phrase by itself. When it is unsure (short or
    // mixed-language phrases, common with Hinglish), the speaker's own recent language is used as a hint.
    const audio = btoa(bin);
    let r: any = await c.env.AI.run("@cf/openai/whisper-large-v3-turbo" as any, { audio, task: "transcribe", vad_filter: true, condition_on_previous_text: false } as any);
    let conf = Number(r?.transcription_info?.language_probability);
    const hint = /^[a-z]{2,3}$/.test(c.req.query("hint") || "") ? c.req.query("hint")! : "";
    const detected = String(r?.transcription_info?.language || "").toLowerCase().slice(0, 8);
    if (hint && detected && detected !== hint && conf < 0.5) {
      const again: any = await c.env.AI.run("@cf/openai/whisper-large-v3-turbo" as any, { audio, task: "transcribe", language: hint, vad_filter: true, condition_on_previous_text: false } as any).catch(() => null);
      if (clean(again?.text)) { r = { ...again, transcription_info: { language: hint, language_probability: conf } }; }
    }
    const text = clean(r?.text);
    if (!text) return c.json({ text: "" });
    const lang = String(r?.transcription_info?.language || "").toLowerCase().slice(0, 8) || (/^[\x00-\x7F]*$/.test(text) ? "en" : "");
    conf = Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : NaN;
    if (lang === "en") return c.json(await receipted(c, { text, lang, en: null, conf: Number.isFinite(conf) ? conf : null }, seg));
    // Live translation to English: text first (fast), then the audio itself if that fails.
    let en = await toEnglish(c.env.AI, text, lang);
    if (!en) {
      const t: any = await c.env.AI.run("@cf/openai/whisper-large-v3-turbo" as any, { audio: btoa(bin), task: "translate", vad_filter: true } as any).catch(() => null);
      en = clean(t?.text);
    }
    return c.json(await receipted(c, { text, lang: lang || null, en: en && en.toLowerCase() !== text.toLowerCase() ? en : null, conf: Number.isFinite(conf) ? conf : null }, seg));
  } catch (first: any) {
    try {
      const r: any = await c.env.AI.run("@cf/openai/whisper" as any, { audio: [...b] } as any);
      const text = clean(r?.text);
      return c.json(text ? await receipted(c, { text, lang: null, en: null, conf: null, fallback: true }, seg) : { text: "", fallback: true });
    } catch (e: any) {
      // Say why, to the person and in the log: a silent empty caption looks like "captions don't work".
      const why = aiProblem(e, first);
      console.error("meet.transcribe failed", JSON.stringify({ room: cl.r, code: why.code, first: String(first?.message || first).slice(0, 300), second: String(e?.message || e).slice(0, 300) }));
      return c.json({ text: "", error: why.message, code: why.code }, 502);
    }
  }
});

/** Adds the receipt the meeting room asks for before it shows a line as a caption or writes it to the transcript.
 *  The receipt covers the piece of speech the page named, when it named one (pages loaded before that do not). */
async function receipted(c: any, line: { text: string; lang: string | null; en: string | null; conf: number | null; fallback?: boolean }, seg: Segment | null) {
  const cl: MeetClaims = c.get("claims");
  const exp = Date.now() + RECEIPT_MS;
  return { ...line, exp, ...seg, sig: await captionReceipt(c.env.MEET_SIGNING_KEY, { room: cl.r, who: cl.e || "", text: line.text, en: line.en, lang: line.lang, conf: line.conf, exp, ...seg }) };
}

/** Turns a Workers AI failure into a short reason a person can act on (never the raw provider text). */
function aiProblem(...errs: any[]): { code: string; message: string } {
  const t = errs.map((e) => String(e?.message || e || "")).join(" ").toLowerCase();
  if (/neuron|quota|allocation|limit.*(exceed|reach)|4006|3036|429|capacity/.test(t)) return { code: "ai_limit", message: "Kayak AI has reached its usage limit for now, so captions, translation and minutes are paused. Tell your Kayak administrator." };
  if (/no such model|model.*not found|5007|unknown model/.test(t)) return { code: "ai_model", message: "The speech model is not available on Kayak's AI service. Tell your Kayak administrator." };
  if (/auth|permission|10000|forbidden|unauthor/.test(t)) return { code: "ai_access", message: "Kayak AI is not switched on for Meet. Tell your Kayak administrator." };
  if (/timeout|timed out|network|fetch failed|503|502/.test(t)) return { code: "ai_unreachable", message: "Kayak AI could not be reached. Captions will try again." };
  return { code: "ai_error", message: "Kayak AI returned an error, so this was not transcribed. Captions will try again." };
}

/** English for a caption or a chat line ("" when it could not be translated). */
async function toEnglish(ai: Ai, text: string, lang?: string): Promise<string> {
  return (await translate(ai, text, "en", lang && lang !== "en" ? lang : undefined)).text.slice(0, 2000);
}

// Chat and captions on demand: translate a short text into the viewer's language (English by default).
app.post("/api/translate/:room", needRoom, async (c) => {
  if (!c.env.AI) return c.json({ error: "Translation is not switched on for Meet (Kayak AI is not connected). Tell your Kayak administrator.", code: "ai_off" }, 503);
  const cl = c.get("claims");
  if (!(await rateLimit(c.env.DB, `tr:${cl.r}:${c.req.header("CF-Connecting-IP")}`, 60, 60))) return c.json({ error: "Too many translations. Wait a moment." }, 429);
  const b = await c.req.json<any>().catch(() => ({}));
  const text = str(b.text, 2000);
  if (!text) return c.json({ en: "", text: "" });
  const to = langCode(b.to) || "en";
  const r = await translate(c.env.AI, text, to, langCode(b.from) || undefined);
  if (!r.text) {
    const why = aiProblem(r.error);
    console.error("meet.translate failed", JSON.stringify({ to, code: why.code, error: String((r.error as any)?.message || r.error || "empty").slice(0, 300) }));
    return c.json({ en: to === "en" ? "" : null, text: "", to, error: why.code === "ai_error" ? `This could not be translated into ${langName(to)} just now.` : why.message, code: why.code }, 502);
  }
  return c.json({ en: to === "en" ? r.text.slice(0, 2000) : null, text: r.text.slice(0, 2000), to });
});

// Whisper sometimes "hears" stock phrases in silence; drop them.
const HALLUCINATIONS = /^(thank you\.?|thanks for watching\.?|you|bye\.?|\.|subtitles by.*|please subscribe.*)$/i;
const clean = (t: unknown) => { const s = String(t || "").replace(/\s+/g, " ").trim(); return HALLUCINATIONS.test(s) ? "" : s.slice(0, 1000); };

// ---------------------------------------------------------------- town halls: Cloudflare Realtime (SFU)
// The browser never sees the Realtime app secret: every call goes through these routes, which check
// the meeting invitation and a signed ticket that ties the Realtime session to this meeting.
const SFU = "https://rtc.live.cloudflare.com/v1/apps";
async function sfuSig(key: string, room: string, session: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode("sfu:" + key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(room + "|" + session));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/[+/=]/g, (ch) => ({ "+": "-", "/": "_", "=": "" })[ch]!);
}
async function sfuCall(env: Env, path: string, method: string, body?: unknown) {
  const r = await fetch(`${SFU}/${env.CF_REALTIME_APP_ID}${path}`, { method, headers: { Authorization: `Bearer ${env.CF_REALTIME_APP_SECRET}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).catch(() => null);
  if (!r) return { ok: false, status: 502, j: { errorCode: "unreachable", errorDescription: "Cloudflare Realtime could not be reached." } };
  const j: any = await r.json().catch(() => ({}));
  return { ok: r.ok && !j.errorCode, status: r.status, j };
}
const sfuGate = async (c: any, next: () => Promise<void>) => {
  if (!c.env.CF_REALTIME_APP_ID || !c.env.CF_REALTIME_APP_SECRET) return c.json({ error: "Town halls are not switched on yet." }, 503);
  if (c.get("meeting").kind !== "townhall") return c.json({ error: "Not a town hall." }, 400);
  // Hard stop at Kayak's monthly Cloudflare Realtime limits: no new sessions or tracks past them.
  const g = await usageGate(c.env);
  if (!g.sfu) return c.json({ error: "This month's town-hall allowance has been used, so town halls are paused until it renews.", capped: true }, 429);
  const cl = c.get("claims");
  if (!(await rateLimit(c.env.DB, `sfu:${cl.r}:${c.req.header("CF-Connecting-IP")}`, 240, 60))) return c.json({ error: "slow down" }, 429);
  return next();
};
const SESSION_RE = /^[\w-]{8,100}$/, TRACK_RE = /^[\w:-]{1,80}$/, MID_RE = /^[\w-]{1,16}$/;
async function sfuSession(c: any) {
  const b = await c.req.json().catch(() => ({}));
  const s = String(b.session || "");
  if (!SESSION_RE.test(s) || String(b.ticket || "") !== (await sfuSig(c.env.MEET_SIGNING_KEY || "", c.req.param("room"), s))) return null;
  return { s, b };
}
const sdp = (d: any) => (d && (d.type === "offer" || d.type === "answer") && typeof d.sdp === "string" && d.sdp.length < 200_000 ? { type: d.type, sdp: d.sdp } : undefined);
app.post("/api/sfu/:room/session", needRoom, sfuGate, async (c) => {
  const r = await sfuCall(c.env, "/sessions/new", "POST");
  if (!r.ok || !SESSION_RE.test(String(r.j.sessionId || ""))) return c.json({ error: "The town hall couldn't connect. Try again." }, 502);
  return c.json({ session: r.j.sessionId, ticket: await sfuSig(c.env.MEET_SIGNING_KEY || "", c.req.param("room"), r.j.sessionId) });
});
app.post("/api/sfu/:room/tracks", needRoom, sfuGate, async (c) => {
  const x = await sfuSession(c); if (!x) return c.json({ error: "Bad ticket." }, 403);
  const tracks = (Array.isArray(x.b.tracks) ? x.b.tracks : []).slice(0, 40).map((t: any) => t.location === "remote"
    ? (SESSION_RE.test(String(t.sessionId)) && TRACK_RE.test(String(t.trackName)) ? { location: "remote", sessionId: t.sessionId, trackName: t.trackName } : null)
    : (MID_RE.test(String(t.mid)) && TRACK_RE.test(String(t.trackName)) ? { location: "local", mid: t.mid, trackName: t.trackName } : null)).filter(Boolean);
  if (!tracks.length) return c.json({ error: "No tracks." }, 400);
  const r = await sfuCall(c.env, `/sessions/${x.s}/tracks/new`, "POST", { tracks, ...(sdp(x.b.sessionDescription) ? { sessionDescription: sdp(x.b.sessionDescription) } : {}) });
  return c.json(r.j, r.ok ? 200 : 502);
});
app.post("/api/sfu/:room/renegotiate", needRoom, sfuGate, async (c) => {
  const x = await sfuSession(c); if (!x) return c.json({ error: "Bad ticket." }, 403);
  if (!sdp(x.b.sessionDescription)) return c.json({ error: "Bad description." }, 400);
  const r = await sfuCall(c.env, `/sessions/${x.s}/renegotiate`, "PUT", { sessionDescription: sdp(x.b.sessionDescription) });
  return c.json(r.j, r.ok ? 200 : 502);
});
app.post("/api/sfu/:room/close", needRoom, sfuGate, async (c) => {
  const x = await sfuSession(c); if (!x) return c.json({ error: "Bad ticket." }, 403);
  const mids = (Array.isArray(x.b.mids) ? x.b.mids : []).map(String).filter((m: string) => MID_RE.test(m)).slice(0, 40);
  if (!mids.length) return c.json({});
  const d = sdp(x.b.sessionDescription);
  const r = await sfuCall(c.env, `/sessions/${x.s}/tracks/close`, "PUT", { tracks: mids.map((mid: string) => ({ mid })), force: !d, ...(d ? { sessionDescription: d } : {}) });
  return c.json(r.j, r.ok ? 200 : 502);
});

// ---------------------------------------------------------------- Notes.AI: the evidence-grade record
// A plain-text record of everything transcribed: UTC time, speaker, breakout room, the words as spoken,
// the language Whisper detected (with its confidence) and an English rendering. A SHA-256 fingerprint of
// the record is written into it and into Kayak's audit log, so any later change to a copy can be detected.
// Lines are read in the order they were spoken (`at`), which is not always the order they reached the server.
app.get("/api/notes/:room", needRoom, hostOnlyNotes, async (c) => {
  const id = c.req.param("room");
  const m = await c.env.DB.prepare("SELECT id, title, kind, host_name, started_at, ended_at, starts_at FROM meetings WHERE id = ?").bind(id).first<any>();
  const { results } = await c.env.DB.prepare("SELECT at, speaker, text, text_en, lang, conf, room FROM transcript WHERE meeting_id = ? ORDER BY at, id").bind(id).all<any>();
  const langs: Record<string, number> = {};
  for (const r of results) if (r.lang) langs[r.lang] = (langs[r.lang] || 0) + 1;
  const lines = results.map((r: any, i: number) => [
    `[${String(i + 1).padStart(4, "0")}] ${r.at.replace("T", " ").replace(/\.\d+Z$/, "Z")}  ${r.speaker}${r.room ? `  (breakout: ${r.room})` : ""}`,
    `       Language: ${r.lang ? langName(r.lang) : "not detected"}${r.conf != null ? ` (confidence ${Math.round(r.conf * 100)}%)` : ""}`,
    `       As spoken: ${r.text}`,
    ...(r.text_en && r.lang !== "en" ? [`       English:   ${r.text_en}`] : []),
  ].join("\n"));
  const body = [
    "NOTES.AI - MEETING TRANSCRIPT RECORD",
    "Meet by Kayak · Kayak Strategic Advisors",
    "",
    `Meeting:        ${m?.title || id}`,
    `Meeting ID:     ${id}`,
    `Type:           ${m?.kind || ""}`,
    `Host:           ${m?.host_name || ""}`,
    `Started (UTC):  ${m?.started_at || "—"}`,
    `Ended (UTC):    ${m?.ended_at || "—"}`,
    `Lines:          ${results.length}`,
    `Languages:      ${Object.entries(langs).sort((a, b) => b[1] - a[1]).map(([l, n]) => `${langName(l)} (${n})`).join(", ") || "—"}`,
    `Exported (UTC): ${new Date().toISOString()}`,
    "",
    "How this was made: each speaker's microphone was transcribed by OpenAI Whisper (large-v3-turbo) on",
    "Cloudflare Workers AI, which also detected the language of every line. English renderings are machine",
    "translations. Everyone in the meeting saw a notice that captions were on. Machine transcription can",
    "contain errors; check important passages against the recording, if one was made.",
    "",
    "----------------------------------------------------------------------------------------------",
    ...lines,
    "----------------------------------------------------------------------------------------------",
  ].join("\n");
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const cl = c.get("claims");
  await auditFull(c as any, c.env.DB, cl.e || null, "meet.notes_exported", { room: id, lines: results.length, sha256: hash });
  const out = `${body}\nSHA-256 of everything above this line: ${hash}\nThis fingerprint is also recorded in Kayak's audit log with the export time.\n`;
  return new Response(out, { headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename="Notes.AI-${id}.txt"`, "X-Content-SHA256": hash, "Cache-Control": "no-store" } });
});
async function hostOnlyNotes(c: any, next: () => Promise<void>) { return c.get("claims").role === "host" ? next() : c.json({ error: "Only the host can export the Notes.AI record." }, 403); }

// ---------------------------------------------------------------- recordings (Kayak's own R2 storage)
// Only the host may start, feed, look at or close a recording, and only through its own meeting.
const hostOnly = async (c: any, next: () => Promise<void>) => (c.get("claims").role === "host" ? next() : c.json({ error: "Only the host can record." }, 403));
const REC_CLOSED = { error: "This recording is closed. Start a new one to keep recording.", code: "rec_closed" };
const openRecording = (c: any) => c.env.DB.prepare("SELECT * FROM recordings WHERE id = ? AND meeting_id = ? AND status = 'recording'").bind(c.req.param("id"), c.req.param("room")).first();

// The browser says which kind of video its recorder makes (WebM, or MP4 in Safari). The file is named for
// that kind, and the first bytes that arrive must be that kind, so nothing is stored under a wrong name.
app.post("/api/rec/:room/start", needRoom, hostOnly, notConfidential("it can't be recorded"), async (c) => {
  const cl = c.get("claims");
  const b = await c.req.json<any>().catch(() => ({}));
  const mime = str(b?.mime, 100);
  const kind = containerOfMime(mime);
  if (mime && !kind) return c.json({ error: "This browser records in a format Meet by Kayak can't keep. Use a current version of Chrome, Edge, Firefox or Safari.", code: "rec_type" }, 400);
  const id = crypto.randomUUID();
  const file = fileOf(kind || "webm"); // a page loaded before this change records WebM and says nothing
  const key = `recordings/${cl.r}/${new Date().toISOString().replace(/[:.]/g, "-")}.${file.ext}`;
  const up = await c.env.REC.createMultipartUpload(key, { httpMetadata: { contentType: file.type }, customMetadata: { room: cl.r, by: cl.n || "" } });
  await c.env.DB.prepare("INSERT INTO recordings (id, meeting_id, r2_key, upload_id, parts, by_name, started_at, mime) VALUES (?,?,?,?,?,?,?,?)").bind(id, cl.r, key, up.uploadId, "[]", cl.n || "Host", new Date().toISOString(), mime || null).run();
  await auditFull(c as any, c.env.DB, cl.e || null, "meet.recording_started", { room: cl.r, recording: id, type: mime || null });
  return c.json({ id, partSize: REC_PART, sliceMs: REC_SLICE_MS, maxHeld: REC_MAX_HELD, checkpoints: true });
});

// Parts are exactly REC_PART bytes, except the last (sent with ?last=1), because storage only joins equal parts.
app.put("/api/rec/:room/:id/:part", needRoom, hostOnly, async (c) => {
  const r = await openRecording(c);
  if (!r) return c.json(REC_CLOSED, 404);
  const n = Number(c.req.param("part"));
  if (Number(c.req.header("Content-Length") || 0) > REC_PART + 1024) return c.json({ error: "Part too large." }, 413);
  const body = await c.req.arrayBuffer();
  const last = c.req.query("last") === "1";
  const no = partRefusal(n, body.byteLength, last);
  if (no) return c.json({ error: no, code: "rec_part" }, body.byteLength > REC_PART ? 413 : 400);
  // The browser sends the SHA-256 of what it meant to send. A part that arrived damaged is asked for again.
  const sum = await sha256Hex(body), said = c.req.header("X-Rec-Sha256");
  if (said && said !== sum) return c.json({ error: "A part of the recording did not arrive intact. It is being sent again.", code: "rec_sum" }, 400);
  const bad = wrongType(r, n, 0, body);
  if (bad) return c.json({ error: bad, code: "rec_type" }, 400);
  const up = c.env.REC.resumeMultipartUpload(r.r2_key, r.upload_id);
  const part = await up.uploadPart(n, body);
  // A part sent again (a retry after a slow answer) replaces the first copy in the list. The host's page
  // uploads one part at a time, so reading the list and writing it back cannot cross with another part.
  const list = [...partsOf(r.parts).filter((x) => x.partNumber !== n), { partNumber: part.partNumber, etag: part.etag, size: body.byteLength, sha256: sum, ...(last ? { last: true } : {}) }];
  await c.env.DB.prepare("UPDATE recordings SET parts = ?, size = ?, last_part_at = ? WHERE id = ?")
    .bind(JSON.stringify(list), list.reduce((a, x) => a + (x.size || 0), 0), new Date().toISOString(), r.id).run();
  // The part is stored whole, so the checkpoints that were covering it can go.
  await dropCheckpoints(c.env, r, n).catch((e) => console.error("meet.recording checkpoints not dropped", String(e?.message || e).slice(0, 200)));
  return c.json({ ok: true });
});

// A checkpoint: bytes of a part the browser is still filling, from byte :pos of part :part, with their SHA-256.
app.put("/api/rec/:room/:id/tail/:part/:pos", needRoom, hostOnly, async (c) => {
  const r = await openRecording(c);
  if (!r) return c.json(REC_CLOSED, 404);
  if (Number(c.req.header("Content-Length") || 0) > REC_PART + 1024) return c.json({ error: "Checkpoint too large." }, 413);
  const out = await addCheckpoint(c.env, r, Number(c.req.param("part")), Number(c.req.param("pos")), await c.req.arrayBuffer(), c.req.header("X-Rec-Sha256") || "");
  if ("ok" in out) return c.json(out);
  const { status, ...why } = out;
  return c.json(why, status);
});

// What the server holds, so a page that lost touch can carry on from there instead of starting again.
app.get("/api/rec/:room/:id/state", needRoom, hostOnly, async (c) => {
  const r = await c.env.DB.prepare("SELECT * FROM recordings WHERE id = ? AND meeting_id = ?").bind(c.req.param("id"), c.req.param("room")).first<any>();
  if (!r) return c.json({ error: "Recording not found." }, 404);
  const at = r.status === "recording" ? await recordingState(c.env, r) : { next: 0, held: r.size, fedAt: Date.parse(r.ended_at || r.started_at) || 0 };
  return c.json({ status: r.status, next: at.next, held: at.held, size: r.size, idleMs: Math.max(0, Date.now() - at.fedAt), complete: r.complete == null ? null : !!r.complete, how: r.ended_how || null, container: r.container || null });
});

app.post("/api/rec/:room/:id/finish", needRoom, hostOnly, async (c) => {
  const r = await c.env.DB.prepare("SELECT * FROM recordings WHERE id = ? AND meeting_id = ?").bind(c.req.param("id"), c.req.param("room")).first<any>();
  if (!r) return c.json({ error: "Recording not found." }, 404);
  // Already closed, by an earlier request or for a host who was disconnected: what had been uploaded is saved.
  if (r.status === "ready" || r.status === "empty") return c.json({ ok: true, status: r.status, already: true, size: r.size, complete: !!r.complete, how: r.ended_how || null, container: r.container || null, checksum: r.checksum || null });
  if (r.status !== "recording") return c.json({ error: "This recording could not be saved earlier; tell your Kayak administrator.", code: "rec_finish" }, 409);
  const b = await c.req.json<any>().catch(() => ({}));
  const out = await finishRecording(c.env, r, "stopped", { bytes: Number.isInteger(b?.bytes) ? b.bytes : undefined });
  if (out.status === "busy") return c.json({ error: "This recording is being closed. Ask again in a moment.", code: "rec_busy" }, 409);
  if (out.status === "failed") {
    await auditFull(c as any, c.env.DB, c.get("claims").e || null, "meet.recording_failed", { room: r.meeting_id, recording: r.id, parts: out.parts, why: out.error || null });
    return c.json({ error: out.notVideo ? "The recording could not be saved: what was uploaded is not a WebM or MP4 video. Tell your Kayak administrator." : `The recording could not be saved (${out.parts} parts were uploaded, but storage refused to join them). Tell your Kayak administrator.`, code: "rec_finish" }, 500);
  }
  await auditFull(c as any, c.env.DB, c.get("claims").e || null, "meet.recording_saved", { room: r.meeting_id, recording: r.id, parts: out.parts, complete: !!out.complete, fromCheckpoints: out.tailBytes || 0, type: out.container || null });
  return c.json({ ok: true, status: out.status, size: out.size || 0, complete: !!out.complete, how: out.how, container: out.container || null, checksum: out.checksum || null, fromCheckpoints: out.tailBytes || 0 });
});

// ---------------------------------------------------------------- minutes (Workers AI) and feedback
app.post("/api/minutes/:room", needRoom, hostOnly, notConfidential("no minutes are written for it"), async (c) => {
  const id = c.req.param("room");
  const out = await makeMinutes(c.env, id);
  return c.json(out);
});

async function makeMinutes(env: { DB: D1Database; AI?: Ai }, id: string) {
  if (!env.AI) return { error: "Minutes need Workers AI." };
  const { results } = await env.DB.prepare("SELECT speaker, text, text_en FROM transcript WHERE meeting_id = ? ORDER BY at, id").bind(id).all<any>(); // in the order spoken
  if (!results.length) return { error: "There is no transcript. Turn on captions during the meeting to get minutes." };
  const m = await env.DB.prepare("SELECT title FROM meetings WHERE id = ?").bind(id).first<any>();
  const text = results.map((r: any) => `${r.speaker}: ${r.text_en || r.text}`).join("\n").slice(-60_000);
  const r: any = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast" as any, {
    messages: [
      { role: "system", content: "You write crisp meeting minutes for Kayak Strategic Advisors, an Indian advisory firm. Use British English. Output Markdown with these sections: Summary (3-5 sentences), Decisions, Action items (owner, action, due date if stated), Open questions. Only use what is in the transcript; never invent names, numbers or dates. If the transcript is thin, say so." },
      { role: "user", content: `Meeting: ${m?.title || id}\n\nTranscript:\n${text}` },
    ],
    max_tokens: 1200,
  } as any);
  const summary = String(r?.response || "").trim();
  if (!summary) return { error: "The minutes could not be written. Try again." };
  await env.DB.prepare("INSERT INTO minutes (meeting_id, summary, created_at, model) VALUES (?,?,?,?) ON CONFLICT(meeting_id) DO UPDATE SET summary = excluded.summary, created_at = excluded.created_at, model = excluded.model").bind(id, summary, new Date().toISOString(), "llama-3.3-70b").run();
  return { summary };
}

app.post("/api/feedback/:room", needRoom, async (c) => {
  const cl = c.get("claims");
  const b = await c.req.json<any>().catch(() => ({}));
  const n = (v: unknown) => { const x = Number(v); return x >= 1 && x <= 5 ? Math.round(x) : null; };
  if (!n(b.overall)) return c.json({ error: "Choose a rating." }, 400);
  const issues = Array.isArray(b.issues) ? b.issues.map((x: unknown) => str(x, 40)).filter(Boolean).slice(0, 10) : [];
  await c.env.DB.prepare("INSERT INTO feedback (meeting_id, name, role, overall, audio, video, ease, issues, comment, stats, at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .bind(cl.r, cl.n || str(b.name, 60) || null, cl.role, n(b.overall), n(b.audio), n(b.video), n(b.ease), JSON.stringify(issues), str(b.comment, 2000) || null, JSON.stringify(b.stats || {}).slice(0, 4000), new Date().toISOString()).run();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- self-test (Kayak team)
// One request that tries each service Meet depends on and says, in plain words, which ones work.
// It never returns secrets or provider error text beyond a short reason. Kayak team only; rate limited.
app.get("/api/diag", needMember, employeeOnly, async (c) => {
  const m: any = (c as any).get("member");
  if (!(await rateLimit(c.env.DB, `diag:${m.id}`, 6, 600))) return c.json({ error: "The self-test was run several times just now. Wait a few minutes." }, 429);
  const out: { id: string; label: string; ok: boolean; detail: string; ms: number }[] = [];
  const check = async (id: string, label: string, fn: () => Promise<string>) => {
    const t = Date.now();
    try { out.push({ id, label, ok: true, detail: await fn(), ms: Date.now() - t }); }
    catch (e: any) { out.push({ id, label, ok: false, detail: String(e?.message || e).replace(/\s+/g, " ").slice(0, 240), ms: Date.now() - t }); }
  };
  const need = (v: unknown, msg: string) => { if (!v) throw new Error(msg); };
  await check("signing", "Invitation signing key", async () => { need(c.env.MEET_SIGNING_KEY, "MEET_SIGNING_KEY is not set: invitation links, client sign-in and integrations cannot work."); return "Set."; });
  await check("db", "Database", async () => { const r: any = await c.env.DB.prepare("SELECT COUNT(*) n FROM meetings").first(); return `Reachable (${r?.n ?? 0} meetings).`; });
  await check("storage", "Storage for recordings and files", async () => {
    const key = `diag/${crypto.randomUUID()}`;
    await c.env.REC.put(key, "ok"); const o = await c.env.REC.get(key); const t = o ? await o.text() : ""; await c.env.REC.delete(key);
    need(t === "ok", "A test file could not be read back."); return "A test file was written, read and deleted.";
  });
  await check("ai", "Kayak AI connection", async () => { need(c.env.AI, "Workers AI is not connected to Meet: captions, translation and minutes cannot work."); return "Connected."; });
  if (c.env.AI) {
    await check("speech", "Speech to text (captions)", async () => {
      // Two seconds of a 440 Hz tone: no words are expected back, only a successful answer from the model.
      const n = 32000, wav = new ArrayBuffer(44 + n * 2), d = new DataView(wav);
      const w = (p: number, t: string) => [...t].forEach((ch, i) => d.setUint8(p + i, ch.charCodeAt(0)));
      w(0, "RIFF"); d.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt "); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
      d.setUint32(24, 16000, true); d.setUint32(28, 32000, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); w(36, "data"); d.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) d.setInt16(44 + i * 2, Math.round(Math.sin((i / 16000) * 2 * Math.PI * 440) * 6000), true);
      const b = new Uint8Array(wav); let bin = ""; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
      let note = "whisper-large-v3-turbo answered.";
      try { await c.env.AI!.run("@cf/openai/whisper-large-v3-turbo" as any, { audio: btoa(bin), task: "transcribe", vad_filter: true, condition_on_previous_text: false } as any); }
      catch (first: any) {
        try { await c.env.AI!.run("@cf/openai/whisper" as any, { audio: [...b] } as any); note = `The main model failed (${aiProblem(first).code}); the fallback model answered, so captions work in English only.`; }
        catch (e: any) { const why = aiProblem(e, first); throw new Error(`${why.message} [${why.code}] ${String(first?.message || first).slice(0, 120)}`); }
      }
      return note;
    });
    await check("translate", "Translation", async () => {
      const r: any = await c.env.AI!.run("@cf/meta/m2m100-1.2b" as any, { text: "नमस्ते, आप कैसे हैं?", source_lang: "hi", target_lang: "en" } as any).catch((e: any) => { const why = aiProblem(e); throw new Error(`${why.message} [${why.code}] ${String(e?.message || e).slice(0, 120)}`); });
      const t = String(r?.translated_text || "").trim(); need(t, "The translation model returned nothing."); return `Hindi to English: "${t.slice(0, 80)}"`;
    });
    await check("minutes", "Minutes and summaries", async () => {
      const r: any = await c.env.AI!.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast" as any, { messages: [{ role: "user", content: "Reply with the single word: ready" }], max_tokens: 8 } as any).catch((e: any) => { const why = aiProblem(e); throw new Error(`${why.message} [${why.code}] ${String(e?.message || e).slice(0, 120)}`); });
      need(String(r?.response || "").trim(), "The writing model returned nothing."); return "The writing model answered.";
    });
  }
  const asset = async (path: string) => (await c.env.ASSETS.fetch(new Request(new URL(path, c.req.url)))).ok;
  await check("seg", "Background and face-blur model", async () => { need(await asset("/seg/selfie_segmentation.js"), "The person-detection model is missing from this release: backgrounds, blur and face blur cannot work until Meet is published again."); return "Present in this release."; });
  await check("face", "Kayak Avatar face tracking", async () => { need(await asset("/face/face_mesh.js"), "The face-tracking model is missing from this release: the avatar follows your voice only."); return "Present in this release."; });
  await check("relay", "Relay for strict firewalls (TURN)", async () => { need(c.env.TURN_KEY_ID && c.env.TURN_KEY_API_TOKEN, "Not configured: people behind strict office firewalls may fail to connect."); return (await usageGate(c.env)).turn ? "Configured, with allowance left this month." : "Configured, but this month's allowance is used up."; });
  await check("townhall", "Town halls (Cloudflare Realtime)", async () => { need(c.env.CF_REALTIME_APP_ID && c.env.CF_REALTIME_APP_SECRET, "Not configured: town halls run as ordinary meetings, limited to 12 people."); return "Configured."; });
  await auditFull(c as any, c.env.DB, m.id, "meet.selftest", { failed: out.filter((x) => !x.ok).map((x) => x.id) });
  return c.json({ at: new Date().toISOString(), checks: out });
});
app.get("/selftest", async (c) => ((await currentMember(c)) ? page(c, "/selftest.html") : c.redirect(`/login?next=${encodeURIComponent("/selftest")}`, 302)));

// ---------------------------------------------------------------- desktop app downloads and updates
// Installers and update manifests live in Kayak's own R2 bucket under desktop/{mac,win}/, uploaded by
// .github/workflows/desktop.yml. The desktop app's auto-updater reads latest-mac.yml / latest.yml here.
const DL_FILE = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,120}\.(dmg|zip|exe|msi|yml|blockmap)$/;
app.get("/download", (c) => page(c, "/download.html"));
//
// Whether a download is offered is one switch, shared with the pages: public/assets/desktop-release.js.
// While it says "paused" the pages show a notice, release.json reports no release and the "latest" links
// lead back to the download page. Installers from before the rebuilt app (DESKTOP_SAFE_FROM) are never
// served again, whatever the switch says. The update files the installed app reads (latest*.yml, the
// newer installers and their block maps) are always served, so the app can update itself once a tested
// build is published.
const DL_OLD = (file: string) => !/\.(yml|blockmap)$/.test(file) && olderThan(file, DESKTOP_SAFE_FROM);
app.get("/download/release.json", async (c) => {
  c.header("Cache-Control", "no-cache");
  if (!desktopDownloadsOpen()) return c.json({ version: null, paused: true });
  const o = await c.env.REC.get("desktop/release.json");
  const r: any = o ? await o.json().catch(() => null) : null;
  if (!r?.version || olderThan(r.version, DESKTOP_SAFE_FROM)) return c.json({ version: null });
  return c.json(r);
});
app.get("/download/latest/:os", async (c) => {
  if (!desktopDownloadsOpen()) return c.redirect("/download", 302);
  const o = await c.env.REC.get("desktop/release.json");
  const r: any = o ? await o.json().catch(() => null) : null;
  const os = c.req.param("os");
  const f = os === "mac" ? r?.mac : os === "win" ? r?.win : os === "win-arm" ? r?.winArm : os === "msi" ? r?.msi : null;
  if (!f || typeof f !== "string" || DL_OLD(f)) return c.redirect("/download", 302);
  return c.redirect(`/download/${os === "mac" ? "mac" : "win"}/${encodeURIComponent(f)}`, 302);
});
app.get("/download/:os/:file", async (c) => {
  const os = c.req.param("os"), file = decodeURIComponent(c.req.param("file"));
  if (!["mac", "win"].includes(os) || !DL_FILE.test(file) || file.includes("..")) return c.text("Not found", 404);
  if (DL_OLD(file)) return c.text("This version of the desktop app is no longer offered. Please use Meet in your browser, or see https://meet.kayaksa.com/download", 410);
  const o = await c.env.REC.get(`desktop/${os}/${file}`);
  if (!o) return c.text("Not found", 404);
  const yml = file.endsWith(".yml");
  const type = yml ? "text/yaml; charset=utf-8" : file.endsWith(".dmg") ? "application/x-apple-diskimage" : file.endsWith(".zip") ? "application/zip" : file.endsWith(".msi") ? "application/x-msi" : "application/octet-stream";
  return new Response(o.body, { headers: {
    "Content-Type": type, "Content-Length": String(o.size), ETag: o.httpEtag,
    "Cache-Control": yml ? "no-cache" : "public, max-age=31536000, immutable",
    ...(yml || file.endsWith(".blockmap") ? {} : { "Content-Disposition": `attachment; filename="${file.replace(/"/g, "")}"` }),
  } });
});

// ---------------------------------------------------------------- accounts and workspace
// Search engines: only the product page and the download page are public; everything else is the app.
const indexNowKey = async (host: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("indexnow:" + host)))].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
app.use("/robots.txt", async (c, next) => (isStaging(c.env) ? c.text("User-agent: *\nDisallow: /\n") : next()));
app.use("/sitemap.xml", async (c, next) => (isStaging(c.env) ? c.text("Not found", 404) : next()));
app.get("/robots.txt", (c) => c.text(`User-agent: *\nAllow: /$\nAllow: /download\nAllow: /assets/\nAllow: /_shared/\nDisallow: /\n\nSitemap: https://meet.kayaksa.com/sitemap.xml\n`, 200, { "Cache-Control": "public, max-age=3600" }));
app.get("/sitemap.xml", (c) => c.body(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"><url><loc>https://meet.kayaksa.com/</loc><lastmod>2026-11-12</lastmod>${["reveal", "meeting", "notes", "workspace", "languages", "plan"].map((k) => `<video:video><video:thumbnail_loc>https://meet.kayaksa.com/assets/video/${k}-poster.jpg</video:thumbnail_loc><video:title>Meet by Kayak: ${k === "reveal" ? "brand film" : k}</video:title><video:description>Meet by Kayak product film (${k}).</video:description><video:content_loc>https://meet.kayaksa.com/assets/video/${k}.mp4</video:content_loc></video:video>`).join("")}</url><url><loc>https://meet.kayaksa.com/download</loc><lastmod>2026-11-12</lastmod></url></urlset>`, 200, { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" }));
app.get("/:file{[0-9a-f]+\\.txt}", async (c) => (c.req.param("file") === `${await indexNowKey(new URL(c.req.url).hostname)}.txt` ? c.text(await indexNowKey(new URL(c.req.url).hostname)) : c.notFound()));
app.route("/", auth);
app.route("/api/ws/calendar", calApi);
app.route("/api/wsx", people);
app.route("/api/cast", castPublic);
app.route("/calendar", calPages);
app.route("/api/ws", ws);
app.get("/files/:fid", needMember, serveFile);

// Kayakers spaces: the page, and the live connection to the space's Durable Object (Kayak team only).
app.get("/kayakers/:id", async (c) => {
  const m = await currentMember(c);
  if (!m) return c.redirect(`/login?next=${encodeURIComponent("/kayakers/" + c.req.param("id"))}`, 302);
  return page(c, "/kayakers.html");
});
app.get("/kayakers/ws/:id", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") return c.text("Expected a WebSocket", 426);
  const origin = c.req.header("Origin");
  if (origin && origin !== new URL(c.req.url).origin) return c.text("Forbidden", 403);
  const m = await currentMember(c);
  if (!m || m.kind !== "employee") return c.text("Kayakers is for the Kayak team.", 403);
  const sp = await c.env.DB.prepare("SELECT id, kind, created_by FROM spaces WHERE id = ? AND archived = 0").bind(c.req.param("id")).first();
  if (!sp) return c.text("Not found", 404);
  const stub = c.env.SPACES.get(c.env.SPACES.idFromName(String(sp.id)));
  const h = new Headers(c.req.raw.headers);
  h.set("X-Member", JSON.stringify({ id: m.id, name: m.name }));
  h.set("X-Space", JSON.stringify(sp));
  return stub.fetch(new Request(c.req.url, { headers: h }));
});

// ---------------------------------------------------------------- product videos with byte ranges
// Browsers seek and loop video with Range requests, and Safari (iPhone, iPad, Mac) will not play a
// video at all without them. The files are small, so the worker slices them itself.
app.get("/assets/video/:file", async (c) => {
  const file = c.req.param("file");
  if (!/^[a-z0-9-]+\.(webm|mp4|jpg)$/.test(file)) return c.text("Not found", 404);
  const r = await c.env.ASSETS.fetch(new Request(new URL(`/assets/video/${file}`, c.req.url)));
  if (!r.ok) return c.text("Not found", 404);
  const type = file.endsWith(".webm") ? "video/webm" : file.endsWith(".mp4") ? "video/mp4" : "image/jpeg";
  const base = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "public, max-age=86400", ETag: r.headers.get("ETag") || "" };
  const buf = await r.arrayBuffer();
  const size = buf.byteLength;
  const m = /^bytes=(\d*)-(\d*)$/.exec(c.req.header("Range") || "");
  if (!m || (!m[1] && !m[2])) return new Response(buf, { headers: { ...base, "Content-Length": String(size) } });
  let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...base, "Content-Range": `bytes */${size}` } });
  return new Response(buf.slice(start, end + 1), { status: 206, headers: { ...base, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) } });
});

// ---------------------------------------------------------------- pages
const page = (c: any, file: string) => c.env.ASSETS.fetch(new Request(new URL(file, c.req.url)));
app.get("/", (c) => page(c, "/index.html"));
app.get("/login", async (c) => ((await currentMember(c)) ? c.redirect("/app", 302) : page(c, "/login.html")));
app.get("/join/:token", (c) => page(c, "/login.html"));
app.get("/join", (c) => page(c, "/login.html"));
app.get("/recover/:token", (c) => page(c, "/login.html")); // the emailed link for a browser held up by wrong codes
app.get("/app", async (c) => ((await currentMember(c)) ? page(c, "/app.html") : c.redirect("/login", 302)));
app.get("/studio", async (c) => ((await currentMember(c)) ? page(c, "/studio.html") : c.redirect("/login", 302)));
app.get("/cast", (c) => page(c, "/cast.html"));
app.get("/:room", (c) => (ROOM_RE.test(c.req.param("room")) ? page(c, "/room.html") : c.env.ASSETS.fetch(c.req.raw)));
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
