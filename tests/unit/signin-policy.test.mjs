// Unit tests for the sign-in throttling policy (packages/core/src/signin-policy.ts): when a code may be
// checked, how long a wait is, when a bucket closes, and the most wrong codes one account can receive in
// a day. Run with `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { tmpdir } from "node:os";
import { join } from "node:path";

const out = join(tmpdir(), `signin-policy-${process.pid}.mjs`);
buildSync({ entryPoints: [new URL("../../packages/core/src/signin-policy.ts", import.meta.url).pathname], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
const { SIGNIN, signinPolicy, waitWords, worstCaseGuesses, signinHousekeeping, utcDay } = await import(out);

const T = Date.UTC(2026, 11, 3, 10, 0, 0); // 3 December 2026, 10:00 UTC
const BUCKETS = ["new", "device", "recovered", "enrol"];

test("policy: the numbers are the ones the owner was told", () => {
  assert.equal(SIGNIN.FREE, 5);
  assert.deepEqual([...SIGNIN.WAITS], [30, 60, 120, 240, 480]);
  assert.equal(SIGNIN.NEW_A_DAY, 10);
  assert.equal(SIGNIN.DEVICE_MAX, 10);
  assert.equal(SIGNIN.ENROL_MAX, 10);
  assert.equal(SIGNIN.RECOVERY_TRIES, 5);
  assert.equal(SIGNIN.RECOVERY_MINUTES, 15);
  assert.equal(SIGNIN.MAILS_PER_ACCOUNT_A_DAY, 5);
  assert.equal(SIGNIN.MAILS_PER_ADDRESS_A_DAY, 3);
  assert.equal(SIGNIN.DEVICE_DAYS, 180);
});

test("policy: one wrong code, then the right one, costs nothing", () => {
  for (const b of BUCKETS) {
    const first = signinPolicy(b, 0, 0, T);
    assert.equal(first.go, true);
    assert.deepEqual(first.ifWrong, { fails: 1, wait: 0, closed: false });
    const second = signinPolicy(b, 1, T, T); // at once, in the same millisecond
    assert.equal(second.go, true, b);
    assert.equal(second.retryAfter, 0);
  }
});

test("policy: the first five wrong codes cost nothing, then each try waits longer", () => {
  for (const b of ["new", "device", "enrol"]) {
    for (let n = 0; n < 5; n++) assert.equal(signinPolicy(b, n, T, T).go, true, `${b} ${n}`);
    assert.equal(signinPolicy(b, 4, T, T).ifWrong.wait, 30, "the fifth wrong code starts the first wait");
    const waits = [30, 60, 120, 240, 480];
    for (let n = 5; n < 10; n++) {
      const w = waits[n - 5];
      const v = signinPolicy(b, n, T, T + 1);
      assert.deepEqual([v.go, v.why, v.retryAfter], [false, "wait", w], `${b}: after ${n} wrong codes`);
      assert.equal(signinPolicy(b, n, T, T + w * 1000 - 1).go, false, "one millisecond early is still early");
      assert.equal(signinPolicy(b, n, T, T + w * 1000 - 1).retryAfter, 1);
      assert.equal(signinPolicy(b, n, T, T + w * 1000).go, true, "and on time is on time");
    }
  }
});

test("policy: a wait is counted from the latest wrong code, and says how long is left", () => {
  assert.equal(signinPolicy("new", 7, T, T + 30_000).retryAfter, 90);
  assert.equal(signinPolicy("device", 9, T, T + 479_001).retryAfter, 1);
});

test("policy: after ten wrong codes a bucket closes; for new browsers until the next UTC day", () => {
  for (const b of ["new", "device", "enrol"]) {
    assert.deepEqual(signinPolicy(b, 9, T, T + 480_000).ifWrong, { fails: 10, wait: 0, closed: true }, b);
    for (const n of [10, 11, 500]) {
      const v = signinPolicy(b, n, T, T + 86_400_000 * 3); // however long ago the last wrong code was
      assert.deepEqual([v.go, v.why], [false, "closed"], `${b} ${n}`);
      assert.equal(v.ifWrong.closed, true);
    }
  }
  assert.equal(signinPolicy("new", 10, T, T).retryAfter, 14 * 3600, "10:00 UTC: fourteen hours to midnight");
  assert.equal(signinPolicy("new", 10, T, Date.UTC(2026, 11, 3, 23, 59, 59, 500)).retryAfter, 1);
  assert.equal(signinPolicy("device", 10, T, T).retryAfter, 0);
});

test("policy: the emailed link gives five tries without waits, and no sixth", () => {
  for (let n = 0; n < 5; n++) {
    const v = signinPolicy("recovered", n, T, T);
    assert.equal(v.go, true);
    assert.equal(v.ifWrong.wait, 0);
    assert.equal(v.ifWrong.closed, n === 4);
  }
  assert.deepEqual([signinPolicy("recovered", 5, 0, T).go, signinPolicy("recovered", 5, 0, T).why], [false, "closed"]);
});

test("policy: counts that make no sense are read as none, never as a way past a closed bucket", () => {
  for (const junk of [NaN, -3, undefined, null]) assert.equal(signinPolicy("new", junk, 0, T).go, true);
  assert.equal(signinPolicy("new", 10.9, 0, T).go, false);
  assert.equal(signinPolicy("new", Infinity, 0, T).go, false);
});

test("policy: ten wrong codes cannot be had in under fifteen and a half minutes, however the tries are timed", () => {
  // Someone who tries again the moment each wait ends, for a whole day.
  let fails = 0, last = 0, checked = 0, fifthAt = 0, tenthAt = 0;
  for (let t = T; t < T + 86_400_000; t += 1000) {
    if (!signinPolicy("device", fails, last, t).go) continue;
    fails++; last = t; checked++;
    if (checked === 5) fifthAt = t;
    if (checked === 10) tenthAt = t;
  }
  assert.equal(checked, 10, "and no eleventh, all day");
  assert.equal((tenthAt - fifthAt) / 1000, 30 + 60 + 120 + 240 + 480, "930 seconds from the fifth wrong code to the tenth");
});

test("policy: the most wrong codes one account can receive in a day", () => {
  const w = worstCaseGuesses();
  assert.deepEqual(w, { anyone: 10, withTheMailbox: 10 + 5 * 5, perStolenDevice: 10 });
  assert.ok(w.anyone <= 10, "no more than before for someone who knows only the email");
  assert.ok(w.withTheMailbox <= 100 && w.anyone + w.perStolenDevice <= 100, "inside the NIST SP 800-63B bound of 100 failed attempts");
  assert.ok(SIGNIN.RECOVERY_TRIES <= SIGNIN.FREE, "the link's tries end before waits would begin");
  assert.ok(SIGNIN.MAILS_PER_ADDRESS_A_DAY < SIGNIN.MAILS_PER_ACCOUNT_A_DAY, "one address cannot use up an account's links");
});

test("policy: waits in words", () => {
  assert.equal(waitWords(30), "30 seconds");
  assert.equal(waitWords(1), "1 second");
  assert.equal(waitWords(0.2), "1 second");
  assert.equal(waitWords(60), "1 minute");
  assert.equal(waitWords(61), "2 minutes");
  assert.equal(waitWords(480), "8 minutes");
});

test("housekeeping: today's counters stay, earlier days go, and so do expired tokens and links", () => {
  const s = signinHousekeeping(T);
  assert.equal(s.length, 3);
  assert.deepEqual(s[0], { sql: "DELETE FROM signin_throttle WHERE day < ?", bind: [utcDay(T)] });
  assert.equal(utcDay(T), utcDay(Date.UTC(2026, 11, 3, 0, 0, 0)));
  assert.equal(utcDay(T) + 1, utcDay(Date.UTC(2026, 11, 4, 0, 0, 0)));
  assert.deepEqual(s[1], { sql: "DELETE FROM signin_devices WHERE expires_at < ?", bind: ["2026-12-03T10:00:00.000Z"] });
  assert.deepEqual(s[2], { sql: "DELETE FROM signin_recovery WHERE expires_at < ?", bind: ["2026-12-02T10:00:00.000Z"] });
  for (const x of s) assert.ok(!/rate_limits|members|sessions/.test(x.sql), "nothing outside the sign-in tables is touched");
});
