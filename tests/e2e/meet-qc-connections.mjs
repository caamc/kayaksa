// Stuck media connections, and what the meeting room's watchdog does about them (apps/meet/public/assets/
// watchdog.js decides, meet.js carries it out). Every fault here is injected, not waited for:
//
//   - network candidates held back in both directions, as a firewall that lets nothing through does: both
//     browsers stay in "new" for ever, which nothing in the browser repairs;
//   - one side's connection closed underneath the page: that side reads "closed" with no event, and the
//     other goes "disconnected" about 6 seconds later, then "failed";
//   - the meeting's own connection going silent without closing, as when Wi-Fi changes;
//   - the browser's own offline and online events.
//
// Two or three browsers on one machine stand in for people on different networks. No relay exists here: the
// relay scenario answers the server's part from the test, with a relay that is not there, and checks only
// what the page then builds (SIMULATED). Town halls (Cloudflare Realtime) are not exercised at all here.
//
// Run with `npm run e2e -- meet-qc-connections`. MEET_CONN_ONLY=a,b limits it to those scenarios, and
// MEET_CONN_REPEAT=20 repeats each of them (used to measure how reliably a repair works). The runner reports
// such a partial run as "pinned checks did not run", which is true and expected: read the suite's own lines.
import { launch, link, joinRoom, frames, fakeScreens, socket, newMeeting, toasts, ok, note, summary, sleep } from "./lib/meet.mjs";

const { LIMITS: L, giveUpWithin } = await import(new URL("../../apps/meet/public/assets/watchdog.js", import.meta.url).href);
const ONLY = (process.env.MEET_CONN_ONLY || "").split(",").map((s) => s.trim()).filter(Boolean);
const REPEAT = Math.max(1, Number(process.env.MEET_CONN_REPEAT) || 1);
const want = (k) => !ONLY.length || ONLY.includes(k);

// The limits the suite holds the room to, worked out from the watchdog's own.
const STUCK_MS = L.connectMs + L.followerMs + 3000;                  // stuck before connecting: repaired this soon after joining
const BROKEN_MS = L.followerMs + L.tickMs + 4000;                    // an established connection broken: back this soon
const STOP_MS = giveUpWithin(L, false) + 4 * L.followerMs + 3000;    // nothing works: the watchdog has stopped by now
const SOCKET_MS = L.followerMs + L.tickMs + L.socketQuietMs + L.socketProbeMs + 2000 + 6000; // the meeting's own connection silent: back by now

const browser = await launch();
const errs = [];

/** Wraps RTCPeerConnection on a page before it loads, so the suite can break things and see what was built:
 *    __rtc.hold = true   candidates are held back in both directions: ours never leave, theirs are never taken in
 *    __rtc.cut(id)       closes the connection to one person (or every connection) underneath the page
 *    __rtc.made          every connection the page built: when, its relay policy, its servers
 *    __rtc.states        every change of connection state the browser reported */
const rig = (p, { hold = false } = {}) => p.addInitScript((hold) => {
  const Real = window.RTCPeerConnection, close = Real.prototype.close;
  const T = (window.__rtc = { hold, made: [], live: [], states: [] });
  window.RTCPeerConnection = class extends Real {
    constructor(cfg = {}) {
      super(cfg);
      T.made.push({ at: Date.now(), policy: cfg.iceTransportPolicy || "all", urls: (cfg.iceServers || []).flatMap((s) => s.urls) });
      T.live.push(this);
      this.addEventListener("icecandidate", (e) => { if (T.hold && e.candidate) e.stopImmediatePropagation(); }, true);
      this.addEventListener("connectionstatechange", () => T.states.push({ at: Date.now(), n: T.live.indexOf(this), s: this.connectionState }));
    }
    addIceCandidate(c) { return T.hold ? Promise.resolve() : super.addIceCandidate(c); }
    setRemoteDescription(d) { return super.setRemoteDescription(T.hold && d && d.sdp ? { type: d.type, sdp: d.sdp.replace(/^a=candidate:.*\r\n/gm, "") } : d); }
  };
  const open = () => T.live.filter((pc) => pc.signalingState !== "closed");
  // The connection that carries one person's picture and sound: the one whose incoming tracks are on their tile.
  T.to = (id) => { const st = document.querySelector(`.tile[data-k="${id}"] video`)?.srcObject; const ids = new Set((st ? st.getTracks() : []).map((t) => t.id)); return open().find((pc) => pc.getReceivers().some((r) => ids.has(r.track.id))); };
  T.cut = (id) => { const pcs = id ? [T.to(id)].filter(Boolean) : open(); for (const pc of pcs) close.call(pc); return pcs.length; };
  T.now = () => open().map((pc) => pc.connectionState);
}, hold);
// MEET_CONN_BASELINE=<file> serves that file as the room's script instead of the one under test: given the
// room as it was before the watchdog, these checks fail, which is how they were shown to test something.
const BASELINE = process.env.MEET_CONN_BASELINE || "";
const rigged = (opts = {}) => async (p) => {
  await rig(p, opts); frames(p);
  if (BASELINE) await p.route("**/assets/meet.js", (r) => r.fulfill({ path: BASELINE, contentType: "text/javascript" }));
  if (opts.screens) await fakeScreens(p);
  if (opts.also) await opts.also(p);
};

