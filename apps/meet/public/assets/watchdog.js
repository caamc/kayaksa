// Meet by Kayak: the connection watchdog. It decides; it does nothing itself.
//
// A media connection can get stuck where the browser will not help: "new" or "connecting" for ever (a
// firewall, a lost message), "disconnected" (the network changed), "failed", or closed underneath the page.
// The meeting room (meet.js) looks at every connection once a second and asks step() what to do about it.
// The answer is one rung of a short ladder, tried in order, each given time to work:
//
//   1  restart   find a new network path on the same connection (an ICE restart)
//   2  rebuild   a new connection for this one person, with fresh servers (relay passwords last an hour)
//   3+ rebuild   the same through Kayak's relay only, when the server offered a relay; otherwise as rung 2
//   then stop    say so, and try again only when the network changes or the person asks
//
// Of the two people on a connection, one leads the repairs (the one who started the connection); the other
// waits a little longer and steps in only if nothing has happened. Each tells the other what it is trying, so
// both count the same attempts and both stop together.
//
// Nothing here touches the page, a timer or WebRTC: every function takes what it needs to know, including
// the time, and returns its answer. That is what lets tests/unit/meet-watchdog.test.mjs check every limit.

/** Every limit the watchdog keeps, in one place. Times are milliseconds. */
export const LIMITS = Object.freeze({
  tickMs: 1000,            // how often the room looks at its connections (one timer for the whole room)
  connectMs: 12_000,       // "new" or "connecting" (or no connection yet) may last this long
  disconnectedMs: 4_000,   // "disconnected" is left alone this long: browsers often recover by themselves
  attemptMs: 12_000,       // how long one repair is given to work before the next is tried
  followerMs: 5_000,       // how much longer the person who does not lead waits before acting themself
  attempts: 4,             // repairs tried before stopping
  relayFrom: 3,            // from this attempt on, through the relay only (when there is one)
  backoffBaseMs: 1_000,    // the pause after a failed repair: 1 s, 2 s, 4 s … never more than the cap,
  backoffCapMs: 8_000,
  jitter: 0.25,            // … and a quarter either way, so a room does not retry in step
  healthyMs: 30_000,       // connected this long: the count of attempts starts again from nothing
  suspendMs: 5_000,        // a gap this long between two looks means the page was asleep; that time is not counted
  statsMs: 4_000,          // connection statistics are read no more often than this
  iceReuseMs: 60_000,      // servers fetched this recently are fresh enough for another repair
  iceTimeoutMs: 4_000,     // how long to wait for fresh servers before carrying on with the ones in hand
  socketQuietMs: 5_000,    // signalling: nothing heard for this long when a repair begins, so check it
  socketProbeMs: 10_000,   // signalling: no reply to a check within this long, so reconnect
  audioOnlyAfter: 3,       // a connection that needed this many repairs comes back with sound only at first
  starvedKbps: 120,        // room to send below this …
  starvedMs: 12_000,       // … for this long: stop sending camera video to that person, keep the sound
  restoreMs: 15_000,       // video comes back after the connection has been steady this long
  restoreCapMs: 120_000,   // each relapse doubles that wait, up to this
  relapseMs: 120_000,      // video paused again this soon after coming back counts as a relapse
});

// What a connection state means to the watchdog. "none": no connection object yet. "idle": a connection with
// nothing to send or receive on either side (two screens with no camera or microphone), which never connects
// and is not a fault.
const CLASS = { none: "starting", new: "starting", connecting: "starting", checking: "starting", connected: "up", completed: "up", disconnected: "shaky", failed: "down", closed: "down", idle: "idle" };
export const classOf = (state) => CLASS[state] || "starting";

/** A new watch on one connection. */
export const watch = (now) => ({ phase: "ok", cls: "starting", since: now, at: now, attempts: 0, due: 0, upSince: 0, again: false, urgent: false });

