// Who may join a meeting, and who may see what it leaves behind (requirement D-03).
//
// A meeting is Open, Organisation, Private or Highly confidential. This suite asks the server, as every
// kind of person and with every kind of link, to join each class of meeting: through the join page's API,
// through the live connection itself, and through every route that reads or adds to a meeting. It then
// shows that someone who must wait for the host cannot get round the waiting room, that taking a person
// off the invitee list stops their link, what a Highly confidential meeting refuses, who may set the
// class, that calls and conversation meetings still work for their people, and what the staff portal
// gives to the host, to invited staff, to other staff and to administrators.
//
// The rule itself is one function (packages/core/src/meetaccess.ts), checked row by row in
// tests/unit/meet-access.test.mjs. Here it is checked where it is enforced.
// Run with `npm run e2e -- meet-qc-access`.
import http from "node:http";
import crypto from "node:crypto";
import { BASE, UA, link, launch, ctx, employee, client, api, ok, note, summary, sql, sleep } from "./lib/meet.mjs";
import { startPortal, request } from "./lib/portal.mjs";
import { bytes, WEBM_HEAD } from "./lib/recording.mjs";

const browser = await launch();
const errs = [];
const tag = Date.now().toString(36).slice(-5);
const CLASSES = ["open", "org", "private", "confidential"];
const HOST = "anuj@kayaksa.com", HOST_NAME = "Anuj Agarwal";
const REFUSALS = ["signin", "link", "account", "not_invited", "uninvited"];

// ---------------------------------------------------------------- the people
const H = await employee(browser, HOST_NAME, HOST, { errs });                       // the host
const S1 = await employee(browser, "Ria Mehta", "ria@kayaksa.com", { errs });       // a colleague who is invited
const S2 = await employee(browser, "Dev Rao", "dev@kayaksa.com", { errs });         // a colleague who is not
const chan = async (p, name, extra = {}) => (await api(p, "/api/ws/channels", "POST", { name, private: true, ...extra })).j.id;
const chA = await chan(H, `Acme access ${tag}`), chB = await chan(H, `Beta access ${tag}`);
const PRIYA = `priya.${tag}@acme.example`, OMAR = `omar.${tag}@beta.example`;
const c1 = await client(browser, H, chA, "Priya Shah", PRIYA, "Acme Ltd", { errs });  // a client who is invited
const c2 = await client(browser, H, chB, "Omar Khan", OMAR, "Beta LLC", { errs });    // a client who is not
const C1 = c1.page, C2 = c2.page;
const anon = await (await ctx(browser)).newPage(); await anon.goto(`${BASE}/login`);
// Any "500" a signed-in page is given is noted with its address, so a server fault during the run can be traced.
const faults = [];
for (const [who, p] of [["host", H], ["invited colleague", S1], ["other colleague", S2], ["invited client", C1], ["other client", C2]]) p.on("response", (r) => { if (r.status() === 500) faults.push(`${who}: ${r.request().method()} ${new URL(r.url()).pathname}`); });
const GUEST_IN = `guest.in.${tag}@ext.example`, GUEST_OUT = `guest.out.${tag}@ext.example`;
// The signed-in pages are only here for their sessions. Left on the workspace they would check for news every
// few seconds, at the same moments this suite writes to the local database with the command-line tool; the
// local file then locks now and then and a page is told "Something went wrong". Parked on a page that does
// nothing, they ask the worker only what a check asks.
const park = async (...pages) => { for (const p of pages) await p.goto(`${BASE}/healthz`); };
await park(H, S1, S2, C1, C2);
const cookieOf = async (p) => (await p.context().cookies()).filter((c) => /kmeet_sid$/.test(c.name)).map((c) => `${c.name}=${c.value}`).join("; ");
const hostCookie = await cookieOf(H);

// ---------------------------------------------------------------- the meetings
const part = (n) => Array.from(crypto.randomBytes(n), (b) => "abcdefghjkmnpqrstuvwxyz"[b % 23]).join("");
const TOMORROW = new Date(Date.now() + 864e5).toISOString();
/** A meeting hosted by Anuj, put straight into the local database. */
function meeting(access, { lobby = 0, invitees = ["ria@kayaksa.com", PRIYA, GUEST_IN], kind = "meeting", title = `Sealed bid ${tag} ${access}`, channel = null, parent = null, host = HOST, starts = TOMORROW } = {}) {
  const id = `${part(3)}-${part(4)}-${part(3)}`;
  sql(`INSERT INTO meetings (id,title,kind,host_email,host_name,starts_at,duration_min,lobby,invitees,status,created_by,created_at,access,channel_id,parent_id) VALUES ('${id}','${title}','${kind}','${host}','${HOST_NAME}','${starts}',30,${lobby},'${JSON.stringify(invitees)}','scheduled','qc','${new Date().toISOString()}','${access}',${channel ? `'${channel}'` : "NULL"},${parent ? `'${parent}'` : "NULL"})`);
  return id;
}
const M = Object.fromEntries(CLASSES.map((c) => [c, meeting(c)]));

// ---------------------------------------------------------------- who is asking, and what the policy says
// Per class (open, organisation, private, highly confidential): "D:role" joins directly, "L:role" the
// waiting-room switch decides, "W:role" waits for the host whatever the switch says, "R:status:code" refused.
const R403 = "R:403:not_invited", R401 = "R:401:account";
const askers = (room) => [
  { id: "the host, signed in", page: H, exp: ["D:host", "D:host", "D:host", "D:host"] },
  { id: "an invited colleague, signed in", page: S1, exp: ["L:member", "L:member", "L:member", "L:member"] },
  { id: "an invited client, signed in", page: C1, exp: ["L:guest", "L:guest", "L:guest", "L:guest"] },
  { id: "a colleague who is not invited, signed in", page: S2, exp: ["L:guest", "D:member", R403, R403] },
  { id: "a client of another organisation, signed in", page: C2, exp: ["L:guest", R403, R403, R403] },
  { id: "a host link", token: link(room, "host", HOST_NAME, HOST), exp: ["D:host", "D:host", "D:host", R401] },
  { id: "a member link for an invited colleague", token: link(room, "member", "Ria Mehta", "ria@kayaksa.com"), exp: ["D:member", "D:member", "D:member", R401] },
  { id: "a member link for a colleague who is not invited", token: link(room, "member", "Dev Rao", "dev@kayaksa.com"), exp: ["D:member", "D:member", "R:403:uninvited", R401] },
  { id: "a personal guest link, its email on the invitee list", token: link(room, "guest", "", GUEST_IN), exp: ["L:guest", "W:guest", "W:guest", R401] },
  { id: "a personal guest link, its email not on the list", token: link(room, "guest", "", GUEST_OUT), exp: ["L:guest", "W:guest", "R:403:uninvited", R401] },
  { id: "the generic guest link (no email)", token: link(room, "guest"), exp: ["L:guest", "W:guest", "W:guest", R401] },
  { id: "nobody: no session and no link", exp: ["R:401:signin", "R:401:signin", "R:401:signin", "R:401:signin"] },
];
const want = (a, cls) => { const [outcome, x, code] = a.exp[CLASSES.indexOf(cls)].split(":"); return outcome === "R" ? { outcome, status: +x, code } : { outcome, role: x }; };
const as = (a, path, method = "GET", body) => api(a.page || anon, path, method, body, a.token ? { "X-Meet-Token": a.token } : {});