const idOf = (p) => p.frames.findLast((f) => f.t === "welcome")?.you?.id;
const fixes = (p) => p.sent.filter((f) => f.t === "signal" && f.data && f.data.fix !== undefined).map((f) => ({ n: f.data.fix, kind: f.data.kind, relay: !!f.data.relay }));
const hold = (p, on) => p.evaluate((on) => { window.__rtc.hold = on; }, on);
const made = (p) => p.evaluate(() => window.__rtc.made);
const statesNow = (p) => p.evaluate(() => window.__rtc.now());
const label = (p, id) => p.evaluate((id) => { const c = document.querySelector(`.tile[data-k="${id}"] .cx`); return c && !c.hidden ? c.textContent.trim() : ""; }, id);
const flag = (p, id) => p.evaluate((id) => [...document.querySelectorAll(`.tile[data-k="${id}"] .flags .fl`)].map((f) => f.textContent.trim()).join("|"), id);
const said = async (p, re, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if ((await toasts(p)).some((t) => re.test(t))) return true; return false; };
/** Tiles, and the hidden players that carry each person's sound: nobody may appear, or be heard, twice. */
const roster = (p) => p.evaluate(() => { const k = [...document.querySelectorAll("#grid .tile:not(.screen)")].map((t) => t.dataset.k); return { tiles: k.length, unique: new Set(k).size, sounds: document.querySelectorAll("#sink audio").length }; });
const once = async (pages, n) => { for (const p of pages) { const r = await roster(p); if (r.tiles !== n || r.unique !== n || r.sounds !== n - 1) return false; } return true; };

/** Is this page getting a moving picture and sound from one person? Looks at their tile as a person would
 *  (is the video showing, are new frames being drawn) and at what is arriving (sound packets, video frames). */
const gets = (p, id, ms = 1500) => p.evaluate(async ([id, ms]) => {
  const v = document.querySelector(`.tile[data-k="${id}"] video`), pc = window.__rtc.to(id);
  if (!v || !pc) return { picture: false, sound: false, frames: 0 };
  const read = async () => { let a = 0, f = 0; (await pc.getStats()).forEach((r) => { if (r.type === "inbound-rtp" && r.kind === "audio") a += r.packetsReceived || 0; if (r.type === "inbound-rtp" && r.kind === "video") f += r.framesDecoded || 0; }); return { a, f, drawn: v.getVideoPlaybackQuality().totalVideoFrames }; };
  const one = await read(); await new Promise((r) => setTimeout(r, ms)); const two = await read();
  const playing = [...document.querySelectorAll("#sink audio")].some((a) => !a.paused && a.srcObject && a.srcObject.getAudioTracks().some((t) => t.readyState === "live"));
  return { picture: v.style.visibility !== "hidden" && v.videoWidth > 0 && two.drawn > one.drawn, sound: two.a > one.a && playing, frames: two.f - one.f };
}, [id, ms]).catch(() => ({ picture: false, sound: false, frames: 0 }));
/** Waits until every page gets picture and sound from every other. Returns true, or false after `ms`. */
async function allFlowing(pages, ms = 15000, { picture = true } = {}) {
  for (const end = Date.now() + ms; ;) {
    let good = true;
    for (const p of pages) for (const q of pages) if (p !== q && good) { const g = await gets(p, idOf(q), 1200); good = g.sound && (g.picture || !picture); }
    if (good) return true;
    if (Date.now() > end) return false;
    await sleep(300);
  }
}
/** When did this page's newest connection become "connected" after `since`? (milliseconds after it, or null) */
async function connectedAfter(p, since, ms) {
  for (const end = Date.now() + ms; ; await sleep(200)) {
    const at = await p.evaluate((since) => { const T = window.__rtc; const e = T.states.find((s) => s.at >= since && s.s === "connected" && T.live[s.n].signalingState !== "closed"); return e ? e.at : null; }, since);
    if (at) return at - since;
    if (Date.now() > end) return null;
  }
}
const screenMoving = (p) => p.evaluate(async () => { const v = document.querySelector(".tile.screen video"); if (!v || !v.videoWidth) return false; const a = v.getVideoPlaybackQuality().totalVideoFrames; await new Promise((r) => setTimeout(r, 1500)); return v.getVideoPlaybackQuality().totalVideoFrames > a; });
const closeAll = async (...pages) => { for (const p of pages) await p.context().close().catch(() => {}); };
const two = async (opts = {}, kind = "meeting", lobby = 0) => {
  const R = newMeeting(kind, lobby);
  const a = await joinRoom(browser, R, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs, before: rigged(opts) });
  const b = await joinRoom(browser, R, "member", "Ria Mehta", "ria@kayaksa.com", { errs, before: rigged(opts) });
  const t0 = Date.now();
  await a.waitForFunction(() => document.querySelectorAll("#grid .tile").length === 2);
  return { R, a, b, t0 };
};

