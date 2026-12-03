// Sign-in for Meet by Kayak.
//   Kayak employees: single sign-on from Kayak Internal (which already enforces password + two-factor).
//     internal.kayaksa.com/sso/meet issues a 60-second, one-time signed ticket; we exchange it here.
//   Clients: invited by a Kayak employee. The one-time invitation link lets them accept the privacy
//     notice and set up an authenticator app; after that they sign in with email + 6-digit code.
//   Guests (no account): still join single meetings with a signed invitation link, as before.
// Sessions: random token in an HttpOnly cookie; only its SHA-256 is stored. 12-hour absolute
// lifetime, 2-hour idle timeout. Every sign-in, failure and invitation is audited.
// Wrong codes are limited without locking the client out: see "wrong codes" below.
import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { createSession, readSession, endSession, type SessionConfig } from "../../../packages/core/src/session";
import { randomToken, sha256hex, seal, unseal } from "../../../packages/core/src/crypto";
import { readJson, str, email as cleanEmail, rateLimit, clientIp } from "../../../packages/core/src/http";
import { newTotpSecret, verifyTotp, totpUri } from "../../../packages/core/src/totp";
import { verifyMeet } from "../../../packages/core/src/meettoken";
import { auditFull, securityEvent } from "../../../packages/core/src/shield";
import { mailEnabled, mailHtml, sendMail } from "../../../packages/core/src/mail";
import { SIGNIN, signinPolicy, waitWords, utcDay, type Bucket, type Verdict } from "../../../packages/core/src/signin-policy";
import { meetUrl, internalUrl } from "../../../packages/core/src/site";
import type { Env } from "./env";

export const NOTICE_VERSION = "KMEET-PN-2026-11";
export const SESSION: SessionConfig = { cookie: "__Host-kmeet_sid", fullTtlHours: 12, idleMinutes: 120, preTtlMinutes: 10 };
export interface Member { id: string; email: string; name: string; org: string | null; kind: "employee" | "client"; status: string; lang: string }

const totpKey = (env: Env) => {
  if (!env.MEET_SIGNING_KEY) throw Object.assign(new Error("Meet is not fully set up yet (signing key missing)."), { status: 503 });
  return env.MEET_SIGNING_KEY + ":totp";
};
export const now = () => new Date().toISOString();
const DAY = 86_400_000;

export async function currentMember(c: any): Promise<Member | null> {
  if (c.get?.("member") !== undefined) return c.get("member");
  const s = await readSession(c, c.env.DB, SESSION, "full");
  let m: Member | null = null;
  if (s) {
    m = await c.env.DB.prepare("SELECT id, email, name, org, kind, status, lang FROM members WHERE id = ?").bind(s.user_id).first();
    if (m && m.status !== "active") m = null;
  }
  c.set?.("member", m);
  return m;
}

/** Guard for workspace APIs. */
export async function needMember(c: any, next: () => Promise<void>) {
  const m = await currentMember(c);
  if (!m) return c.json({ error: "Your session has ended. Sign in again." }, 401);
  await next();
  c.res = new Response(c.res.body, c.res);
  c.res.headers.set("Cache-Control", "private, no-store");
}
export const employeeOnly = async (c: any, next: () => Promise<void>) => (c.get("member")?.kind === "employee" ? next() : c.json({ error: "Only Kayak team members can do this." }, 403));

export const auth = new Hono<{ Bindings: Env; Variables: { member: Member | null } }>();

