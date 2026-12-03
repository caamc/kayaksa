// One Durable Object per meeting room: Kayak's own signalling server. It admits people (with a
// lobby for client meetings), relays WebRTC offers and answers between browsers, and carries chat,
// reactions, hand-raising, captions and host controls. Media never passes through it: audio and
// video flow directly between browsers, encrypted end to end by WebRTC (DTLS-SRTP) - except in a town
// hall, where media goes through Cloudflare Realtime (still encrypted in transit) so hundreds can join.
//
// Also here: breakout rooms (people only connect to, hear and chat with their own room), webinar Q&A,
// and the flags that tell everyone when someone's voice is changed or they appear as an avatar.
//
// Rules this room keeps, whatever a browser sends:
//   - Someone the host admitted stays admitted through a dropped connection (a rejoin ticket, good for two
//     minutes); someone the host removed waits in the lobby if they come back.
//   - An anonymous question stays anonymous: nobody else's browser is told who asked or who voted.
//   - Only lines that carry a receipt from Kayak's speech-to-text are written to the transcript, and a
//     piece of speech is written once, however often it is handed in and whatever this object has
//     forgotten in a restart (captions.ts).
//   - One person cannot flood the room with chat, reactions or questions.
//   - A recording whose host has gone is closed and kept (recordings.ts).
//   - Whether someone must wait for the host is decided by the server that checked who they are (the "w"
//     in their claims), never by anything their browser sends. A Highly confidential meeting is not
//     recorded or captioned, whoever asks.
import type { MeetRole } from "../../../packages/core/src/meettoken";
import { add as addUsage, gate as usageGate, type Metric } from "./usage";
import { salvage } from "./recordings";
import { captionReceiptOk, segmentOf, segmentId, segmentName, takeOnce, giveBack, forgetOld, TAKEN_MS } from "./captions";
import { holdsInLobby } from "../../../packages/core/src/meetaccess";

export interface Env { DB: D1Database; REC: R2Bucket; MEET_SIGNING_KEY?: string; MAX_PEERS?: string; CF_REALTIME_APP_ID?: string; CF_REALTIME_APP_SECRET?: string; USAGE_CYCLE_DAY?: string; REC_SALVAGE_MS?: string }
interface SfuInfo { s: string; a?: string; v?: string; sc?: string[] }
interface Peer { id: string; name: string; email?: string; role: MeetRole; mic: boolean; cam: boolean; screen: number; hand: boolean; joinedAt: number; lobby: boolean; br?: string | null; vc?: boolean; av?: boolean; sfu?: SfuInfo | null; u?: { t: number; turn: number; sfu: number }; rk?: string; seen?: number; note?: string; gone?: "removed" | "replaced" }
interface Breakouts { rooms: { key: string; name: string }[]; assign: Record<string, string>; open: boolean; self: boolean; endsAt: number | null; closingAt: number | null }
interface RoomState { title: string; kind: string; access?: string; lobby: boolean; locked: boolean; captions: boolean; recording: string | null; started: string | null; sfu?: boolean; br?: Breakouts | null; recBy?: string | null; recId?: string | null; removed?: string[]; salvageAt?: number | null; capsAt?: number | null }
interface Question { id: string; text: string; name: string | null; by: string; at: number; votes: string[]; status: "open" | "live" | "answered" | "dismissed"; answer?: string | null }
interface Recent { id: string; role: MeetRole; br: string | null; at: number }

const LIMIT = 12;      // people in one peer-to-peer meeting before quality suffers
const SFU_LIMIT = 500; // a town hall on Cloudflare Realtime
const CLOSE_GRACE = 30_000; // breakout rooms close 30 seconds after the host asks
const REJOIN_MS = 120_000;  // how long a dropped connection may come straight back
const STALE_MS = 150_000;   // a connection that has not checked in for this long is gone (browsers check in every 25 s, once a minute when hidden)
const SALVAGE_MS = 150_000; // how long after the person recording has gone their recording is closed and kept
// Messages one connection may send in ten seconds, by kind. Generous for real use; a script hits them at once.
const RATE: Record<string, number> = { chat: 20, react: 30, caption: 20, qaAsk: 6, qaVote: 40, state: 120, brHelp: 4, signal: 3000 };

export class Room {
  private st: DurableObjectState;
  private env: Env;
  private room: RoomState | null = null;
  private meetingId = "";
  private qa: Question[] = [];
  private recent: Record<string, Recent> = {};
  private pend: Partial<Record<Metric, number>> = {};
  private pendAt = 0;
  private stopped = { turn: false, sfu: false };
  private rate = new Map<string, { w: number; n: Record<string, number>; told: boolean }>();

  constructor(state: DurableObjectState, env: Env) {
    this.st = state;
    this.env = env;
    this.st.blockConcurrencyWhile(async () => {
      this.room = (await this.st.storage.get<RoomState>("room")) || null;
      this.meetingId = (await this.st.storage.get<string>("id")) || "";
      this.qa = (await this.st.storage.get<Question[]>("qa")) || [];
      this.recent = (await this.st.storage.get<Record<string, Recent>>("recent")) || {};
    });
  }

