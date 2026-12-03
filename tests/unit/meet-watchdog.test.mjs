// Unit tests for the Meet connection watchdog (apps/meet/public/assets/watchdog.js): every limit it keeps,
// the order of the repairs, who leads them, when it stops, and when it pauses camera video. The watchdog is
// a set of pure functions, so time here is just a number. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";

const W = await import(new URL("../../apps/meet/public/assets/watchdog.js", import.meta.url).href);
const L = W.LIMITS;

/** Plays one connection through time: `state` may change between looks. Returns every action with its time. */
function play(w, { from = 0, until, state, lead = true, relay = false, online = true, signalling = true, rand = 0.5, every = 1000 }) {
  const actions = [];
  for (let now = from; now <= until; now += every) {
    const s = typeof state === "function" ? state(now) : state;
    const r = W.step(w, { now, state: s, lead, relay, online: typeof online === "function" ? online(now) : online, signalling: typeof signalling === "function" ? signalling(now) : signalling, rand });
    w = r.w;
    if (r.action) actions.push({ at: now, ...r.action });
  }
  return { w, actions };
}
const kinds = (a) => a.map((x) => (x.do === "rebuild" && x.relayOnly ? "relay" : x.do));

// ---------------------------------------------------------------- the limits themselves
test("limits: every limit is a positive number, and the room looks once a second", () => {
  for (const [k, v] of Object.entries(L)) assert.ok(typeof v === "number" && v > 0, k);
  assert.equal(L.tickMs, 1000);
  assert.ok(Object.isFrozen(L));
});
test("limits: the watchdog stops within about 70 seconds of a connection getting stuck", () => {
  assert.equal(W.giveUpWithin(L, true), L.connectMs + 4 * L.attemptMs + 1250 + 2500 + 5000);
  assert.ok(W.giveUpWithin(L, true) <= 70_000);
  assert.equal(W.giveUpWithin(L, false), W.giveUpWithin(L, true) + L.followerMs);
});
test("backoff: doubles from one second, never more than the cap, a quarter either way", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 9].map((n) => W.backoff(n)), [1000, 2000, 4000, 8000, 8000, 8000]);
  assert.equal(W.backoff(1, 0), 750);
  assert.equal(W.backoff(1, 1), 1250);
  assert.equal(W.backoff(4, 1), 10_000);
  for (let i = 0; i < 200; i++) { const b = W.backoff(3, Math.random()); assert.ok(b >= 3000 && b <= 5000, String(b)); }
  assert.equal(W.backoff(2, 7), 2500, "a jitter outside 0 to 1 is kept inside it");
});
test("states: what each connection state means to the watchdog", () => {
  assert.deepEqual(["none", "new", "connecting", "connected", "disconnected", "failed", "closed", "idle"].map(W.classOf), ["starting", "starting", "starting", "up", "shaky", "down", "down", "idle"]);
  assert.equal(W.patience("starting"), L.connectMs);
  assert.equal(W.patience("shaky"), L.disconnectedMs);
  assert.equal(W.patience("down"), 0);
});

// ---------------------------------------------------------------- the ladder
test("ladder: restart, then rebuild, then the relay only when the server offered one", () => {
  assert.deepEqual([1, 2, 3, 4].map((n) => W.ladder(n, { relay: true })), [{ do: "restart" }, { do: "rebuild", relayOnly: false }, { do: "rebuild", relayOnly: true }, { do: "rebuild", relayOnly: true }]);
  assert.deepEqual([1, 2, 3, 4].map((n) => W.ladder(n, { relay: false })), [{ do: "restart" }, { do: "rebuild", relayOnly: false }, { do: "rebuild", relayOnly: false }, { do: "rebuild", relayOnly: false }]);
  assert.deepEqual(W.ladder(1, { relay: true, canRestart: false }), { do: "rebuild", relayOnly: false }, "nothing to restart: a new connection straight away");
});