// ------------------------------------------------------------------ employees: SSO from Kayak Internal
// The way out: "Continue with Kayak Internal" on the sign-in page. The staff portal's address is decided
// here, on the server, so a staging copy sends people to its own staff portal and never to the live one.
auth.get("/auth/sso/start", (c) => {
  const next = c.req.query("next");
  c.header("Cache-Control", "no-store");
  return c.redirect(`${internalUrl(c.env, c.req.url)}/sso/meet${next && /^\/[a-z0-9#/_-]*$/i.test(next) && !next.startsWith("//") ? `?next=${encodeURIComponent(next)}` : ""}`, 302);
});
// The way back: the staff portal's one-time ticket is exchanged for a Meet session.
auth.get("/auth/sso", async (c) => {
  const cl: any = await verifyMeet(c.env.MEET_SIGNING_KEY, c.req.query("t"));
  if (!cl || cl.r !== "sso" || !cl.j || !cl.e || cl.x - Date.now() > 120_000) {
    await auditFull(c as any, c.env.DB, null, "meet.sso.rejected", null);
    return c.redirect("/login?e=sso", 302);
  }
  // One-time: a ticket that was already used (or replayed from history) is refused.
  const used = await c.env.DB.prepare("INSERT INTO sso_used (j, at) VALUES (?, ?) ON CONFLICT(j) DO NOTHING RETURNING j").bind(String(cl.j).slice(0, 64), Date.now()).first();
  if (!used) return c.redirect("/login?e=sso", 302);
  const e = cleanEmail(cl.e);
  if (!e) return c.redirect("/login?e=sso", 302);
  let m: any = await c.env.DB.prepare("SELECT * FROM members WHERE email = ?").bind(e).first();
  if (m && m.status === "disabled") return c.redirect("/login?e=disabled", 302);
  if (!m) {
    m = { id: crypto.randomUUID(), email: e };
    await c.env.DB.prepare("INSERT INTO members (id, email, name, kind, status, notice_version, created_at, last_seen) VALUES (?,?,?,?,?,?,?,?)")
      .bind(m.id, e, str(cl.n, 80) || e, "employee", "active", NOTICE_VERSION, now(), now()).run();
  } else {
    // An employee's details come from Kayak Internal; a client account with the same email is upgraded.
    await c.env.DB.prepare("UPDATE members SET name = ?, kind = 'employee', status = 'active', totp_secret = NULL, last_seen = ? WHERE id = ?").bind(str(cl.n, 80) || m.name, now(), m.id).run();
    if (m.kind === "client") await c.env.DB.batch(signinForget(c.env.DB, m.id, e)); // no authenticator any more, so no known browsers
  }
  await createSession(c as any, c.env.DB, SESSION, m.id, "full");
  await auditFull(c as any, c.env.DB, m.id, "meet.signin.sso", null);
  await c.env.DB.prepare("DELETE FROM sso_used WHERE at < ?").bind(Date.now() - DAY).run();
  const next = c.req.query("next");
  return c.redirect(next && /^\/[a-z0-9#/_-]*$/i.test(next) && !next.startsWith("//") ? next : "/app", 302);
});

// ------------------------------------------------------------------ clients: invitation + authenticator
auth.post("/api/auth/invite/check", async (c) => {
  const b = await readJson<any>(c, 2048);
  const m = await inviteMember(c, str(b.token, 100));
  if (!m) return c.json({ error: "This invitation link is not valid or has expired. Ask your Kayak contact to send a new one." }, 400);
  // A fresh authenticator secret for this setup attempt, sealed until the first code proves it works.
  const secret = newTotpSecret();
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE members SET totp_secret = ?, totp_last = NULL WHERE id = ?").bind(await seal("pending:" + secret, totpKey(c.env)), m.id),
    c.env.DB.prepare("DELETE FROM signin_throttle WHERE key = ?").bind(`enrol:${m.id}`), // a new secret, so a new count
  ]);
  return c.json({ name: m.name, email: m.email, org: m.org, secret, uri: totpUri(secret, m.email, "Meet by Kayak"), notice: NOTICE_VERSION });
});