  private peers(): { ws: WebSocket; p: Peer }[] {
    return this.st.getWebSockets().map((ws) => ({ ws, p: ws.deserializeAttachment() as Peer })).filter((x) => x.p);
  }
  private send(ws: WebSocket, msg: unknown) { try { ws.send(JSON.stringify(msg)); } catch {} }
  private broadcast(msg: unknown, except?: string, includeLobby = false) {
    for (const { ws, p } of this.peers()) if (p.id !== except && (includeLobby || !p.lobby)) this.send(ws, msg);
  }
  private hosts() { return this.peers().filter((x) => x.p.role === "host" && !x.p.lobby); }
  private pub(p: Peer) { return { id: p.id, name: p.name, role: p.role, mic: p.mic, cam: p.cam, screen: p.screen, hand: p.hand, br: p.br || null, vc: !!p.vc, av: !!p.av, sfu: p.sfu || null }; }
  private sfuReady() { return !!(this.env.CF_REALTIME_APP_ID && this.env.CF_REALTIME_APP_SECRET); }
  private limit() { return this.room?.sfu ? SFU_LIMIT : LIMIT; }
  private salvageMs() { const n = Number(this.env.REC_SALVAGE_MS); return n >= 1000 ? n : SALVAGE_MS; }
  /** The people someone can see and hear: everyone, or only their own breakout room while rooms are open. */
  private sameGroup(a: Peer, b: Peer) { return !this.room?.br?.open || (a.br || null) === (b.br || null); }
  private group(me: Peer, msg: unknown, exceptSelf = false) { for (const { ws, p } of this.peers()) if (!p.lobby && this.sameGroup(me, p) && !(exceptSelf && p.id === me.id)) this.send(ws, msg); }
  /** The questions as one person may see them. Who asked and who voted never leave the server: each
   *  browser is told only whether a question, or a vote, is its own. (`voters` stays empty for pages
   *  loaded before this change, which expect the field.) */
  private qaPub(forId: string) { return this.qa.map((q) => ({ id: q.id, text: q.text, name: q.name, at: q.at, votes: q.votes.length, voted: q.votes.includes(forId), voters: [] as string[], status: q.status, answer: q.answer || null, mine: q.by === forId })); }
  private async qaSave() { await this.st.storage.put("qa", this.qa); for (const { ws, p } of this.peers()) if (!p.lobby) this.send(ws, { t: "qa", list: this.qaPub(p.id) }); }
  private brPub() { const b = this.room?.br; return b ? { rooms: b.rooms, assign: b.assign, open: b.open, self: b.self, endsAt: b.endsAt, closingAt: b.closingAt } : null; }
  private setBr(x: { ws: WebSocket; p: Peer }, key: string | null) { x.p.br = key; x.ws.serializeAttachment(x.p); this.broadcast({ t: "peer", peer: this.pub(x.p) }); }
  private async brTell() { await this.save(); this.broadcast({ t: "breakouts", br: this.brPub() }); }
  private async closeBreakouts() {
    const b = this.room?.br; if (!b) return;
    b.open = false; b.closingAt = null; b.endsAt = null;
    for (const x of this.peers()) if (x.p.br) this.setBr(x, null);
    await this.brTell();
  }
  /** One alarm serves breakout timers, the closing of abandoned recordings and the forgetting of caption
   *  receipts that can no longer be used; this sets it to whichever is next. */
  private async arm() {
    const b = this.room?.br;
    const next = Math.min(b?.open ? b.closingAt || Infinity : Infinity, b?.open && !b.closingAt ? b.endsAt || Infinity : Infinity, this.room?.salvageAt || Infinity, this.room?.capsAt || Infinity);
    if (next < Infinity) await this.st.storage.setAlarm(Math.max(next, Date.now() + 200)); else await this.st.storage.deleteAlarm();
  }
  async alarm() {
    const now = Date.now();
    const b = this.room?.br;
    if (b?.open) {
      if (b.closingAt && b.closingAt <= now + 500) await this.closeBreakouts();
      else if (b.endsAt && b.endsAt <= now + 500 && !b.closingAt) { b.closingAt = now + CLOSE_GRACE; await this.brTell(); }
    }
    if (this.room?.salvageAt && this.room.salvageAt <= now + 500) {
      // Recordings nobody is making any more are joined and kept. One a connected host is still making is left alone.
      const active = this.room.recBy && this.peers().some((x) => x.p.id === this.room!.recBy) ? this.room.recId || null : null;
      const out = await salvage(this.env, this.meetingId, active, Math.min(this.salvageMs(), 60_000)).catch((e) => { console.error("meet.recording salvage failed", String(e?.message || e).slice(0, 200)); return { saved: 0, pending: 1 }; });
      this.room.salvageAt = out.pending ? now + Math.min(this.salvageMs(), 60_000) : null;
      await this.save();
    }
    // The pieces of speech already taken are kept only while a receipt for them could still be used.
    if (this.room?.capsAt && this.room.capsAt <= now + 500) {
      this.room.capsAt = await forgetOld(this.st.storage, now);
      await this.save();
    }
    await this.arm();
  }
  private async save() { await this.st.storage.put("room", this.room); }
  private lobbyList() { return this.peers().filter((x) => x.p.lobby).map((x) => ({ id: x.p.id, name: x.p.name, email: x.p.email || null, note: x.p.note || null })); }
  private tellHostsLobby() { const l = this.lobbyList(); for (const h of this.hosts()) this.send(h.ws, { t: "lobby", list: l }); }
  private async saveRecent() {
    const cut = Date.now() - REJOIN_MS;
    for (const [k, v] of Object.entries(this.recent)) if (v.at < cut) delete this.recent[k];
    await this.st.storage.put("recent", this.recent);
  }
  /** True when this connection has used up its allowance for this kind of message; tells the sender once. */
  private limited(ws: WebSocket, me: Peer, kind: string): boolean {
    const max = RATE[kind]; if (!max) return false;
    const w = Math.floor(Date.now() / 10_000);
    let r = this.rate.get(me.id);
    if (!r || r.w !== w) { r = { w, n: {}, told: false }; this.rate.set(me.id, r); if (this.rate.size > 2000) this.rate.clear(); }
    r.n[kind] = (r.n[kind] || 0) + 1;
    if (r.n[kind] <= max) return false;
    if (!r.told && kind !== "signal" && kind !== "state") { r.told = true; this.send(ws, { t: "toast", text: "You're sending those very quickly. Wait a few seconds." }); }
    return true;
  }

