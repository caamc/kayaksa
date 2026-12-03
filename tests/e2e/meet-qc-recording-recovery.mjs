// Recordings survive what goes wrong: the host's browser is killed, the tab is closed, the connection or
// the uploads fail for a while, a part is refused, a stored checkpoint is damaged, or the browser can hold
// no more. Each recording that should be saved is then played back in a browser: it has a picture and
// plays to its end. Also: who may use the new routes, and that a file is stored as what it really is
// (WebM, or MP4 as Safari records). Added for the December 2026 programme, items O-02 and O-03.
// Run with `npm run e2e -- meet-qc-recording-recovery`. It records about five minutes of video in all.
//
// Everything here runs against the local storage emulation, not Cloudflare R2. The MP4 recordings are made
// by this Chromium's own MP4 recorder standing in for Safari's.
import { BASE, ROOM, TOWNHALL, link, launch, joinRoom, newMeeting, sql, r2get, toasts, ok, note, summary, sleep, cuttable, PHONE } from "./lib/meet.mjs";
import { MiB, PART, sha, WEBM_HEAD, MP4_HEAD, bytes, checksumOf, until, recRow, recsOf, closed, ownBrowser, recordedMs, recordingHost, startRec, stopRec, player, play, played, stored, openUploads, damage, post, get, put } from "./lib/recording.mjs";

const host = link(ROOM, "host", "Anuj Agarwal", "anuj@kayaksa.com"), member = link(ROOM, "member", "Ria Mehta", "ria@kayaksa.com"), guest = link(ROOM, "guest", "", "");
const elsewhere = link(TOWNHALL, "host", "Anuj Agarwal", "anuj@kayaksa.com");
const start = async (mime = "video/webm;codecs=vp9,opus", t = host) => (await post(`/api/rec/${ROOM}/start`, t, { mime })).json();
const state = async (id, t = host) => (await get(`/api/rec/${ROOM}/${id}/state`, t)).json();
const finish = async (id, body = {}, t = host) => { const r = await post(`/api/rec/${ROOM}/${id}/finish`, t, body); return { ...(await r.json()), http: r.status }; };
const tail = (id, part, pos, body, sum, t = host, room = ROOM) => put(`/api/rec/${room}/${id}/tail/${part}/${pos}`, body, t, sum);
const tailsOf = (id) => stored(`rec-tail/${ROOM}/${id}/`);
const errs = [];
const browser = await launch();
// Playback has a browser of its own. Nothing a scenario does can close it, and if it is lost all the same,
// that playback is a failed check and a new player is started for the next one.
let cinema = await launch(), tv = await player(cinema);
/** The stored file of a closed recording, checked against its row, then played. */
async function saved(rec, what) {
  const file = r2get(rec.r2_key);
  const kind = rec.container === "mp4" ? "video/mp4" : "video/webm";
  const good = !!file && file.length === rec.size && rec.checksum === checksumOf(file);
  let x = { width: 0, height: 0, picture: 0, ended: false, seconds: 0, error: "no file in storage" };
  if (file) try { x = await play(tv, file, kind); }
    catch (e) {
      x.error = `the player was lost (${String(e?.message || e).split("\n")[0]})`;
      await cinema.close().catch(() => {}); cinema = await launch(); tv = await player(cinema);
    }
  note(`${what}: ${(rec.size / MiB).toFixed(2)} MiB ${rec.container}, ${JSON.parse(rec.parts).length} part(s), ${rec.tail_bytes} bytes from checkpoints, ended "${rec.ended_how}", complete ${rec.complete}; ${played(x)}`);
  return { file, good, ...x, plays: x.width === 1280 && x.picture > 30 && x.ended && !x.error };
}
/** Browsers that a scenario will kill, kept here so that one it never got to kill does not stay behind. */
const owned = [];
const mine = async () => { const o = await ownBrowser(); owned.push(o); return o; };
/**
 * One scenario. An error that escapes it (a page that never showed something, a browser that went away) is
 * reported as a failed check, what it left open is closed, and the scenarios after it still run.
 */
