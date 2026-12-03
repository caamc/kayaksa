// The meeting room in the situations a demo doesn't reach: a connection that drops for a moment, a host
// removing someone, anonymous questions, captions and the transcript, a participant who misbehaves, people
// who open a meeting they can't join, a phone, and the end of the meeting. Added in the December 2026
// quality review, which changed each of these; the checks keep them as they now are.
// Run with `npm run e2e -- meet-qc-room`.
import { BASE, UA, tok, link, launch, ctx, joinRoom, employee, client, api, fakeScreens, cuttable, frames, newMeeting, sql, shot, PHONE, ok, note, summary, sleep } from "./lib/meet.mjs";

const browser = await launch();
const errs = [];
const tilesN = (p) => p.evaluate(() => document.querySelectorAll("#grid .tile:not(.screen)").length);
const screenTiles = (p) => p.evaluate(() => document.querySelectorAll(".tile.screen").length);

console.log("A guest's connection drops for a moment in a meeting with a waiting room");
{
  const R = newMeeting("client", 1);
  const h = await joinRoom(browser, R, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs });
  const g = await joinRoom(browser, R, "guest", "Client Guest", "client@example.com", { errs, wait: "text=Waiting to join", before: cuttable });
  await h.click("#bppl"); await h.click("[data-admit]"); await g.waitForSelector("#grid .tile");
  await h.waitForFunction(() => document.querySelectorAll("#grid .tile").length === 2);
  g.cuts.at(-1)();
  await sleep(6000);
  const state = await g.evaluate(() => (document.body.innerText.includes("Waiting to join") ? "waiting room" : document.querySelector("#grid .tile") ? "in the meeting" : "other"));
  ok(state === "in the meeting", `an admitted guest whose connection drops for a moment returns straight to the meeting (they are: ${state})`);
  await h.waitForFunction(() => document.querySelectorAll("#grid .tile").length === 2, null, { timeout: 15000 }).catch(() => {});
  ok((await tilesN(h)) === 2, "the host sees the guest again without admitting them a second time");
  await h.context().close(); await g.context().close();
}

console.log("The presenter's connection drops for a moment while sharing a screen, with a hand up");
{
  const R = newMeeting("meeting", 0);
  const a = await joinRoom(browser, R, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs, before: async (p) => { await fakeScreens(p); await cuttable(p); } });
  const b = await joinRoom(browser, R, "member", "Ria Mehta", "ria@kayaksa.com", { errs });
  await a.click("#bscr"); await b.waitForSelector(".tile.screen", { timeout: 15000 });
  await a.click("#bhand"); await b.waitForSelector(".tile .hand");
  a.cuts.at(-1)();
  await sleep(9000);
  ok((await screenTiles(a)) === 1, "the presenter still shows as presenting on their own screen");
  ok((await screenTiles(b)) === 1, "the other person still sees the shared screen");
  ok(await b.evaluate(() => !!document.querySelector(".tile:not(.me) .hand")), "the presenter's raised hand is still shown");
  ok((await tilesN(b)) === 2, "nobody is shown twice after the reconnection");
  await a.context().close(); await b.context().close();
}

// This one checks the suite's own helper (lib/meet.mjs, cuttable), not Meet. A message the page sent just
// before a cut used to be passed on to the real connection after the cut had closed it, and the browser
// logged "WebSocket is already in CLOSING or CLOSED state" on the page. It happened only when a message was
// on its way at that instant (the first scenario above cuts while the two browsers are still exchanging
// connection details), so "no script errors" failed now and then, more often on slower machines. Here the
// page sends without pause across the cut, which made the old helper log the error in most runs.
console.log("A connection is cut while its page is in the middle of sending");
{
  const R = newMeeting("meeting", 0);
  const mine = [];
  const h = await joinRoom(browser, R, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs: mine, before: cuttable });
  await h.evaluate(() => { window.busySending = setInterval(() => document.querySelector("#bhand")?.click(), 1); }); // hand up, hand down, a message each time
  await sleep(300);
  h.cuts.at(-1)();
  await sleep(500);
  await h.evaluate(() => clearInterval(window.busySending));
  for (let i = 0; i < 100 && h.cuts.length < 2; i++) await sleep(100); // the page opens a new connection by itself
  ok(!mine.some((e) => /CLOSING or CLOSED/.test(e)), "a message on its way when a connection is cut is not passed on to the closed connection (the suite's own helper)");
  ok(h.cuts.length >= 2 && (await tilesN(h)) === 1, "the page whose connection was cut while it was sending reconnects by itself");
  errs.push(...mine);
  await h.context().close();
}