// ---------------------------------------------------------------- stuck in each state
test("a connection that connects in time is left alone", () => {
  const { actions, w } = play(W.watch(0), { until: 120_000, state: (t) => (t < 3000 ? "new" : t < 5000 ? "connecting" : "connected") });
  assert.deepEqual(actions, []);
  assert.equal(w.phase, "ok");
});
test("stuck in 'new': the leader restarts at 12 seconds, not before", () => {
  const { actions } = play(W.watch(0), { until: 13_000, state: "new" });
  assert.deepEqual(actions, [{ at: L.connectMs, do: "restart", n: 1 }]);
});
test("stuck in 'connecting', or with no connection yet, counts from the start, not from the change of state", () => {
  const { actions } = play(W.watch(0), { until: 13_000, state: (t) => (t < 4000 ? "none" : t < 8000 ? "new" : "connecting") });
  assert.deepEqual(actions.map((a) => a.at), [L.connectMs]);
});
test("'disconnected' is left alone for 4 seconds: a connection that recovers by itself is not touched", () => {
  const blip = play(W.watch(0), { until: 60_000, state: (t) => (t < 20_000 ? "connected" : t < 23_000 ? "disconnected" : "connected") });
  assert.deepEqual(blip.actions, []);
  const stuck = play(W.watch(0), { until: 25_000, state: (t) => (t < 20_000 ? "connected" : "disconnected") });
  assert.deepEqual(stuck.actions, [{ at: 20_000 + L.disconnectedMs, do: "restart", n: 1 }]);
});
test("'failed' is acted on at once", () => {
  const { actions } = play(W.watch(0), { until: 21_000, state: (t) => (t < 20_000 ? "connected" : "failed") });
  assert.deepEqual(actions, [{ at: 20_000, do: "restart", n: 1 }]);
});
test("closed underneath the page: nothing to restart, so a new connection at once", () => {
  const { actions } = play(W.watch(0), { until: 21_000, state: (t) => (t < 20_000 ? "connected" : "closed") });
  assert.deepEqual(actions, [{ at: 20_000, do: "rebuild", relayOnly: false, n: 1 }]);
});
test("a connection with nothing to send or receive is not a fault", () => {
  const { actions, w } = play(W.watch(0), { until: 300_000, state: "idle" });
  assert.deepEqual(actions, []);
  assert.equal(w.phase, "ok");
});

// ---------------------------------------------------------------- bounded attempts
test("nothing works: four repairs in order, each given 12 seconds and a growing pause, then it stops for good", () => {
  const { actions, w } = play(W.watch(0), { until: 600_000, state: "new", relay: true });
  assert.deepEqual(kinds(actions), ["restart", "rebuild", "relay", "relay", "giveUp"]);
  assert.deepEqual(actions.map((a) => a.at), [12_000, 25_000, 39_000, 55_000, 67_000]);
  assert.equal(w.phase, "gaveUp");
  assert.equal(actions.at(-1).attempts, L.attempts);
  assert.ok(actions.at(-1).at <= W.giveUpWithin(L, true));
});
test("no relay offered: the relay is never asked for", () => {
  const { actions } = play(W.watch(0), { until: 600_000, state: "new", relay: false });
  assert.deepEqual(kinds(actions), ["restart", "rebuild", "rebuild", "rebuild", "giveUp"]);
  assert.ok(actions.every((a) => !a.relayOnly));
});
test("after stopping, nothing more happens however long it is left", () => {
  const first = play(W.watch(0), { until: 100_000, state: "failed" });
  const later = play(first.w, { from: 101_000, until: 3_600_000, state: "failed", every: 5000 });
  assert.deepEqual(later.actions, []);
});
test("jitter moves the pauses, never the number of attempts", () => {
  for (const rand of [0, 0.3, 1]) {
    const { actions } = play(W.watch(0), { until: 600_000, state: "new", rand, every: 250 });
    assert.equal(actions.filter((a) => a.do !== "giveUp").length, L.attempts);
    assert.ok(actions.at(-1).at <= W.giveUpWithin(L, true), `${rand}: ${actions.at(-1).at}`);
  }
});
test("a connection that keeps dropping moves up the ladder instead of restarting for ever", () => {
  // up for 5 s after each repair, then failed again: the count is kept until it has been steady for 30 s
  let up = 0;
  let w = W.watch(0); const seen = [];
  let state = "connected";
  for (let now = 0; now <= 200_000; now += 1000) {
    if (state === "connected" && now >= 10_000 && now - up >= 5000) state = "failed";
    const r = W.step(w, { now, state, lead: true, relay: false, online: true, signalling: true, rand: 0.5 });
    w = r.w;
    if (r.action) { seen.push(r.action.do); if (r.action.do === "restart" || r.action.do === "rebuild") { state = "connected"; up = now + 1000; } }
  }
  assert.deepEqual(seen.filter((d) => d !== "recovered"), ["restart", "rebuild", "rebuild", "rebuild", "giveUp"]);
});
test("steady for 30 seconds: the next trouble starts again from a restart", () => {
  const a = play(W.watch(0), { until: 60_000, state: (t) => (t < 10_000 ? "connected" : t < 11_000 ? "failed" : "connected") });
  assert.deepEqual(kinds(a.actions), ["restart", "recovered"]);
  assert.equal(a.w.attempts, 0);
  const b = play(a.w, { from: 61_000, until: 62_000, state: "failed" });
  assert.deepEqual(kinds(b.actions), ["restart"]);
});