async function scenario(title, run) {
  console.log(title);
  try { await run(); }
  catch (e) {
    ok(false, `${title}: the scenario ran to its end (stopped by: ${String(e?.message || e).split("\n")[0].slice(0, 200)})`);
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
  for (const o of owned.splice(0)) await o.kill();
}


// ---------------------------------------------------------------- the recording API
await scenario("Checkpoints: the part still being filled is kept safe as it grows", async () => {
  const s = await start();
  ok(s.id && s.partSize === PART && s.checkpoints === true && s.sliceMs === 2000 && s.maxHeld === 60 * MiB, `starting a recording tells the browser how to send it (parts of 5 MiB, a checkpoint every ${s.sliceMs / 1000} s, at most ${s.maxHeld / MiB} MiB waiting)`);
  const A = bytes(90_000, 1, WEBM_HEAD), B = bytes(70_000, 2), C = bytes(40_000, 3);
  let r = await tail(s.id, 1, 0, A); let j = await r.json();
  ok(r.status === 200 && j.held === 90_000 && j.next === 1, "a checkpoint is accepted and the server says how far its copy reaches");
  r = await tail(s.id, 1, 90_000, B); j = await r.json();
  ok(r.status === 200 && j.held === 160_000, "the next one carries on where the last ended");
  r = await tail(s.id, 1, 90_000, B);
  ok(r.status === 200 && (await r.json()).held === 160_000, "the same checkpoint sent again is harmless");
  r = await tail(s.id, 1, 200_000, C); j = await r.json();
  ok(r.status === 409 && j.code === "rec_sync" && j.held === 160_000, "a checkpoint that would leave a gap is refused, with where to carry on from");
  const bad = Buffer.from(C); bad[5] ^= 1;
  r = await tail(s.id, 1, 160_000, bad, sha(C)); j = await r.json();
  ok(r.status === 400 && j.code === "rec_sum", "a checkpoint that arrived damaged (wrong checksum) is refused");
  ok((await tail(s.id, 1, 160_000, C, null)).status === 400, "a checkpoint without a checksum is refused");
  let st = await state(s.id);
  ok(st.status === "recording" && st.held === 160_000 && st.next === 1, "the page can ask what the server holds (next part 1, 160,000 bytes of it)");
  ok((await tail(s.id, 1, 160_000, C)).status === 200, "sent again intact, it is accepted");
  const left = await tailsOf(s.id);
  if (left) ok(left.length === 3 && left.reduce((a, x) => a + x.size, 0) === 200_000, "the three checkpoints are three small objects beside the recording"); else note("NOT TESTED: the storage emulator's files could not be read, so what is left in storage was not counted");
  // Closed as the server closes it when the host has gone: no last part ever arrived.
  const f = await finish(s.id);
  const rec = recRow(s.id);
  ok(f.http === 200 && f.status === "ready" && rec.status === "ready" && rec.size === 200_000, "a short recording that never filled a part is saved from its checkpoints, not recorded as empty");
  const file = r2get(rec.r2_key);
  ok(file && file.equals(Buffer.concat([A, B, C])), "the saved file is the checkpoints joined in order, byte for byte");
  ok(rec.container === "webm" && rec.checksum === checksumOf(file) && rec.complete === 0 && rec.tail_bytes === 200_000 && /\.webm$/.test(rec.r2_key), `the row says what the file is (${rec.container}), carries its checksum, and that its end came from checkpoints`);
  const after = await tailsOf(s.id);
  if (after) ok(after.length === 0, "no checkpoint is left in storage once the recording is closed");
  const again = await finish(s.id);
  ok(again.http === 200 && again.already === true && recRow(s.id).size === 200_000, "closing it again changes nothing");
  ok((await tail(s.id, 1, 200_000, C)).status === 404, "a checkpoint for a closed recording is refused as closed");
  st = await state(s.id);
  ok(st.status === "ready" && st.size === 200_000 && st.container === "webm", "the page can ask how a closed recording ended up");
});

await scenario("A damaged checkpoint is not used", async () => {
  const s = await start();
  const A = bytes(60_000, 4, WEBM_HEAD), B = bytes(50_000, 5), C = bytes(40_000, 6);
  await tail(s.id, 1, 0, A); await tail(s.id, 1, 60_000, B); await tail(s.id, 1, 110_000, C);
  const hurt = await damage(`rec-tail/${ROOM}/${s.id}/1-60000-50000`);
  if (!hurt) { await finish(s.id); note("NOT TESTED: the storage emulator's files could not be changed, so damage in storage was not simulated (the unit tests cover it)"); }
  else {
    const f = await finish(s.id, { bytes: 150_000 });
    const rec = recRow(s.id), file = r2get(rec.r2_key);
    ok(f.http === 200 && rec.status === "ready" && rec.size === 60_000 && file?.equals(A), "a checkpoint whose bytes changed in storage is left out, and so is everything after it: the recording is closed with what is good");
    ok(rec.complete === 0 && /failed its checksum/.test(rec.note || ""), `the row says the recording is not whole, and why (${rec.note})`);
    ok(f.complete === false, "the host's page is told it is not whole");
  }
});

await scenario("Checkpoints and parts together", async () => {
  const s = await start();
  const P1 = bytes(PART, 7, WEBM_HEAD), P2 = bytes(PART, 8), T = bytes(123_456, 9);
  // Thirteen checkpoints for part 1: enough for the server to merge them into one object on the way.
  let pos = 0;
  for (let i = 0; i < 13; i++) { const n = i < 12 ? 400_000 : PART - pos; await tail(s.id, 1, pos, P1.subarray(pos, pos + n)); pos += n; }
  const merged = await tailsOf(s.id);
  if (merged) ok(merged.length <= 2 && merged.reduce((a, x) => a + x.size, 0) === PART, `many checkpoints of one part are merged into few objects (${merged.length})`);
  let st = await state(s.id);
  ok(st.held === PART && st.next === 1, "all of part 1 is held as checkpoints before the part itself arrives");
  ok((await tail(s.id, 2, 0, P2.subarray(0, 1000))).status === 200, "checkpoints of part 2 are taken while part 1 is still on its way");
  let r = await put(`/api/rec/${ROOM}/${s.id}/1`, P1, host, sha(P2));
  ok(r.status === 400 && (await r.json()).code === "rec_sum", "a part that arrived damaged (wrong checksum) is refused");
  ok((await put(`/api/rec/${ROOM}/${s.id}/1`, P1, host)).status === 200, "sent again intact, it is accepted");
  const drop = await tailsOf(s.id);
  if (drop) ok(drop.length === 1 && drop[0].key.endsWith("/2-0-1000"), "when a part arrives whole, its checkpoints are deleted");
  await tail(s.id, 2, 1000, P2.subarray(1000));
  await tail(s.id, 3, 0, T);
  st = await state(s.id);
  ok(st.next === 2 && st.held === 2 * PART + 123_456, "the server holds part 1, all of part 2 as checkpoints, and the start of part 3");
  r = await tail(s.id, 4, 0, bytes(10, 1));
  ok(r.status === 409, "checkpoints may not run further ahead than that");
  const f = await finish(s.id);
  const rec = recRow(s.id), file = r2get(rec.r2_key);
  ok(f.http === 200 && rec.status === "ready" && rec.size === 2 * PART + 123_456 && file?.equals(Buffer.concat([P1, P2, T])), "closed without the browser's last parts, the file is the part, then the two parts built from checkpoints, byte for byte");
  ok(rec.checksum === checksumOf(file) && JSON.parse(rec.parts).map((p) => p.size).join() === [PART, PART, 123_456].join(), "its parts are 5 MiB, 5 MiB and the remainder, and the checksum matches the file");
  const up = await openUploads();
  if (up) ok(!up.includes(rec.r2_key), "the upload in storage is finished, not left open");
});

await scenario("What the file is (WebM or MP4), from its own bytes", async () => {
  let r = await post(`/api/rec/${ROOM}/start`, host, { mime: "video/x-matroska;codecs=avc1" }); let j = await r.json();
  ok(r.status === 400 && j.code === "rec_type" && /can't keep/.test(j.error), "a recorder type that is neither WebM nor MP4 is refused before anything is recorded");
  const w = await start("video/webm;codecs=vp9,opus");
  r = await tail(w.id, 1, 0, bytes(5000, 1, MP4_HEAD)); j = await r.json();
  ok(r.status === 400 && j.code === "rec_type", "a browser that says WebM and sends MP4 is refused at the first checkpoint");
  r = await put(`/api/rec/${ROOM}/${w.id}/1?last=1`, bytes(5000, 1), host);
  ok(r.status === 400 && (await r.json()).code === "rec_type", "and at the first part, when what it sends is no video at all");
  ok((await finish(w.id)).http === 200 && recRow(w.id).status === "empty", "nothing of it was stored: the recording is recorded as empty");
  // MP4, as Safari records: made-up bytes with an MP4 start. (The real thing is recorded and played further down.)
  const m = await start("video/mp4;codecs=avc1.42E01E,mp4a.40.2");
  await put(`/api/rec/${ROOM}/${m.id}/1?last=1`, bytes(300_000, 2, MP4_HEAD), host);
  const f = await finish(m.id, { bytes: 300_000 });
  const rec = recRow(m.id);
  ok(f.http === 200 && f.container === "mp4" && rec.container === "mp4" && /\.mp4$/.test(rec.r2_key) && rec.complete === 1 && rec.ended_how === "stopped", "an MP4 recording is stored under an .mp4 name and recorded as MP4");
  ok(r2get(rec.r2_key)?.subarray(4, 8).toString() === "ftyp", "and the stored file is an MP4 file");
  // A page loaded before this change names no type, so the file is examined when it is closed.
  const old = await (await post(`/api/rec/${ROOM}/start`, host)).json();
  await put(`/api/rec/${ROOM}/${old.id}/1?last=1`, bytes(300_000, 3, MP4_HEAD), host, null);
  await finish(old.id);
  const o = recRow(old.id);
  ok(o.status === "ready" && o.container === "mp4" && /stored under a WebM name, but the file is MP4/.test(o.note || ""), "MP4 from a page that named no type is recorded as the MP4 it is, with a note that its stored name says otherwise");
  const junk = await (await post(`/api/rec/${ROOM}/start`, host)).json();
  await put(`/api/rec/${ROOM}/${junk.id}/1?last=1`, bytes(300_000, 4), host, null);
  const jf = await finish(junk.id);
  ok(jf.http === 500 && /not a WebM or MP4 video/.test(jf.error) && recRow(junk.id).status === "failed", "a file that is neither WebM nor MP4 is never marked ready");
});

await scenario("Who may use the new routes", async () => {
  const s = await start();
  const A = bytes(5000, 1, WEBM_HEAD);
  ok((await tail(s.id, 1, 0, A, undefined, member)).status === 403, "only the host can send checkpoints (a member can't)");
  ok((await tail(s.id, 1, 0, A, undefined, guest)).status === 403, "a guest can't");
  ok((await tail(s.id, 1, 0, A, undefined, "")).status === 401, "nobody can without an invitation or a sign-in");
  ok((await get(`/api/rec/${ROOM}/${s.id}/state`, member)).status === 403 && (await post(`/api/rec/${ROOM}/${s.id}/finish`, member)).status === 403, "only the host can ask about a recording or close it");
  ok((await tail(s.id, 1, 0, A, undefined, elsewhere, TOWNHALL)).status === 404, "a checkpoint can't be written from another meeting");
  ok((await get(`/api/rec/${TOWNHALL}/${s.id}/state`, elsewhere)).status === 404 && (await post(`/api/rec/${TOWNHALL}/${s.id}/finish`, elsewhere)).status === 404, "another meeting's host can't look at this recording or close it");
  ok((await tail(s.id, 1, 0, A, undefined, elsewhere)).status === 401, "an invitation to another meeting does not open this one");
  ok((await state(s.id)).held === 0, "none of those attempts stored anything");
  await finish(s.id);
});

// ---------------------------------------------------------------- in a browser, as a host uses it
await scenario("A two-minute recording (active video), stopped normally", async () => {
  // Nothing else runs during these two minutes. (It used to run beside the API checks above, to save time. Those
  // read the local database through its command-line tool, and now and then the local database then refused
  // the worker a read: one checkpoint was answered 500, and sent again a second later. The page did the right
  // thing, but this scenario checks that every upload was accepted at once, which only holds when it runs alone.)
  const longRoom = newMeeting("meeting", 0, "QC two minutes");
  const long = await recordingHost(browser, longRoom, { scene: "busy", errs });
  const longId = await startRec(long);
  await sleep(120_000);
  const status = await long.textContent("#recstat");
  const length = await recordedMs(long);
  const said = await stopRec(long);
  const rec = recRow(longId), x = await saved(rec, "two minutes");
  ok(/saved to \d+:\d\d/.test(status), `while recording, the host sees how far it is saved (“Recording ${status.trim()}”)`);
  ok(rec.status === "ready" && rec.complete === 1 && rec.ended_how === "stopped" && rec.container === "webm" && x.good, "a two-minute recording is saved whole, with its type and checksum");
  const sizes = JSON.parse(rec.parts).map((p) => p.size);
  ok(sizes.length >= 3 && sizes.slice(0, -1).every((n) => n === PART), `its parts are exact (${sizes.map((n) => (n / MiB).toFixed(2)).join(" / ")} MiB)`);
  ok(x.plays && Math.abs(x.seconds - length / 1000) < 3, `it plays in a browser from start to end (${x.seconds} s of ${(length / 1000).toFixed(1)} s recorded)`);
  ok(/Recording saved \(\d+:\d\d, [\d.]+ MB\)/.test(said), `the host is told it was saved, with its length and size (“${said}”)`);
  ok(long.puts.filter((u) => u.kind === "tail").length >= 40 && long.puts.every((u) => u.status === 200), `checkpoints went up all the way through (${long.puts.filter((u) => u.kind === "tail").length} of them, ${long.puts.filter((u) => u.kind === "part").length} parts)`);
  const left = await stored(`rec-tail/${longRoom}/`);
  if (left) ok(left.length === 0, "no checkpoint is left in storage afterwards");
  await long.context().close();
});

await scenario("Recordings of 10 and 30 seconds, and one with every camera off, in one meeting", async () => {
  const R = newMeeting("meeting", 0, "QC several");
  const p = await recordingHost(browser, R, { scene: "camera", errs });
  const made = [];
  for (const secs of [10, 30, 6]) {
    if (secs === 6) await p.click("#bcam"); // audio only: nobody's camera is on, and nothing is shared
    const id = await startRec(p);
    await sleep(secs * 1000);
    const length = await recordedMs(p), said = await stopRec(p);
    made.push({ id, secs, length, said });
    await sleep(800);
  }
  const rows = recsOf(R);
  ok(rows.length === 3 && new Set(rows.map((r) => r.r2_key)).size === 3 && rows.every((r) => r.status === "ready"), "three recordings made one after another in one meeting are three saved files");
  for (const m of made) {
    const rec = recRow(m.id), x = await saved(rec, `${m.secs} seconds`);
    ok(rec.complete === 1 && rec.ended_how === "stopped" && x.good && x.plays && Math.abs(x.seconds - m.length / 1000) < 2, `the ${m.secs}-second recording${m.secs === 6 ? ", made with the camera off," : ""} is saved whole and plays to its end (${x.seconds} s of ${(m.length / 1000).toFixed(1)} s)`);
  }
  ok(made.every((m) => /Recording saved \(0:\d\d/.test(m.said)), "the host is told each time");
  await p.context().close();
});

await scenario("The host's browser is killed, and the host's tab is closed, while a static screen is being recorded", async () => {
  // A screen that barely changes fills a 5 MiB part in minutes: until now, all of this was lost.
  const R1 = newMeeting("meeting", 0, "QC killed static"), R2 = newMeeting("meeting", 0, "QC tab closed");
  const own = await mine();
  const p = await recordingHost(own.browser, R1, { scene: "static" });
  const other = await joinRoom(browser, R1, "member", "Ria Mehta", "ria@kayaksa.com", { errs });
  const q = await recordingHost(browser, R2, { scene: "static", errs });
  const id1 = await startRec(p), id2 = await startRec(q);
  await other.waitForSelector("#recpill:not([hidden])");
  await sleep(14_000);
  const parts1 = p.puts.filter((u) => u.kind === "part").length, tails1 = p.puts.filter((u) => u.kind === "tail").length;
  const length1 = await recordedMs(p);
  await own.kill(); // the whole browser, without warning
  const length2 = await recordedMs(q);
  await q.close(); // the tab only
  const rec1 = await closed(id1), rec2 = await closed(id2);
  ok(parts1 === 0 && tails1 >= 4, `(setup) no part had filled when the browser was killed, and checkpoints had gone up (${tails1} of them)`);
  const x1 = await saved(rec1, "static screen, browser killed");
  ok(rec1.status === "ready" && rec1.size > 0 && x1.good, "the recording is saved, not empty");
  ok(rec1.ended_how === "server" && rec1.complete === 0 && rec1.tail_bytes === rec1.size, "its row says the server closed it after the host was lost, and that the end may be missing");
  ok(x1.plays, "it plays in a browser to its end");
  const lost1 = length1 / 1000 - x1.seconds;
  ok(lost1 < 5, `what was lost is under 5 seconds (${lost1.toFixed(1)} s of ${(length1 / 1000).toFixed(1)} s recorded)`);
  ok(await other.waitForSelector("#recpill", { state: "hidden", timeout: 15000 }).then(() => true).catch(() => false), "the Recording notice goes away for everyone else");
  const log = sql(`SELECT detail FROM audit_log WHERE action = 'meet.recording_closed' AND detail LIKE '%${id1}%' ORDER BY id DESC LIMIT 1`)[0];
  ok(log && JSON.parse(log.detail).outcome === "ready" && JSON.parse(log.detail).fromCheckpoints === rec1.size, "closing it is written to the audit log, with how much came from checkpoints");
  const x2 = await saved(rec2, "static screen, tab closed");
  const lost2 = length2 / 1000 - x2.seconds;
  ok(rec2.status === "ready" && rec2.ended_how === "server" && x2.good && x2.plays && lost2 < 5, `closing the tab: saved, plays to its end, under 5 seconds lost (${lost2.toFixed(1)} s of ${(length2 / 1000).toFixed(1)} s recorded)`);
  const left = [...((await stored(`rec-tail/${R1}/`)) || []), ...((await stored(`rec-tail/${R2}/`)) || [])];
  ok(left.length === 0, "no checkpoint is left in storage");
  await other.context().close(); await q.context().close().catch(() => {});
});

await scenario("The host's browser is killed while active video is being recorded", async () => {
  const R = newMeeting("meeting", 0, "QC killed busy");
  const own = await mine();
  const p = await recordingHost(own.browser, R, { scene: "busy" });
  const id = await startRec(p);
  // Wait for a whole part to arrive and then some more, so the file is a part followed by checkpoints.
  await until(() => p.puts.some((u) => u.kind === "part" && u.status === 200), 90_000, 500);
  await sleep(7000);
  const parts = p.puts.filter((u) => u.kind === "part").length, length = await recordedMs(p);
  await own.kill();
  const rec = await closed(id), x = await saved(rec, "active video, browser killed");
  const lost = length / 1000 - x.seconds;
  ok(parts >= 1 && rec.status === "ready" && rec.size > parts * PART && rec.tail_bytes > 0 && x.good, `what was uploaded as whole parts and the checkpoints after them are joined into one recording (${parts} whole part${parts > 1 ? "s" : ""})`);
  ok(rec.ended_how === "server" && rec.complete === 0, "its row says the server closed it");
  ok(x.plays && lost < 5, `it plays to its end, and under 5 seconds were lost (${lost.toFixed(1)} s of ${(length / 1000).toFixed(1)} s recorded)`);
});

await scenario("The host is disconnected for a moment and comes back", async () => {
  const R = newMeeting("meeting", 0, "QC dropped");
  const p = await recordingHost(browser, R, { scene: "camera", errs, before: cuttable });
  const other = await joinRoom(browser, R, "member", "Ria Mehta", "ria@kayaksa.com", { errs });
  const id = await startRec(p);
  await other.waitForSelector("#recpill:not([hidden])");
  await sleep(6000);
  p.cuts.at(-1)();
  const back = await p.waitForSelector("text=You're back in the meeting", { timeout: 20000 }).then(() => true).catch(() => false);
  await sleep(9000); // well past the moment the server would have closed an abandoned recording
  const open = recRow(id).status, notice = await other.isVisible("#recpill");
  const length = await recordedMs(p), said = await stopRec(p);
  const rec = recRow(id), x = await saved(rec, "disconnected and back");
  ok(back && open === "recording" && recsOf(R).length === 1, "after the connection drops and returns, the same recording carries on");
  ok(notice, "everyone else sees the Recording notice again");
  ok(rec.status === "ready" && rec.complete === 1 && rec.ended_how === "stopped" && x.good && x.plays && Math.abs(x.seconds - length / 1000) < 2, `stopped later, it is saved whole: nothing from before, during or after the drop is missing (${x.seconds} s of ${(length / 1000).toFixed(1)} s)`);
  ok(/Recording saved \(/.test(said), "the host is told it was saved");
  await p.context().close(); await other.context().close();
});

await scenario("The host ends the meeting for everyone while recording", async () => {
  const R = newMeeting("meeting", 0, "QC ended");
  const p = await recordingHost(browser, R, { scene: "static", errs });
  const id = await startRec(p);
  await sleep(9000);
  const length = await recordedMs(p);
  await p.click("#bleave"); await p.click("text=End the meeting for everyone");
  await p.waitForSelector("text=The meeting was ended");
  const rec = await closed(id), x = await saved(rec, "meeting ended for everyone");
  ok(rec.status === "ready" && x.good && x.plays && length / 1000 - x.seconds < 5, `the recording is saved and plays to its end (${x.seconds} s of ${(length / 1000).toFixed(1)} s)`);
  ok(rec.complete === 1 && rec.ended_how === "stopped", "the host's page had time to send the end: the recording is whole");
  await p.context().close();
});

await scenario("Uploads fail for a while, and then one part is refused once", async () => {
  const R = newMeeting("meeting", 0, "QC network");
  const p = await recordingHost(browser, R, { scene: "busy", errs: [] }); // failed requests are logged by the browser as errors; that is the point here
  const id = await startRec(p);
  await sleep(5000);
  // Every recording request from this page now fails, as when the network or the storage is away.
  let failed = 0;
  await p.route("**/api/rec/**", (route) => { failed++; return route.abort("connectionfailed"); });
  const waiting = await p.waitForFunction(() => /reconnecting, [\d.]+ MB waiting/.test(document.querySelector("#recstat")?.textContent || ""), null, { timeout: 20000 }).then(() => p.textContent("#recstat")).catch(() => "");
  await sleep(11_000);
  const during = await p.textContent("#recstat");
  ok(/reconnecting/.test(waiting) && /reconnecting, [\d.]+ MB waiting/.test(during), `while uploads fail the host sees it (“Recording ${during.trim()}”)`);
  ok(await p.isVisible("#recpill") && recRow(id).status === "recording", "and the recording carries on");
  await p.unroute("**/api/rec/**");
  // Then the server refuses the next whole part once (a storage hiccup).
  let refused = 0;
  await p.route(/\/api\/rec\/[^/]+\/[^/]+\/\d+(\?last=1)?$/, (route) => (route.request().method() === "PUT" && !refused++ ? route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"Storage is busy."}' }) : route.continue()));
  const caught = await p.waitForFunction(() => /saved to/.test(document.querySelector("#recstat")?.textContent || ""), null, { timeout: 45000 }).then(() => true).catch(() => false);
  ok(caught, `when uploads work again, what waited goes up and the status returns to “saved to …” (${failed} requests had failed)`);
  await until(() => refused >= 1 && p.puts.filter((u) => u.kind === "part" && u.status === 200).length >= 2, 90_000, 500);
  const length = await recordedMs(p), said = await stopRec(p);
  const rec = recRow(id), x = await saved(rec, "uploads failed for a while");
  const got = p.puts.filter((u) => u.kind === "part");
  ok(refused >= 1 && got.some((u) => u.status === 503) && got.filter((u) => u.status === 200).map((u) => u.n).join() === JSON.parse(rec.parts).map((x) => x.partNumber).join(), `a part the server refused once was sent again, and every part arrived once, in order (${got.map((u) => `${u.n}:${u.status}`).join(" ")})`);
  ok(rec.status === "ready" && rec.complete === 1 && x.good && x.plays && Math.abs(x.seconds - length / 1000) < 3, `nothing was lost: the recording is whole and plays to its end (${x.seconds} s of ${(length / 1000).toFixed(1)} s)`);
  ok(/Recording saved \(/.test(said), "the host is told it was saved");
  await p.context().close();
});

await scenario("The browser may only hold so much", async () => {
  const R = newMeeting("meeting", 0, "QC cap");
  // The real limit is 60 MiB; the page takes it from the server's answer, lowered here to keep the test short.
  // The camera scene is used because its size is steady (about 0.15 MiB every two seconds).
  const CAP = 1 * MiB;
  const p = await recordingHost(browser, R, { scene: "camera", errs: [], before: (p) => p.route("**/api/rec/*/start", async (route) => { const res = await route.fetch(); const j = await res.json(); return route.fulfill({ response: res, json: { ...j, maxHeld: CAP } }); }) });
  await p.route(/\/api\/rec\/[^/]+\/[^/]+\/(tail\/)?\d+/, (route) => (route.request().method() === "PUT" ? route.abort("connectionfailed") : route.continue()));
  const id = await startRec(p);
  const stopped = await p.waitForSelector("text=Recording has stopped", { timeout: 60000 }).catch(() => null);
  // Uploads work again from this moment. (Not later: the test server closes a recording nobody feeds after 4 seconds.)
  await p.unroute(/\/api\/rec\/[^/]+\/[^/]+\/(tail\/)?\d+/);
  const told = stopped ? await stopped.textContent() : "", length = await recordedMs(p), arrived = p.puts.length;
  ok(/Recording has stopped: [\d.]+ MB are waiting to be uploaded, and this browser can't hold more/.test(told), `at the limit the recorder stops and the host is told plainly (“${told}”)`);
  ok(arrived === 0, "(setup) nothing had reached the server until then");
  ok(await p.waitForSelector("#recpill", { state: "hidden", timeout: 8000 }).then(() => true).catch(() => false), "the Recording notice comes down");
  await p.waitForFunction(() => [...document.querySelectorAll(".kt")].some((t) => /Recording saved|NOT saved|could not reach/.test(t.textContent)), null, { timeout: 60000 }).catch(() => {});
  const said = (await toasts(p)).filter((t) => /Recording saved|NOT saved|could not reach/.test(t)).at(-1) || "";
  const rec = recRow(id), x = await saved(rec, "stopped at the limit");
  // The limit is looked at each time the recorder hands over, and stopping the recorder hands over what it
  // still had: so up to two handovers past the limit (0.3 MiB here; 0.75 MiB is allowed).
  ok(rec.size >= CAP && rec.size < CAP + 0.75 * MiB, `it stopped at the limit, no more than two handovers past it (${(rec.size / MiB).toFixed(2)} MiB held, limit ${CAP / MiB} MiB)`);
  ok(rec.status === "ready" && rec.complete === 1 && x.good && x.plays && /Recording saved \(/.test(said), `once uploads work, everything recorded until then is saved and plays (${x.seconds} s of ${(length / 1000).toFixed(1)} s; “${said}”)`);
  await p.context().close();
});

await scenario("The page is reloaded while recording", async () => {
  const R = newMeeting("meeting", 0, "QC reload");
  const p = await recordingHost(browser, R, { scene: "camera", errs });
  const id = await startRec(p);
  await sleep(8000);
  const length = await recordedMs(p);
  p.once("dialog", (d) => d.accept().catch(() => {})); // "Leave site?": yes
  await p.reload(); await p.waitForSelector("#join"); await p.click("#join"); await p.waitForSelector("#grid .tile");
  const told = await p.waitForSelector("text=stopped when this page was reloaded", { timeout: 60000 }).then((e) => e.textContent()).catch(() => "");
  const rec = recRow(id), x = await saved(rec, "page reloaded");
  ok(/It is saved \([\d.]+ MB\); the last few seconds may be missing\. Press Record to start a new one\./.test(told), `the host is told what happened to the recording they were making (“${told}”)`);
  ok(rec.status === "ready" && rec.complete === 0 && x.good && x.plays && length / 1000 - x.seconds < 5, `it is saved up to the reload and plays to its end (${x.seconds} s of ${(length / 1000).toFixed(1)} s)`);
  const id2 = await startRec(p);
  await sleep(4000);
  await stopRec(p);
  ok(id2 && id2 !== id && recRow(id2).status === "ready" && recRow(id).size === rec.size, "a new recording can be started straight away, and the saved one is not touched");
  await p.context().close();
});

await scenario("MP4, as Safari records (here: this Chromium's own MP4 recorder standing in for Safari's)", async () => {
  const R = newMeeting("meeting", 0, "QC mp4");
  // WebM is switched off in this page, so the recorder has to choose from the MP4 types, as it does in Safari.
  const noWebm = (p) => p.addInitScript(() => { const is = MediaRecorder.isTypeSupported.bind(MediaRecorder); MediaRecorder.isTypeSupported = (t) => !/webm/i.test(t) && is(t); });
  const p = await recordingHost(browser, R, { scene: "camera", errs, before: noWebm });
  const can = await p.evaluate(() => ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4"].filter((t) => MediaRecorder.isTypeSupported(t)));
  if (!can.length) note("NOT TESTED: this Chromium cannot record MP4, so only the byte checks above cover MP4");
  else {
    const id = await startRec(p);
    await sleep(12_000);
    const length = await recordedMs(p), type = await p.evaluate(() => window.__rec.type), said = await stopRec(p);
    const rec = recRow(id), x = await saved(rec, "MP4");
    ok(/^video\/mp4/.test(type) && /^video\/mp4/.test(rec.mime || ""), `with WebM unavailable the recorder chooses MP4, and the server is told the type the recorder reports (${type})`);
    ok(rec.status === "ready" && rec.container === "mp4" && /\.mp4$/.test(rec.r2_key) && x.file?.subarray(4, 8).toString() === "ftyp", "the saved file is an MP4 file, recorded as MP4 and stored under an .mp4 name");
    ok(x.good && x.plays && Math.abs(x.seconds - length / 1000) < 3, `it plays in a browser to its end (${x.seconds} s of ${(length / 1000).toFixed(1)} s)`);
    ok(/Recording saved \(/.test(said), "the host is told it was saved");
  }
  await p.context().close();
});

await scenario("A browser that can record nothing says so before the host tries", async () => {
  const R = newMeeting("meeting", 0, "QC no recorder");
  const p = await recordingHost(browser, R, { scene: "camera", errs, before: (p) => p.addInitScript(() => { MediaRecorder.isTypeSupported = () => false; }) });
  const b = await p.evaluate(() => { const e = document.querySelector("#brec"); return { tip: e.dataset.tip, label: e.getAttribute("aria-label"), off: e.getAttribute("aria-disabled") }; });
  ok(b.tip === "This browser can't record" && /not available in this browser/.test(b.label) && b.off === "true", `the Record button says so (“${b.tip}”)`);
  await p.click("#brec", { force: true }); // the button is marked unavailable, which the test tool would otherwise wait out
  ok(await p.waitForSelector("text=This browser can't record a meeting. Use a current version of Chrome, Edge, Firefox or Safari.", { timeout: 5000 }).then(() => true).catch(() => false), "pressing it explains what to use instead");
  ok(recsOf(R).length === 0 && !(await p.isVisible("#recpill")), "and nothing is started");
  await p.context().close();
});

await scenario("The host records from a phone", async () => {
  const R = newMeeting("meeting", 0, "QC phone host");
  const p = await recordingHost(browser, R, { scene: "camera", errs, opts: PHONE });
  await p.click("#bmore"); await p.locator(".menu button", { hasText: "Record" }).click();
  await p.waitForSelector("#recpill:not([hidden])");
  await p.waitForFunction(() => /\d:\d\d/.test(document.querySelector("#recstat")?.textContent || ""), null, { timeout: 15000 }).catch(() => {});
  const m = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth, top: Math.round(document.querySelector(".top").getBoundingClientRect().right), text: document.querySelector("#recpill").innerText.replace(/\s+/g, " ").trim(), title: document.querySelector("#recstat").title }));
  ok(m.sw <= m.iw + 1 && m.top <= m.iw + 1, `on a phone the status fits the header (“${m.text}”; in full: “${m.title}”)`);
  await p.click("#bmore"); await p.locator(".menu button", { hasText: "Stop recording" }).click();
  ok(await p.waitForSelector("text=Recording saved (", { timeout: 30000 }).then(() => true).catch(() => false), "and the recording is saved");
  await p.context().close();
});

await scenario("Nothing is left behind", async () => {
  const open = sql("SELECT id, meeting_id FROM recordings WHERE status = 'recording'");
  ok(open.length === 0, `no recording made here is still open (${open.length})`);
  const left = await stored("rec-tail/"), up = await openUploads();
  if (left && up) {
    ok(left.length === 0, `no checkpoint object is left in storage (${left.length})`);
    const keys = new Set(sql("SELECT r2_key FROM recordings WHERE status IN ('ready', 'failed')").map((r) => r.r2_key));
    ok(up.filter((k) => keys.has(k)).length === 0, "no closed recording has an upload still open in storage");
  } else note("NOT TESTED: the storage emulator's files could not be read, so leftovers in storage were not counted");
});

console.log("script errors:", errs.slice(0, 6));
ok(errs.length === 0, "no script errors");
await browser.close(); await cinema.close();
process.exit(summary());