console.log("People who join while a screen is being shared");
{
  // Each pair of people is connected by ONE of them starting and the other answering. (When both started at
  // once, one had to back off its first offer, and now and then that pair got no sound or picture at all.)
  const R = newMeeting("meeting", 0);
  const a = await joinRoom(browser, R, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs, before: async (p) => { await fakeScreens(p); frames(p); } });
  await a.click("#bscr"); await a.waitForSelector(".tile.screen");
  const gets = (p) => p.waitForFunction(() => [...document.querySelectorAll(".tile.screen video")].some((v) => v.videoWidth > 0) && [...document.querySelectorAll(".tile:not(.me):not(.screen) video")].some((v) => v.videoWidth > 0), null, { timeout: 12000 }).then(() => true).catch(() => false);
  let got = 0, joined = 0, twoStarts = 0;
  for (let round = 0; round < 4; round++) {
    const late = [];
    for (const [name, email] of [["Ria Mehta", "ria@kayaksa.com"], ["Kabir Rao", "kabir@kayaksa.com"]]) late.push(await joinRoom(browser, R, "member", name, email, { errs, before: frames }));
    for (const p of late) { joined++; if (await gets(p)) got++; }
    // Who sent the first offer in each pair? Exactly one side may.
    const everyone = [a, ...late];
    const idOf = (p) => p.frames.find((f) => f.t === "welcome")?.you?.id;
    for (const p of everyone) for (const q of everyone) {
      if (p === q || !(idOf(p) < idOf(q))) continue;
      const first = (from, to) => from.sent.find((f) => f.t === "signal" && f.to === idOf(to) && f.data?.sdp)?.data.sdp.type;
      if (first(p, q) === "offer" && first(q, p) === "offer") twoStarts++;
    }
    for (const p of late) await p.context().close();
    await a.waitForFunction(() => document.querySelectorAll("#grid .tile:not(.screen)").length === 1, null, { timeout: 8000 }).catch(() => {});
  }
  ok(got === joined, `everyone who joins during a screen share gets the screen and the presenter's camera (${got} of ${joined} joins)`);
  ok(twoStarts === 0, "in every pair, one person starts the connection and the other answers (never both at once)");
  await a.context().close();
}