auth.post("/api/auth/invite/accept", async (c) => {
  const b = await readJson<any>(c, 2048);
  const D = c.env.DB;
  if (!(await rateLimit(D, `inv:${clientIp(c)}`, 20, 600))) return c.json({ error: "Too many attempts. Wait ten minutes." }, 429);
  const m = await inviteMember(c, str(b.token, 100));
  if (!m) return c.json({ error: "This invitation link is not valid or has expired." }, 400);
  if (b.accept !== true) return c.json({ error: "Please read and accept the privacy notice to continue." }, 400);
  const name = str(b.name, 80) || m.name;
  const sealed = m.totp_secret ? await unseal(m.totp_secret, totpKey(c.env)).catch(() => "") : "";
  if (!sealed.startsWith("pending:")) return c.json({ error: "Start again from the invitation link." }, 400);
  const secret = sealed.slice(8);
  // Wrong codes at set-up follow the same rule as at sign-in: five cost nothing, then each try waits longer,
  // and after ten this set-up is thrown away. The invitation link stays good and starts a fresh one, so
  // nobody is locked out, and only someone who holds the link can get this far.
  const key = `enrol:${m.id}`, seen = await counted(D, key), v = signinPolicy("enrol", seen.n, seen.last, Date.now());
  if (!v.go) return notYet(c, v, "enrol");
  if (!(await book(D, key, seen))) return atOnce(c);
  const step = await verifyTotp(secret, str(b.code, 10));
  if (step === null) {
    if (!v.ifWrong.closed) return c.json({ error: `That code didn't match. Check your authenticator app and try the newest code.${v.ifWrong.wait ? ` You can try again in ${waitWords(v.ifWrong.wait)}.` : ""}` }, 400);
    await D.prepare("UPDATE members SET totp_secret = NULL WHERE id = ?").bind(m.id).run();
    await auditFull(c as any, D, null, "meet.invite.restricted", { member: m.id, wrongCodes: v.ifWrong.fails });
    return c.json({ error: "Too many wrong codes, so this set-up was cancelled. Scan the new QR code and enter the code your app then shows.", restart: true }, 400);
  }
  await D.batch([
    D.prepare("UPDATE members SET name = ?, status = 'active', totp_secret = ?, totp_last = ?, invite_hash = NULL, invite_expires = NULL, notice_version = ?, last_seen = ? WHERE id = ?")
      .bind(name, await seal(secret, totpKey(c.env)), step, NOTICE_VERSION, now(), m.id),
    D.prepare("DELETE FROM signin_throttle WHERE key = ?").bind(key),
  ]);
  await knowBrowser(c, m.id, ""); // the code was proved in this browser, so it is this client's first known one
  await createSession(c as any, c.env.DB, SESSION, m.id, "full");
  await auditFull(c as any, c.env.DB, m.id, "meet.invite.accepted", { notice: NOTICE_VERSION });
  return c.json({ ok: true, next: "/app" });
});

async function inviteMember(c: any, token: string) {
  if (!token || token.length < 20) return null;
  const m: any = await c.env.DB.prepare("SELECT * FROM members WHERE invite_hash = ?").bind(await sha256hex(token)).first();
  if (!m || m.status === "disabled" || !m.invite_expires || Date.parse(m.invite_expires) < Date.now()) return null;
  return m;
}

/** Creates (or refreshes) a client invitation. Returns the one-time link. Resets their authenticator. */
export async function issueInvite(env: Env, by: Member, input: { email: string; name: string; org?: string }): Promise<{ member: any; link: string; created: boolean }> {
  const e = cleanEmail(input.email);
  if (!e) throw Object.assign(new Error("Enter a valid email address."), { status: 400 });
  let m: any = await env.DB.prepare("SELECT * FROM members WHERE email = ?").bind(e).first();
  if (m?.kind === "employee") return { member: m, link: "", created: false };
  if (m?.status === "disabled") throw Object.assign(new Error("This person's access was turned off. Ask an administrator."), { status: 403 });
  const token = randomToken(24);
  const hash = await sha256hex(token);
  const expires = new Date(Date.now() + 7 * DAY).toISOString();
  let created = false;
  if (!m) {
    created = true;
    m = { id: crypto.randomUUID(), email: e, name: str(input.name, 80) || e.split("@")[0], org: str(input.org, 120) || null, kind: "client", status: "invited" };
    await env.DB.prepare("INSERT INTO members (id, email, name, org, kind, status, invited_by, invite_hash, invite_expires, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .bind(m.id, e, m.name, m.org, "client", "invited", by.id, hash, expires, now()).run();
  } else if (m.status === "invited") {
    await env.DB.prepare("UPDATE members SET invite_hash = ?, invite_expires = ? WHERE id = ?").bind(hash, expires, m.id).run();
  } else {
    // Active client: no new link needed unless the caller explicitly resets their authenticator.
    return { member: m, link: "", created: false };
  }
  return { member: m, link: `${meetUrl(env)}/join/${token}`, created };
}
/** Lets an active client set up a new authenticator (lost phone). */
export async function resetClient(env: Env, id: string) {
  const token = randomToken(24);
  await env.DB.prepare("UPDATE members SET status = 'invited', totp_secret = NULL, invite_hash = ?, invite_expires = ? WHERE id = ? AND kind = 'client'").bind(await sha256hex(token), new Date(Date.now() + 7 * DAY).toISOString(), id).run();
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id).run();
  // A new authenticator starts clean: no counts of wrong codes, and no browser is a known one until it signs in again.
  const who = await env.DB.prepare("SELECT email FROM members WHERE id = ?").bind(id).first<{ email: string }>();
  if (who?.email) await env.DB.batch(signinForget(env.DB, id, who.email));
  return `${meetUrl(env)}/join/${token}`;
}