// ---------------------------------------------------------------- a. stuck before connecting
async function stuckBeforeConnecting(run) {
  const { a, b, t0 } = await two({ hold: true });
  await sleep(6000);
  const before = [...(await statesNow(a)), ...(await statesNow(b))];
  const stuck = before.length === 2 && before.every((s) => s === "new") && !(await gets(a, idOf(b), 600)).sound && !(await gets(b, idOf(a), 600)).sound;
  await hold(a, false); await hold(b, false); // the firewall lets traffic through again; nobody touches anything
  const ta = await connectedAfter(a, t0, STUCK_MS + 10000 - (Date.now() - t0)), tb = await connectedAfter(b, t0, 3000);
  const flowing = ta !== null && tb !== null && (await allFlowing([a, b], 8000));
  const f = [...fixes(a), ...fixes(b)];
  const good = stuck && flowing && Math.max(ta, tb) <= STUCK_MS && (await once([a, b], 2));
  if (run === undefined) {
    ok(stuck, `with candidates held back in both directions the two browsers stay in "new" (${before.join(", ")}) with no sound: stuck`);
    ok(ta !== null && tb !== null && Math.max(ta, tb) <= STUCK_MS, `once traffic can pass, the connection is repaired with no one touching anything, ${ta === null || tb === null ? "never" : (Math.max(ta, tb) / 1000).toFixed(1) + " s"} after joining (limit ${STUCK_MS / 1000} s)`);
    ok(flowing, "both people then have picture and sound");
    ok(f.length === 1 && f[0].kind === "restart" && (fixes(a).length === 0 || fixes(b).length === 0), `it took one repair, a restart, started by one of the two (${JSON.stringify(f)})`);
    ok(await once([a, b], 2), "nobody is shown or heard twice");
  } else if (!good) note(`a, run ${run}: stuck ${stuck} (${before.join(",")}), connected ${ta}/${tb} ms, flowing ${flowing}, repairs ${JSON.stringify(f)}, states a ${JSON.stringify(await a.evaluate(() => window.__rtc.states.map((s) => s.s)))} b ${JSON.stringify(await b.evaluate(() => window.__rtc.states.map((s) => s.s)))}`);
  await closeAll(a, b);
  return { good, ms: ta === null || tb === null ? null : Math.max(ta, tb) };
}

// ---------------------------------------------------------------- b. an established connection broken on one side
async function brokenOnOneSide(run) {
  const { a, b } = await two();
  const was = await allFlowing([a, b], 15000);
  const cutAt = Date.now();
  const cut = await b.evaluate(() => window.__rtc.cut());
  const tb = await connectedAfter(b, cutAt, BROKEN_MS + 8000), ta = await connectedAfter(a, cutAt, 3000);
  const flowing = ta !== null && tb !== null && (await allFlowing([a, b], 8000));
  const f = [...fixes(a), ...fixes(b)];
  const good = was && cut === 1 && flowing && Math.max(ta, tb) <= BROKEN_MS && (await once([a, b], 2));
  if (run === undefined) {
    ok(was && cut === 1, "two people are connected, then one side's connection is closed underneath the page");
    ok(ta !== null && tb !== null && Math.max(ta, tb) <= BROKEN_MS, `the connection is back ${ta === null || tb === null ? "never" : (Math.max(ta, tb) / 1000).toFixed(1) + " s"} after it broke (limit ${BROKEN_MS / 1000} s)`);
    ok(flowing, "both sides have picture and sound again");
    ok(f.length === 1 && f[0].kind === "rebuild" && !f[0].relay, `it took one repair: a new connection for that one person (${JSON.stringify(f)})`);
    ok((await made(a)).length === 2 && (await made(b)).length === 2, "each browser built exactly one new connection");
    ok(await once([a, b], 2), "nobody is shown or heard twice");
  } else if (!good) note(`b, run ${run}: connected before ${was}, cut ${cut}, back ${ta}/${tb} ms, flowing ${flowing}, repairs ${JSON.stringify(f)}, states a ${JSON.stringify(await a.evaluate(() => window.__rtc.states.map((s) => s.s)))} b ${JSON.stringify(await b.evaluate(() => window.__rtc.states.map((s) => s.s)))}`);
  await closeAll(a, b);
  return { good, ms: ta === null || tb === null ? null : Math.max(ta, tb) };
}