/** How long a kind of trouble is left alone before repairs begin (for the person who leads). */
export const patience = (cls, L = LIMITS) => (cls === "starting" ? L.connectMs : cls === "shaky" ? L.disconnectedMs : 0);

/** The pause after failed repair number n. `rand` is a number from 0 to 1 (0.5 gives no jitter). */
export function backoff(n, rand = 0.5, L = LIMITS) {
  const base = Math.min(L.backoffCapMs, L.backoffBaseMs * 2 ** Math.max(0, n - 1));
  return Math.round(base * (1 - L.jitter + 2 * L.jitter * Math.min(1, Math.max(0, rand))));
}

/** The rung for repair number n. `relay`: the server offered a relay. `canRestart`: there is a connection to restart. */
export function ladder(n, { relay = false, canRestart = true } = {}, L = LIMITS) {
  if (n === 1 && canRestart) return { do: "restart" };
  return { do: "rebuild", relayOnly: !!relay && n >= L.relayFrom };
}

/** The longest a connection can go from getting stuck to the watchdog stopping, for the person who leads
 *  and (5 s later) the other. Used in what people are told, and by the tests. */
export function giveUpWithin(L = LIMITS, lead = true) {
  let ms = L.connectMs + L.attempts * L.attemptMs;
  for (let n = 1; n < L.attempts; n++) ms += backoff(n, 1, L);
  return ms + (lead ? 0 : L.followerMs);
}

/**
 * One look at one connection.
 *   w: its watch (from watch(), or the `w` this returned last time)
 *   o: { now, state, lead, relay, online, signalling, rand }
 *      state       the connection's state, or "none" / "idle" (see above)
 *      lead        this person leads the repairs on this connection
 *      relay       the server offered a relay
 *      online      the browser says there is a network
 *      signalling  the meeting's own connection to Kayak is open (repairs are agreed over it)
 * Returns { w, action }. action is null, or one of
 *   { do: "restart", n }   { do: "rebuild", relayOnly, n }   { do: "giveUp", attempts }
 *   { do: "recovered", attempts, audioOnly }
 */
export function step(w0, o, L = LIMITS) {
  const w = { ...w0 }, now = o.now, dt = Math.max(0, now - w.at);
  w.at = now;
  const cls = classOf(o.state);
  if (cls !== w.cls) { w.cls = cls; w.since = now; if (cls === "up") w.upSince = now; }
  if (cls === "up") {
    w.urgent = false;
    if (w.phase !== "ok") { const used = w.attempts; w.phase = "ok"; w.upSince = now; return { w, action: { do: "recovered", attempts: used, audioOnly: used >= L.audioOnlyAfter } }; }
    if (w.attempts && now - w.upSince >= L.healthyMs) { w.attempts = 0; w.again = false; }
    return { w, action: null };
  }
  if (cls === "idle") { w.phase = "ok"; w.since = now; w.urgent = false; return { w, action: null }; }
  // No way to repair anything while offline or while signalling is down, and no telling what happened while
  // the page was asleep: that time does not count against the connection.
  const held = o.online === false || o.signalling === false;
  if (held || dt > L.suspendMs) { w.since = Math.min(now, w.since + dt); if (w.due) w.due += dt; }
  if (held || w.phase === "gaveUp") return { w, action: null };
  if (w.phase === "ok") {
    const start = w.since + patience(cls, L);
    if (now < start) return { w, action: null };
    w.phase = "repairing"; w.due = start;
  }
  if (now < w.due + (o.lead || w.urgent ? 0 : L.followerMs)) return { w, action: null };
  w.urgent = false;
  if (w.attempts >= L.attempts) { w.phase = "gaveUp"; return { w, action: { do: "giveUp", attempts: w.attempts } }; }
  w.attempts++;
  w.due = now + L.attemptMs + (w.attempts < L.attempts ? backoff(w.attempts, o.rand, L) : 0);
  return { w, action: { ...ladder(w.attempts, { relay: o.relay, canRestart: !w.again && o.state !== "none" && o.state !== "closed" }, L), n: w.attempts } };
}