console.log("An anonymous question in Q&A");
{
  const R = newMeeting("webinar", 0);
  const h = await joinRoom(browser, R, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs });
  const asker = await joinRoom(browser, R, "member", "Ria Mehta", "ria@kayaksa.com", { errs, before: frames });
  const other = await joinRoom(browser, R, "member", "Kabir Rao", "kabir@kayaksa.com", { errs, before: frames });
  const qaSent = (p) => JSON.stringify(p.frames.filter((f) => f.t === "qa"));
  await asker.click("#bqa"); await asker.fill("#qai", "Is the bonus pool being cut this year?"); await asker.check("#qaanon"); await asker.click("#qaf button");
  await other.click("#bqa"); await other.waitForSelector("text=Is the bonus pool being cut");
  ok(await other.evaluate(() => document.querySelector("#qab .q .qh b")?.textContent === "Anonymous"), "the question shows as Anonymous on screen");
  const roster = [...other.frames.filter((f) => f.t === "welcome").flatMap((f) => f.peers), ...other.frames.filter((f) => f.t === "join").map((f) => f.peer)];
  const riaId = roster.find((p) => p.name === "Ria Mehta")?.id;
  ok(riaId && !qaSent(other).includes(riaId), "what other people's browsers receive does not identify who asked");
  await other.click("[data-up]"); await sleep(600);
  const kabirId = other.frames.find((f) => f.t === "welcome")?.you?.id;
  ok(kabirId && !qaSent(asker).includes(kabirId) && !qaSent(other).match(/"voters":\[\s*"/), "who upvoted a question is not sent to anyone");
  ok(await asker.evaluate(() => { const b = document.querySelector("[data-up]"); return !!b && b.disabled; }), "the asker cannot upvote their own question");
  ok(await asker.evaluate(() => !!document.querySelector('[data-qs="deleted"]')), "the asker can still withdraw their own question");
  ok(await other.evaluate(() => document.querySelector("[data-up]")?.classList.contains("on")), "someone who upvoted sees their own upvote marked");
  await h.click("#bqa"); await h.waitForSelector("text=Is the bonus pool being cut");
  ok(await h.evaluate(() => document.querySelector("#qab .q .qh b")?.textContent === "Anonymous"), "the host sees it as Anonymous too");
  await h.context().close(); await asker.context().close(); await other.context().close();
}

console.log("The host removes a guest, who opens the link again");
{
  const R = newMeeting("meeting", 0);
  const h = await joinRoom(browser, R, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs });
  const g = await joinRoom(browser, R, "guest", "Noisy Guest", "noisy@example.com", { errs });
  await h.waitForFunction(() => document.querySelectorAll("#grid .tile").length === 2);
  await h.click("#bppl"); await h.click("[data-pm]"); await h.locator(".menu button", { hasText: "Remove from meeting" }).click();
  await g.waitForSelector("text=The host removed you");
  const again = await g.context().newPage();
  await again.goto(`${BASE}/${R}?t=${g.tokn}`); await again.waitForSelector("#join"); await again.fill("#nm", "Noisy Guest"); await again.click("#join");
  await sleep(4000);
  const where = await again.evaluate(() => (document.querySelector("#grid .tile") ? "straight back in the meeting" : document.body.innerText.includes("Waiting to join") ? "held in the waiting room" : document.body.innerText.slice(0, 80)));
  ok(where === "held in the waiting room", `a guest the host removed cannot walk straight back in (they are: ${where})`);
  ok(await h.waitForSelector("text=Removed from this meeting earlier", { timeout: 8000 }).then(() => true).catch(() => false), "the host is told the person waiting was removed earlier");
  await h.context().close(); await g.context().close();
}

console.log("The meeting room on a phone (390 x 844)");
{
  const R = newMeeting("meeting", 0);
  const h = await joinRoom(browser, R, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs });
  const p = await joinRoom(browser, R, "member", "Ria Mehta", "ria@kayaksa.com", { errs, opts: PHONE });
  await p.waitForFunction(() => document.querySelectorAll("#grid .tile").length === 2);
  await h.click("#bcc"); await h.click("#brec").catch(() => {}); // the Captions and Recording notices take room in the header
  await sleep(1500);
  await shot(p, "qc-phone-room");
  const m = await p.evaluate(() => {
    const bar = document.querySelector("#bar"), btns = [...bar.querySelectorAll("button")].filter((b) => b.offsetParent);
    return { sw: document.documentElement.scrollWidth, iw: innerWidth, rows: new Set(btns.map((b) => Math.round(b.getBoundingClientRect().top))).size, n: btns.length,
      small: btns.filter((b) => b.getBoundingClientRect().width < 44 || b.getBoundingClientRect().height < 44).length,
      top: Math.round(document.querySelector(".top").getBoundingClientRect().right), stageH: Math.round(document.querySelector(".stage").getBoundingClientRect().height) };
  });
  note(`phone: page ${m.sw}px wide in a ${m.iw}px screen; ${m.n} controls in ${m.rows} row(s); video area ${m.stageH}px tall`);
  ok(m.sw <= m.iw + 1 && m.top <= m.iw + 1, "nothing is wider than the screen, with the Captions and Recording notices showing");
  ok(m.rows === 1, "the controls fit on one row");
  ok(m.small === 0, "every control is finger-sized (44 px or more)");
  await p.click("#bchat"); await sleep(400);
  await shot(p, "qc-phone-chat");
  const c = await p.evaluate(() => {
    const covered = ["#bmic", "#bcam", "#bleave", "#bchat"].filter((s) => { const b = document.querySelector(s); if (!b) return true; const r = b.getBoundingClientRect(); const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !(el && (el === b || b.contains(el))); });
    return { covered, sw: document.documentElement.scrollWidth, iw: innerWidth };
  });
  ok(c.covered.length === 0, `mute, camera, chat and leave stay reachable while the chat panel is open${c.covered.length ? ` (covered: ${c.covered.join(", ")})` : ""}`);
  ok(c.sw <= c.iw + 1, "nothing is wider than the screen with chat open");
  await p.fill("#ci", "Hello from a phone"); await p.press("#ci", "Enter");
  ok(await h.waitForSelector("text=Hello from a phone", { timeout: 5000 }).then(() => true).catch(() => false), "chat can be sent from a phone");
  await p.click("#pclose"); await p.click("#bmore"); await sleep(300);
  await shot(p, "qc-phone-more");
  const menu = await p.evaluate(() => { const m = document.querySelector(".menu"); if (!m) return null; const r = m.getBoundingClientRect(); return { fits: r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1, items: [...m.querySelectorAll("button")].map((b) => b.textContent.trim()) }; });
  ok(menu?.fits, "the More menu fits on the screen");
  ok(["Raise hand", "React", "Captions"].every((w) => menu?.items.some((t) => t.includes(w))), "what left the control bar to make room (raise hand, reactions, captions) is in the More menu");
  await p.locator(".menu button", { hasText: "Raise hand" }).click();
  ok(await h.waitForSelector(".tile:not(.me) .hand", { timeout: 5000 }).then(() => true).catch(() => false), "a hand raised from the More menu reaches everyone");
  await p.setViewportSize({ width: 844, height: 390 }); await sleep(600);
  await shot(p, "qc-phone-landscape");
  const l = await p.evaluate(() => ({ tile: Math.round(document.querySelector(".tile")?.getBoundingClientRect().height || 0), sw: document.documentElement.scrollWidth, iw: innerWidth }));
  ok(l.tile >= 120 && l.sw <= l.iw + 1, `with the phone on its side the video stays a usable size (${l.tile}px tall)`);
  await h.context().close(); await p.context().close();
}