if (want("a")) {
  console.log("a. Two people who cannot connect at first (traffic blocked both ways, then let through)");
  if (REPEAT === 1) await stuckBeforeConnecting();
  else { const r = []; for (let i = 1; i <= REPEAT; i++) r.push(await stuckBeforeConnecting(i)); const bad = r.filter((x) => !x.good).length; ok(bad === 0, `stuck before connecting, ${REPEAT} runs: ${bad} failed (repaired in ${r.map((x) => (x.ms === null ? "never" : (x.ms / 1000).toFixed(1))).join(", ")} s; limit ${STUCK_MS / 1000} s)`); }
}
if (want("b")) {
  console.log("b. A working connection breaks on one side");
  if (REPEAT === 1) await brokenOnOneSide();
  else { const r = []; for (let i = 1; i <= REPEAT; i++) r.push(await brokenOnOneSide(i)); const bad = r.filter((x) => !x.good).length; ok(bad === 0, `broken on one side, ${REPEAT} runs: ${bad} failed (back in ${r.map((x) => (x.ms === null ? "never" : (x.ms / 1000).toFixed(1))).join(", ")} s; limit ${BROKEN_MS / 1000} s)`); }
}

// ---------------------------------------------------------------- c. the same while presenting, with a hand up (M-04)
if (want("c")) {
  console.log("c. The connection breaks while one person is sharing a screen with a hand raised");
  const { a, b } = await two({ screens: true });
  await a.click("#bscr"); await b.waitForSelector(".tile.screen", { timeout: 15000 });
  await a.click("#bhand"); await b.waitForSelector(".tile:not(.me) .hand");
  ok((await allFlowing([a, b], 15000)) && (await screenMoving(b)), "one person presents with a hand up; the other sees the screen, the camera and the hand");
  for (const [who, p] of [["presenter", a], ["viewer", b]]) {
    const cutAt = Date.now();
    await p.evaluate(() => window.__rtc.cut());
    const t = Math.max((await connectedAfter(a, cutAt, BROKEN_MS + 8000)) ?? Infinity, (await connectedAfter(b, cutAt, 3000)) ?? Infinity);
    ok(t <= BROKEN_MS, `the ${who}'s side breaks: the connection is back ${(t / 1000).toFixed(1)} s later (limit ${BROKEN_MS / 1000} s)`);
    ok(await allFlowing([a, b], 8000), "both have each other's picture and sound again");
    await b.waitForFunction(() => document.querySelector(".tile.screen video")?.videoWidth > 0, null, { timeout: 8000 }).catch(() => {});
    ok(await screenMoving(b), "the shared screen is still there for the other person, and moving");
    ok(await a.evaluate(() => document.querySelectorAll(".tile.screen").length === 1 && document.querySelector("#bscr").classList.contains("on")), "the presenter is still presenting, and their own screen shows it");
    ok(await b.evaluate(() => !!document.querySelector(".tile:not(.me):not(.screen) .hand")) && await a.evaluate(() => document.querySelector("#bhand").getAttribute("aria-pressed") === "true"), "the raised hand is still up, on both screens");
    ok((await once([a, b], 2)) && (await b.evaluate(() => document.querySelectorAll(".tile.screen").length)) === 1, "nobody, and no screen, is shown twice");
  }
  await closeAll(a, b);
}

// ---------------------------------------------------------------- h. three people
if (want("h")) {
  console.log("h. Three people: one connection is repaired, the other two are left alone");
  const R = newMeeting("meeting", 0);
  const a = await joinRoom(browser, R, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs, before: rigged() });
  const b = await joinRoom(browser, R, "member", "Ria Mehta", "ria@kayaksa.com", { errs, before: rigged() });
  const c = await joinRoom(browser, R, "member", "Kabir Rao", "kabir@kayaksa.com", { errs, before: rigged() });
  ok(await allFlowing([a, b, c], 25000), "three people all see and hear each other");
  const base = { made: (await made(c)).length, states: await c.evaluate(() => window.__rtc.states.length), frames: c.frames.length, a: (await made(a)).length, b: (await made(b)).length };
  const cutAt = Date.now();
  const cut = await b.evaluate((id) => window.__rtc.cut(id), idOf(a));
  const t = Math.max((await connectedAfter(b, cutAt, BROKEN_MS + 8000)) ?? Infinity, (await connectedAfter(a, cutAt, 3000)) ?? Infinity);
  ok(cut === 1 && t <= BROKEN_MS, `the connection between two of them breaks and is back ${(t / 1000).toFixed(1)} s later (limit ${BROKEN_MS / 1000} s)`);
  ok(await allFlowing([a, b, c], 12000), "all three see and hear each other again");
  ok((await made(a)).length === base.a + 1 && (await made(b)).length === base.b + 1, "each of the two built one new connection, to each other only");
  ok((await made(c)).length === base.made && (await c.evaluate(() => window.__rtc.states.length)) === base.states, "the third person's two connections were not rebuilt and never left \"connected\"");
  ok(c.frames.slice(base.frames).filter((f) => f.t === "signal" || f.t === "join" || f.t === "leave").length === 0, "the third person's browser was told nothing about the repair, and saw nobody leave or join");
  ok(await once([a, b, c], 3), "everyone appears once on every screen, and is heard once");
  await closeAll(a, b, c);
}