// ------------------------------------------------------------------ wrong codes
// A six-digit code can be guessed, given enough tries, so wrong codes are limited. They used to be limited
// per email alone (ten in a day paused that email until the next day), which let anyone who knew a
// client's email lock the client out. Now each sign-in is counted in the bucket of the browser it comes
// from, and the rules for a bucket are in one place, packages/core/src/signin-policy.ts:
//   device     a browser this client has signed in from before. It holds a device token (random, in an
//              HttpOnly cookie; only its hash is stored). Its wrong codes are its own, so nobody else can
//              slow it down or stop it. After ten in a row the token is dropped.
//   recovered  a browser that opened the link emailed to the client: a few tries, for that browser only.
//   new        every other browser, together: ten wrong codes per email per UTC day, as before. Past that,
//              a new browser gets in only through the emailed link.
// Counts are kept for any email, known or not, so the answers never reveal whether an account exists.
// A code is checked only after its try has been booked against the bucket, so a burst of requests sent
// together cannot get more tries than the same requests sent one after another.
const secure = (c: any) => new URL(c.req.url).protocol === "https:";
// __Host- cookies need HTTPS; wrangler dev on http://localhost uses a plain name instead (as the session does).
const cookie = (c: any, what: "dev" | "rcv") => (secure(c) ? "__Host-kmeet_" : "dev_kmeet_") + what;
const kept = (c: any, what: "dev" | "rcv") => { const t = getCookie(c, cookie(c, what)); return t && t.length <= 100 ? t : ""; };
const keep = (c: any, what: "dev" | "rcv", token: string, seconds: number) => setCookie(c, cookie(c, what), token, { httpOnly: true, secure: secure(c), sameSite: "Strict", path: "/", maxAge: seconds });
const drop = (c: any, what: "dev" | "rcv") => deleteCookie(c, cookie(c, what), { path: "/", secure: secure(c) });
const iso = (ms: number) => new Date(ms).toISOString();

// Today's counters (table signin_throttle). A row from an earlier day counts as nothing.
type Count = { n: number; last: number };
async function counted(db: D1Database, key: string): Promise<Count> {
  const r = await db.prepare("SELECT n, last_at FROM signin_throttle WHERE key = ? AND day = ?").bind(key, utcDay(Date.now())).first<{ n: number; last_at: number }>();
  return { n: r?.n || 0, last: r?.last_at || 0 };
}
/** Adds one to today's count and returns it. */
async function count(db: D1Database, key: string): Promise<number> {
  const r = await db.prepare("INSERT INTO signin_throttle (key, day, n, last_at) VALUES (?1, ?2, 1, ?3) ON CONFLICT(key) DO UPDATE SET n = CASE WHEN day = ?2 THEN n + 1 ELSE 1 END, day = ?2, last_at = ?3 RETURNING n")
    .bind(key, utcDay(Date.now()), Date.now()).first<{ n: number }>();
  return r?.n || 1;
}
/** Books one try against today's count, but only if the count is still what was `seen` when the policy was
 *  asked. False: another request got in first, and this one must not check its code. */
async function book(db: D1Database, key: string, seen: Count): Promise<boolean> {
  const r = await db.prepare(`INSERT INTO signin_throttle (key, day, n, last_at) VALUES (?1, ?2, 1, ?3)
    ON CONFLICT(key) DO UPDATE SET n = CASE WHEN day = ?2 THEN n + 1 ELSE 1 END, day = ?2, last_at = ?3
    WHERE (day != ?2 AND ?4 = 0) OR (day = ?2 AND n = ?4 AND last_at = ?5) RETURNING n`).bind(key, utcDay(Date.now()), Date.now(), seen.n, seen.last).first();
  return !!r;
}
/** Everything sign-in remembers about one client, as statements for a batch: known browsers, emailed links
 *  and counts. For closing or turning off an account, and for a reset of the authenticator. */