console.log("Opening a meeting you can't join says why");
{
  const E = await employee(browser, "Anuj Agarwal", "anuj@kayaksa.com", { errs });
  const ch = (await api(E, "/api/ws/channels", "POST", { name: "Gamma engagement " + Date.now().toString(36), private: true })).j.id;
  const c = await client(browser, E, ch, "Meera Nair", `meera.${Date.now().toString(36)}@gamma.example`, "Gamma", { errs });
  const R = newMeeting("meeting", 0, "QC meeting", "private"); // a private meeting: the one class where "not invited" is the answer
  const said = async (p, path) => { await p.goto(`${BASE}/${path}`); await sleep(2500); return p.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 300)); };
  let t = await said(c.page, R);
  ok(/hasn't been shared with you/.test(t) && !/Sign in to join/.test(t), "someone signed in but not invited is told the meeting hasn't been shared with them (not to sign in)");
  ok((await api(c.page, `/api/room/${R}`)).status === 403, "…and the server refuses them");
  await shot(c.page, "qc-not-invited");
  t = await said(c.page, "zzz-zzzz-zzz");
  ok(/couldn't find this meeting/.test(t), "a meeting address that doesn't exist says so");
  const gone = (await api(E, "/api/ws/meetings", "POST", { channel_id: ch, title: "Called off", startsAt: new Date(Date.now() + 864e5).toISOString() })).j.id;
  await api(E, `/api/ws/meetings/${gone}/cancel`, "POST", {});
  t = await said(c.page, gone);
  ok(/This meeting was cancelled/.test(t), "a cancelled meeting says it was cancelled");
  const anon = await (await ctx(browser)).newPage();
  t = await said(anon, R);
  ok(/Sign in to join/.test(t), "someone who is not signed in is asked to sign in");
  t = await said(anon, `${R}?t=${link(R, "guest", "", "", -5)}`);
  ok(/not valid or has expired/.test(t), "an expired invitation link says so");
  await E.context().close(); await c.page.context().close(); await anon.context().close();
}

console.log("Hostile text in names, chat and questions");
{
  const R = newMeeting("webinar", 0);
  const evil = `<img src=x onerror="window.__xss=1"><b>bold</b>`;
  const h = await joinRoom(browser, R, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs });
  const g = await joinRoom(browser, R, "guest", evil.slice(0, 60), "g@example.com", { errs });
  await h.waitForFunction(() => document.querySelectorAll("#grid .tile").length === 2);
  await g.click("#bchat"); await g.fill("#ci", evil + " https://example.com/\"onmouseover=\"window.__xss=2"); await g.press("#ci", "Enter");
  await g.click("#bqa"); await g.fill("#qai", evil); await g.click("#qaf button");
  await h.click("#bchat"); await sleep(500); await h.click("#bqa"); await sleep(300); await h.click("#bppl"); await sleep(500);
  const bad = await h.evaluate(() => ({ xss: window.__xss || 0, injected: document.querySelectorAll('img[src="x"], #side b > b, .kt b').length, handlers: document.querySelectorAll("[onmouseover],[onerror]").length }));
  ok(!bad.xss && !bad.injected && !bad.handlers, `markup in a guest's name, chat and question is shown as text, never run (${JSON.stringify(bad)})`);
  await h.context().close(); await g.context().close();
}
await browser.close();