// ---------------------------------------------------------------- recovery
test("recovered: said once, with how many repairs it took", () => {
  const { actions, w } = play(W.watch(0), { until: 40_000, state: (t) => (t < 13_000 ? "new" : "connected") });
  assert.deepEqual(actions, [{ at: 12_000, do: "restart", n: 1 }, { at: 13_000, do: "recovered", attempts: 1, audioOnly: false }]);
  assert.equal(w.phase, "ok");
});
test("recovered after three repairs or more: sound only at first", () => {
  const { actions } = play(W.watch(0), { until: 50_000, state: (t) => (t < 40_000 ? "new" : "connected") });
  assert.deepEqual(actions.at(-1), { at: 40_000, do: "recovered", attempts: 3, audioOnly: true });
});
test("recovered after it had stopped: the other person's repair worked", () => {
  const first = play(W.watch(0), { until: 100_000, state: "new" });
  assert.equal(first.w.phase, "gaveUp");
  const r = W.step(first.w, { now: 101_000, state: "connected", lead: true, relay: false, online: true, signalling: true, rand: 0.5 });
  assert.equal(r.action.do, "recovered");
  assert.equal(r.w.phase, "ok");
});

// ---------------------------------------------------------------- who leads
test("the other person waits 5 seconds longer at every step, and acts only if the leader has not", () => {
  const { actions } = play(W.watch(0), { until: 600_000, state: "new", lead: false });
  assert.deepEqual(kinds(actions), ["restart", "rebuild", "rebuild", "rebuild", "giveUp"]);
  assert.equal(actions[0].at, L.connectMs + L.followerMs);
  assert.ok(actions.at(-1).at <= W.giveUpWithin(L, false) + 4 * L.followerMs);
});
test("the other person shows 'repairing' as soon as the leader would begin", () => {
  const { w, actions } = play(W.watch(0), { until: 13_000, state: "new", lead: false });
  assert.equal(w.phase, "repairing");
  assert.deepEqual(actions, []);
});
test("told of the leader's repairs, the other person counts them and never acts", () => {
  let w = W.watch(0); const mine = [];
  const told = { 12_000: 1, 25_000: 2, 39_000: 3, 55_000: 4 };
  for (let now = 0; now <= 200_000; now += 1000) {
    if (told[now]) w = W.heard(w, { now, n: told[now] });
    const r = W.step(w, { now, state: "new", lead: false, relay: true, online: true, signalling: true, rand: 0.5 });
    w = r.w; if (r.action) mine.push({ at: now, ...r.action });
  }
  assert.deepEqual(mine, [{ at: 55_000 + L.attemptMs + L.followerMs, do: "giveUp", attempts: 4 }]);
});
test("heard: a count from the other person is kept between 1 and the limit", () => {
  assert.equal(W.heard(W.watch(0), { now: 0, n: 9999 }).attempts, L.attempts);
  assert.equal(W.heard(W.watch(0), { now: 0, n: -3 }).attempts, 1);
  assert.equal(W.heard(W.watch(0), { now: 0, n: "x" }).attempts, 1);
});
test("heard while connected: counted, but the connection is not marked as being repaired", () => {
  const up = play(W.watch(0), { until: 5000, state: "connected" }).w;
  const w = W.heard(up, { now: 6000, n: 1 });
  assert.equal(w.phase, "ok");
  assert.equal(w.attempts, 1);
});
test("heard after stopping: the other person is trying again, so wait for them", () => {
  const stopped = play(W.watch(0), { until: 100_000, state: "new" }).w;
  const w = W.heard(stopped, { now: 200_000, n: 1 });
  assert.equal(w.phase, "repairing");
  assert.equal(w.attempts, 1);
  assert.equal(W.step(w, { now: 201_000, state: "new", lead: true, relay: false, online: true, signalling: true, rand: 0.5 }).action, null);
});