export function signinForget(db: D1Database, memberId: string, email: string): D1PreparedStatement[] {
  return [
    db.prepare("DELETE FROM signin_devices WHERE member_id = ?").bind(memberId),
    db.prepare("DELETE FROM signin_recovery WHERE email = ?").bind(email),
    db.prepare("DELETE FROM signin_throttle WHERE key IN (?, ?, ?)").bind(`new:${email}`, `mail:${email}`, `enrol:${memberId}`),
    db.prepare("DELETE FROM rate_limits WHERE key IN (?, ?)").bind(`login:${email}`, `codefail:${email}`), // codefail: the count kept before December 2026
  ];
}

/** Makes this browser a known device of the client, or renews it: a new token every time, so a copy of
 *  the old one stops working at the client's next sign-in from the same browser. */
async function knowBrowser(c: any, memberId: string, renews: string) {
  const D: D1Database = c.env.DB;
  const token = randomToken(32), id = await sha256hex(token), t = now(), until = iso(Date.now() + SIGNIN.DEVICE_DAYS * DAY);
  const had = kept(c, "dev");
  await D.batch([
    renews
      ? D.prepare("UPDATE signin_devices SET id = ?, last_used = ?, expires_at = ?, fails = 0, last_fail = 0 WHERE id = ?").bind(id, t, until, renews)
      : D.prepare("INSERT INTO signin_devices (id, member_id, created_at, last_used, expires_at) VALUES (?,?,?,?,?)").bind(id, memberId, t, t, until),
    // A token this browser held for someone else (a shared computer) is replaced by the new cookie, so its record goes too.
    D.prepare("DELETE FROM signin_devices WHERE id = ? AND id != ?").bind(had && !renews ? await sha256hex(had) : "", id),
    D.prepare("DELETE FROM signin_devices WHERE member_id = ?1 AND id NOT IN (SELECT id FROM signin_devices WHERE member_id = ?1 ORDER BY last_used DESC LIMIT ?2)").bind(memberId, SIGNIN.DEVICES_PER_MEMBER),
  ]);
  keep(c, "dev", token, SIGNIN.DEVICE_DAYS * 86_400);
}

/** Which bucket this sign-in belongs to, and what has been counted in it. */
type Seat = { bucket: Bucket; id: string; fails: number; last: number };
async function seatFor(c: any, e: string, m: any): Promise<Seat> {
  const D: D1Database = c.env.DB;
  const dev = kept(c, "dev");
  if (dev && m?.kind === "client" && m.status === "active") {
    const id = await sha256hex(dev);
    const r = await D.prepare("SELECT fails, last_fail FROM signin_devices WHERE id = ? AND member_id = ? AND expires_at > ?").bind(id, m.id, now()).first<{ fails: number; last_fail: number }>();
    if (r) return { bucket: "device", id, fails: r.fails, last: r.last_fail };
  }
  const rcv = kept(c, "rcv");
  if (rcv) {
    const r = await D.prepare("SELECT id, fails FROM signin_recovery WHERE browser = ? AND email = ? AND used_at IS NOT NULL AND grant_until > ? AND fails < ?")
      .bind(await sha256hex(rcv), e, now(), SIGNIN.RECOVERY_TRIES).first<{ id: string; fails: number }>();
    if (r) return { bucket: "recovered", id: r.id, fails: r.fails, last: 0 };
  }
  const seen = await counted(D, `new:${e}`);
  return { bucket: "new", id: `new:${e}`, fails: seen.n, last: seen.last };
}
const bookSeat = async (D: D1Database, s: Seat) =>
  s.bucket === "new" ? book(D, s.id, { n: s.fails, last: s.last })
  : s.bucket === "device" ? !!(await D.prepare("UPDATE signin_devices SET fails = fails + 1, last_fail = ? WHERE id = ? AND fails = ? RETURNING id").bind(Date.now(), s.id, s.fails).first())
  : !!(await D.prepare("UPDATE signin_recovery SET fails = fails + 1 WHERE id = ? AND fails = ? RETURNING id").bind(s.id, s.fails).first());