  async fetch(req: Request): Promise<Response> {
    const u = new URL(req.url);
    if (u.pathname === "/end") { await this.end("ended by the portal"); return new Response("ok"); }
    if (req.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
    const claims = JSON.parse(req.headers.get("X-Claims") || "{}");
    const meeting = JSON.parse(req.headers.get("X-Meeting") || "{}");
    if (!this.room) {
      this.meetingId = meeting.id;
      this.room = { title: meeting.title, kind: meeting.kind, lobby: !!meeting.lobby, locked: false, captions: false, recording: null, started: null };
      await this.st.storage.put("id", this.meetingId);
      await this.save();
    }
    // The meeting's class arrives with every connection, from the server that just checked it.
    if (typeof meeting.access === "string" && this.room.access !== meeting.access) { this.room.access = meeting.access; await this.save(); }
    // A dropped connection coming back: its rejoin ticket names the place it held. The old connection, if
    // the server has not noticed yet that it died, is closed so nobody sees the person twice.
    const prior = await this.resume(u.searchParams.get("rejoin"));
    // A town hall runs on Cloudflare Realtime when it is configured; decided when the room is empty.
    if (!this.peers().some((x) => !x.p.lobby)) {
      const sfu = this.room.kind === "townhall" && this.sfuReady();
      if (this.room.sfu !== sfu) { this.room.sfu = sfu; await this.save(); }
    }
    const live = this.peers().filter((x) => !x.p.lobby);
    const [client, server] = Object.values(new WebSocketPair());
    const name = String(claims.n || u.searchParams.get("name") || "Guest").trim().slice(0, 60) || "Guest";
    const email = typeof claims.e === "string" ? claims.e.toLowerCase() : undefined;
    // Someone the host made a co-host keeps that role through a dropped connection.
    const role: MeetRole = prior?.role === "host" && claims.role !== "guest" ? "host" : claims.role;
    const hostHere = this.hosts().length > 0;
    const wasRemoved = !!email && !!this.room.removed?.includes(email) && role !== "host";
    // Guests wait in the lobby when it is on, when the room is locked, or when no host has arrived yet.
    // Someone the server marked "must wait" (a guest link into a private or organisation meeting) waits
    // whatever the lobby switch says. Anyone the host removed waits too, whatever their role. Someone
    // already admitted comes straight back: a rejoin ticket is only ever given to a person who is in.
    const lobby = holdsInLobby({ role, mustWait: claims.w === true, removed: wasRemoved, readmitted: !!prior, lobbyOn: this.room.lobby, locked: this.room.locked, hostHere });
    if (!lobby && live.length >= this.limit() && role !== "host") {
      this.st.acceptWebSocket(server);
      this.send(server, { t: "full", limit: this.limit(), townhall: this.room.kind === "townhall" });
      server.close(4001, "full");
      return new Response(null, { status: 101, webSocket: client });
    }
    // Monthly Cloudflare Realtime limits: no new town-hall participants once a limit is reached.
    if (this.room.sfu && !lobby && !(await usageGate(this.env)).sfu) {
      this.st.acceptWebSocket(server);
      this.send(server, { t: "capped", what: "townhall" });
      server.close(4005, "capped");
      return new Response(null, { status: 101, webSocket: client });
    }
    const now = Date.now();
    const p: Peer = { id: crypto.randomUUID().slice(0, 8), name, email, role, mic: true, cam: true, screen: 0, hand: false, joinedAt: now, seen: now, lobby, br: prior?.br || null, u: { t: now, turn: 0, sfu: 0 }, rk: crypto.randomUUID().replace(/-/g, ""), ...(wasRemoved ? { note: "removed" } : {}) };
    if (prior) this.rekey(prior.id, p.id);
    // The person recording came back on a new connection: the recording notice follows them.
    if (prior && this.room.recBy === prior.id) { this.room.recBy = p.id; await this.save(); }
    this.st.acceptWebSocket(server);
    server.serializeAttachment(p);
    if (lobby) {
      this.send(server, { t: "waiting", you: this.pub(p), title: this.room.title, hostHere });
      this.tellHostsLobby();
    } else await this.enter(server, p);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Finds the place a rejoin ticket ("<peer id>.<key>") held, closing the dead connection if it is still open. */
  private async resume(ticket: string | null): Promise<Recent | null> {
    const [id, key] = String(ticket || "").split(".");
    if (!id || !key || key.length < 16) return null;
    const old = this.peers().find((x) => x.p.id === id && x.p.rk === key && !x.p.lobby);
    if (old) {
      const prior: Recent = { id, role: old.p.role, br: old.p.br || null, at: Date.now() };
      old.p.gone = "replaced"; old.ws.serializeAttachment(old.p);
      try { old.ws.close(4006, "replaced"); } catch {}
      await this.leave(old.ws);
      return prior;
    }
    const r = this.recent[key];
    if (!r || r.id !== id || Date.now() - r.at > REJOIN_MS) return null;
    delete this.recent[key]; await this.saveRecent();
    return r;
  }
  /** Carries a person's questions, votes, breakout place and recording over to their new connection. */
  private rekey(oldId: string, newId: string) {
    let changed = false;
    for (const q of this.qa) { if (q.by === oldId) { q.by = newId; changed = true; } if (q.votes.includes(oldId)) { q.votes = q.votes.map((v) => (v === oldId ? newId : v)); changed = true; } }
    if (changed) this.st.storage.put("qa", this.qa);
    const b = this.room?.br;
    if (b && b.assign[oldId] !== undefined) { b.assign[newId] = b.assign[oldId]; delete b.assign[oldId]; }
  }

  private async enter(ws: WebSocket, p: Peer) {
    p.lobby = false; delete p.note;
    ws.serializeAttachment(p);
    // Admitted again by the host: no longer treated as removed.
    if (p.email && this.room!.removed?.includes(p.email)) { this.room!.removed = this.room!.removed.filter((e) => e !== p.email); await this.save(); }
    const others = this.peers().filter((x) => x.p.id !== p.id && !x.p.lobby).map((x) => this.pub(x.p));
    this.send(ws, { t: "welcome", you: this.pub(p), peers: others, room: this.room, qa: this.qaPub(p.id), br: this.brPub(), rejoin: `${p.id}.${p.rk}` });
    this.broadcast({ t: "join", peer: this.pub(p) }, p.id);
    if (p.role === "host") this.send(ws, { t: "lobby", list: this.lobbyList() });
    // A host arriving lets waiting guests know.
    if (p.role === "host") for (const x of this.peers()) if (x.p.lobby) this.send(x.ws, { t: "waiting", you: this.pub(x.p), title: this.room!.title, hostHere: true });
    const now = new Date().toISOString();
    if (!this.room!.started) {
      this.room!.started = now;
      await this.save();
      await this.env.DB.prepare("UPDATE meetings SET status = 'live', started_at = COALESCE(started_at, ?) WHERE id = ?").bind(now, this.meetingId).run();
    }
    const live = this.peers().filter((x) => !x.p.lobby).length;
    await this.env.DB.batch([
      this.env.DB.prepare("INSERT INTO attendance (meeting_id, peer, name, email, role, joined_at) VALUES (?,?,?,?,?,?)").bind(this.meetingId, p.id, p.name, p.email || null, p.role, now),
      this.env.DB.prepare("UPDATE meetings SET peak = MAX(peak, ?) WHERE id = ?").bind(live, this.meetingId),
    ]);
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== "string" || raw.length > 64_000) return;
    let m: any;
    try { m = JSON.parse(raw); } catch { return; }
    const me = ws.deserializeAttachment() as Peer;
    if (!me) return;
    if (m.t === "ping") {
      me.seen = Date.now(); ws.serializeAttachment(me);
      if (!me.lobby && this.room?.sfu) await this.meter(ws, me);
      this.send(ws, { t: "pong" });
      return this.sweep();
    }
    if (me.lobby) return; // people in the lobby can only wait
    if (m.t === "usage") return this.meter(ws, me, m);
    if (this.limited(ws, me, String(m.t))) return;
    const isHost = me.role === "host";
    const target = (id: string) => this.peers().find((x) => x.p.id === id);
    switch (m.t) {
      case "signal": {
        const to = target(String(m.to));
        if (to && !to.p.lobby && this.sameGroup(me, to.p)) this.send(to.ws, { t: "signal", from: me.id, data: m.data });
        break;
      }
      case "state": {
        for (const k of ["mic", "cam", "hand", "vc", "av"] as const) if (typeof m[k] === "boolean") me[k] = m[k];
        // Town hall: the Cloudflare Realtime session and track names this person publishes.
        if (this.room!.sfu && m.sfu && typeof m.sfu === "object") {
          const nm = (v: unknown) => (typeof v === "string" && /^[\w:-]{1,80}$/.test(v) ? v : undefined);
          const sc = Array.isArray(m.sfu.sc) ? m.sfu.sc.map(nm).filter(Boolean).slice(0, 4) as string[] : [];
          if (nm(m.sfu.s)) me.sfu = { s: nm(m.sfu.s)!, a: nm(m.sfu.a), v: nm(m.sfu.v), sc };
        }
        // Screens: a count per person (older clients send true/false). At most 4 across the whole room.
        if (typeof m.screen === "boolean" || typeof m.screen === "number") {
          const want = Math.max(0, Math.min(4, Number(m.screen) | 0));
          const others = this.peers().filter((x) => x.p.id !== me.id && !x.p.lobby).reduce((a, x) => a + (Number(x.p.screen) || 0), 0);
          if (others + want > 4) { this.send(ws, { t: "screenFull", limit: 4 }); me.screen = Math.max(0, 4 - others); }
          else me.screen = want;
        }
        ws.serializeAttachment(me);
        this.broadcast({ t: "peer", peer: this.pub(me) }, me.id);
        break;
      }
      case "chat": {
        const text = String(m.text || "").trim().slice(0, 2000);
        if (text) this.group(me, { t: "chat", from: me.id, name: me.name, text, at: Date.now(), to: null, br: me.br || null });
        break;
      }
      case "react": {
        const e = String(m.e || "");
        if (["👍", "👏", "🎉", "❤️", "😂", "🙏", "✋"].includes(e)) this.group(me, { t: "react", from: me.id, e });
        break;
      }
      case "caption": {
        if (!this.room!.captions || this.room!.access === "confidential") break;
        const text = String(m.text || "").trim().slice(0, 1000);
        if (!text) break;
        const en = m.en ? String(m.en).trim().slice(0, 2000) : null;
        const lang = m.lang ? String(m.lang).slice(0, 8) : null;
        const conf = typeof m.conf === "number" && m.conf >= 0 && m.conf <= 1 ? Math.round(m.conf * 1000) / 1000 : null;
        // Only what Kayak's speech-to-text produced for this meeting is shown as a caption and written to the
        // transcript: the line must carry the receipt the transcription service signed. The receipt names the
        // piece of speech (a page loaded before pieces were named sends none, and its receipt stands for it).
        const sig = String(m.sig || "");
        const seg = segmentOf(m);
        if (!sig || seg === null || !(await captionReceiptOk(this.env.MEET_SIGNING_KEY, { room: this.meetingId, who: me.email || "", text, en, lang, conf, exp: Number(m.exp), ...seg }, sig))) break;
        // A piece of speech is taken once: a replayed receipt, or the same piece transcribed again, stops
        // here. What has been taken is in this object's storage, so a restart does not forget it.
        const now = Date.now();
        const id = await segmentId(me.email || "", seg, sig);
        const at = await takeOnce(this.st.storage, id, seg ? seg.at : now, now);
        if (at === null) break;
        if (!this.room!.capsAt) { this.room!.capsAt = now + TAKEN_MS; await this.save(); await this.arm(); } // the alarm tidies up when the first of them can go
        this.group(me, { t: "caption", from: me.id, name: me.name, text, en, lang, conf, at });
        const room = me.br ? this.room!.br?.rooms.find((r) => r.key === me.br)?.name || me.br : null;
        // `at` is when the line was spoken, so the transcript reads in spoken order however lines arrive. The
        // table's own rule (one line for a piece of speech in a meeting) holds even if this object's storage is lost.
        try {
          await this.env.DB.prepare("INSERT INTO transcript (meeting_id, at, speaker, text, text_en, lang, conf, room, seg, seq) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING")
            .bind(this.meetingId, new Date(at).toISOString(), me.name, text, en, lang, conf, room, segmentName(id), seg ? seg.seq : null).run();
        } catch (e) { await giveBack(this.st.storage, id); throw e; } // not written: the same piece may be handed in again
        break;
      }
      case "admit": case "deny": {
        if (!isHost) break;
        const g = target(String(m.id));
        if (!g || !g.p.lobby) break;
        if (m.t === "admit") await this.enter(g.ws, g.p);
        else { this.send(g.ws, { t: "denied" }); try { g.ws.close(4003, "denied"); } catch {} await this.leave(g.ws); }
        this.tellHostsLobby();
        break;
      }
      case "admitAll": {
        if (!isHost) break;
        for (const g of this.peers().filter((x) => x.p.lobby)) await this.enter(g.ws, g.p);
        this.tellHostsLobby();
        break;
      }
      case "mute": { if (isHost) { const g = target(String(m.id)); if (g) this.send(g.ws, { t: "muteRequest", by: me.name }); } break; }
      case "muteAll": { if (isHost) this.broadcast({ t: "muteRequest", by: me.name }, me.id); break; }
      case "remove": {
        if (!isHost) break;
        const g = target(String(m.id));
        if (!g || g.p.role === "host") break;
        // Removed means removed: if they open the link again they wait in the lobby for a host to decide.
        // Someone invited by name is remembered by their email. A guest on a shared link has no identity
        // to remember, so guests wait in the lobby from now on.
        if (g.p.email) this.room!.removed = [...new Set([...(this.room!.removed || []), g.p.email])].slice(-200);
        else if (!this.room!.lobby) { this.room!.lobby = true; this.broadcast({ t: "room", room: this.room, by: me.name }, undefined, true); for (const h of this.hosts()) this.send(h.ws, { t: "toast", text: "Guests now wait in the lobby, so the person you removed can't walk back in." }); }
        await this.save();
        g.p.gone = "removed"; g.ws.serializeAttachment(g.p);
        this.send(g.ws, { t: "removed" }); try { g.ws.close(4004, "removed"); } catch {}
        await this.leave(g.ws); // out of the room now, not when their browser finishes closing the connection
        break;
      }
      case "host": { // make someone a co-host
        if (!isHost) break;
        const g = target(String(m.id));
        if (g && g.p.role !== "guest") { g.p.role = "host"; g.ws.serializeAttachment(g.p); this.broadcast({ t: "peer", peer: this.pub(g.p) }); this.send(g.ws, { t: "lobby", list: this.lobbyList() }); }
        break;
      }
      case "room": {
        if (!isHost) break;
        if (typeof m.locked === "boolean") this.room!.locked = m.locked;
        if (typeof m.lobby === "boolean") this.room!.lobby = m.lobby;
        // Highly confidential: no captions (so no transcript) and no recording notice, whatever the page asks.
        const closed = this.room!.access === "confidential";
        if (closed && (m.captions === true || m.recording)) { this.send(ws, { t: "toast", text: "This meeting is Highly confidential, so it can't be recorded or captioned." }); break; }
        if (typeof m.captions === "boolean") this.room!.captions = m.captions;
        if ("recording" in m) {
          // After Stop the host's own page closes the recording. Should that never arrive (the page went, or
          // could not reach us), the recording is closed here a little later with what was uploaded.
          if (!m.recording && this.room!.recBy === me.id) { this.room!.salvageAt = Date.now() + this.salvageMs(); await this.arm(); }
          this.room!.recording = m.recording ? me.name : null;
          this.room!.recBy = m.recording ? me.id : null;
          this.room!.recId = m.recording && typeof m.rec === "string" ? m.rec.slice(0, 64) : null;
        }
        await this.save();
        this.broadcast({ t: "room", room: this.room, by: me.name }, undefined, true);
        break;
      }
      case "end": { if (isHost) await this.end(me.name); break; }

      // ---- webinar Q&A: anyone asks (optionally anonymously), everyone upvotes, hosts answer
      case "qaAsk": {
        const text = String(m.text || "").trim().slice(0, 500);
        if (!text || this.qa.length >= 500) break;
        if (this.qa.filter((q) => q.by === me.id && Date.now() - q.at < 60_000).length >= 3) { this.send(ws, { t: "toast", text: "You can ask up to 3 questions a minute." }); break; }
        this.qa.push({ id: crypto.randomUUID().slice(0, 8), text, name: m.anon ? null : me.name, by: me.id, at: Date.now(), votes: [], status: "open" });
        await this.qaSave();
        break;
      }
      case "qaVote": {
        const q = this.qa.find((x) => x.id === m.id); if (!q || q.by === me.id) break;
        q.votes = q.votes.includes(me.id) ? q.votes.filter((v) => v !== me.id) : [...q.votes, me.id];
        await this.qaSave();
        break;
      }
      case "qaMark": {
        const q = this.qa.find((x) => x.id === m.id); if (!q) break;
        if (m.status === "deleted") { if (isHost || (q.by === me.id && q.status === "open")) { this.qa = this.qa.filter((x) => x !== q); await this.qaSave(); } break; }
        if (!isHost || !["open", "live", "answered", "dismissed"].includes(m.status)) break;
        if (m.status === "live") for (const x of this.qa) if (x.status === "live") x.status = "answered";
        q.status = m.status;
        if (typeof m.answer === "string") q.answer = m.answer.trim().slice(0, 1000) || null;
        await this.qaSave();
        break;
      }

      // ---- breakout rooms (host)
      case "brSet": {
        if (!isHost) break;
        const names: string[] = Array.isArray(m.rooms) ? m.rooms.map((n: unknown) => String(n || "").trim().slice(0, 40)).filter(Boolean).slice(0, 20) : [];
        if (!names.length) { if (this.room!.br?.open) await this.closeBreakouts(); this.room!.br = null; await this.brTell(); await this.arm(); break; }
        const prev = this.room!.br;
        const rooms = names.map((name, i) => ({ key: "b" + (i + 1), name }));
        const assign: Record<string, string> = {};
        const live = new Set(this.peers().map((x) => x.p.id));
        for (const [pid, key] of Object.entries(m.assign || {})) if (live.has(pid) && rooms.some((r) => r.key === key)) assign[pid] = String(key);
        const minutes = Number(m.minutes) > 0 ? Math.min(240, Number(m.minutes)) : null;
        this.room!.br = { rooms, assign, open: !!prev?.open, self: !!m.self, endsAt: prev?.open ? prev.endsAt : null, closingAt: prev?.closingAt || null, ...(minutes ? { minutes } : {}) } as Breakouts;
        if (prev?.open) for (const x of this.peers()) if (!x.p.lobby && x.p.role !== "host" && (assign[x.p.id] || null) !== (x.p.br || null)) this.setBr(x, assign[x.p.id] || null);
        await this.brTell();
        break;
      }
      case "brOpen": {
        const b = this.room!.br; if (!isHost || !b || b.open) break;
        b.open = true; b.closingAt = null;
        const minutes = Number(m.minutes) > 0 ? Math.min(240, Number(m.minutes)) : 0;
        b.endsAt = minutes ? Date.now() + minutes * 60_000 : null;
        for (const x of this.peers()) if (!x.p.lobby && x.p.role !== "host" && b.assign[x.p.id]) this.setBr(x, b.assign[x.p.id]);
        await this.brTell();
        await this.arm();
        break;
      }
      case "brClose": {
        const b = this.room!.br; if (!isHost || !b?.open) break;
        if (m.now) { await this.closeBreakouts(); await this.arm(); break; }
        b.closingAt = Date.now() + CLOSE_GRACE;
        await this.brTell();
        await this.arm();
        break;
      }
      case "brMove": { // the host moves someone (or themself); with self-select on, people pick their own room
        const b = this.room!.br; if (!b?.open) break;
        const who = target(String(m.id || me.id)); if (!who) break;
        const key = m.key && b.rooms.some((r) => r.key === m.key) ? String(m.key) : null;
        if (!isHost && !(b.self && who.p.id === me.id)) break;
        if (who.p.role === "host" && who.p.id !== me.id) break;
        b.assign[who.p.id] = key || "";
        this.setBr(who, key);
        await this.save();
        break;
      }
      case "brMsg": { if (isHost) this.broadcast({ t: "brMsg", by: me.name, text: String(m.text || "").trim().slice(0, 500) }); break; }
      case "brHelp": {
        const room = this.room!.br?.rooms.find((r) => r.key === me.br);
        for (const h of this.hosts()) this.send(h.ws, { t: "brHelp", id: me.id, name: me.name, room: room?.name || "the main room", key: me.br || null });
        this.send(ws, { t: "toast", text: "The host has been asked to join your room." });
        break;
      }
    }
  }

  private async end(by: string) {
    this.broadcast({ t: "ended", by }, undefined, true);
    // Everyone is out of the room from this moment. A connection can take a few seconds to finish closing
    // (one that never sent anything waits for the browser to give up), and nobody from the sitting that
    // just ended may still be counted, or shown to whoever opens the meeting next.
    for (const { ws, p } of this.peers()) {
      if (!p.lobby && (this.room?.sfu || p.u?.turn)) await this.meter(ws, p).catch(() => {});
      ws.serializeAttachment(null);
      try { ws.close(4000, "ended"); } catch {}
    }
    const now = new Date().toISOString();
    await this.env.DB.batch([
      this.env.DB.prepare("UPDATE meetings SET status = 'ended', ended_at = ? WHERE id = ?").bind(now, this.meetingId),
      this.env.DB.prepare("UPDATE attendance SET left_at = ? WHERE meeting_id = ? AND left_at IS NULL").bind(now, this.meetingId),
    ]);
    await this.reset();
  }
  /** The meeting is over (ended, or the last person left): clear what belonged to this sitting. */
  private async reset() {
    this.qa = []; await this.st.storage.put("qa", []);
    this.recent = {}; await this.st.storage.put("recent", {});
    this.rate.clear(); // (the pieces of speech already taken are not cleared here: a receipt outlives the sitting it was issued in)
    if (!this.room) return;
    // A recording still open belongs to a host who never pressed Stop: close and keep it shortly. The host's
    // own page normally finishes it first, in which case there is nothing left to do.
    Object.assign(this.room, { started: null, recording: null, recBy: null, recId: null, captions: false, locked: false, br: null, removed: [], salvageAt: Date.now() + this.salvageMs() });
    await this.save();
    await this.arm();
  }

  // Completing the closing handshake straight away lets the other side finish cleanly instead of waiting
  // out a timeout. (1005, 1006 and 1015 describe a close; they can't be sent.)
  async webSocketClose(ws: WebSocket, code: number, reason: string) {
    try { ws.close([1005, 1006, 1015].includes(code) ? 1000 : code, String(reason || "").slice(0, 100)); } catch {}
    await this.leave(ws);
  }
  async webSocketError(ws: WebSocket) { await this.leave(ws); }

  /** Closes connections that stopped checking in: a laptop lid shut, a phone out of signal. */
  private async sweep() {
    const cut = Date.now() - STALE_MS;
    for (const { ws, p } of this.peers()) if ((p.seen || p.joinedAt) < cut) { try { ws.close(4008, "timeout"); } catch {} await this.leave(ws); }
  }

  // ---- Cloudflare Realtime metering. Each browser reports the bytes it received through the TURN relay and
  // the SFU (cumulative, every 20 s); participant minutes are timed here, on the server. For the SFU, the bytes
  // counted are never less than an estimate from the minutes and the video on show, so a browser that stops
  // reporting can't hide usage.
  private async meter(ws: WebSocket, me: Peer, m?: any) {
    const now = Date.now();
    const u = me.u || { t: now, turn: 0, sfu: 0 };
    const mins = Math.max(0, Math.min(10, (now - u.t) / 60000));
    const cap = (v: unknown, last: number) => { const x = Number(v); return Number.isFinite(x) && x >= last ? Math.min(x - last, 4e9) : 0; };
    const turnD = m ? cap(m.turn, u.turn) : 0, sfuD = m ? cap(m.sfu, u.sfu) : 0;
    if (m) { if (Number(m.turn) >= u.turn) u.turn = Number(m.turn) || u.turn; if (Number(m.sfu) >= u.sfu) u.sfu = Number(m.sfu) || u.sfu; }
    u.t = now; me.u = u; ws.serializeAttachment(me);
    const add = (k: Metric, v: number) => { if (v > 0) this.pend[k] = (this.pend[k] || 0) + v; };
    add("bytes", turnD);
    if (this.room?.sfu) {
      const video = !!(me.cam && me.sfu?.v);
      add(video ? "av_min" : "audio_min", mins);
      const vids = Math.min(24, this.peers().filter((x) => x.p.id !== me.id && x.p.cam && x.p.sfu?.v).length);
      add("bytes", Math.max(sfuD, mins * (vids * 2.25e6 + 0.3e6)));
    }
    if (now - this.pendAt > 10_000 || !m) await this.flushUsage();
  }
  private async flushUsage() {
    const p = this.pend; this.pend = {}; this.pendAt = Date.now();
    if (Object.keys(p).length) await addUsage(this.env, p).catch(() => {});
    const g = await usageGate(this.env).catch(() => null); if (!g) return;
    if (!g.turn && !this.stopped.turn) { this.stopped.turn = true; this.broadcast({ t: "turnStop" }); }
    if (this.room?.sfu && !g.sfu && !this.stopped.sfu) { this.stopped.sfu = true; this.broadcast({ t: "sfuStop" }); }
  }

  private async leave(ws: WebSocket) {
    const me = ws.deserializeAttachment() as Peer;
    if (!me) return;
    if (!me.lobby && (this.room?.sfu || me.u?.turn)) await this.meter(ws, me).catch(() => {});
    ws.serializeAttachment(null);
    this.rate.delete(me.id);
    if (me.lobby) { this.tellHostsLobby(); return; }
    this.broadcast({ t: "leave", id: me.id }, me.id);
    await this.env.DB.prepare("UPDATE attendance SET left_at = ? WHERE meeting_id = ? AND peer = ?").bind(new Date().toISOString(), this.meetingId, me.id).run();
    // A connection that simply dropped may come straight back for two minutes (not someone the host removed).
    if (!me.gone && me.rk) { this.recent[me.rk] = { id: me.id, role: me.role, br: me.br || null, at: Date.now() }; await this.saveRecent(); }
    // The person recording has gone without stopping: take the notice down, and close their recording
    // shortly unless they come back (their page carries on recording through a dropped connection).
    if (this.room?.recBy === me.id && me.gone !== "replaced") {
      this.room.recording = null; this.room.recBy = null;
      this.room.salvageAt = Date.now() + this.salvageMs();
      await this.save();
      this.broadcast({ t: "room", room: this.room, by: me.name }, undefined, true);
      await this.arm();
    }
    // When the last person leaves, the meeting is over.
    if (!this.peers().some((x) => !x.p.lobby && x.p.id !== me.id)) {
      const now = new Date().toISOString();
      await this.env.DB.prepare("UPDATE meetings SET status = 'ended', ended_at = ? WHERE id = ? AND status = 'live'").bind(now, this.meetingId).run();
      const keep = me.gone ? {} : { ...this.recent }; // someone whose connection dropped can still come back to an empty room
      await this.reset();
      if (Object.keys(keep).length) { this.recent = keep; await this.st.storage.put("recent", keep); }
    }
  }
}