// ---------------------------------------------------------------- g. removed, or still waiting (M-12)
if (want("g")) {
  console.log("g. A guest still in the waiting room is not let in by a repair");
  {
    const R = newMeeting("client", 1);
    const h = await joinRoom(browser, R, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs, before: rigged() });
    const m = await joinRoom(browser, R, "member", "Ria Mehta", "ria@kayaksa.com", { errs, before: rigged() });
    const g = await joinRoom(browser, R, "guest", "Client Guest", "client@example.com", { errs, wait: "text=Waiting to join", before: rigged() });
    await h.click("#bppl"); await h.waitForSelector("[data-admit]");
    await allFlowing([h, m], 15000);
    const cutAt = Date.now();
    await m.evaluate(() => window.__rtc.cut());
    const t = Math.max((await connectedAfter(m, cutAt, BROKEN_MS + 8000)) ?? Infinity, (await connectedAfter(h, cutAt, 3000)) ?? Infinity);
    for (const p of [g, h, m]) await p.evaluate(() => window.dispatchEvent(new Event("online"))); // every "try again" there is
    await sleep(4000);
    ok(t <= BROKEN_MS && (await allFlowing([h, m], 8000)), "the connection between the host and a colleague breaks and is repaired");
    ok(await g.evaluate(() => document.body.innerText.includes("Waiting to join") && !document.querySelector("#grid")), "the guest is still in the waiting room");
    ok(!g.frames.some((f) => f.t === "welcome" || f.t === "signal") && (await made(g)).length === 0, "the guest's browser was never welcomed, sent no connection details, and built no connection");
    ok((await h.evaluate(() => document.querySelectorAll("[data-admit]").length)) === 1 && (await once([h, m], 2)), "the host still has one person waiting, and two people in the meeting");
    await h.click("[data-admit]");
    ok(await g.waitForSelector("#grid .tile", { timeout: 10000 }).then(() => true).catch(() => false), "the host admits the guest in the usual way, and only then are they in");
    await closeAll(h, m, g);
  }
  console.log("g. A guest the host removes, while their connection is being repaired, is not brought back");
  {
    const R = newMeeting("meeting", 0);
    const sockets = [];
    const h = await joinRoom(browser, R, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs, before: rigged({ hold: true }) });
    const g = await joinRoom(browser, R, "guest", "Noisy Guest", "noisy@example.com", { errs, before: rigged({ hold: true, also: (p) => p.on("websocket", (w) => sockets.push(w.url())) }) });
    await h.waitForFunction(() => document.querySelectorAll("#grid .tile").length === 2);
    const gid = idOf(g), ticket = g.frames.findLast((f) => f.t === "welcome").rejoin;
    await h.waitForFunction((id) => { const c = document.querySelector(`.tile[data-k="${id}"] .cx`); return c && !c.hidden; }, gid, { timeout: L.connectMs + L.followerMs + 5000 });
    ok(/Reconnecting/.test(await label(h, gid)), "the host's connection to the guest is stuck, and the guest's picture says \"Reconnecting…\"");
    await h.click("#bppl"); await h.click("[data-pm]"); await h.locator(".menu button", { hasText: "Remove from meeting" }).click();
    await g.waitForSelector("text=The host removed you");
    await sleep(500); // the host's browser hears that they have gone a moment after they do
    const at = { fixes: fixes(h).length + fixes(g).length, sent: h.sent.length, sockets: sockets.length, made: (await made(h)).length + (await made(g)).length };
    await hold(h, false); await hold(g, false);
    for (const p of [g, h]) await p.evaluate(() => window.dispatchEvent(new Event("online")));
    await sleep(L.attemptMs + 5000); // longer than the wait before the next repair would have come
    ok(await g.evaluate(() => document.body.innerText.includes("The host removed you") && !document.querySelector("#grid")), "the removed guest still sees that they were removed");
    ok(sockets.length === at.sockets && (await made(g)).length + (await made(h)).length === at.made, "their browser opened no new connection to the meeting, and neither browser built a new media connection");
    ok(fixes(h).length + fixes(g).length === at.fixes && !h.sent.slice(at.sent).some((f) => f.t === "signal"), "no repair was tried for them after they were removed");
    ok((await roster(h)).tiles === 1 && (await h.evaluate(() => document.querySelectorAll("[data-admit]").length)) === 0, "the host is alone in the meeting, with nobody waiting");
    // The server's side of the same rule: the place the guest held (their return ticket) no longer lets them in.
    const s = socket(R, g.tokn, { name: "Noisy Guest", rejoin: ticket }); await s.opened;
    const waiting = await s.next("waiting", 5000);
    ok(!!waiting && !s.got.some((x) => x.t === "welcome"), "coming back with the removed guest's old return ticket leads to the waiting room, not the meeting");
    ok(await h.waitForSelector("text=Removed from this meeting earlier", { timeout: 8000 }).then(() => true).catch(() => false), "and the host is told the person waiting was removed earlier");
    try { s.close(); } catch {}
    await closeAll(h, g);
  }
  console.log("g. The return ticket every reconnection relies on: what the server takes and refuses (M-05)");
  {
    // No browser here: this is the server's rule, which the room's reconnection depends on and must not weaken.
    const R = newMeeting("client", 1), name = "Client Guest", t = link(R, "guest", name, "client@example.com");
    const h = socket(R, link(R, "host", "Anuj Agarwal", "anuj@kayaksa.com")); await h.opened; await h.next("welcome");
    const g1 = socket(R, t, { name }); await g1.opened;
    const w = await g1.next("waiting");
    h.say({ t: "admit", id: w.you.id });
    const in1 = await g1.next("welcome");
    const forged = socket(R, t, { name, rejoin: `${in1.you.id}.${"0".repeat(32)}` }); await forged.opened;
    ok(!!(await forged.next("waiting", 5000)) && !forged.got.some((x) => x.t === "welcome") && g1.readyState === 1, "a made-up ticket for someone who is in the meeting lets nobody in, and does not push them out");
    try { forged.close(); } catch {}
    g1.close(); await sleep(600);
    const g2 = socket(R, t, { name, rejoin: in1.rejoin }); await g2.opened;
    const in2 = await g2.next("welcome", 5000);
    ok(!!in2 && in2.you.id !== in1.you.id && in2.rejoin !== in1.rejoin, "an admitted guest whose connection dropped comes straight back with their ticket, and is given a new one");
    const g3 = socket(R, t, { name, rejoin: in1.rejoin }); await g3.opened;
    ok(!!(await g3.next("waiting", 5000)) && !g3.got.some((x) => x.t === "welcome"), "the same ticket a second time leads to the waiting room: it is good for one return");
    const none = socket(R, "not-an-invitation", { name, rejoin: in2.rejoin });
    ok(await none.opened.then(() => false, () => true), "a ticket without a valid invitation is refused outright: the invitation is checked again on every return");
    for (const s of [h, g2, g3]) try { s.close(); } catch {}
  }
}