// ---------------------------------------------------------------- offline, signalling down, asleep
test("offline: nothing is tried and no attempt is used up; the clock carries on from where it stopped", () => {
  const { actions, w } = play(W.watch(0), { until: 300_000, state: "new", online: (t) => t < 5000 || t >= 200_000 });
  assert.equal(actions[0].at, 200_000 + L.connectMs - 5000); // 4 seconds had been counted before going offline (looks are a second apart)
  assert.ok(actions.every((a) => a.at >= 200_000));
  assert.equal(w.phase, "gaveUp");
  const whileOff = play(W.watch(0), { until: 199_000, state: "failed", online: (t) => t < 5000 });
  assert.deepEqual(whileOff.actions.filter((a) => a.at > 5000), []);
});
test("signalling down: repairs wait for it (they are agreed over it)", () => {
  const { actions } = play(W.watch(0), { until: 100_000, state: "failed", signalling: (t) => t >= 60_000 });
  assert.equal(actions[0].at, 60_000);
});
test("the page was asleep: the time asleep is not counted against the connection", () => {
  let w = W.step(W.watch(0), { now: 1000, state: "new", lead: true, relay: false, online: true, signalling: true, rand: 0.5 }).w;
  const woke = W.step(w, { now: 3_600_000, state: "new", lead: true, relay: false, online: true, signalling: true, rand: 0.5 });
  assert.equal(woke.action, null);
  const { actions } = play(woke.w, { from: 3_601_000, until: 3_620_000, state: "new" });
  assert.deepEqual(actions.map((a) => a.at), [3_600_000 + L.connectMs - 1000]);
});

// ---------------------------------------------------------------- try again
test("kick after stopping: a new connection at once, whoever leads, then the ladder again and a second stop", () => {
  const stopped = play(W.watch(0), { until: 100_000, state: "new", lead: false, relay: true }).w;
  const { actions, w } = play(W.kick(stopped, 200_000), { from: 200_000, until: 600_000, state: "new", lead: false, relay: true });
  assert.deepEqual(actions[0], { at: 200_000, do: "rebuild", relayOnly: false, n: 1 });
  assert.deepEqual(kinds(actions), ["rebuild", "rebuild", "relay", "relay", "giveUp"]);
  assert.equal(w.phase, "gaveUp");
});
test("kick after the page was asleep: the repair is not pushed back by the time asleep", () => {
  const w = play(W.watch(0), { until: 3000, state: "connected" }).w;
  const woke = W.kick(W.step(w, { now: 3_600_000, state: "failed", lead: false, relay: false, online: true, signalling: true, rand: 0.5 }).w, 3_600_000);
  assert.deepEqual(W.step(woke, { now: 3_600_000, state: "failed", lead: false, relay: false, online: true, signalling: true, rand: 0.5 }).action, { do: "restart", n: 1 });
});
test("kick on a connection nothing has been tried on yet: a restart first", () => {
  const w = play(W.watch(0), { until: 3000, state: "disconnected" }).w;
  const r = W.step(W.kick(w, 4000), { now: 4000, state: "disconnected", lead: false, relay: false, online: true, signalling: true, rand: 0.5 });
  assert.deepEqual(r.action, { do: "restart", n: 1 });
});
test("kick leaves a healthy or idle connection alone", () => {
  const up = play(W.watch(0), { until: 5000, state: "connected" }).w;
  assert.deepEqual(W.kick(up, 6000), up);
  const idle = play(W.watch(0), { until: 5000, state: "idle" }).w;
  assert.deepEqual(W.kick(idle, 6000), idle);
});
test("step and kick never change the watch they were given", () => {
  const w = Object.freeze(W.watch(0));
  W.step(w, { now: 50_000, state: "failed", lead: true, relay: true, online: true, signalling: true, rand: 0.5 });
  W.kick(w, 1); W.heard(w, { now: 1, n: 2 });
  assert.deepEqual(w, W.watch(0));
});

