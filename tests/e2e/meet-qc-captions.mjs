// A piece of speech is written to the transcript once (O-06), and M-10 still holds: only what Kayak's
// speech-to-text produced gets in. The same piece transcribed twice (a retry), a receipt handed in twice
// (a replay), a replay after the meeting room has lost what it held in memory, two connections handing
// in the same piece at once: one line each time. The same words said twice are two lines. Lines that
// arrive out of order read in the order they were spoken, in the record, the minutes and the exports.
//
// Kayak AI here is the stand-in in lib/mock-ai.mjs: the "audio" carries the words it is to hear. Every
// result below is therefore SIMULATED as far as speech recognition goes; what is real is the worker, its
// meeting room object, its database and the browser page.
// Run with `npm run e2e -- meet-qc-captions`.
import crypto from "node:crypto";
import { BASE, UA, KEY, link, launch, joinRoom, employee, api, frames, socket, newMeeting, sql, ok, note, summary, sleep } from "./lib/meet.mjs";

const errs = [];
const H = (t) => ({ "X-Meet-Token": t, "User-Agent": UA, Origin: BASE });
/** "Audio" the stand-in hears as these words. It is not speech. */
const audio = (say, more = {}) => { const b = new Uint8Array(4000); b.set(new TextEncoder().encode(`SIMULATED-SPEECH\n${JSON.stringify({ say, ...more })}\n`)); return b; };
/** Sends a piece of speech to be transcribed, as a page does: `seg` names the run of captions (st), the piece's number in it (seq) and how long ago it ended (age, ms). */
const hear = async (p, say, seg, more) => (await fetch(`${BASE}/api/transcribe/${p.room}${seg ? `?st=${seg.st}&seq=${seg.seq}&age=${seg.age || 0}` : ""}`, { method: "POST", headers: { ...H(p.token), "Content-Type": "audio/wav" }, body: audio(say, more) })).json();
/** Hands a transcribed line to the meeting room, with its receipt, as a page does. */
const say = (p, l, over = {}) => p.say({ t: "caption", text: l.text, en: l.en, lang: l.lang, conf: l.conf, exp: l.exp, sig: l.sig, st: l.st, seq: l.seq, at: l.at, ...over });
const stream = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);
async function person(room, role, name, email, token = link(room, role, name, email)) {
  const ws = socket(room, token, { name });
  await ws.opened;
  const w = await ws.next("welcome");
  return Object.assign(ws, { room, token, me: w?.you });
}
const shown = (p, text) => p.got.filter((m) => m.t === "caption" && (text === undefined || m.text === text)).length;
/** A meeting's transcript as every reader now takes it: by when each line was spoken. */
const rows = (room) => sql(`SELECT id, at, speaker, text, text_en, lang, seg, seq FROM transcript WHERE meeting_id = '${room}' ORDER BY at, id`);
const count = (list, text) => list.filter((r) => r.text === text).length;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// One connection may hand in 20 lines in ten seconds; the busier parts below start on a fresh ten seconds.
const calm = () => sleep(10_000 - (Date.now() % 10_000) + 200);
/** A receipt made here with this run's own signing key, the way the server makes one. For the expiry checks only. */
const sign = (c) => crypto.createHmac("sha256", KEY + ":caption").update(JSON.stringify(["caption/2", c.room, c.who.toLowerCase(), c.exp, c.st, c.seq, c.at, c.lang || "", c.conf == null ? "" : Math.round(c.conf * 1000) / 1000, c.text, c.en || ""])).digest("base64url");

console.log("Only what Kayak's speech-to-text produced gets in, and the receipt now names the piece of speech (M-10 kept)");
const R = newMeeting("meeting", 0, "Captions once"), OTHER = newMeeting("meeting", 0, "Another meeting");
let host = await person(R, "host", "Anuj Agarwal", "anuj@kayaksa.com");
let ria = await person(R, "member", "Ria Mehta", "ria@kayaksa.com");
const dev = await person(R, "member", "Dev Shah", "dev@kayaksa.com");
host.say({ t: "room", captions: true }); await sleep(300);
const S1 = stream(), SD = stream(); // Ria's and Dev's runs of captions
let pieces = 0; // pieces of speech that belong in this meeting's transcript, once each

