// Measurements on recordings that take too long, or mean too little as pass or fail, to be in the suites.
// Not run by `npm run e2e`. It needs a local Meet worker: start one and leave it up with
//   npm run e2e -- meet --keep
// then, in another terminal, with the MEET_URL, MEET_KEY, MEET_CONFIG and MEET_STATE that prints:
//
//   node tests/e2e/meet-recording-lab.mjs kills 10            how much is lost when the host's browser is killed:
//                                                             10 recordings, static and busy in turn, killed at
//                                                             different moments; every measurement, worst and median
//   node tests/e2e/meet-recording-lab.mjs kills 4 7           the same for recordings 7 to 10 only (after an interruption)
//   node tests/e2e/meet-recording-lab.mjs length 1800         one recording of 1,800 seconds (30 minutes) of active
//   node tests/e2e/meet-recording-lab.mjs length 3600 static  video (or of a static screen), stopped, checked and played
//
// (REC_LAB="kills 10" in the environment does the same as the arguments.) Each measurement is also added, as
// it is taken, to the file named in REC_LAB_OUT (one JSON line each), so a run that is cut short keeps what
// it measured. Local use only: the storage is the local emulation, the "network" is this machine, and the
// browser is headless Chromium.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { launch, newMeeting, r2get, ok, note, summary, sleep } from "./lib/meet.mjs";
import { MiB, PART, checksumOf, checksumOfFile, r2file, recRow, closed, ownBrowser, recordedMs, recordingHost, startRec, stopRec, player, play, played, stored } from "./lib/recording.mjs";

const [mode = "kills", arg = "", scene0 = "busy"] = (process.env.REC_LAB || process.argv.slice(2).join(" ")).trim().split(/\s+/).filter((x) => !x.includes("/"));
const browser = await launch();
const tv = await player(browser);

if (mode === "kills") {
  const n = Math.max(1, Number(arg) || 10), first = Math.max(1, Number(scene0) || 1);
  console.log(`Loss when the host's browser is killed: ${n} recordings, from number ${first}`);
  const runs = [];
  for (let i = first - 1; i < first - 1 + n; i++) {
    const scene = i % 2 ? "busy" : "static";
    // Killed at a different moment each time, and anywhere within the two seconds between checkpoints.
    const after = [9, 26, 13, 34, 17, 21, 11, 29, 15, 23][i % 10] * 1000 + Math.floor(Math.random() * 2000);
    const R = newMeeting("meeting", 0, `Lab kill ${i + 1}`);
    const own = await ownBrowser();
    const p = await recordingHost(own.browser, R, { scene });
    const id = await startRec(p);
    await sleep(after);
    const parts = p.puts.filter((u) => u.kind === "part" && u.status === 200).length, tails = p.puts.filter((u) => u.kind === "tail" && u.status === 200).length;
    const recorded = (await recordedMs(p)) / 1000;
    await own.kill();
    const rec = await closed(id, 60_000);
    const file = rec?.status === "ready" ? r2get(rec.r2_key) : null;
    const x = file ? await play(tv, file, "video/webm") : { seconds: 0, ended: false, error: `not saved (${rec?.status})`, width: 0, picture: 0 };
    const lost = recorded - x.seconds;
    runs.push({ i: i + 1, scene, recorded, playable: x.seconds, lost, parts, tails, size: rec?.size || 0, status: rec?.status || "", ended: x.ended, error: x.error || "" });
    if (process.env.REC_LAB_OUT) fs.appendFileSync(process.env.REC_LAB_OUT, JSON.stringify({ at: new Date().toISOString(), ...runs.at(-1) }) + "\n");
    ok(rec?.status === "ready" && x.ended && !x.error && x.width === 1280 && x.picture > 30 && rec.checksum === checksumOf(file), `${String(i + 1).padStart(2)}. ${scene.padEnd(6)} killed after ${recorded.toFixed(2)} s: ${x.seconds.toFixed(2)} s play back, ${lost.toFixed(2)} s lost (${parts} part(s) and ${tails} checkpoints had gone up; ${(rec?.size / MiB || 0).toFixed(2)} MiB saved)${x.error ? " " + x.error : ""}`);
  }
  const by = (list) => { const s = list.map((r) => r.lost).sort((a, b) => a - b); return s.length ? { worst: s.at(-1), median: s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2, best: s[0] } : null; };
  const all = by(runs);
  for (const [name, list] of [["all", runs], ["static", runs.filter((r) => r.scene === "static")], ["busy", runs.filter((r) => r.scene === "busy")]]) { const b = by(list); if (b) note(`${name.padEnd(6)} ${list.length} recordings: worst ${b.worst.toFixed(2)} s, median ${b.median.toFixed(2)} s, least ${b.best.toFixed(2)} s lost`); }
  ok(all.worst <= 5, `the worst loss is within the 5-second target (${all.worst.toFixed(2)} s)`);
  const left = await stored("rec-tail/");
  if (left) ok(left.length === 0, `no checkpoint object is left in storage (${left.length})`);
} else if (mode === "length") {
  const secs = Math.max(5, Number(arg) || 60), scene = scene0 === "static" ? "static" : "busy";
  console.log(`One recording of ${secs} seconds (${scene})`);
  const R = newMeeting("meeting", 0, `Lab ${secs} s`);
  const p = await recordingHost(browser, R, { scene });
  const id = await startRec(p);
  for (let t = 0; t < secs; t += 30) { await sleep(Math.min(30, secs - t) * 1000); note(`${Math.min(secs, t + 30)} s: Recording ${(await p.textContent("#recstat").catch(() => "")).trim()}; ${p.puts.filter((u) => u.kind === "part").length} parts and ${p.puts.filter((u) => u.kind === "tail").length} checkpoints sent, ${p.puts.filter((u) => u.status !== 200).length} not accepted first time`); }
  const recorded = (await recordedMs(p)) / 1000;
  const said = await stopRec(p, 300_000);
  const rec = recRow(id);
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "meet-rec-")), "recording.webm");
  const got = r2file(rec.r2_key, tmp);
  const sizes = JSON.parse(rec.parts).map((x) => x.size);
  ok(rec.status === "ready" && rec.complete === 1 && rec.ended_how === "stopped" && rec.container === "webm", `saved whole: ${(rec.size / MiB).toFixed(1)} MiB in ${sizes.length} parts (“${said}”)`);
  ok(sizes.slice(0, -1).every((x) => x === PART) && sizes.at(-1) <= PART, "every part except the last is exactly 5 MiB");
  ok(got && fs.statSync(tmp).size === rec.size && checksumOfFile(tmp) === rec.checksum, "the stored file has the size and the checksum its row carries");
  const x = got ? await play(tv, { path: tmp }, "video/webm") : { seconds: 0, ended: false, error: "no file" };
  ok(x.ended && !x.error && x.width === 1280 && x.picture > 30 && Math.abs(x.seconds - recorded) < 5, `it plays in a browser from start to end: ${played(x)} of ${recorded.toFixed(1)} s recorded`);
  const left = await stored(`rec-tail/${R}/`);
  if (left) ok(left.length === 0, "no checkpoint object is left in storage");
  fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  await p.context().close();
} else { console.error("Say what to measure: kills <how many>, or length <seconds> [busy|static]."); process.exitCode = 2; }

await browser.close();
process.exit(process.exitCode || summary());