const TEN_MINUTES = "Too many attempts. Wait ten minutes and try again.";
const USE_KNOWN = "Sign in from a browser you have used before, or ask your Kayak contact to reset your access.";
/** 429 for a try the policy does not allow now. The code is not looked at. */
function notYet(c: any, v: Verdict, bucket: Bucket) {
  const mail = mailEnabled(c.env);
  c.header("Retry-After", String(Math.max(1, v.retryAfter)));
  if (bucket === "enrol") return c.json({ error: v.why === "wait" ? `Too many wrong codes. Wait ${waitWords(v.retryAfter)}, then enter the newest code your app shows.` : "Too many wrong codes. Open your invitation link again to start afresh.", wait: v.retryAfter }, 429);
  // A browser that is not a known one may be waiting because of somebody else's wrong codes, so it is offered the emailed link.
  if (v.why === "wait") return c.json({ error: `Too many wrong codes. Wait ${waitWords(v.retryAfter)}, then use the newest code in your authenticator app.`, wait: v.retryAfter, ...(bucket === "new" && mail ? { recover: true } : {}) }, 429);
  return c.json({
    error: mail
      ? "Too many wrong codes were entered for this email today, so a new browser needs one more step. Sign in from a browser you have used before, or get a link by email to carry on in this one."
      : `Too many wrong codes were entered for this email today, so new browsers must wait until tomorrow. ${USE_KNOWN}`,
    restricted: true, ...(mail ? { recover: true } : {}),
  }, 429);
}
const atOnce = (c: any) => { c.header("Retry-After", "1"); return c.json({ error: "Too many attempts at once. Try again in a moment." }, 429); };

auth.post("/api/auth/login", async (c) => {
  const b = await readJson<any>(c, 2048);
  const e = cleanEmail(b.email);
  const D = c.env.DB;
  if (!(await rateLimit(D, `login:${clientIp(c)}`, 20, 600))) return c.json({ error: TEN_MINUTES }, 429);
  const WRONG = "That email and code don't match. Use the newest code in your authenticator app.";
  if (!e) { await auditFull(c as any, D, null, "meet.signin.failed", { email: e, why: "bad email" }); return c.json({ error: WRONG }, 401); }
  const m: any = await D.prepare("SELECT * FROM members WHERE email = ?").bind(e).first();
  const seat = await seatFor(c, e, m);
  // The ten-minute limit per email stays for browsers that are not known ones. It no longer applies to a
  // known browser or a recovered one: whoever fills it could otherwise keep the client out for good.
  if (seat.bucket === "new" && !(await rateLimit(D, `login:${e}`, 8, 600))) return c.json({ error: TEN_MINUTES, ...(mailEnabled(c.env) ? { recover: true } : {}) }, 429);
  const v = signinPolicy(seat.bucket, seat.fails, seat.last, Date.now());
  if (!v.go) return notYet(c, v, seat.bucket);
  if (m?.kind === "employee") return c.json({ error: "Kayak team members sign in with Kayak Internal.", sso: true }, 400);
  if (!(await bookSeat(D, seat))) return atOnce(c);

  const known = m && m.status === "active" && m.totp_secret;
  const secret = known ? await unseal(m.totp_secret, totpKey(c.env)).catch(() => "") : "";
  const step = secret && !secret.startsWith("pending:") ? await verifyTotp(secret, str(b.code, 10)) : null;
  if (step === null || (m.totp_last && step <= m.totp_last)) {
    const w = v.ifWrong;
    await auditFull(c as any, D, null, "meet.signin.failed", { email: e, why: known ? "bad code" : "no account", from: seat.bucket });
    if (w.wait && w.fails === SIGNIN.FREE) await auditFull(c as any, D, null, "meet.signin.slowed", { email: e, from: seat.bucket, wrongCodes: w.fails });
    if (w.closed && seat.bucket === "new") {
      await securityEvent(c as any, D, "meet", { kind: "signin.guessing", severity: "high", detail: { email: e, wrongCodes: w.fails, from: "browsers the account has not signed in from", action: "New browsers need the emailed link, or wait until tomorrow (UTC). Browsers the client has signed in from still work" } }).catch(() => {});
      await auditFull(c as any, D, null, "meet.signin.restricted", { email: e, scope: "new browsers", wrongCodes: w.fails });
    } else if (w.closed && seat.bucket === "device") {
      await D.prepare("DELETE FROM signin_devices WHERE id = ?").bind(seat.id).run();
      drop(c, "dev");
      await securityEvent(c as any, D, "meet", { kind: "signin.guessing", severity: "high", userId: m.id, detail: { email: e, wrongCodes: w.fails, from: "a browser the client had signed in from", action: "That browser is no longer treated as a known one" } }).catch(() => {});
      await auditFull(c as any, D, m.id, "meet.signin.device.dropped", { wrongCodes: w.fails });
    } else if (w.closed) await auditFull(c as any, D, null, "meet.signin.recovery.spent", { email: e });
    return c.json({ error: w.wait ? `${WRONG} You can try again in ${waitWords(w.wait)}.` : WRONG, ...(w.wait ? { wait: w.wait } : {}) }, 401);
  }
  await D.prepare("UPDATE members SET totp_last = ?, last_seen = ? WHERE id = ?").bind(step, now(), m.id).run();
  // The try that was booked turned out right. A known browser starts again from nothing (knowBrowser). The
  // shared count of new browsers gets only that one try back: a right code from one new browser must not
  // hand today's allowance of wrong codes back to everybody else.
  if (seat.bucket === "new") await D.prepare("UPDATE signin_throttle SET n = n - 1 WHERE key = ? AND day = ? AND n > 0").bind(seat.id, utcDay(Date.now())).run();
  if (seat.bucket === "recovered") { await D.prepare("DELETE FROM signin_recovery WHERE id = ?").bind(seat.id).run(); drop(c, "rcv"); }
  await knowBrowser(c, m.id, seat.bucket === "device" ? seat.id : "");
  await createSession(c as any, D, SESSION, m.id, "full");
  await auditFull(c as any, D, m.id, "meet.signin.totp", { from: seat.bucket });
  return c.json({ ok: true, next: "/app" });
});