const first = await hear(ria, "We will send the draft on Friday.", { st: S1, seq: 1 });
ok(first.text === "We will send the draft on Friday." && !!first.sig && first.exp > Date.now() && first.st === S1 && first.seq === 1 && Math.abs(first.at - Date.now()) < 15_000,
  "the transcription service signs each line together with its piece of speech: the run of captions, its number in the run, and when it was spoken");
const refused = async (who, line, over, what) => { say(who, line, over); await sleep(250); ok(shown(host) === 0, what); };
await refused(ria, first, { text: first.text + " And I approve the payment." }, "a signed line whose words were changed is refused");
await refused(ria, first, { seq: 2 }, "…or whose number in the run was changed (one receipt cannot be turned into a second piece of speech)");
await refused(ria, first, { st: stream() }, "…or whose run of captions was changed");
await refused(ria, first, { at: first.at - 60_000 }, "…or whose time was changed");
await refused(ria, first, { st: undefined, seq: undefined, at: undefined }, "…or with the piece of speech taken off it");
await refused(ria, first, { sig: crypto.randomBytes(32).toString("base64url") }, "a made-up receipt is refused");
await refused(dev, first, {}, "a line signed for one person cannot be used by another");
{
  const h2 = await person(OTHER, "host", "Anuj Agarwal", "anuj@kayaksa.com"), r2 = await person(OTHER, "member", "Ria Mehta", "ria@kayaksa.com");
  h2.say({ t: "room", captions: true }); await sleep(300);
  say(r2, first); await sleep(300);
  ok(shown(h2) === 0 && rows(OTHER).length === 0, "a line signed for one meeting cannot be used in another, even by the same person");
  h2.close(); r2.close();
}
const mine = { room: R, who: "ria@kayaksa.com" };
if (ok(sign({ ...mine, ...first }) === first.sig, "a receipt signed here with this run's own key, the way the server signs, comes out the same as the server's (the two expiry checks that follow rest on it)")) {
  const late = { ...first, seq: 90, exp: Date.now() - 1000 }; late.sig = sign({ ...mine, ...late });
  await refused(ria, late, {}, "a correctly signed receipt that has expired is refused");
  const far = { ...first, seq: 91, exp: Date.now() + 600_000 }; far.sig = sign({ ...mine, ...far });
  await refused(ria, far, {}, "…and so is one made to last longer than receipts are ever given");
}
say(ria, first); pieces++; await sleep(500);
let t = rows(R);
ok(shown(host, first.text) === 1 && host.got.find((m) => m.t === "caption")?.name === "Ria Mehta" && t.length === 1 && t[0].speaker === "Ria Mehta" && t[0].text === first.text,
  "the real line is shown to everyone and written to the transcript under the speaker's name; nothing refused above was written");
ok(!!t[0]?.seg && t[0].seq === 1 && t[0].at === new Date(first.at).toISOString() && !t[0].seg.includes("ria") && !t[0].seg.includes(S1),
  "the line is stored with the identity of its piece of speech (a fingerprint, not the speaker's address) and the time it was spoken");

console.log("The same piece of speech handed in more than once");
say(ria, first); await sleep(300);
ok(shown(host, first.text) === 1, "a receipt handed in a second time is not shown again");
await sleep(5);
const again = await hear(ria, first.text, { st: S1, seq: 1, age: 2000 });
ok(again.sig !== first.sig && again.text === first.text && again.st === S1 && again.seq === 1, "transcribing the same piece again (a retry after a slow answer) gives a new receipt, for the same piece of speech");
say(ria, again);
const fee = "The fee is agreed.";
const feeA = await hear(ria, fee, { st: S1, seq: 2 }); await sleep(5);
const feeB = await hear(ria, fee, { st: S1, seq: 2, age: 1500 });
say(ria, feeA); say(ria, feeB); pieces++; await sleep(500);
t = rows(R);
ok(count(t, first.text) === 1 && shown(host, first.text) === 1, "after a replay and a retry, the first line is in the transcript once");
ok(feeA.sig !== feeB.sig && count(t, fee) === 1 && shown(host, fee) === 1, "a piece transcribed twice before either answer was handed in is one line");

