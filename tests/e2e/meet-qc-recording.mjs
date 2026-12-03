// Recordings are saved: a long one (several upload parts of one size, which is what storage needs to join
// them), one whose meeting the host ends for everyone, and one whose host's browser goes away. When the
// person recording has gone, the Recording notice goes too. Added in the December 2026 quality review.
// Run with `npm run e2e -- meet-qc-recording`. It records about a minute of video in all.
import { BASE, UA, ROOM, TOWNHALL, link, launch, joinRoom, fakeScreens, newMeeting, sql, r2get, toasts, ok, note, summary, sleep } from "./lib/meet.mjs";

import { WEBM_HEAD } from "./lib/recording.mjs";

const MiB = 1024 * 1024, PART = 5 * MiB;
const host = link(ROOM, "host", "Anuj Agarwal", "anuj@kayaksa.com"), member = link(ROOM, "member", "Ria Mehta", "ria@kayaksa.com");
const H = (t) => ({ "X-Meet-Token": t, "User-Agent": UA, Origin: BASE });
const post = (p, t = host) => fetch(BASE + p, { method: "POST", headers: { ...H(t), "Content-Type": "application/json" }, body: "{}" });
// A recording is now saved only when it starts as a video file does, so these made-up parts start as WebM.
const video = (n) => { const b = new Uint8Array(n); b.set(WEBM_HEAD.subarray(0, Math.min(n, WEBM_HEAD.length))); return b; };
const put = (p, bytes, t = host) => fetch(BASE + p, { method: "PUT", headers: H(t), body: video(bytes) });
const row = (id) => sql(`SELECT status, size, r2_key, parts FROM recordings WHERE id = '${id}'`)[0];
const start = async () => (await post(`/api/rec/${ROOM}/start`)).json();

console.log("The recording API: parts of one size, and a clear answer when a part is wrong");
const s0 = await start();
ok(s0.id && s0.partSize === PART, "starting a recording tells the browser the part size to use (5 MiB)");
let r = await put(`/api/rec/${ROOM}/${s0.id}/1`, 3 * MiB);
let j = await r.json();
ok(r.status === 400 && j.code === "rec_part" && /Reload the meeting/.test(j.error), "a part of the wrong size is refused straight away, with what to do about it");
r = await put(`/api/rec/${ROOM}/${s0.id}/1`, PART + 2 * MiB);
ok(r.status === 413, "a part larger than the part size is refused");
ok((await put(`/api/rec/${ROOM}/${s0.id}/0?last=1`, 1024)).status === 400, "a part number of 0 is refused");
for (const n of [1, 2, 3]) r = await put(`/api/rec/${ROOM}/${s0.id}/${n}`, PART);
ok(r.status === 200, "full parts are accepted");
await put(`/api/rec/${ROOM}/${s0.id}/2`, PART); // the same part again, as a retry after a slow answer sends it
r = await put(`/api/rec/${ROOM}/${s0.id}/4?last=1`, 1 * MiB);
ok(r.status === 200, "a smaller last part is accepted");
r = await post(`/api/rec/${ROOM}/${s0.id}/finish`); j = await r.json();
let rec = row(s0.id);
ok(r.status === 200 && j.status === "ready" && rec.status === "ready", "three full parts and a smaller last part are joined and saved");
ok(rec.size === 3 * PART + MiB, `a part that was sent twice is counted once (${rec.size} bytes)`);
const stored = r2get(rec.r2_key);
ok(stored && stored.length === rec.size, "the saved file in storage is the size the record says");
r = await post(`/api/rec/${ROOM}/${s0.id}/finish`); j = await r.json();
ok(r.status === 200 && j.already === true, "finishing a recording that is already saved is harmless");
r = await put(`/api/rec/${ROOM}/${s0.id}/5?last=1`, 1024); j = await r.json();
ok(r.status === 404 && j.code === "rec_closed", "a part sent after the recording was closed is refused as closed");

const s1 = await start();
await put(`/api/rec/${ROOM}/${s1.id}/1?last=1`, 300 * 1024);
ok((await (await post(`/api/rec/${ROOM}/${s1.id}/finish`)).json()).status === "ready" && row(s1.id).status === "ready", "a very short recording (one small part) is saved");
const s2 = await start();
ok((await (await post(`/api/rec/${ROOM}/${s2.id}/finish`)).json()).status === "empty" && row(s2.id).status === "empty", "a recording stopped before anything was uploaded is recorded as empty, not left open");

console.log("Who may record");
ok((await post(`/api/rec/${ROOM}/start`, member)).status === 403, "only the host can start a recording");
const s3 = await start();
ok((await put(`/api/rec/${ROOM}/${s3.id}/1?last=1`, 1024, member)).status === 403, "only the host can upload recording parts");
ok((await put(`/api/rec/${TOWNHALL}/${s3.id}/1?last=1`, 1024, link(TOWNHALL, "host", "X", "x@kayaksa.com"))).status === 404, "a recording can't be written to from another meeting");
await post(`/api/rec/${ROOM}/${s3.id}/finish`);