// ---------------------------------------------------------------- the live connection, by hand
const WSBASE = BASE.replace(/^http/, "ws");
/** A signalling connection as a session (cookie) or a link (token), with anything else a browser might add. */
function sock(room, { token = "", cookie = "", name = "Probe", rejoin = "", extra = "", headers = {} } = {}) {
  const q = new URLSearchParams(); if (token) q.set("t", token); if (name) q.set("name", name); if (rejoin) q.set("rejoin", rejoin);
  const ws = new WebSocket(`${WSBASE}/ws/${room}?${q}${extra}`, { headers: { "User-Agent": UA, Origin: BASE, ...(cookie ? { Cookie: cookie } : {}), ...headers } });
  const got = []; const waiters = [];
  ws.addEventListener("message", (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } got.push(m); for (const w of [...waiters]) if (w.test(m)) { waiters.splice(waiters.indexOf(w), 1); w.done(m); } });
  ws.got = got;
  ws.opened = new Promise((res) => { ws.addEventListener("open", () => res(true)); ws.addEventListener("error", () => res(false)); });
  ws.next = (t, ms = 5000, also = () => true) => { const test = (m) => m.t === t && also(m); const had = got.find(test); if (had) return Promise.resolve(had); return new Promise((done) => { const w = { test, done }; waiters.push(w); setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); done(null); } }, ms); }); };
  /** "welcome" or "waiting", whichever the room says first (null when it says neither). */
  ws.first = async () => { const m = await Promise.race([ws.next("welcome", 6000), ws.next("waiting", 6000)]); return m; };
  ws.say = (m) => ws.send(JSON.stringify(m));
  ws.bye = async () => { try { ws.close(); } catch {} await sleep(150); };
  return ws;
}
/** The HTTP status the server gives to a request to open the live connection (101 when it is opened). */
const upgradeStatus = (room, { token = "", cookie = "" } = {}) => new Promise((done) => {
  const u = new URL(`${BASE}/ws/${room}${token ? `?t=${token}` : ""}`);
  const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, headers: { "User-Agent": UA, Origin: BASE, Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": crypto.randomBytes(16).toString("base64"), ...(cookie ? { Cookie: cookie } : {}) } });
  req.on("upgrade", (res, socket) => { socket.destroy(); done(101); });
  req.on("response", (res) => { res.resume(); done(res.statusCode); });
  req.on("error", () => done(0));
  req.end();
});

// ================================================================ 1. lists, before any meeting has started
console.log("A meeting is listed only for someone who could join it");
{
  const mine = Object.values(M);
  for (const a of askers("xxx-xxxx-xxx").filter((x) => x.page)) {
    const r = await api(a.page, "/api/ws/meetings"), pl = await api(a.page, "/api/ws/planner");
    const listed = (r.j?.upcoming || []).map((m) => m.id).filter((id) => mine.includes(id));
    const planned = (pl.j?.items || []).filter((i) => i.type === "meeting").map((i) => i.id).filter((id) => mine.includes(id));
    const mayNot = CLASSES.filter((c) => want(a, c).outcome === "R").map((c) => M[c]);
    ok(r.status === 200 && ![...listed, ...planned].some((id) => mayNot.includes(id)), `${a.id}: no meeting they could not join is in their meetings list or planner`);
    if (["the host, signed in", "an invited colleague, signed in", "an invited client, signed in"].includes(a.id)) ok(mine.every((id) => listed.includes(id)) && mine.every((id) => planned.includes(id)), `${a.id}: all four of their meetings are listed, each with its class`);
  }
  const r = await api(H, "/api/ws/meetings");
  ok(CLASSES.every((c) => r.j.upcoming.find((m) => m.id === M[c])?.access === c) && !JSON.stringify(r.j).includes(GUEST_IN), "the list names each meeting's class and does not carry the invitee list");
}

// ================================================================ 2. the join API and every route behind it
console.log("\nJoining, class by class: the join API and every route that reads or adds to a meeting");
const cast = (await api(anon, "/api/cast/new", "POST", {})).j;
for (const cls of CLASSES) {
  const room = M[cls], title = `Sealed bid ${tag} ${cls}`;
  for (const a of askers(room)) {
    const e = want(a, cls);
    const r = await as(a, `/api/room/${room}`);
    if (e.outcome === "R") ok(r.status === e.status && r.j?.code === e.code && !r.t.includes(title) && !r.t.includes(HOST_NAME) && !r.t.includes("Sealed"), `${cls} · ${a.id}: refused (${e.status} ${e.code}), told what to do, with no title or host in the answer [got ${r.status} ${r.j?.code}]`);
    else ok(r.status === 200 && r.j.role === e.role && r.j.wait === (e.outcome === "W") && r.j.access === cls && r.j.title === title, `${cls} · ${a.id}: may join as ${e.role}${e.outcome === "W" ? ", waiting for the host" : e.outcome === "L" ? ", as the waiting-room setting decides" : ", directly"} [got ${r.status} ${r.j?.role || r.j?.code} wait=${r.j?.wait}]`);

    // Every other route of the meeting room answers the same question the same way.
    const routes = { ice: ["GET", `/api/ice/${room}`], translate: ["POST", `/api/translate/${room}`, { text: "good morning", to: "hi" }], feedback: ["POST", `/api/feedback/${room}`, {}], townhall: ["POST", `/api/sfu/${room}/session`, {}], notes: ["GET", `/api/notes/${room}`], record: ["POST", `/api/rec/${room}/start`, {}], minutes: ["POST", `/api/minutes/${room}`, {}], transcribe: ["POST", `/api/transcribe/${room}`, "x"] };
    const wrong = [];
    for (const [name, [method, path, body]] of Object.entries(routes)) {
      const x = await as(a, path, method, body), code = x.j?.code || "";
      if (e.outcome === "R") { if (x.status !== e.status || code !== e.code || x.t.includes(title)) wrong.push(`${name} ${x.status} ${code}`); continue; }
      const closed = cls === "confidential" && (name === "transcribe" || (e.role === "host" && (name === "record" || name === "minutes")));
      const hostOnly = e.role !== "host" && ["notes", "record", "minutes"].includes(name);
      if (closed ? !(x.status === 403 && code === "confidential") : hostOnly ? !(x.status === 403 && !code) : REFUSALS.includes(code) || [401, 403, 404].includes(x.status)) wrong.push(`${name} ${x.status} ${code}`);
      if (name === "record" && x.status === 200 && x.j?.id) await as(a, `/api/rec/${room}/${x.j.id}/finish`, "POST", {}); // nothing was uploaded: closed as empty
    }
    ok(!wrong.length, `${cls} · ${a.id}: the ${Object.keys(routes).length} other meeting routes ${e.outcome === "R" ? "refuse them the same way" : "follow the same answer"}${wrong.length ? ` [wrong: ${wrong.join(", ")}]` : ""}`);

    // What the workspace shows of a meeting, to people signed in: details, minutes, calendar file, casting to a screen.
    if (!a.page) continue;
    const d = await api(a.page, `/api/ws/meetings/${room}`), mi = await api(a.page, `/api/ws/meetings/${room}/minutes`), ics = await api(a.page, `/api/ws/meetings/${room}/ics`);
    const cs = a.page === H || a.page === S1 || a.page === S2 ? await api(a.page, "/api/wsx/cast", "POST", { code: cast.code, room }) : null;
    if (e.outcome === "R") ok(d.status === 404 && mi.status === 404 && ics.status === 404 && (!cs || cs.status === 403) && ![d.t, mi.t, ics.t, cs?.t || ""].join(" ").includes(title), `${cls} · ${a.id}: details, minutes, calendar file and casting are refused, and the title is not given away`);
    else ok(d.status === 200 && d.j.meeting.access === cls && mi.status === 200 && ics.status === 200 && /BEGIN:VCALENDAR/.test(ics.t) && (!cs || (cls === "confidential" ? cs.status === 403 && /Highly confidential/.test(cs.j.error) : cs.status === 200)),
      `${cls} · ${a.id}: details, minutes and calendar file are theirs to open${cs ? (cls === "confidential" ? "; casting to a screen is refused for this class" : "; they can cast it to a screen") : ""} [${d.status} ${mi.status} ${ics.status} ${cs?.status ?? "-"}]`);
  }
}
{
  const d = await api(H, `/api/ws/meetings/${M.private}`), dc = await api(H, `/api/ws/meetings/${M.confidential}`);
  ok(/\?t=/.test(d.j.guestLink || "") && dc.j.guestLink === null && dc.j.accessLabel === "Highly confidential", "the host of a private meeting has a guest link to share; a Highly confidential meeting has none");
  const seen = async (p) => { const x = await api(p, `/api/ws/meetings/${M.open}`); return `${x.j.meeting.invitees.length}:${x.j.guestLink === null}`; };
  ok((await seen(S1)) === "3:true" && (await seen(S2)) === "0:true" && (await seen(C2)) === "0:true", "an open meeting lets anyone signed in look it up, but only the people invited see who else was invited; nobody but the host gets the guest link");
}

// ================================================================ 3. the live connection
console.log("\nThe live connection (the WebSocket itself), class by class, with the host in the room and the waiting room switched off");
for (const cls of CLASSES) {
  const room = M[cls];
  const anchor = sock(room, { cookie: hostCookie });
  const w = (await anchor.opened) && (await anchor.next("welcome"));
  ok(w?.you?.role === "host" && w.room.access === cls && w.room.lobby === false, `${cls}: (setup) the host is in, the room knows its class, and its waiting room is off`);
  for (const a of askers(room)) {
    const e = want(a, cls), cred = { token: a.token || "", cookie: a.page ? await cookieOf(a.page) : "" };
    if (e.outcome === "R") { const st = await upgradeStatus(room, cred); ok(st === e.status, `${cls} · ${a.id}: the connection is refused (${e.status}) [got ${st}]`); continue; }
    const s = sock(room, cred); const opened = await s.opened; const m = opened ? await s.first() : null;
    ok(m?.t === (e.outcome === "W" ? "waiting" : "welcome") && m.you.role === e.role, `${cls} · ${a.id}: ${e.outcome === "W" ? "held in the waiting room although the switch is off" : `straight in as ${e.role}`} [got ${m?.t || "nothing"} ${m?.you?.role || ""}]`);
    await s.bye();
  }
  await anchor.bye();
}
await sleep(500);
{
  // The same people against an open meeting whose waiting room is ON: "L" really is the switch.
  const room = meeting("open", { lobby: 1, title: `Open with lobby ${tag}` });
  const anchor = sock(room, { cookie: hostCookie }); await anchor.opened; await anchor.next("welcome");
  const first = async (cred) => { const s = sock(room, cred); const m = (await s.opened) ? await s.first() : null; await s.bye(); return `${m?.t}:${m?.you?.role}`; };
  const got = [await first({ token: link(room, "guest") }), await first({ cookie: await cookieOf(S2) }), await first({ cookie: await cookieOf(C1) }), await first({ cookie: await cookieOf(S1) }), await first({ token: link(room, "member", "Dev Rao", "dev@kayaksa.com") })];
  ok(got.join(" ") === "waiting:guest waiting:guest waiting:guest welcome:member welcome:member", `an open meeting with its waiting room on: guests (a link, an uninvited colleague, an invited client) wait; members walk in [${got.join(" ")}]`);
  await anchor.bye();
}

// ================================================================ 4. nobody gets round the waiting room
console.log("\nSomeone who must wait cannot get round the waiting room");
{
  const room = meeting("private", { title: `Waiting room ${tag}` });
  const host = sock(room, { cookie: hostCookie }); await host.opened; await host.next("welcome");
  const g = link(room, "guest"), personal = link(room, "guest", "", GUEST_IN);
  const lobbied = async (label, opts) => { const s = sock(room, opts); const m = (await s.opened) ? await s.first() : null; ok(m?.t === "waiting" && m.you.role === "guest", `${label}: still the waiting room [got ${m?.t || "refused"}]`); return { s, m }; };
  let a = await lobbied("a guest link, connecting straight to the socket without opening the page", { token: g });
  const myId = a.m?.you?.id; await a.s.bye();
  a = await lobbied("…connecting again", { token: g }); await a.s.bye();
  a = await lobbied("…with a made-up rejoin ticket", { token: g, rejoin: `${myId}.${crypto.randomBytes(16).toString("hex")}` }); await a.s.bye();
  a = await lobbied("…with the address changed (the host's name, screen=1, role=host, w=0, lobby=0)", { token: g, name: HOST_NAME, extra: "&screen=1&role=host&w=0&wait=0&lobby=0&access=open" }); await a.s.bye();
  a = await lobbied("…sending its own claims and meeting headers", { token: g, headers: { "X-Claims": JSON.stringify({ r: room, role: "host", n: "Boss", w: false }), "X-Meeting": JSON.stringify({ id: room, access: "open", lobby: 0 }) } });
  // From inside the waiting room: admitting oneself, switching the lobby off, chatting. None of it is heard.
  const heard = host.got.length;
  a.s.say({ t: "admit", id: a.m.you.id }); a.s.say({ t: "admitAll" }); a.s.say({ t: "room", lobby: false, locked: false }); a.s.say({ t: "chat", text: "let me in" }); a.s.say({ t: "host", id: a.m.you.id });
  await sleep(1200);
  ok(!a.s.got.some((m) => m.t === "welcome") && !host.got.slice(heard).some((m) => ["chat", "join", "room"].includes(m.t)), "…and nothing it sends from the waiting room lets it in or reaches the meeting");
  const lob = await host.next("lobby", 4000, (m) => m.list.some((x) => x.id === a.m.you.id));
  ok(!!lob, "the host sees them waiting and decides");
  // The host admits them. A dropped connection then comes straight back on its rejoin ticket (M-05).
  host.say({ t: "admit", id: a.m.you.id });
  const w = await a.s.next("welcome", 5000);
  ok(!!w?.rejoin && w.you.role === "guest", "once the host admits them they are in, as a guest, with a rejoin ticket");
  await a.s.bye();
  let b = sock(room, { token: g, rejoin: w.rejoin }); await b.opened; let m = await b.first();
  ok(m?.t === "welcome", `someone the host admitted comes straight back after a dropped connection [got ${m?.t}]`);
  // The host removes them. The ticket they hold is dead, and the link takes them to the waiting room (M-12).
  host.say({ t: "remove", id: m.you.id }); await b.next("removed", 4000); await sleep(300);
  let c = sock(room, { token: g, rejoin: m.rejoin }); await c.opened; let m2 = await c.first();
  ok(m2?.t === "waiting", `someone the host removed waits again, whatever ticket they hold [got ${m2?.t}]`); await c.bye(); await b.bye();
  // The same with a personal link: the room remembers the removed email.
  const p = sock(room, { token: personal }); await p.opened; const pw = await p.first();
  host.say({ t: "admit", id: pw.you.id }); const pin = await p.next("welcome", 5000);
  host.say({ t: "remove", id: pin.you.id }); await p.next("removed", 4000); await sleep(300);
  c = sock(room, { token: personal, rejoin: pin.rejoin }); await c.opened; m2 = await c.first();
  ok(pw?.t === "waiting" && !!pin && m2?.t === "waiting", `a personal guest link: waits, is admitted, is removed, and then waits again with its old ticket [got ${pw?.t} ${pin?.t} ${m2?.t}]`);
  await c.bye(); await p.bye(); await host.bye();
}

// ================================================================ 5. off the invitee list, the link is dead
console.log("\nTaking someone off the invitee list stops their link (and their account)");
{
  const room = (await api(H, "/api/ws/meetings", "POST", { title: `Invite list ${tag}`, startsAt: TOMORROW, invitees: ["ria@kayaksa.com", PRIYA, GUEST_IN] })).j.id;
  const member = { "X-Meet-Token": link(room, "member", "Ria Mehta", "ria@kayaksa.com") }, guest = { "X-Meet-Token": link(room, "guest", "", GUEST_IN) };
  const st = async () => [(await api(anon, `/api/room/${room}`, "GET", undefined, member)).status, (await api(anon, `/api/room/${room}`, "GET", undefined, guest)).status, (await api(S1, `/api/room/${room}`)).status, (await api(C1, `/api/room/${room}`)).status].join(" ");
  ok(sql(`SELECT access FROM meetings WHERE id = '${room}'`)[0].access === "private" && (await st()) === "200 200 200 200", "(setup) a private meeting: a member link, a personal guest link and two invited accounts all open it");
  ok((await api(S1, `/api/ws/meetings/${room}/invitees`, "POST", { invitees: "dev@kayaksa.com" })).status === 403 && (await api(S2, `/api/ws/meetings/${room}/invitees`, "POST", { invitees: "dev@kayaksa.com" })).status === 404, "only the host can change who is invited (an invited person cannot; anyone else is told nothing)");
  const r = await api(H, `/api/ws/meetings/${room}/invitees`, "POST", { invitees: `${PRIYA}; dev@kayaksa.com, not-an-email` });
  ok(r.status === 200 && r.j.invitees.join() === `${PRIYA},dev@kayaksa.com`, "the host changes the list: Ria and the outside guest come off, Dev goes on");
  const m1 = await api(anon, `/api/room/${room}`, "GET", undefined, member), g1 = await api(anon, `/api/room/${room}`, "GET", undefined, guest);
  ok(m1.status === 403 && m1.j.code === "uninvited" && g1.status === 403 && g1.j.code === "uninvited" && /Ask the host/.test(g1.j.error), "the member link and the personal guest link are refused from that moment, and say to ask the host");
  ok((await upgradeStatus(room, { token: member["X-Meet-Token"] })) === 403 && (await upgradeStatus(room, { token: guest["X-Meet-Token"] })) === 403, "…for the live connection too");
  ok((await api(S1, `/api/room/${room}`)).status === 403 && (await api(S1, `/api/ws/meetings/${room}`)).status === 404 && (await api(C1, `/api/room/${room}`)).status === 200, "the account taken off the list is refused; the one left on it is not");
  ok((await api(S2, `/api/room/${room}`)).j?.role === "member" && (await api(S2, "/api/ws/meetings")).j.upcoming.some((x) => x.id === room), "the colleague just invited can join, and the meeting appears in their list");
  ok(sql(`SELECT detail FROM audit_log WHERE action = 'meet.ws.meeting.invitees' ORDER BY id DESC LIMIT 1`)[0]?.detail.includes('"removed":2'), "the change is in the audit log (how many, not who)");
}

// ================================================================ 6. Highly confidential
console.log("\nHighly confidential: no recording, captions, transcript or minutes; no links; every answer audited");
{
  const room = M.confidential;
  const rec = await api(H, `/api/rec/${room}/start`, "POST", {}), cap = await api(H, `/api/transcribe/${room}`, "POST", "x"), min = await api(H, `/api/minutes/${room}`, "POST", {});
  ok([rec, cap, min].every((x) => x.status === 403 && x.j.code === "confidential" && /Highly confidential/.test(x.j.error)), "the host is refused recording, transcription and minutes by the server, with the reason");
  ok(sql(`SELECT COUNT(*) n FROM recordings WHERE meeting_id = '${room}'`)[0].n === 0, "no recording was started");
  const host = sock(room, { cookie: hostCookie }); await host.opened; const w = await host.next("welcome");
  host.say({ t: "room", captions: true }); host.say({ t: "room", recording: true, rec: "x" });
  const t = await host.next("toast", 4000, (m) => /Highly confidential/.test(m.text)); await sleep(500);
  ok(!!t && !host.got.some((m) => m.t === "room" && (m.room.captions || m.room.recording)), "in the room, switching captions or the recording notice on is refused and explained");
  // A caption line with no receipt is dropped in any meeting; here captions cannot even be on.
  host.say({ t: "caption", text: "not to be kept" }); await sleep(600);
  ok(sql(`SELECT COUNT(*) n FROM transcript WHERE meeting_id = '${room}'`)[0].n === 0, "nothing is written to a transcript");
  await host.bye();
  const info = await api(H, `/api/room/${room}`);
  ok(info.j.ai === false && info.j.accessLabel === "Highly confidential", "the join page is told the class, and that Kayak AI is off for this meeting");
  // Every answer for this meeting is in the audit log, yes and no alike, with a reason and nothing else of the meeting.
  const rows = sql(`SELECT detail FROM audit_log WHERE action = 'meet.access' AND detail LIKE '%${room}%'`).map((x) => JSON.parse(x.detail));
  const reasons = new Set(rows.map((x) => `${x.outcome}:${x.reason}`));
  ok(rows.length > 40 && ["D:host", "L:invited", "R:not_invited", "R:link_refused", "R:no_credentials"].every((x) => reasons.has(x)), `every access decision is audited with its outcome and reason (${rows.length} entries: ${[...reasons].join(", ")})`);
  ok(!JSON.stringify(rows).includes("Sealed") && rows.every((x) => x.access === "confidential" && x.room === room), "…and no audit entry carries the meeting's title");
  ok(sql(`SELECT COUNT(*) n FROM audit_log WHERE action = 'meet.access' AND detail LIKE '%${M.private}%'`)[0].n === 0, "a private meeting leaves no such entries: only Highly confidential meetings are audited answer by answer");
  // Creating one: not in an open channel, where any colleague could add themselves.
  const openCh = await chan(H, `Open floor ${tag}`, { private: false });
  const bad = await api(H, "/api/ws/meetings", "POST", { channel_id: openCh, title: "Board", access: "confidential" });
  const good = await api(H, "/api/ws/meetings", "POST", { channel_id: chA, title: `Acme board ${tag}`, access: "confidential", startsAt: TOMORROW });
  ok(bad.status === 400 && /open channel/.test(bad.j.error) && good.status === 200, "a Highly confidential meeting cannot be put in an open channel; in a private conversation it can");
  ok((await api(C1, `/api/room/${good.j.id}`)).j?.role === "guest" && (await api(C2, `/api/room/${good.j.id}`)).status === 403 && (await api(S1, `/api/room/${good.j.id}`)).status === 403, "…where the conversation's members are its invited people, and nobody else");
}

// ================================================================ 7. who sets the class
console.log("\nThe class: set by the host when creating and when changing a scheduled meeting, never while it is live");
{
  const mk = async (p, body) => { const r = await api(p, "/api/ws/meetings", "POST", { startsAt: TOMORROW, ...body }); return r.status === 200 ? sql(`SELECT access FROM meetings WHERE id = '${r.j.id}'`)[0].access : r.status; };
  const got = [await mk(H, { title: "d1" }), await mk(H, { title: "d2", kind: "client" }), await mk(H, { title: "d3", kind: "webinar" }), await mk(H, { title: "d4", kind: "townhall" }), await mk(H, { title: "d5", kind: "webinar", access: "private" }), await mk(H, { title: "d6", access: "nonsense" })];
  ok(got.join() === "private,private,open,org,private,400", `defaults: a meeting and a client meeting are private, a webinar open, a town hall for the organisation; the host's own choice wins; a made-up class is refused [${got.join()}]`);
  const cg = [await mk(C1, { channel_id: chA, title: "c1" }), await mk(C1, { channel_id: chA, title: "c2", access: "confidential" }), await mk(C1, { channel_id: chA, title: "c3", access: "open" }), await mk(C1, { channel_id: chA, title: "c4", access: "org" })];
  ok(cg.join() === "private,confidential,403,403", `a client's meeting stays inside its conversation: private or Highly confidential, never wider [${cg.join()}]`);
  const id = (await api(H, "/api/ws/meetings", "POST", { title: `Class change ${tag}`, startsAt: TOMORROW, invitees: ["ria@kayaksa.com"] })).j.id;
  ok((await api(S2, `/api/room/${id}`)).status === 403, "(setup) a private meeting refuses a colleague who is not invited");
  ok((await api(S1, `/api/ws/meetings/${id}`, "PATCH", { access: "open" })).status === 403 && (await api(S2, `/api/ws/meetings/${id}`, "PATCH", { access: "open" })).status === 404, "someone invited cannot change the class; someone else is told nothing");
  let r = await api(H, `/api/ws/meetings/${id}`, "PATCH", { access: "org" });
  ok(r.status === 200 && r.j.access === "org" && (await api(S2, `/api/room/${id}`)).j?.role === "member" && (await api(C2, `/api/room/${id}`)).status === 403, "the host makes it an Organisation meeting: the colleague now joins, a client of another organisation still does not");
  const log = sql(`SELECT detail FROM audit_log WHERE action = 'meet.ws.meeting.access' AND detail LIKE '%${id}%'`).map((x) => JSON.parse(x.detail));
  ok(log.length === 1 && log[0].from === "private" && log[0].to === "org", "the change is audited, from what to what");
  ok((await api(H, `/api/ws/meetings/${id}`, "PATCH", { access: "everyone" })).status === 400, "a made-up class is refused");
  const s = sock(id, { cookie: hostCookie }); await s.opened; await s.next("welcome");
  r = await api(H, `/api/ws/meetings/${id}`, "PATCH", { access: "open" });
  ok(r.status === 409 && sql(`SELECT access FROM meetings WHERE id = '${id}'`)[0].access === "org", "while the meeting is live the class cannot be changed");
  await s.bye();
}

// ================================================================ 8. calls, conversations, breakout rooms
console.log("\nCalls, meetings started in a conversation, and breakout rooms");
{
  const ria = (await api(S1, "/api/ws/boot")).j.me;
  const call = (await api(H, "/api/wsx/calls", "POST", { to: [ria.id] })).j;
  const row = sql(`SELECT access, kind FROM meetings WHERE id = '${call.room}'`)[0];
  ok(row.kind === "call" && row.access === "private" && (await api(H, `/api/room/${call.room}`)).j?.role === "host" && (await api(S1, `/api/room/${call.room}`)).j?.role === "member", "a call is a private meeting: the caller is its host and the person called joins");
  ok((await api(S2, `/api/room/${call.room}`)).status === 403 && (await upgradeStatus(call.room, { cookie: await cookieOf(S2) })) === 403 && (await api(anon, `/api/room/${call.room}`)).status === 401, "a colleague who was not called cannot join it, nor can someone signed out");
  await api(H, `/api/wsx/calls/${call.id}/end`, "POST", {});
  const conv = (await api(H, "/api/ws/meetings", "POST", { channel_id: chA })).j.id; // "Meet now" inside the conversation
  ok((await api(C1, `/api/room/${conv}`)).j?.role === "guest" && (await api(C1, `/api/ws/meetings/${conv}`)).status === 200, "a meeting started in a conversation is open to that conversation's members");
  ok((await api(C2, `/api/room/${conv}`)).status === 403 && (await api(S2, `/api/room/${conv}`)).status === 403 && (await api(S2, `/api/ws/meetings/${conv}`)).status === 404, "…and to nobody else: not another client, not a colleague outside the conversation");
  const fromClient = (await api(C1, "/api/ws/meetings", "POST", { channel_id: chA })).j.id;
  ok((await api(C1, `/api/room/${fromClient}`)).j?.role === "host" && (await api(H, `/api/room/${fromClient}`)).j?.role === "member" && (await api(S2, `/api/room/${fromClient}`)).status === 403, "a meeting a client starts in their conversation: they host it, their Kayak contact joins, other colleagues do not");
  // Leaving the conversation ends it: "invited" is asked at the moment of joining.
  const tmp = await chan(H, `Leavers ${tag}`); await api(H, `/api/ws/channels/${tmp}/members`, "POST", { members: [{ id: ria.id }] });
  const inTmp = (await api(H, "/api/ws/meetings", "POST", { channel_id: tmp, title: `Leavers sync ${tag}`, startsAt: TOMORROW })).j.id;
  const before = (await api(S1, `/api/room/${inTmp}`)).status; await api(S1, `/api/ws/channels/${tmp}/leave`, "POST", {});
  ok(before === 200 && (await api(S1, `/api/room/${inTmp}`)).status === 403 && !(await api(S1, "/api/ws/meetings")).j.upcoming.some((x) => x.id === inTmp), "someone who leaves the conversation can no longer join its meeting or see it listed");
  // A breakout room is its parent: the parent's class and people, whatever its own row says.
  const br = meeting("open", { parent: M.private, invitees: ["dev@kayaksa.com"], host: "dev@kayaksa.com", title: `Breakout ${tag}` });
  ok((await api(S2, `/api/room/${br}`)).status === 403 && (await api(H, `/api/room/${br}`)).j?.role === "host" && (await api(S1, `/api/room/${br}`)).j?.role === "member" && (await api(anon, `/api/room/${br}`, "GET", undefined, { "X-Meet-Token": link(br, "guest") })).j?.wait === true, "a breakout room takes its parent's class and people: the parent's host and invitees get in, a guest link waits, and its own (wider) settings count for nothing");
  const brc = meeting("open", { parent: M.confidential, title: `Breakout c ${tag}` });
  ok((await api(anon, `/api/room/${brc}`, "GET", undefined, { "X-Meet-Token": link(brc, "host", HOST_NAME, HOST) })).status === 401 && (await api(H, `/api/rec/${brc}/start`, "POST", {})).j?.code === "confidential", "a breakout room of a Highly confidential meeting refuses links and recording like its parent");
}

// ================================================================ 9. what people see
console.log("\nThe class is a plain choice when scheduling, and is shown where the meeting is");
{
  await H.goto(`${BASE}/app#new`); await H.waitForSelector("dialog input[name=ma]");
  let o = await H.evaluate(() => [...document.querySelectorAll("dialog input[name=ma]")].map((i) => ({ v: i.value, on: i.checked, label: i.closest("label").querySelector("b").textContent, line: i.closest("label").querySelector("small").textContent })));
  ok(o.map((x) => x.v).join() === CLASSES.join() && o.find((x) => x.on)?.v === "private" && o.every((x) => x.line.length > 30) && o[3].label === "Highly confidential", "scheduling in the workspace offers Open, Organisation, Private and Highly confidential, one line of explanation each, Private chosen");
  await H.selectOption("dialog #mk", "webinar");
  ok(await H.evaluate(() => document.querySelector("dialog input[name=ma]:checked").value) === "open", "choosing Webinar moves the choice to Open (until the host chooses for themselves)");
  await H.fill("dialog #mt", `Chosen class ${tag}`); await H.check("dialog input[name=ma][value=confidential]"); await H.click("dialog .foot .btn.p"); await H.waitForFunction((t) => [...document.querySelectorAll(".mt-row")].some((r) => r.textContent.includes(t)), `Chosen class ${tag}`);
  const made = sql(`SELECT id, access FROM meetings WHERE title = 'Chosen class ${tag}'`)[0];
  ok(made?.access === "confidential" && /Highly confidential/.test(await H.evaluate((t) => [...document.querySelectorAll(".mt-row")].find((r) => r.textContent.includes(t))?.textContent || "", `Chosen class ${tag}`)), "the meeting is saved with the class chosen, and the list shows it");
  await C1.goto(`${BASE}/app#new`); await C1.waitForSelector("dialog input[name=ma]");
  o = await C1.evaluate(() => [...document.querySelectorAll("dialog input[name=ma]")].map((i) => i.value));
  ok(o.join() === "private,confidential", "a client is offered Private and Highly confidential only");
  await park(C1);
  // The room: the join page names the class; a guest who must wait is told the host lets them in.
  const g = await (await ctx(browser)).newPage();
  await g.goto(`${BASE}/${M.private}?t=${link(M.private, "guest")}`); await g.waitForSelector("#join");
  const said = await g.evaluate(() => ({ acc: document.querySelector("#acc").textContent, join: document.querySelector("#join").textContent }));
  ok(/Private meeting/.test(said.acc) && /host lets each guest in/.test(said.acc) && said.join === "Ask to join", `the join page of a private meeting says so to a guest, and offers "Ask to join" [${said.acc} / ${said.join}]`);
  await g.goto(`${BASE}/${M.confidential}?t=${link(M.confidential, "guest")}`); await sleep(1500);
  let t = await g.evaluate(() => document.body.innerText.replace(/\s+/g, " "));
  ok(/Sign in with the account this meeting was shared with/.test(t) && !/Sealed/.test(t) && !!(await g.$('a[href^="/login?next="]')), "a link to a Highly confidential meeting gets a page that says to sign in with the account it was shared with (no title, no host)");
  await g.goto(`${BASE}/${M.private}?t=${link(M.private, "guest", "", GUEST_OUT)}`); await sleep(1500);
  t = await g.evaluate(() => document.body.innerText.replace(/\s+/g, " "));
  ok(/no longer opens this meeting/.test(t) && /Ask the host to invite you again/.test(t) && !/Sealed/.test(t), "a personal link whose email is not on the list gets a page that says to ask the host");
  await g.context().close();
  // The host in a Highly confidential room: the class is on show, and Record explains itself.
  await H.goto(`${BASE}/${M.confidential}`); await H.waitForSelector("#join");
  const pre = await H.evaluate(() => document.querySelector("#acc").textContent);
  await H.click("#join"); await H.waitForSelector("#accpill", { timeout: 20000 });
  const pill = await H.evaluate(() => document.querySelector("#accpill").textContent);
  await H.click("#brec"); await sleep(600);
  const toastText = await H.evaluate(() => [...document.querySelectorAll(".kt")].map((x) => x.textContent).join(" | "));
  ok(/Highly confidential meeting/.test(pre) && /not recorded, captioned or transcribed/.test(pre) && pill === "Highly confidential" && /not recorded, captioned or transcribed/.test(toastText), "in a Highly confidential meeting the host sees the class before joining and in the room, and Record explains why it is off");
  await park(H);
}

// ================================================================ 10. the staff portal
console.log("\nThe staff portal: links, lists, recordings, and what administrators are shown");
// The workspace pages are closed first: they check for news every few seconds, and for these checks the
// Meet worker should be doing nothing but what is asked of it here.
for (const p of [H, S1, S2, C1, C2]) await p.context().close();
const P = await startPortal();
if (P.error) { ok(false, `the staff portal could not be started beside Meet, so its routes are NOT TESTED here: ${P.error}`); }
else try {
  // A fresh set of meetings (the first set has been held by now), a transcript, minutes and a real recording.
  // They started a little while ago, so they come first in the portal's list of upcoming and live meetings.
  const N = Object.fromEntries(CLASSES.map((c) => [c, meeting(c, { title: `Portal ${tag} ${c}`, starts: new Date(Date.now() - 100 * 60_000).toISOString() })]));
  const hostTok = link(N.private, "host", HOST_NAME, HOST);
  const asHost = (path, method, body) => request(BASE + path, { method, body, headers: { Origin: BASE, "X-Meet-Token": hostTok } });
  const rec = (await asHost(`/api/rec/${N.private}/start`, "POST")).j;
  // A recording is kept only when it starts as a video file does (WebM or MP4), so this made-up one starts as WebM.
  await asHost(`/api/rec/${N.private}/${rec.id}/1?last=1`, "PUT", bytes(64 * 1024, 7, WEBM_HEAD));
  const fin = (await asHost(`/api/rec/${N.private}/${rec.id}/finish`, "POST")).j;
  sql(`INSERT INTO transcript (meeting_id, at, speaker, text) VALUES ('${N.private}','2026-12-01T00:00:00Z','Anuj Agarwal','The reserve price is nine crore.'); INSERT INTO minutes (meeting_id, summary, created_at) VALUES ('${N.private}','Reserve price agreed.','2026-12-01T00:00:00Z'); INSERT INTO attendance (meeting_id, peer, name, email, role, joined_at) VALUES ('${N.private}','p1','Anuj Agarwal','${HOST}','host','2026-12-01T00:00:00Z')`);
  const host = P.signIn(HOST, HOST_NAME), ria = P.signIn("ria@kayaksa.com", "Ria Mehta"), dev = P.signIn("dev@kayaksa.com", "Dev Rao"), admin = P.signIn(`admin.${tag}@kayaksa.com`, "Asha Admin", "admin"), root = P.signIn(`root.${tag}@kayaksa.com`, "Sam Super", "superadmin");
  ok(fin.status === "ready" && (await P.call(null, "/api/meet")).status === 401 && (await P.call(host, "/api/meet")).status === 200, "(setup) the portal runs beside Meet on the same database; a recording, a transcript and minutes exist for the private meeting; signed-out requests are refused");
  const claimsOf = (url) => { try { return JSON.parse(Buffer.from(new URL(url).searchParams.get("t").split(".")[0], "base64url").toString()); } catch { return null; } };
  const mine = Object.values(N);
  const listFor = async (u) => { const r = await P.call(u, "/api/meet"); return Object.fromEntries((r.j.upcoming || []).filter((m) => mine.includes(m.id)).map((m) => [m.access, m])); };

  // --- lists
  let l = await listFor(host);
  ok(CLASSES.every((c) => l[c] && !l[c].restricted && l[c].title === `Portal ${tag} ${c}`), "the host's list has all four of their meetings");
  l = await listFor(ria); ok(CLASSES.every((c) => l[c] && !l[c].restricted), "an invited colleague's list has all four");
  l = await listFor(dev); ok(l.open && l.org && !l.private && !l.confidential, "a colleague who is not invited sees the open and the organisation meeting, and nothing of the private or Highly confidential one");
  for (const [who, u] of [["an administrator", admin], ["a super admin", root]]) {
    l = await listFor(u);
    ok(l.open && !l.open.restricted && l.org && !l.org.restricted && l.private?.restricted === true && l.private.title === `Portal ${tag} private` && l.confidential?.restricted === true && l.confidential.title === null && l.confidential.host_name === HOST_NAME,
      `${who} who is not invited sees the private and Highly confidential meetings as details only, and the Highly confidential one without its title`);
    ok(!JSON.stringify(Object.values(l)).includes("invitees") && !JSON.stringify(Object.values(l)).includes("?t="), `…with no invitee list and no link in ${who === "an administrator" ? "the administrator's" : "the super admin's"} list`);
  }

  // --- the way in
  const way = async (u, c) => { const r = await P.call(u, `/api/meet/${N[c]}`); return { r, mine: r.j?.links?.mine || null, cl: r.j?.links?.mine ? claimsOf(r.j.links.mine) : null }; };
  for (const c of ["open", "org", "private"]) {
    const x = await way(host, c), life = x.cl ? x.cl.x - Date.now() : 0;
    ok(x.cl?.role === "host" && x.cl.e === HOST && life > 11.9 * 3600e3 && life <= 12 * 3600e3 && x.r.j.manage === true && /\?t=/.test(x.r.j.links.guest || ""), `${c}: the host is given a host link, good for 12 hours, and a guest link to share`);
    const joined = await api(anon, `/api/room/${N[c]}`, "GET", undefined, { "X-Meet-Token": new URL(x.mine).searchParams.get("t") });
    ok(joined.status === 200 && joined.j.role === "host", `${c}: …and Meet accepts it as the host`);
    const y = await way(ria, c);
    ok(y.cl?.role === "member" && y.cl.e === "ria@kayaksa.com" && y.r.j.manage === false && y.r.j.links.guest === null && (await api(anon, `/api/room/${N[c]}`, "GET", undefined, { "X-Meet-Token": new URL(y.mine).searchParams.get("t") })).j?.role === "member", `${c}: an invited colleague is given a member link (no guest link), and Meet accepts it`);
  }
  let x = await way(dev, "open"), y = await way(dev, "org");
  ok(x.cl?.role === "member" && y.cl?.role === "member" && x.r.j.party === false && x.r.j.transcript.length === 0 && x.r.j.meeting.invitees.length === 0, "a colleague who is not invited gets a member link to the open and the organisation meeting, and none of their records or invitee lists");
  x = await way(dev, "private"); y = await way(dev, "confidential");
  ok(x.r.status === 404 && y.r.status === 404 && !x.r.t.includes("Portal") && !y.r.t.includes("Portal"), "…and for the private and the Highly confidential meeting: not found, with nothing given away");
  for (const [who, u] of [["an administrator", admin], ["a super admin", root]]) {
    x = await way(u, "private"); y = await way(u, "confidential");
    const j = x.r.j;
    ok(x.r.status === 200 && j.restricted === true && j.links.mine === null && j.links.guest === null && j.links.staff === null && j.transcript.length === 0 && j.attendance.length === 0 && j.recordings.length === 0 && j.minutes === null && j.feedback.length === 0 && j.meeting.invitees.length === 0,
      `${who} opening a private meeting they are not invited to gets no link, no names and nothing that was said`);
    ok(j.meeting.title === `Portal ${tag} private` && j.meeting.host_name === HOST_NAME && j.counts.transcript === 1 && j.counts.recordings === 1 && j.counts.attended === 1 && j.counts.invited === 3 && !x.r.t.includes("reserve price") && !x.r.t.includes("Reserve price") && !x.r.t.includes(GUEST_IN), "…only the title, host, time and counts");
    ok(y.r.status === 200 && y.r.j.restricted === true && y.r.j.meeting.title === null && !y.r.t.includes(`Portal ${tag}`) && y.r.j.links.mine === null, `…and for the Highly confidential meeting ${who} is not even given the title`);
    ok((await P.call(u, `/api/meet/${N.private}/rec/${rec.id}`)).status === 403 && (await P.call(u, `/api/meet/${N.private}/access`, "POST", { access: "open" })).status === 403 && (await P.call(u, `/api/meet/${N.private}/invite`, "POST", {})).status === 403, `${who} cannot download its recording, change who can join, or send its invitations`);
  }

  // --- the record of a meeting: the host and invited staff
  x = await way(host, "private"); y = await way(ria, "private");
  ok(x.r.j.transcript.length === 1 && x.r.j.minutes?.summary === "Reserve price agreed." && x.r.j.recordings.length === 1 && y.r.j.transcript.length === 1 && y.r.j.recordings.length === 1 && y.r.j.party === true, "the host and an invited colleague see the transcript, minutes and recordings");
  const dl = async (u) => { const r = await P.call(u, `/api/meet/${N.private}/rec/${rec.id}`); return `${r.status}:${r.status === 200 ? r.bytes : 0}`; };
  const dls = [await dl(host), await dl(ria), await dl(dev), await dl(null)];
  ok(dls.join(" ") === `200:${64 * 1024} 200:${64 * 1024} 403:0 401:0`, `the recording downloads for the host and the invited colleague, and for nobody else [${dls.join(" ")}]`);

  // --- Highly confidential: no link at all; the portal hands over to Meet's own sign-in, which opens the room
  x = await way(host, "confidential"); y = await way(ria, "confidential");
  ok(x.mine === `/sso/meet?next=${encodeURIComponent("/" + N.confidential)}` && y.mine === x.mine && x.r.j.links.guest === null && !/\?t=/.test(x.r.t), "Highly confidential: the host and invited staff are given no link, only the hand-over to Meet's sign-in; there is no guest link");
  const hop = await P.call(host, x.mine);
  const there = new URL(hop.location || "http://x/");
  ok(hop.status === 302 && there.pathname === "/auth/sso" && there.searchParams.get("next") === `/${N.confidential}`, "the hand-over issues a one-time ticket and carries the room to open");
  const land = await request(`${BASE}/auth/sso${there.search}`);
  const sid = land.cookies.find((c) => /kmeet_sid=/.test(c)) || "";
  const inRoom = await request(`${BASE}/api/room/${N.confidential}`, { headers: { Cookie: sid } });
  const who = inRoom.j || {};
  ok(land.status === 302 && land.location === `/${N.confidential}` && inRoom.status === 200 && who.role === "host" && who.email === HOST, "Meet signs the host in, sends them to the room, and lets them in as the host with their own session");
  const pa = P.sql(`SELECT detail FROM audit_log WHERE action = 'meet.access'`).map((r) => JSON.parse(r.detail)).filter((d) => d.room === N.confidential);
  ok(pa.some((d) => d.outcome === "D" && d.reason === "host") && pa.some((d) => d.outcome === "R" && d.reason === "not_invited") && !JSON.stringify(pa).includes("Portal"), `each look at the Highly confidential meeting in the portal is audited, allowed or refused, without its title (${pa.length} entries)`);

  // --- the class in the portal: defaults, and only the host changes it, only before it starts
  const made = await P.call(host, "/api/meet", "POST", { title: `Portal made ${tag}`, kind: "meeting", invitees: "ria@kayaksa.com" });
  const web = await P.call(host, "/api/meet", "POST", { title: `Portal webinar ${tag}`, kind: "webinar" });
  const conf = await P.call(host, "/api/meet", "POST", { title: `Portal secret ${tag}`, access: "confidential" });
  const acc = (id) => sql(`SELECT access, created_by FROM meetings WHERE id = '${id}'`)[0];
  ok(acc(made.j.id).access === "private" && acc(web.j.id).access === "open" && acc(conf.j.id).access === "confidential" && acc(made.j.id).created_by === host.id && (await P.call(host, "/api/meet", "POST", { title: "x", access: "anyone" })).status === 400, "a meeting scheduled in the portal is private unless it is a webinar (open) or the host chooses; a made-up class is refused");
  ok(!JSON.stringify(P.sql(`SELECT detail FROM audit_log WHERE action = 'meet.created'`)).includes(`Portal secret ${tag}`), "the title of a Highly confidential meeting is kept out of the portal's audit log");
  ok((await P.call(ria, `/api/meet/${made.j.id}/access`, "POST", { access: "open" })).status === 403 && (await P.call(dev, `/api/meet/${made.j.id}`)).status === 404, "an invited colleague cannot change the class; one who is not invited cannot see the meeting");
  const ch = await P.call(host, `/api/meet/${made.j.id}/access`, "POST", { access: "org" });
  ok(ch.status === 200 && acc(made.j.id).access === "org" && (await way2(dev, made.j.id)) === "member" && P.sql(`SELECT detail FROM audit_log WHERE action = 'meet.access_changed'`).some((r) => r.detail.includes(made.j.id) && r.detail.includes('"from":"private"')), "the host makes it an Organisation meeting: the other colleague now gets a member link, and the change is audited");
  sql(`UPDATE meetings SET status = 'live' WHERE id = '${made.j.id}'`);
  ok((await P.call(host, `/api/meet/${made.j.id}/access`, "POST", { access: "open" })).status === 409, "once the meeting is live the class cannot be changed");
  ok((await P.call(dev, `/api/meet/${web.j.id}/cancel`, "POST", {})).status === 403 && (await P.call(ria, `/api/meet/${N.private}/invite`, "POST", {})).status === 403, "other staff cannot cancel a meeting or send its invitations");

  // --- the portal's own page, in a browser: the choice when scheduling, the class on a meeting's page, the details-only view
  const pageAs = async (u, hash) => { const c = await ctx(browser, { viewport: { width: 1360, height: 900 } }); const [name, value] = u.cookie.split("="); await c.addCookies([{ name, value, url: P.base }]); const p = await c.newPage(); p.on("pageerror", (e) => errs.push(`portal, ${u.name}: ${e.message}`)); await p.goto(`${P.base}/app#${hash}`); return p; };
  let pg = await pageAs(host, "/meet"); await pg.waitForSelector("#sched"); await pg.click("#sched"); await pg.waitForSelector("input[name=sa]");
  const offered = await pg.evaluate(() => [...document.querySelectorAll("input[name=sa]")].map((i) => `${i.value}${i.checked ? "*" : ""}:${i.closest("label").querySelector(".small").textContent.length > 30}`).join());
  ok(offered === "open:true,org:true,private*:true,confidential:true", `scheduling in the portal offers the four classes, one line of explanation each, Private chosen [${offered}]`);
  await pg.context().close();
  pg = await pageAs(host, `/meet/${web.j.id}`); await pg.waitForSelector("#af input[name=da]");
  const shown = await pg.evaluate(() => ({ head: document.querySelector(".page-head .eyebrow").textContent, on: document.querySelector("#af input[name=da]:checked").value, join: !!document.querySelector(".page-head a.btn-primary") }));
  await pg.check("#af input[name=da][value=private]"); await pg.click("#af button"); await pg.waitForFunction(() => /· Private ·/.test(document.querySelector(".page-head .eyebrow")?.textContent || ""), null, { timeout: 10000 }).catch(() => {});
  ok(/Webinar · Open · scheduled/.test(shown.head) && shown.on === "open" && shown.join && acc(web.j.id).access === "private", `a meeting's page in the portal shows its class, and its host changes it there [${shown.head}]`);
  await pg.context().close();
  pg = await pageAs(admin, `/meet/${N.confidential}`); await pg.waitForSelector(".page .note");
  const adminSees = await pg.evaluate(() => ({ text: document.querySelector(".page").innerText, join: !!document.querySelector(".page-head a.btn-primary"), links: [...document.querySelectorAll(".page a")].map((a) => a.getAttribute("href")).join(" ") }));
  ok(/Highly confidential meeting/.test(adminSees.text) && /details only/.test(adminSees.text) && !adminSees.text.includes(`Portal ${tag}`) && !adminSees.join && !/\?t=|sso\/meet/.test(adminSees.links), "an administrator's page for a Highly confidential meeting they are not invited to: no title, no way in, and a line saying why");
  await pg.context().close();
  if (P.retries) note(`${P.retries} request${P.retries === 1 ? "" : "s"} to the portal had to be made again because the local database file was locked for a moment by the other local worker (a limit of running two local workers on one file, not of the product)`);
  async function way2(u, id) { const r = await P.call(u, `/api/meet/${id}`); return r.j?.links?.mine ? claimsOf(r.j.links.mine)?.role : null; }
} catch (e) { ok(false, `the staff portal checks stopped early: ${String(e?.stack || e).slice(0, 400)}`); }
finally { P.stop?.(); }

if (faults.length) note(`the Meet worker answered 500 to ${faults.length} request${faults.length === 1 ? "" : "s"} from signed-in pages: ${faults.slice(0, 8).join("; ")}`);
console.log("script errors:", errs.slice(0, 6));
await browser.close();
ok(errs.length === 0, "no script errors");
process.exit(summary());
