// Sign-in throttling: the policy, and nothing else. No database, no clock, no network: the caller passes
// in what it counted and what time it is, and is told whether a code may be checked now. Meet enforces it
// (apps/meet/src/auth.ts); the staff portal's nightly housekeeping uses signinHousekeeping() below.
//
// A six-digit code can be guessed, given enough tries, so wrong codes must be limited. Limiting them per
// email alone lets anyone who knows a client's email lock that client out. So wrong codes are counted in
// buckets, and one bucket filling up never closes another:
//   new        every browser that is not a known device of the account, together, per account per UTC day
//   device     one browser that has signed in to the account before (it holds a device token)
//   recovered  one browser that opened the link emailed to the account holder
//   enrol      setting up the authenticator from an invitation link
// In every bucket the first wrong codes cost nothing, then each further try must wait longer, then the
// bucket closes. Nothing here stops the account holder's own known browser.

export const SIGNIN = {
  /** Wrong codes in a bucket before waits begin. */
  FREE: 5,
  /** Seconds to wait after the 5th, 6th, 7th... wrong code. The last value repeats. */
  WAITS: [30, 60, 120, 240, 480],
  /** Wrong codes a day (UTC) per account from all browsers that are not known devices, together. As before. */
  NEW_A_DAY: 10,
  /** Wrong codes in a row from a known browser before its device token is dropped. */
  DEVICE_MAX: 10,
  /** Wrong codes against one authenticator set-up before it must be started again from the invitation link. */
  ENROL_MAX: 10,
  /** Tries the emailed link gives the one browser that asked for it. */
  RECOVERY_TRIES: 5,
  /** Minutes the emailed link can be opened, and minutes its tries last once it has been. */
  RECOVERY_MINUTES: 15,
  /** Links emailed per account per UTC day, whoever asks. */
  MAILS_PER_ACCOUNT_A_DAY: 5,
  /** Links asked for from one network address per UTC day, for any accounts. Lower than the line above, so
   *  one address cannot use up an account's links. */
  MAILS_PER_ADDRESS_A_DAY: 3,
  /** Days a browser stays a known device after its last sign-in. */
  DEVICE_DAYS: 180,
  /** Known browsers kept per account; the one unused longest goes first. */
  DEVICES_PER_MEMBER: 10,
} as const;

export type Bucket = "new" | "device" | "recovered" | "enrol";
export interface Verdict {
  /** True: check the code. False: answer 429 without checking it. */
  go: boolean;
  /** Why not: "wait" (try again in retryAfter seconds) or "closed" (this bucket takes no more tries). */
  why: "" | "wait" | "closed";
  /** Seconds until a try is possible. For a closed "new" bucket: until the next UTC day. Otherwise 0 when closed. */
  retryAfter: number;
  /** What a wrong code now would lead to: the new count, the wait before the next try, whether the bucket closes. */
  ifWrong: { fails: number; wait: number; closed: boolean };
}

const DAY = 86_400_000;
export const utcDay = (now: number) => Math.floor(now / DAY);
const LIMIT: Record<Bucket, number> = { new: SIGNIN.NEW_A_DAY, device: SIGNIN.DEVICE_MAX, recovered: SIGNIN.RECOVERY_TRIES, enrol: SIGNIN.ENROL_MAX };
const waitAfter = (fails: number) => (fails < SIGNIN.FREE ? 0 : SIGNIN.WAITS[Math.min(fails - SIGNIN.FREE, SIGNIN.WAITS.length - 1)]);

/**
 * The whole policy. `fails`: wrong codes counted in this bucket so far (for "new", today's; otherwise since
 * the last right code). `lastFail`: when the latest of them was, in milliseconds (0 if none). `now`: the time.
 */
export function signinPolicy(bucket: Bucket, fails: number, lastFail: number, now: number): Verdict {
  const limit = LIMIT[bucket];
  const n = Math.max(0, Math.floor(fails) || 0);
  const next = n + 1;
  const ifWrong = { fails: next, wait: next >= limit ? 0 : waitAfter(next), closed: next >= limit };
  if (n >= limit) return { go: false, why: "closed", retryAfter: bucket === "new" ? Math.max(1, Math.ceil(((utcDay(now) + 1) * DAY - now) / 1000)) : 0, ifWrong: { fails: n, wait: 0, closed: true } };
  const left = Math.ceil((lastFail + waitAfter(n) * 1000 - now) / 1000);
  if (left > 0) return { go: false, why: "wait", retryAfter: left, ifWrong };
  return { go: true, why: "", retryAfter: 0, ifWrong };
}

/** "30 seconds", "1 minute", "8 minutes": a wait in words, rounded up. */
export function waitWords(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.ceil(seconds))} second${Math.ceil(seconds) === 1 ? "" : "s"}`;
  const m = Math.ceil(seconds / 60);
  return `${m} minute${m === 1 ? "" : "s"}`;
}

/**
 * The most wrong codes that can reach the code check for one account in one UTC day.
 *   anyone:          someone who knows only the email address.
 *   withTheMailbox:  someone who can also read the account holder's email, and so open every link sent.
 *   perStolenDevice: once, not daily, for each device token copied from a browser the holder signed in from;
 *                    the token is then dropped.
 */
export function worstCaseGuesses() {
  return {
    anyone: SIGNIN.NEW_A_DAY,
    withTheMailbox: SIGNIN.NEW_A_DAY + SIGNIN.MAILS_PER_ACCOUNT_A_DAY * SIGNIN.RECOVERY_TRIES,
    perStolenDevice: SIGNIN.DEVICE_MAX,
  };
}

/**
 * Nightly housekeeping of Meet's sign-in tables, as statements for the caller to run. Counters carry the
 * UTC day they belong to: today's are live and stay, so housekeeping never hands a guesser a fresh
 * allowance; earlier days are dead and go. Device tokens and emailed links go once they have expired.
 */
export function signinHousekeeping(now: number): { sql: string; bind: (string | number)[] }[] {
  return [
    { sql: "DELETE FROM signin_throttle WHERE day < ?", bind: [utcDay(now)] },
    { sql: "DELETE FROM signin_devices WHERE expires_at < ?", bind: [new Date(now).toISOString()] },
    { sql: "DELETE FROM signin_recovery WHERE expires_at < ?", bind: [new Date(now - DAY).toISOString()] },
  ];
}