console.log("The same words said twice");
const yes = [await hear(ria, "Yes.", { st: S1, seq: 3 }), await hear(ria, "Yes.", { st: S1, seq: 4 }), await hear(dev, "Yes.", { st: SD, seq: 1 })];
say(ria, yes[0]); say(ria, yes[1]); say(dev, yes[2]); pieces += 3; await sleep(500);
t = rows(R);
ok(count(t, "Yes.") === 3 && t.filter((r) => r.text === "Yes." && r.speaker === "Ria Mehta").length === 2 && shown(host, "Yes.") === 3,
  "the same words spoken as two pieces are two lines, and a third when someone else says them: nothing is matched on wording");

console.log("Two connections hand in the same piece at the same moment");
await calm();
const tab = await person(R, "member", "Ria Mehta", "ria@kayaksa.com", ria.token); // the same person in a second tab
const racing = [];
for (let i = 0; i < 4; i++) {
  const words = `Point ${i + 1} on the agenda.`;
  const x = await hear(ria, words, { st: S1, seq: 10 + i }); await sleep(3);
  racing.push([words, x, await hear(ria, words, { st: S1, seq: 10 + i, age: 800 })]);
}
for (const [, x, y] of racing) { say(ria, x); say(tab, x); say(tab, y); say(ria, y); } // sixteen messages, no pauses
pieces += 4; await sleep(900);
t = rows(R);
ok(racing.every(([w]) => count(t, w) === 1 && shown(host, w) === 1), `four pieces, each handed in four times at once over two connections, as the receipt and as a retry's receipt, are four lines (lines for each: ${racing.map(([w]) => count(t, w)).join(", ")})`);

console.log("Lines that arrive out of order");
await calm();
const d = (seq, words, age = 0, more) => hear(dev, words, { st: SD, seq, age }, more);
const order = ["First, the timetable.", "Second, the budget.", "Third, the risks.", "Fourth, a long point that takes a while to transcribe.", "Fifth, a short one.", "Sixth.", "Seventh.", "नमस्ते, अब आगे बढ़ते हैं।"];
// Three pieces handed in backwards.
const o = [await d(2, order[0]), (await sleep(20), await d(3, order[1])), (await sleep(20), await d(4, order[2]))];
say(dev, o[2]); await sleep(150); say(dev, o[1]); await sleep(150); say(dev, o[0]); await sleep(300);
// A long piece that takes longer to transcribe than the short one spoken after it: the usual cause.
const slow = d(5, order[3], 0, { wait: 1500 }); await sleep(200);
say(dev, await d(6, order[4])); say(dev, await slow); await sleep(300);
// A slow upload makes the server's own estimate of the time come out the wrong way round for two pieces.
const p7 = await d(7, order[5]), p8 = await d(8, order[6], 6000);
say(dev, p8); await sleep(150); say(dev, p7); await sleep(300);
// Hindi, so the English kept beside it is followed through the readers as well (simulated translation).
const hindi = await d(9, order[7], 0, { lang: "hi" });
say(dev, hindi); pieces += 8; await sleep(500);
t = rows(R);
const inOrder = (list) => list.filter((x) => order.includes(x));
ok(same(inOrder(t.map((r) => r.text)), order), `the transcript holds them in the order they were spoken, not the order they arrived (${inOrder(t.map((r) => r.text)).map((x) => x.split(/[ ,.]/)[0]).join(" · ")})`);
ok(p8.at < p7.at && same(t.filter((r) => r.speaker === "Dev Shah").map((r) => r.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9]), "…one speaker's lines always follow that speaker's own numbering, even where the server's estimate of the time put a later piece first");
ok(hindi.lang === "hi" && !!hindi.en && t.some((r) => r.text === order[7] && r.lang === "hi" && r.text_en === hindi.en), "speech in Hindi is kept as spoken with its English beside it (simulated models)");

console.log("A page loaded before this change (it names no piece of speech)");
const old = await hear(ria, "This came from a page opened before the update.");
ok(!!old.sig && old.st === undefined && old.seq === undefined && old.at === undefined, "the transcription service still signs a line for such a page, in the form that page expects");
say(ria, old); pieces++; await sleep(300); say(ria, old); await sleep(400);
t = rows(R);
ok(count(t, old.text) === 1 && shown(host, old.text) === 1, "its line is taken on the earlier rules, once: the same receipt cannot be used twice");