// ---------------------------------------------------------------- the signalling server, with scripted participants
function peer(room, role, name) {
  const email = `${name.toLowerCase().replace(/\W/g, "")}@kayaksa.com`;
  const t = tok({ r: room, role, n: role === "guest" ? undefined : name, e: email, x: Date.now() + 3600e3 });
  const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws/${room}?t=${t}&name=${encodeURIComponent(name)}`, { headers: { "User-Agent": UA, Origin: BASE } });
  const p = { ws, name, msgs: [], me: null, closed: null, closedAt: 0, token: t };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); p.msgs.push(m); if (m.t === "welcome" || m.t === "waiting") p.me = m.you; };
  ws.onclose = (e) => { p.closed = e.code; p.closedAt = performance.now(); };
  p.send = (m) => ws.send(JSON.stringify(m));
  p.ready = new Promise((res) => { const i = setInterval(() => { if (p.me || p.closed || p.msgs.some((m) => m.t === "full")) { clearInterval(i); res(p); } }, 20); });
  return p;
}
const got = (p, t) => p.msgs.filter((m) => m.t === t);
const refusedWs = (url, origin = BASE) => new Promise((res) => { const w = new WebSocket(url, { headers: { "User-Agent": UA, Origin: origin } }); w.onopen = () => { res("open"); w.close(); }; w.onerror = () => res("refused"); });

console.log("Room size");
const R = newMeeting("meeting", 0);
const host = await peer(R, "host", "Anuj Agarwal").ready;
const members = [];
for (let i = 1; i <= 11; i++) members.push(await peer(R, "member", `Member ${i}`).ready);
ok(members.every((m) => got(m, "welcome").length === 1), "eleven colleagues join the host (12 people)");
const extra = await peer(R, "member", "Member 12").ready;
ok(got(extra, "full").length === 1 && got(extra, "welcome").length === 0, "a 13th person is told the meeting is full");
const cohost = await peer(R, "host", "Second Host").ready;
ok(got(cohost, "welcome").length === 1, "a host can always get in");

console.log("Delivery time for chat across the room");
const lat = [];
for (let i = 0; i < 33; i++) {
  const t0 = performance.now(), text = `ping-${i}`;
  members[i % 11].send({ t: "chat", text });
  await new Promise((res) => { const iv = setInterval(() => { if ([host, ...members].every((p) => p.msgs.some((m) => m.t === "chat" && m.text === text))) { clearInterval(iv); res(); } }, 1); setTimeout(() => { clearInterval(iv); res(); }, 3000); });
  lat.push(performance.now() - t0);
}
lat.sort((a, b) => a - b);
note(`chat reaches all 13 connections: half within ${lat[16].toFixed(1)} ms, 95% within ${lat[31].toFixed(1)} ms (this machine, 33 messages; says nothing about the internet)`);
ok(lat[31] < 250, "chat reaches everyone in well under a quarter of a second locally");

console.log("Misuse by one participant");
// The allowances are counted in ten-second windows on the clock. Each burst starts just after a window opens,
// so all of it falls in one window and the limit can be checked exactly.
const nextWindow = () => sleep(10_000 - (Date.now() % 10_000) + 200);
await nextWindow();
const before = got(host, "chat").length;
for (let i = 0; i < 300; i++) members[1].send({ t: "chat", text: `spam ${i}` });
await sleep(1500);
const delivered = got(host, "chat").length - before;
ok(delivered > 0 && delivered <= 20, `one person cannot flood the chat (300 messages sent in a burst, ${delivered} delivered)`);
ok(got(members[1], "toast").some((m) => /very quickly/.test(m.text)), "…and is told to slow down");
await nextWindow();
const r0 = got(host, "react").length;
for (let i = 0; i < 200; i++) members[2].send({ t: "react", e: "👍" });
await sleep(1000);
ok(got(host, "react").length - r0 <= 30, `…nor the reactions (200 sent, ${got(host, "react").length - r0} delivered)`);
members[3].send({ t: "chat", text: "x".repeat(70_000) }); await sleep(300);
ok(!got(host, "chat").some((m) => m.text.length > 2000), "an oversized message is not relayed");
for (const m of [{ t: "end" }, { t: "remove", id: host.me.id }, { t: "muteAll" }, { t: "room", locked: true, captions: true }, { t: "admitAll" }, { t: "host", id: members[3].me.id }, { t: "brSet", rooms: ["A"] }]) members[3].send(m);
await sleep(500);
ok(!host.closed && !got(host, "ended").length && !got(host, "muteRequest").length && !got(host, "room").length && !got(host, "breakouts").length && !got(host, "peer").some((m) => m.peer.id === members[3].me.id && m.peer.role === "host"), "host-only actions sent by a participant are ignored (end, remove, mute all, lock, captions, admit, make co-host, breakouts)");
host.send({ t: "remove", id: cohost.me.id }); await sleep(300);
ok(!cohost.closed, "a host cannot remove another host");

console.log("Captions and the transcript: only what Kayak's speech-to-text produced");
host.send({ t: "room", captions: true }); await sleep(300);
const typed = `I approve the transfer of funds ${Date.now()}`;
members[4].send({ t: "caption", text: typed, lang: "en", conf: 0.99 }); await sleep(500);
const inRecord = (text) => sql(`SELECT COUNT(*) n FROM transcript WHERE meeting_id = '${R}' AND text = '${text.replace(/'/g, "''")}'`)[0].n;
ok(!got(host, "caption").some((m) => m.text === typed) && inRecord(typed) === 0, "a line a participant's browser made up is not shown as a caption or written to the transcript");
const hear = async (p) => (await fetch(`${BASE}/api/transcribe/${R}`, { method: "POST", headers: { "X-Meet-Token": p.token, "User-Agent": UA, Origin: BASE, "Content-Type": "audio/webm" }, body: new Uint8Array(4000) })).json();
const line = await hear(members[4]); // simulated speech-to-text (lib/mock-ai.mjs)
ok(line.text && line.sig && line.exp > Date.now(), "the transcription service signs each line it produces (simulated speech-to-text)");
const say = (p, l, over = {}) => p.send({ t: "caption", text: l.text, en: l.en, lang: l.lang, conf: l.conf, exp: l.exp, sig: l.sig, ...over });
say(members[4], line, { text: line.text + " and I approve the payment" }); await sleep(400);
ok(!got(host, "caption").length, "a signed line whose words were changed is refused");
say(members[5], line); await sleep(400);
ok(!got(host, "caption").length, "a line signed for one person cannot be used by another");
say(members[4], line); await sleep(500);
ok(got(host, "caption").filter((m) => m.text === line.text && m.name === "Member 5").length === 1 && inRecord(line.text) === 1, "the real line is shown to everyone and written to the transcript, under the speaker's name");
say(members[4], line); await sleep(400);
ok(got(host, "caption").filter((m) => m.text === line.text).length === 1 && inRecord(line.text) === 1, "the same line cannot be entered twice");
let hindi = null;
for (let i = 0; i < 4 && !hindi; i++) { const l = await hear(members[6]); if (l.lang === "hi") hindi = l; }
if (hindi) { say(members[6], hindi); await sleep(500); }
const row = hindi ? sql(`SELECT text, text_en, lang FROM transcript WHERE meeting_id = '${R}' AND lang = 'hi'`)[0] : null;
ok(row && row.text === hindi.text && row.text_en && row.text_en !== row.text, "speech in another language is kept in the original with its English translation (simulated models)");