// ---------------------------------------------------------------- in a browser, as a host uses it
const browser = await launch();
const errs = [];
const hostPage = async (room) => {
  const p = await joinRoom(browser, room, "host", "Anuj Agarwal", "anuj@kayaksa.com", { errs, before: (p) => fakeScreens(p, { noisy: true }) });
  p.parts = [];
  p.on("request", (q) => { const m = q.url().match(/\/api\/rec\/[^/]+\/([^/]+)\/(\d+)(\?last=1)?$/); if (m && q.method() === "PUT") p.parts.push({ rec: m[1], n: +m[2], last: !!m[3] }); });
  await p.click("#bscr"); await p.waitForSelector(".tile.screen");
  return p;
};
const latest = (room) => sql(`SELECT id, status, size, r2_key FROM recordings WHERE meeting_id = '${room}' ORDER BY started_at DESC LIMIT 1`)[0];
const until = async (fn, ms, every = 1500) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(every); } };

console.log("A recording long enough to need several parts");
{
  const R = newMeeting("meeting", 0);
  const p = await hostPage(R);
  await p.click("#brec"); await p.waitForSelector("#recpill:not([hidden])");
  // Busy video fills a 5 MiB part roughly every 15 seconds: wait for two full parts, then stop.
  await until(() => p.parts.filter((x) => !x.last).length >= 2, 90_000, 500);
  await p.click("#brec");
  await p.waitForFunction(() => [...document.querySelectorAll(".kt")].some((t) => /Recording saved|NOT saved|not saved/i.test(t.textContent)), null, { timeout: 60000 }).catch(() => {});
  const said = (await toasts(p)).filter((x) => /ecording/.test(x));
  const rec = latest(R);
  // Sizes as the server received them (a browser test can't read the size of a part cut from a larger blob).
  const got = JSON.parse(row(rec.id).parts).sort((a, b) => a.partNumber - b.partNumber);
  const full = got.slice(0, -1), tail = got.at(-1);
  note(`parts received: ${got.map((x) => (x.size / MiB).toFixed(2)).join(" / ")} MiB; the host was told: ${JSON.stringify(said.slice(-1))}`);
  ok(full.length >= 2 && full.every((x) => x.size === PART), "every part except the last is exactly 5 MiB");
  ok(p.parts.filter((x) => x.last).length === 1 && p.parts.at(-1).last && tail.size <= PART && tail.partNumber === full.length + 1, "what is left over goes up once, as the last part");
  ok(rec.status === "ready" && rec.size === got.reduce((a, x) => a + x.size, 0), "the recording is saved, whole");
  ok(said.some((x) => /Recording saved/.test(x)), "the host is told it was saved");
  const file = r2get(rec.r2_key);
  ok(file && file.length === rec.size && file.readUInt32BE(0) === 0x1a45dfa3, "the saved file is a WebM video of the recorded size");
  await p.context().close();
}

console.log("The host ends the meeting for everyone while recording");
{
  const R = newMeeting("meeting", 0);
  const p = await hostPage(R);
  await p.click("#brec"); await p.waitForSelector("#recpill:not([hidden])");
  await sleep(9000);
  const id = latest(R).id;
  await p.click("#bleave"); await p.click("text=End the meeting for everyone");
  await p.waitForSelector("text=The meeting was ended");
  const rec = await until(() => { const x = row(id); return x.status !== "recording" ? x : null; }, 30_000);
  note(`after ending for everyone: ${JSON.stringify({ status: rec?.status, size: rec?.size })}; parts uploaded: ${p.parts.length}`);
  ok(rec?.status === "ready" && rec.size > 0, "ending the meeting for everyone saves the recording");
  await p.context().close();
}

console.log("The host's browser goes away while recording");
{
  const R = newMeeting("meeting", 0);
  const p = await hostPage(R);
  const other = await joinRoom(browser, R, "member", "Ria Mehta", "ria@kayaksa.com", { errs });
  await p.click("#brec"); await p.waitForSelector("#recpill:not([hidden])");
  await other.waitForSelector("#recpill:not([hidden])");
  ok(true, "(setup) everyone sees the Recording notice");
  // Leaving while a recording is running asks first.
  let asked = "";
  p.once("dialog", (d) => { asked = d.type(); d.dismiss().catch(() => {}); });
  await p.close({ runBeforeUnload: true }); await sleep(1200);
  ok(asked === "beforeunload" && !p.isClosed(), "closing the tab while recording asks the host to confirm first");
  await until(() => p.parts.filter((x) => !x.last).length >= 1, 60_000, 500);
  const id = latest(R).id, uploaded = p.parts.filter((x) => !x.last).length;
  await p.context().close(); // the browser is gone: nothing more is sent, no goodbye
  const rec = await until(() => { const x = row(id); return x.status !== "recording" ? x : null; }, 40_000);
  note(`after the host's browser went: ${JSON.stringify({ status: rec?.status, size: rec?.size })}; full parts uploaded before that: ${uploaded}`);
  ok(uploaded >= 1, "(setup) at least one part had been uploaded");
  ok(rec?.status === "ready" && rec.size >= uploaded * PART, "what had been uploaded is kept as a recording");
  ok(await other.waitForSelector("#recpill", { state: "hidden", timeout: 15000 }).then(() => true).catch(() => false), "the Recording notice goes away for everyone else");
  const log = sql(`SELECT detail FROM audit_log WHERE action = 'meet.recording_closed' ORDER BY id DESC LIMIT 1`)[0];
  ok(log && JSON.parse(log.detail).recording === id, "closing it for the host is written to the audit log");
  await other.context().close();
}

console.log("script errors:", errs.slice(0, 6));
ok(errs.length === 0, "no script errors");
await browser.close();
process.exit(summary());