// ---------------------------------------------------------------- e. offline and online
if (want("e")) {
  console.log("e. The browser goes offline, the connection breaks meanwhile, and the browser comes back");
  const { a, b } = await two();
  await allFlowing([a, b], 15000);
  await b.context().setOffline(true);
  ok(await said(b, /You're offline\. Check your Wi-Fi or mobile data/), "going offline is said in plain words, with what to check");
  const before = fixes(b).length;
  await b.evaluate(() => window.__rtc.cut());
  await sleep(7000);
  ok(fixes(b).length === before && (await said(b, /You're offline/, 500)), "while offline nothing is tried from that browser, and the message stays up");
  const backAt = Date.now();
  await b.context().setOffline(false);
  ok(await said(b, /You're back online/), "coming back online is said too");
  ok(!(await toasts(b)).some((t) => /You're offline/.test(t)), "the offline message is taken down");
  const t = await connectedAfter(b, backAt, 20000);
  ok(t !== null && t <= 6000, `the repair starts at once on coming back: connected ${t === null ? "never" : (t / 1000).toFixed(1) + " s"} later (limit 6 s)`);
  ok(await allFlowing([a, b], 10000), "both have picture and sound again");
  ok(await once([a, b], 2), "nobody is shown or heard twice");
  await closeAll(a, b);
}

// ---------------------------------------------------------------- j. the meeting's own connection goes silent
if (want("j")) {
  console.log("j. An admitted guest's network changes: the meeting's own connection goes silent and the media stops");
  const R = newMeeting("client", 1);
  const mutes = [];
  // The guest's connection to the meeting can be made to pass nothing in either direction, without closing.
  const silenceable = (p) => p.routeWebSocket(/\/ws\//, (ws) => { const server = ws.connectToServer(); let mute = false; mutes.push(() => { mute = true; }); ws.onMessage((m) => { if (!mute) server.send(m); }); server.onMessage((m) => { if (!mute) ws.send(m); }); });
  const h = await joinRoom(browser, R, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs, before: rigged() });
  const g = await joinRoom(browser, R, "guest", "Client Guest", "client@example.com", { errs, wait: "text=Waiting to join", before: async (p) => { await rig(p); await silenceable(p); } });
  await h.click("#bppl"); await h.click("[data-admit]"); await g.waitForSelector("#grid .tile");
  await h.waitForFunction(() => document.querySelectorAll("#grid .tile").length === 2);
  const first = h.frames.findLast((f) => f.t === "join").peer.id;
  await sleep(4000);
  const lobbyBefore = h.frames.filter((f) => f.t === "lobby" && f.list.length).length;
  const at = Date.now();
  mutes.at(-1)(); await g.evaluate(() => window.__rtc.cut());
  const back = await h.waitForFunction((old) => { const k = [...document.querySelectorAll("#grid .tile:not(.me):not(.screen)")].map((t) => t.dataset.k); return k.length === 1 && k[0] !== old && document.querySelector(`.tile[data-k="${k[0]}"] video`)?.videoWidth > 0; }, first, { timeout: SOCKET_MS + 10000 }).then(() => Date.now() - at).catch(() => null);
  ok(back !== null && back <= SOCKET_MS, `the guest's browser notices its silent connection, reconnects and is seen again ${back === null ? "never" : (back / 1000).toFixed(1) + " s"} later (limit ${SOCKET_MS / 1000} s)`);
  ok(await g.evaluate(() => !!document.querySelector("#grid .tile") && !document.body.innerText.includes("Waiting to join")), "the guest is in the meeting, not back in the waiting room");
  ok(h.frames.filter((f) => f.t === "lobby" && f.list.length).length === lobbyBefore && (await h.evaluate(() => document.querySelectorAll("[data-admit]").length)) === 0, "the host was not asked to admit them a second time");
  const now = h.frames.findLast((f) => f.t === "join").peer.id;
  const gh = await gets(h, now), gg = await gets(g, idOf(h));
  ok(gh.sound && gh.picture && gg.sound && gg.picture, "both have picture and sound again");
  ok((await roster(h)).tiles === 2 && (await roster(h)).sounds === 1 && (await roster(g)).tiles === 2 && (await roster(g)).sounds === 1, "the guest appears once: the old place was given up when the new one was taken");
  await closeAll(h, g);
}

// ---------------------------------------------------------------- d. nothing works: stop, say so, try again on "online"
if (want("d")) {
  console.log("d. Nothing gets through at all: the repairs stop after four attempts, and say so");
  const { a, b, t0 } = await two({ hold: true });
  const lost = (p, id) => p.waitForFunction((id) => /Connection lost/.test(document.querySelector(`.tile[data-k="${id}"] .cx`)?.textContent || ""), id, { timeout: STOP_MS + 5000 }).then(() => Date.now() - t0).catch(() => null);
  const [la, lb] = await Promise.all([lost(a, idOf(b)), lost(b, idOf(a))]);
  ok(la !== null && lb !== null && Math.max(la, lb) <= STOP_MS, `both browsers stop trying, ${la === null || lb === null ? "never" : (Math.max(la, lb) / 1000).toFixed(0) + " s"} after the connection got stuck (limit ${Math.round(STOP_MS / 1000)} s)`);
  const f = [...fixes(a), ...fixes(b)];
  ok(f.length === L.attempts && f.map((x) => x.n).sort().join() === "1,2,3,4" && f.find((x) => x.n === 1).kind === "restart" && f.filter((x) => x.n > 1).every((x) => x.kind === "rebuild"), `four repairs were tried between them, in order: a restart, then three new connections (${JSON.stringify(f)})`);
  ok([...(await made(a)), ...(await made(b))].every((m) => m.policy === "all") && f.every((x) => !x.relay), "the server offered no relay, and none was asked for");
  ok((await said(a, /Couldn't reconnect you and Ria Mehta\. Check your internet connection, then choose Try again/, 1000)) && (await said(b, /Couldn't reconnect you and Anuj Agarwal/, 1000)), "each is told who they could not be reconnected to, and what to do");
  ok(/Connection lost/.test(await label(a, idOf(b))) && (await a.evaluate((id) => !!document.querySelector(`.tile[data-k="${id}"] [data-retry]`), idOf(b))), "the other person's picture says \"Connection lost\", with a Try again button");
  const at = { fixes: f.length, made: (await made(a)).length + (await made(b)).length };
  await sleep(L.attemptMs + L.backoffCapMs);
  ok(fixes(a).length + fixes(b).length === at.fixes && (await made(a)).length + (await made(b)).length === at.made, "after stopping, nothing more is tried");
  await hold(a, false); await hold(b, false);
  const follower = fixes(a).length ? b : a; // the one who did not lead the repairs asks this time
  const backAt = Date.now();
  await follower.evaluate(() => window.dispatchEvent(new Event("online")));
  const t = Math.max((await connectedAfter(a, backAt, 15000)) ?? Infinity, (await connectedAfter(b, backAt, 3000)) ?? Infinity);
  ok(t <= 6000, `the network changes (an "online" event): it tries again at once and connects ${(t / 1000).toFixed(1)} s later (limit 6 s)`);
  ok(await allFlowing([a, b], 8000), "both have picture and sound");
  ok(!(await label(a, idOf(b))) && !(await label(b, idOf(a))) && (await once([a, b], 2)), "\"Connection lost\" is gone, and nobody is shown twice");
  await closeAll(a, b);
}

// ---------------------------------------------------------------- f. the relay (SIMULATED: no relay exists here)
if (want("f")) {
  console.log("f. The server offers a relay: the later repairs go through the relay only (SIMULATED relay)");
  // A relay that is not there: an address reserved for documentation, which nothing answers on. (Not a closed
  // port on this machine: a relay that actively refuses stops headless Chromium connecting by any route, even
  // directly, which is a property of the browser on one machine and would hide what is being checked here.)
  const TURN = "turn:192.0.2.1:3478?transport=udp";
  const relayOffered = (p) => p.route("**/api/ice/**", (r) => r.fulfill({ json: { iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"] }, { urls: [TURN], username: "test", credential: "test" }], relay: true } }));
  const { a, b, t0 } = await two({ hold: true, also: relayOffered });
  const lost = (p, id) => p.waitForFunction((id) => /Connection lost/.test(document.querySelector(`.tile[data-k="${id}"] .cx`)?.textContent || ""), id, { timeout: STOP_MS + 5000 }).then(() => Date.now() - t0).catch(() => null);
  const [la, lb] = await Promise.all([lost(a, idOf(b)), lost(b, idOf(a))]);
  const f = [...fixes(a), ...fixes(b)].sort((x, y) => x.n - y.n);
  ok(la !== null && lb !== null, "with nothing getting through, and no relay really there, the repairs stop as before");
  ok(f.map((x) => `${x.kind}${x.relay ? " via relay" : ""}`).join(", ") === "restart, rebuild, rebuild via relay, rebuild via relay", `the third and fourth repairs ask for the relay only (${JSON.stringify(f)})`);
  for (const [who, p] of [["one", a], ["the other", b]]) {
    const m = await made(p);
    ok(m.length === 4 && m.slice(0, 2).every((x) => x.policy === "all") && m.slice(2).every((x) => x.policy === "relay" && x.urls.includes(TURN)), `${who} browser built its last two connections with relay only, using the relay the server named (${m.map((x) => x.policy).join(", ")})`);
  }
  await hold(a, false); await hold(b, false);
  const backAt = Date.now();
  await a.click(`.tile[data-k="${idOf(b)}"] [data-retry]`);
  const t = Math.max((await connectedAfter(a, backAt, 15000)) ?? Infinity, (await connectedAfter(b, backAt, 3000)) ?? Infinity);
  ok(t <= 6000, `one of them chooses Try again: a new connection is made at once and connects ${(t / 1000).toFixed(1)} s later (limit 6 s)`);
  if (!(t <= 6000)) note(`f: repairs ${JSON.stringify([fixes(a), fixes(b)])}; built ${JSON.stringify([(await made(a)).map((x) => x.policy), (await made(b)).map((x) => x.policy)])}; now ${JSON.stringify([await statesNow(a), await statesNow(b)])}; labels "${await label(a, idOf(b))}" / "${await label(b, idOf(a))}"`);
  ok((await made(a)).at(-1).policy === "all" && (await made(b)).at(-1).policy === "all" && (await allFlowing([a, b], 8000)), "that new connection is an ordinary one (the relay is not kept for good), and both have picture and sound");
  await closeAll(a, b);
}

// ---------------------------------------------------------------- i. sound first after repeated repairs
if (want("i")) {
  console.log("i. A connection that needed several repairs comes back with sound only, then video");
  const { a, b } = await two({ hold: true });
  const third = async () => { for (const end = Date.now() + 60000; Date.now() < end; await sleep(500)) if ([...fixes(a), ...fixes(b)].some((x) => x.n === 3)) return true; return false; };
  ok(await third(), "three repairs have been tried and failed");
  await sleep(2000);
  await hold(a, false); await hold(b, false);
  const freeAt = Date.now();
  const t = Math.max((await connectedAfter(a, freeAt, L.attemptMs + L.backoffCapMs + L.followerMs + 8000)) ?? Infinity, (await connectedAfter(b, freeAt, 3000)) ?? Infinity);
  ok(Number.isFinite(t), `the fourth repair connects (${(t / 1000).toFixed(1)} s after traffic could pass)`);
  ok((await said(a, /Your video to Ria Mehta is paused so the sound stays clear\. It comes back by itself/)) && (await said(b, /Your video to Anuj Agarwal is paused/)), "each is told their video to the other is paused, and that it comes back by itself");
  await sleep(1500);
  const ga = await gets(a, idOf(b)), gb = await gets(b, idOf(a));
  ok(ga.sound && gb.sound, "sound flows both ways");
  ok(!ga.picture && !gb.picture && ga.frames === 0 && gb.frames === 0, `no camera video is sent either way (frames arriving in 1.5 s: ${ga.frames} and ${gb.frames})`);
  ok(/Audio only/.test(await flag(a, idOf(b))) && /Audio only/.test(await flag(b, idOf(a))), "the other person's picture is marked \"Audio only\"");
  ok(await a.evaluate(() => { const c = document.querySelector("#bcam"), m = document.querySelector("#bmic"), v = document.querySelector(".tile.me video"); return !c.classList.contains("off") && !m.classList.contains("off") && v.style.visibility !== "hidden" && v.srcObject.getVideoTracks().some((t) => t.enabled && t.readyState === "live") && v.srcObject.getAudioTracks().every((t) => t.enabled); }), "the person's own camera and microphone are as they left them: on");
  const restored = await allFlowing([a, b], L.restoreMs + 10000);
  ok(restored, `video comes back by itself once the connection has been steady (${L.restoreMs / 1000} s)`);
  ok(!(await flag(a, idOf(b))) && !(await flag(b, idOf(a))) && (await once([a, b], 2)), "the \"Audio only\" mark is gone, and nobody is shown twice");
  await closeAll(a, b);
}

console.log("script errors:", errs.slice(0, 8));
ok(errs.length === 0, "no script errors");
await browser.close();
process.exit(summary());