console.log("Waiting room rules");
const L = newMeeting("client", 1);
const g1 = await peer(L, "guest", "Early Guest").ready;
ok(got(g1, "waiting").length === 1 && got(g1, "waiting")[0].hostHere === false, "a guest who arrives before the host waits");
g1.send({ t: "chat", text: "from the lobby" }); g1.send({ t: "signal", to: "x", data: {} });
const lh = await peer(L, "host", "Anuj Agarwal").ready; await sleep(300);
ok(got(lh, "lobby").at(-1).list.length === 1 && !got(lh, "chat").length, "the host sees who is waiting; people in the waiting room cannot post into the meeting");
ok(got(g1, "waiting").at(-1).hostHere === true, "the waiting guest is told the host has arrived");
lh.send({ t: "deny", id: g1.me.id }); await sleep(300);
ok(g1.closed === 4003, "a denied guest is disconnected");
const wsUrl = `${BASE.replace("http", "ws")}/ws/${L}`;
ok((await refusedWs(wsUrl)) === "refused", "a connection with no invitation and no account is refused");
ok((await refusedWs(`${wsUrl}?t=${tok({ r: R, role: "host", n: "x", x: Date.now() + 1e6 })}`)) === "refused", "an invitation for another meeting is refused");
ok((await refusedWs(`${wsUrl}?t=${lh.token}`, "https://evil.example")) === "refused", "a connection opened from another website is refused");