// ---------------------------------------------------------------- the meeting's own connection
test("signalling: a check is sent when a repair begins and nothing has been heard for 5 seconds", () => {
  const base = { open: true, probeAt: 0, gap: 1000 };
  assert.equal(W.socket({ ...base, now: 10_000, heardAt: 9000, want: true }), null);
  assert.equal(W.socket({ ...base, now: 10_000, heardAt: 5000, want: true }), "probe");
  assert.equal(W.socket({ ...base, now: 10_000, heardAt: 1000, want: false }), null);
});
test("signalling: no reply to a check within 10 seconds means the connection is lost", () => {
  const base = { open: true, heardAt: 1000, want: true, gap: 1000 };
  assert.equal(W.socket({ ...base, now: 10_000, probeAt: 5000 }), null);
  assert.equal(W.socket({ ...base, now: 15_000, probeAt: 5000 }), "lost");
  assert.equal(W.socket({ ...base, now: 8000, probeAt: 5000, heardAt: 5001 }), null, "something arrived after the check: it is alive");
  assert.equal(W.socket({ ...base, now: 15_000, probeAt: 5000, open: false }), null, "already closed: the usual reconnection deals with it");
});
test("signalling: after the page was asleep, an old unanswered check proves nothing, so check again", () => {
  assert.equal(W.socket({ now: 3_600_000, open: true, heardAt: 1000, probeAt: 2000, want: false, gap: 3_590_000 }), "probe");
});

// ---------------------------------------------------------------- sound only
const vplay = (v, { from = 0, until, up = true, cam = true, kbps = 800 }) => {
  const actions = [];
  for (let now = from; now <= until; now += 1000) {
    const r = W.video(v, { now, up: typeof up === "function" ? up(now) : up, cam, kbps: typeof kbps === "function" ? kbps(now) : kbps });
    v = r.v; if (r.action) actions.push({ at: now, do: r.action });
  }
  return { v, actions };
};
test("video: left alone while there is room to send it", () => {
  assert.deepEqual(vplay(W.videoWatch(), { until: 600_000, kbps: 500 }).actions, []);
  assert.deepEqual(vplay(W.videoWatch(), { until: 600_000, kbps: null }).actions, [], "no estimate is not starvation");
});
test("video: starved for 12 seconds, it is paused; a shorter dip is ignored", () => {
  const dip = vplay(W.videoWatch(), { until: 60_000, kbps: (t) => (t >= 10_000 && t < 20_000 ? 50 : 800) });
  assert.deepEqual(dip.actions, []);
  const starved = vplay(W.videoWatch(), { until: 23_000, kbps: (t) => (t >= 10_000 ? 50 : 800) });
  assert.deepEqual(starved.actions, [{ at: 10_000 + L.starvedMs, do: "pause" }]);
  assert.equal(starved.v.why, "starved");
});
test("video: with the camera off there is nothing to pause", () => {
  assert.deepEqual(vplay(W.videoWatch(), { until: 120_000, cam: false, kbps: 10 }).actions, []);
});
test("video: paused after repeated repairs, it comes back after 15 steady seconds", () => {
  const v = W.pauseVideo(W.videoWatch(), 5000, "repairs");
  assert.equal(v.paused, true);
  const { actions } = vplay(v, { from: 5000, until: 60_000 });
  assert.deepEqual(actions, [{ at: 5000 + L.restoreMs, do: "resume" }]);
});
test("video: the steady time starts again if the connection drops while paused", () => {
  const v = W.pauseVideo(W.videoWatch(), 0, "repairs");
  const { actions } = vplay(v, { until: 80_000, up: (t) => t < 10_000 || t >= 30_000 });
  assert.deepEqual(actions, [{ at: 30_000 + L.restoreMs, do: "resume" }]);
});
test("video: each relapse doubles the wait, up to two minutes", () => {
  let v = W.videoWatch(), now = 0; const waits = [];
  for (let i = 0; i < 6; i++) {
    v = W.pauseVideo(v, now, "starved"); waits.push(v.wait);
    const r = vplay(v, { from: now, until: now + 200_000 }); // it comes back after the wait …
    assert.deepEqual(r.actions, [{ at: now + v.wait, do: "resume" }]);
    v = r.v; now = r.actions[0].at + 5000;                   // … and is starved again 5 seconds later
  }
  assert.deepEqual(waits, [15_000, 30_000, 60_000, 120_000, 120_000, 120_000]);
});
test("video: a pause long after the last one starts from the short wait again", () => {
  const v = { ...W.videoWatch(), onSince: 1000, wait: 120_000 };
  assert.equal(W.pauseVideo(v, 1000 + L.relapseMs + 1, "starved").wait, L.restoreMs);
  assert.equal(W.pauseVideo(v, 2000, "starved").wait, L.restoreCapMs);
});
test("video: pausing twice changes nothing", () => {
  const v = W.pauseVideo(W.videoWatch(), 1000, "repairs");
  assert.deepEqual(W.pauseVideo(v, 9000, "starved"), v);
});