console.log("The meeting room loses what it held in memory");
const before = await hear(ria, "Said just before the room went quiet.", { st: S1, seq: 20 });
say(ria, before); pieces++; await sleep(500);
const lines = (list, ...texts) => texts.map((x) => count(list, x)).join(" and ");
ok(count(rows(R), before.text) === 1, "a line is written, once, just before the room goes quiet");
note("nothing is sent to the meeting room for 20 seconds; the local runtime puts an idle room object to sleep after about 10 and drops its memory");
await sleep(20_000);
say(ria, before); say(ria, old); say(tab, before); await sleep(600);
t = rows(R);
ok(count(t, before.text) === 1 && count(t, old.text) === 1 && shown(host, before.text) === 1 && shown(host, old.text) === 1, `a receipt handed in again after the room object has been idle long enough to be put to sleep changes nothing (lines for the two receipts tried: ${lines(t, before.text, old.text)})`);
// Everyone leaves: the meeting ends and the room clears what belonged to that sitting. Then people come back.
for (const p of [host, ria, tab, dev]) p.close();
for (let i = 0; i < 10 && sql(`SELECT status FROM meetings WHERE id = '${R}'`)[0]?.status !== "ended"; i++) await sleep(500);
host = await person(R, "host", "Anuj Agarwal", "anuj@kayaksa.com"); ria = await person(R, "member", "Ria Mehta", "ria@kayaksa.com");
host.say({ t: "room", captions: true }); await sleep(300);
say(ria, before); say(ria, old);
const after = await hear(ria, "Said after everyone came back.", { st: S1, seq: 21 });
say(ria, after); pieces++; await sleep(600);
t = rows(R);
ok(count(t, before.text) === 1 && count(t, old.text) === 1 && shown(host, before.text) === 0 && shown(host, old.text) === 0, `a receipt handed in again after everyone left and came back changes nothing (lines for the two receipts tried: ${lines(t, before.text, old.text)})`);
ok(count(t, after.text) === 1 && shown(host, after.text) === 1, "…and new speech is still taken");

console.log("What reads the transcript: the record, the minutes, a person's copy of their data");
ok(t.length === pieces && new Set(t.map((r) => r.seg)).size === t.length && t.every((r) => r.seg), `the transcript holds each of the ${pieces} pieces of speech once (${t.length} lines), each under its own identity`);
const notes = await (await fetch(`${BASE}/api/notes/${R}`, { headers: H(host.token) })).text();
const spoken = [...notes.matchAll(/^ {7}As spoken: (.*)$/gm)].map((m) => m[1]);
ok(same(spoken, t.map((r) => r.text)) && new RegExp(`^Lines: +${pieces}$`, "m").test(notes), `the Notes.AI record has every line once, in the order spoken (${spoken.length} lines)`);
ok(same(inOrder(spoken), order) && notes.includes(`English:   ${hindi.en}`), "…with the lines that arrived out of order where they were said, and the Hindi line with its English");
const stamps = [...notes.matchAll(/^\[\d{4}\] (\S+ \S+Z) /gm)].map((m) => m[1]);
ok(stamps.length === pieces && stamps.every((s, i) => !i || stamps[i - 1] <= s), "…and its times run forwards from the first line to the last");
const mins = await (await fetch(`${BASE}/api/minutes/${R}`, { method: "POST", headers: { ...H(host.token), "Content-Type": "application/json" }, body: "{}" })).json();
const given = String(mins.summary || "").split("\n").filter((l) => l.startsWith("> ")).map((l) => l.slice(2));
ok(same(given, t.map((r) => `${r.speaker}: ${r.text_en || r.text}`)), `the minutes are written from that transcript: the stand-in for Kayak AI was handed ${given.length} lines, each once, in the order spoken (simulated minutes)`);
const browser = await launch();
const devPage = await employee(browser, "Dev Shah", "dev@kayaksa.com", { errs });
const copy = await api(devPage, "/api/ws/me/export");
const said = (copy.j?.transcribed_speech || []).filter((x) => x.meeting_id === R).map((x) => x.text);
ok(copy.status === 200 && same(said, t.filter((r) => r.speaker === "Dev Shah").map((r) => r.text)) && said.length === 9, `a person's copy of their own data lists what they said once each, in the order spoken (${said.length} lines)`);
const found = await api(devPage, `/api/ws/search?q=${encodeURIComponent("timetable")}`);
ok(found.status === 200 && found.j.results.length === 0 && found.j.tasks.length === 0, "search in the workspace covers messages and tasks and does not read meeting transcripts, so there is nothing there to show a line twice");
note("the staff portal's meeting page reads the same table by the same rule (time spoken); the portal is not started by this runner, so that reader is not exercised here");