console.log("Ending");
const everyone = [...members, cohost];
const t0 = performance.now();
host.send({ t: "end" });
for (let i = 0; i < 40 && !everyone.every((p) => got(p, "ended").length); i++) await sleep(50);
ok(everyone.every((p) => got(p, "ended").length === 1), `ending the meeting tells everyone at once (${Math.round(performance.now() - t0)} ms)`);
await sleep(600);
const mt = sql(`SELECT status, peak, started_at IS NOT NULL s, ended_at IS NOT NULL e FROM meetings WHERE id = '${R}'`)[0];
ok(mt.status === "ended" && mt.peak >= 12 && mt.s && mt.e, `the meeting is recorded as ended, with its peak attendance (${mt.peak})`);
const att = sql(`SELECT COUNT(*) n, SUM(left_at IS NULL) open FROM attendance WHERE meeting_id = '${R}'`)[0];
ok(att.n >= 13 && att.open === 0, `attendance has an entry and a leaving time for everyone (${att.n})`);
// Whoever opens the meeting next must not find people from the sitting that just ended, even while some of
// their connections are still finishing closing (one that never sent anything waits for its own side to give up).
const next = await peer(R, "host", "Anuj Agarwal").ready;
ok(got(next, "welcome")[0]?.peers?.length === 0, "nobody from the meeting that just ended is still in the room for whoever opens it next");
for (let i = 0; i < 200 && !everyone.every((p) => p.closed); i++) await sleep(100);
const slowest = Math.max(...everyone.map((p) => (p.closedAt || Infinity) - t0));
ok(everyone.every((p) => p.closed === 4000), `every connection is closed as "meeting ended" (slowest ${Math.round(slowest)} ms)`);
for (const p of [lh, next]) try { p.ws.close(); } catch {}
await sleep(300);

console.log("script errors:", errs.slice(0, 8));
ok(errs.length === 0, "no script errors");
process.exit(summary());