// ------------------------------------------------------------------ the emailed link
// "Email me a link for this browser": for a client whose new browser is held up by wrong codes, their own
// or somebody else's. The link goes to the account's email address and works once, for 15 minutes, only in
// the browser that asked (that browser holds the other half, in an HttpOnly cookie). Opening it signs
// nobody in. It gives that one browser a few tries at the authenticator code, which is still needed.
// The answer is the same whether or not the email has an account, and nothing is sent when it has none.
auth.post("/api/auth/recover", async (c) => {
  const b = await readJson<any>(c, 1024);
  const e = cleanEmail(b.email), ip = clientIp(c), D = c.env.DB;
  if (!e) return c.json({ error: "Enter your email address first." }, 400);
  if (!mailEnabled(c.env)) return c.json({ error: `Email is not set up here, so a link cannot be sent. ${USE_KNOWN}` }, 503);
  if (!(await rateLimit(D, `recover:${ip}`, 10, 600))) return c.json({ error: TEN_MINUTES }, 429);
  // So that nobody's inbox can be flooded: a few links a day from one network address, and a few a day for
  // one account. The address is counted first, so one address cannot use up an account's links.
  if ((await count(D, `mailfrom:${ip}`)) > SIGNIN.MAILS_PER_ADDRESS_A_DAY) {
    await auditFull(c as any, D, null, "meet.signin.recovery.limited", { email: e, by: "address" });
    return c.json({ error: `No more links can be sent to this network today. ${USE_KNOWN}` }, 429);
  }
  const sent = await count(D, `mail:${e}`);
  if (sent > SIGNIN.MAILS_PER_ACCOUNT_A_DAY) {
    if (sent === SIGNIN.MAILS_PER_ACCOUNT_A_DAY + 1) await securityEvent(c as any, D, "meet", { kind: "signin.recovery.limit", severity: "medium", detail: { email: e, links: SIGNIN.MAILS_PER_ACCOUNT_A_DAY, action: "No more sign-in links are emailed for this account today (UTC)" } }).catch(() => {});
    await auditFull(c as any, D, null, "meet.signin.recovery.limited", { email: e, by: "account" });
    return c.json({ error: `No more links can be sent for this email today. ${USE_KNOWN}` }, 429);
  }
  const link = randomToken(32), mine = randomToken(32), t = Date.now(), had = kept(c, "rcv");
  await D.batch([
    D.prepare("DELETE FROM signin_recovery WHERE browser = ?").bind(had ? await sha256hex(had) : ""), // one link per browser at a time
    D.prepare("INSERT INTO signin_recovery (id, browser, email, created_at, expires_at) VALUES (?,?,?,?,?)").bind(await sha256hex(link), await sha256hex(mine), e, iso(t), iso(t + SIGNIN.RECOVERY_MINUTES * 60_000)),
  ]);
  keep(c, "rcv", mine, 2 * SIGNIN.RECOVERY_MINUTES * 60);
  await auditFull(c as any, D, null, "meet.signin.recovery.requested", { email: e });
  const m: any = await D.prepare("SELECT id, kind, status, totp_secret FROM members WHERE email = ?").bind(e).first();
  if (m?.kind === "client" && m.status === "active" && m.totp_secret) {
    // Sent after the answer has gone, so how long the answer takes says nothing about whether the account exists.
    const send = sendMail(c.env, e, "Your link to carry on signing in to Meet by Kayak", mailHtml({
      site: "MEET BY KAYAK", title: "Carry on signing in",
      intro: `Someone asked to carry on signing in to Meet by Kayak from a new browser, after wrong sign-in codes were entered for your email address. If that was you, open this link within ${SIGNIN.RECOVERY_MINUTES} minutes, in the same browser you asked from. It does not sign you in: you still enter the code from your authenticator app.`,
      action: { label: "Carry on in this browser", url: `${meetUrl(c.env)}/recover/${link}` },
      outro: "The link works once, and only in the browser that asked for it. If you did not ask, you can ignore this email: nobody can sign in without your authenticator app. If these emails keep coming, tell your Kayak contact.",
    })).then((r) => (r.sent ? undefined : auditFull(c as any, D, m.id, "meet.signin.recovery.unsent", { why: r.error })), () => auditFull(c as any, D, m.id, "meet.signin.recovery.unsent", { why: "The email provider could not be reached." })).catch(() => {});
    try { c.executionCtx.waitUntil(send); } catch { await send; }
  }
  return c.json({ ok: true, message: `If that email has a Meet by Kayak account, a link is on its way. Open it in this browser within ${SIGNIN.RECOVERY_MINUTES} minutes, then enter the code from your authenticator app.` });
});