/** The other person says they have begun repair number n: count it too, and give it time to work. */
export function heard(w0, o, L = LIMITS) {
  const w = { ...w0 };
  const n = Math.min(L.attempts, Math.max(1, Math.floor(Number(o.n)) || 1));
  w.attempts = w.phase === "gaveUp" ? n : Math.max(w.attempts, n);
  if (w.cls !== "up" && w.cls !== "idle") w.phase = "repairing";
  w.due = o.now + L.attemptMs + (w.attempts < L.attempts ? backoff(w.attempts, 0.5, L) : 0);
  w.urgent = false;
  return w;
}

/** The network came back, or the person asked: try again now, from the start, whoever leads. */
export function kick(w0, now) {
  const w = { ...w0 };
  if (w.cls === "up" || w.cls === "idle") return w;
  w.again = w.attempts > 0 || w.phase === "gaveUp"; // something was tried already: begin with a new connection
  w.attempts = 0; w.phase = "repairing"; w.due = now; w.urgent = true;
  w.at = now; // asked now: time the page spent asleep before this must not push the repair back
  return w;
}

/**
 * The meeting's own (signalling) connection: is it still there?
 *   o: { now, open, heardAt, probeAt, want, gap }
 *      heardAt  when anything last arrived      probeAt  when a check was sent and not yet answered (0: none)
 *      want     a repair has just begun, so this is a good moment to check
 *      gap      time since the last look
 * Returns "probe" (send a check now), "lost" (no reply: reconnect), or null.
 */
export function socket(o, L = LIMITS) {
  if (!o.open) return null;
  if (o.gap > L.suspendMs) return "probe"; // just woke up: whatever was pending tells us nothing
  if (o.probeAt && o.heardAt < o.probeAt) return o.now - o.probeAt >= L.socketProbeMs ? "lost" : null;
  return o.want && o.now - o.heardAt >= L.socketQuietMs ? "probe" : null;
}

/** A new record of whether camera video is being sent to one person. */
export const videoWatch = () => ({ paused: false, why: "", pausedAt: 0, lowSince: null, upSince: null, onSince: null, wait: LIMITS.restoreMs });

/** Stop sending camera video to this person (sound carries on). `why`: "repairs" or "starved". */
export function pauseVideo(v0, now, why, L = LIMITS) {
  const v = { ...v0 };
  if (v.paused) return v;
  v.wait = v.onSince != null && now - v.onSince < L.relapseMs ? Math.min(L.restoreCapMs, v.wait * 2) : L.restoreMs;
  v.paused = true; v.why = why; v.pausedAt = now; v.lowSince = null;
  return v;
}

/**
 * Should camera video be sent to this person?
 *   o: { now, up, cam, kbps }
 *      up    the connection is connected
 *      cam   the camera is on (the person's own choice, which this never changes)
 *      kbps  room to send to this person, as the browser estimates it, or null when it has no estimate
 * Returns { v, action }: action is "pause", "resume" or null.
 */
export function video(v0, o, L = LIMITS) {
  let v = { ...v0 };
  if (!o.up) { v.lowSince = null; v.upSince = null; return { v, action: null }; }
  if (v.upSince == null) v.upSince = o.now;
  if (v.paused) {
    if (o.now - Math.max(v.upSince, v.pausedAt) < v.wait) return { v, action: null };
    v.paused = false; v.why = ""; v.onSince = o.now;
    return { v, action: "resume" };
  }
  if (o.cam && o.kbps != null && o.kbps < L.starvedKbps) {
    if (v.lowSince == null) v.lowSince = o.now;
    if (o.now - v.lowSince >= L.starvedMs) { v = pauseVideo(v, o.now, "starved", L); return { v, action: "pause" }; }
  } else v.lowSince = null;
  return { v, action: null };
}