console.log("The database's own rule, should the meeting room's record ever be lost");
{
  const one = t[0];
  let why = "";
  try { sql(`INSERT INTO transcript (meeting_id, at, speaker, text, seg) VALUES ('${R}', '${one.at}', 'Someone', 'A second copy', '${one.seg}')`); } catch (e) { why = String(e.message); }
  ok(/UNIQUE/i.test(why), "a second line for the same piece of speech in the same meeting is refused by the database itself");
  sql(`INSERT INTO transcript (meeting_id, at, speaker, text, seg) VALUES ('${R}', '${one.at}', 'Someone', 'A second copy', '${one.seg}') ON CONFLICT DO NOTHING`);
  ok(rows(R).length === pieces, "…and written the way the meeting room writes it, a second copy changes nothing");
  sql(`INSERT INTO transcript (meeting_id, at, speaker, text, seg) VALUES ('${OTHER}', '${one.at}', 'Someone', 'Another meeting', '${one.seg}')`);
  sql(`INSERT INTO transcript (meeting_id, at, speaker, text) VALUES ('${OTHER}', '${one.at}', 'Someone', 'An earlier line'), ('${OTHER}', '${one.at}', 'Someone', 'An earlier line')`);
  ok(rows(OTHER).length === 3, "the rule is per meeting, and lines stored before this change (which have no identity) are left alone");
}

console.log("The meeting page itself");
{
  const P = newMeeting("meeting", 0, "Captions on the page");
  const hp = await joinRoom(browser, P, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs });
  const mp = await joinRoom(browser, P, "member", "Ria Mehta", "ria@kayaksa.com", { errs, before: frames });
  await hp.click("#bcc");
  // The browser's test microphone beeps; the page cuts that into pieces and sends each to be transcribed.
  for (let i = 0; i < 90 && mp.sent.filter((m) => m.t === "caption").length < 2; i++) await sleep(500);
  const sent = mp.sent.filter((m) => m.t === "caption");
  ok(sent.length >= 2 && sent.every((m) => /^[\w-]{8,40}$/.test(m.st || "") && m.st === sent[0].st && Number.isInteger(m.seq) && m.at > 0 && m.sig) && sent.every((m, i) => !i || m.seq > sent[i - 1].seq),
    `the page names each piece of speech it sends: one run of captions, numbered upwards (${sent.map((m) => m.seq).join(", ")})`);
  const dv = await person(P, "member", "Dev Shah", "dev@kayaksa.com");
  const st = stream();
  const a = await hear(dv, "Panel line one.", { st, seq: 1 }); await sleep(20);
  const b = await hear(dv, "Panel line two.", { st, seq: 2 });
  say(dv, b); await sleep(300); say(dv, a); await sleep(500);
  await mp.click("#bcc");
  await mp.waitForSelector(".tline", { timeout: 5000 }).catch(() => {});
  const panel = (await mp.evaluate(() => [...document.querySelectorAll(".tline")].map((p) => p.textContent))).filter((x) => /Panel line/.test(x)).map((x) => x.match(/Panel line \w+/)[0]);
  ok(same(panel, ["Panel line one", "Panel line two"]), `the transcript panel in the meeting shows lines in the order spoken, though they arrived the other way round (${panel.join(" · ")})`);
  await sleep(300);
  const stored = rows(P).filter((r) => r.speaker === "Ria Mehta");
  ok(stored.length >= 2 && stored.every((r) => r.seg && r.seq > 0) && new Set(stored.map((r) => r.seg)).size === stored.length, `what the page sent is in the transcript, each piece once (${stored.length} lines from the page's microphone)`);
  dv.close();
}
host.close(); ria.close();
console.log("script errors:", errs.slice(0, 8));
await browser.close();
ok(errs.length === 0, "no script errors");
process.exit(summary());