auth.post("/api/auth/recover/use", async (c) => {
  const b = await readJson<any>(c, 1024);
  const D = c.env.DB;
  if (!(await rateLimit(D, `recoveruse:${clientIp(c)}`, 20, 600))) return c.json({ error: TEN_MINUTES }, 429);
  const token = str(b.token, 100), mine = kept(c, "rcv");
  const row: any = token.length >= 20 ? await D.prepare("SELECT id, browser, email, expires_at, used_at FROM signin_recovery WHERE id = ?").bind(await sha256hex(token)).first() : null;
  let why = !row ? "no such link" : row.used_at ? "used already" : Date.parse(row.expires_at) < Date.now() ? "expired" : !mine || (await sha256hex(mine)) !== row.browser ? "another browser" : "";
  // Once only, even if the link is opened twice at the same moment.
  if (!why && !(await D.prepare("UPDATE signin_recovery SET used_at = ?, grant_until = ? WHERE id = ? AND used_at IS NULL RETURNING id").bind(now(), iso(Date.now() + SIGNIN.RECOVERY_MINUTES * 60_000), row.id).first())) why = "used already";
  if (why) {
    await auditFull(c as any, D, null, "meet.signin.recovery.refused", { why, ...(row ? { email: row.email } : {}) });
    // One answer for every reason, so the link tells a stranger nothing.
    return c.json({ error: "This link can't be used. It may have expired, been used already, or been opened in a different browser from the one that asked for it. Ask for a new link from the browser you want to sign in with." }, 400);
  }
  await auditFull(c as any, D, null, "meet.signin.recovery.used", { email: row.email });
  return c.json({ ok: true, tries: SIGNIN.RECOVERY_TRIES, minutes: SIGNIN.RECOVERY_MINUTES });
});

auth.post("/api/auth/logout", async (c) => {
  const m = await currentMember(c);
  await endSession(c as any, c.env.DB, SESSION, "full");
  if (m) await auditFull(c as any, c.env.DB, m.id, "meet.signout", null);
  return c.json({ ok: true });
});
