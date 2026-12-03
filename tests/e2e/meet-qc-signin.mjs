// Wrong sign-in codes, without lock-out (December 2026, D-05).
// Before: ten wrong codes for an email paused sign-in for that email until the next day, for everyone, so
// anyone who knew a client's email could lock the client out. Now wrong codes are counted per kind of
// browser (the rules: packages/core/src/signin-policy.ts; enforced in apps/meet/src/auth.ts):
//   1. one wrong code and then the right one costs nothing; a code still works only once;
//   2. after five wrong codes each try must wait longer, and after ten a new browser is held;
//   3. spreading the tries over many addresses and browsers gains nothing;
//   4. an email with no account gets the same answers;
//   5. lock-out abuse fails: the client's own browser still signs in, a new one gets in by an emailed link;
//   6. that link works once, for 15 minutes, only in the browser that asked, and signs nobody in;
//   7. the link cannot be used to flood an inbox;
//   8. a known browser has its own limit; 9. so does setting up an authenticator;
//  10. a burst of requests gets no extra tries; 11. known browsers die with the account; housekeeping.
// Run with `npm run e2e -- meet-qc-signin`.
//
// What is real and what is not: the worker, its database and the browsers are real and local. Email is a
// stand-in (lib/mock-mail.mjs): Meet's own sending code runs and hands the email to a local server, so
// every check that reads an email is SIMULATED. Time is moved on by changing the stored time of the last
// wrong code (the suite does not sit through eight-minute waits). Network addresses are set with the
// CF-Connecting-IP header, which the local worker takes as sent; on Cloudflare the edge sets it.
import crypto from "node:crypto";
import { buildSync } from "esbuild";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASE, REPO, launch, ctx, watch, employee, client, api, totp, audit, shot, ok, note, summary, sql, sleep } from "./lib/meet.mjs";
import { mail } from "./lib/mock-mail.mjs";

const browser = await launch();
const errs = [];
const tag = Date.now().toString(36).slice(-5);
const n = (q) => sql(q)[0].n;
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const today = () => Math.floor(Date.now() / 86_400_000);
const DEV = "dev_kmeet_dev"; // the device cookie's name on http://localhost (on HTTPS: __Host-kmeet_dev)

// ---------------------------------------------------------------- helpers
// Addresses from the ranges reserved for examples, a new one each time it is asked for.
let addrs = 0;
const addr = () => { const k = addrs++; return `${["203.0.113", "198.51.100", "192.0.2"][Math.floor(k / 250) % 3]}.${(k % 250) + 1}`; };
/** A browser nobody has signed in from, on the sign-in page. */
const page = async (name = "") => { const p = await (await ctx(browser)).newPage(); if (name) watch(p, name, errs); await p.goto(`${BASE}/login`); return p; };
const signin = (p, email, code, from = addr()) => api(p, "/api/auth/login", "POST", { email, code }, { "CF-Connecting-IP": from });
const askLink = (p, email, from = addr()) => api(p, "/api/auth/recover", "POST", { email }, { "CF-Connecting-IP": from });
const useLink = (p, token, from = addr()) => api(p, "/api/auth/recover/use", "POST", { token }, { "CF-Connecting-IP": from });
const linkIn = (m) => m?.html.match(/https:\/\/meet\.kayaksa\.com\/recover\/([A-Za-z0-9_-]{20,})/)?.[1] || "";
const linkMail = (email, nth = 1) => mail.wait(email, /carry on signing in/i, { nth });
const deviceCookie = async (p) => (await p.context().cookies()).find((c) => c.name === DEV);
/** An hour passes for the new-browser count of these emails, and the ten-minute limits start again. */
const anHourLater = (...emails) => sql(`UPDATE signin_throttle SET last_at = last_at - 3600000 WHERE key IN (${emails.map((e) => `'new:${e}'`).join(",")}); DELETE FROM rate_limits WHERE key LIKE 'login:%'`);

// Codes. A code works once, so `right` hands out one the server has not seen and waits for the clock when
// it must; `peek` gives the same kind of code for an attempt that is expected to be refused unchecked.
// Only the current 30-second step or the next is used, never the one before: the server also takes the
// previous step's code, but only until the clock ticks over, and a request that lands just after the tick
// was refused as a wrong code (one run of this suite failed that way before this was changed).
const stepNow = () => Math.floor(Date.now() / 30_000);
const lastStep = new Map();
const unused = (secret) => [stepNow(), stepNow() + 1].find((s) => s > (lastStep.get(secret) ?? 0));
async function right(secret) { for (;;) { const s = unused(secret); if (s !== undefined) { lastStep.set(secret, s); return totp(secret, s * 30_000); } await sleep(1000); } }
async function peek(secret) { for (;;) { const s = unused(secret); if (s !== undefined) return totp(secret, s * 30_000); await sleep(1000); } }
let wrongs = 0;
/** A six-digit code that is certainly not the right one now. */
function wrong(secret) {
  const good = new Set(secret ? [-2, -1, 0, 1, 2].map((d) => totp(secret, (stepNow() + d) * 30_000)) : []);
  for (;;) { const c = String((111_111 + 7919 * wrongs++) % 1_000_000).padStart(6, "0"); if (!good.has(c)) return c; }
}

const A = await employee(browser, "Anuj Agarwal", "anuj@kayaksa.com", { errs });
const ch = (await api(A, "/api/ws/channels", "POST", { name: `Sign-in checks ${tag}`, private: true })).j.id;
/** An invited client who has set up their authenticator and signed out. `own` is the browser they did it in. */
async function person(first) {
  const email = `${first.toLowerCase()}.${tag}@acme.example`;
  const c = await client(browser, A, ch, `${first} Example`, email, "Acme", { errs });
  lastStep.set(c.secret, stepNow());
  // Leave the workspace before signing out. Left open, it notices the session has ended at its next check
  // (every four seconds) and goes to the sign-in page by itself, which collided with this helper going there
  // (one run stopped at this line with "navigation aborted").
  await c.page.goto(`${BASE}/download`);
  await api(c.page, "/api/auth/logout", "POST", {});
  await c.page.goto(`${BASE}/login`);
  return { email, id: c.id, secret: c.secret, own: c.page };
}
const failed = (email) => n(`SELECT COUNT(*) n FROM audit_log WHERE action = 'meet.signin.failed' AND detail LIKE '%${email}%'`);
const audited = (action, email) => n(`SELECT COUNT(*) n FROM audit_log WHERE action = '${action}' AND detail LIKE '%${email}%'`);

// Everybody is invited and set up before the email stand-in is opened: while it is closed the invitation is
// not emailed, and the person inviting is handed the link, which is what the helper that sets a client up uses.
const c1 = await person("Asha"), c2 = await person("Bala"), c3 = await person("Chitra"), c5 = await person("Dev"), c6 = await person("Esha"), c7 = await person("Farid"), c8 = await person("Gita");
const hari = `hari.${tag}@acme.example`;
const hariToken = (await api(A, `/api/ws/channels/${ch}/members`, "POST", { members: [{ email: hari, name: "Hari Example", org: "Acme" }] })).j.invites[0].link.split("/join/")[1];

await mail.open();
try {
  // ---------------------------------------------------------------- 1
  console.log("One wrong code, then the right one");
  const N1 = await page("Asha's new browser");
  {
    const r1 = await signin(N1, c1.email, wrong(c1.secret));
    const code = await right(c1.secret);
    const r2 = await signin(N1, c1.email, code);
    ok(r1.status === 401 && !r1.j.wait && !r1.h["retry-after"] && r2.status === 200, `one wrong code and then the right one signs in, with no wait and no penalty (${r1.status} then ${r2.status})`);
    ok(n(`SELECT n FROM signin_throttle WHERE key = 'new:${c1.email}'`) === 1, "the right code is not counted as a wrong one, and does not wipe the count of wrong ones");
    const ck = await deviceCookie(N1);
    const days = ck ? (ck.expires - Date.now() / 1000) / 86_400 : 0;
    ok(ck && ck.httpOnly && ck.sameSite === "Strict" && ck.path === "/" && days > 179 && days < 181, `after signing in the browser holds a device token: HttpOnly, SameSite=Strict, for 180 days (${ck ? `${days.toFixed(1)} days` : "no cookie"})`);
    ok(!(await N1.evaluate(() => document.cookie)).includes("kmeet_dev"), "scripts on the page cannot read it");
    const row = ck ? sql(`SELECT member_id, created_at, last_used, expires_at, fails FROM signin_devices WHERE id = '${sha(ck.value)}'`)[0] : null;
    ok(row && row.member_id === c1.id && row.created_at && row.last_used && Date.parse(row.expires_at) > Date.now() + 179 * 86_400_000 && row.fails === 0, "the server keeps it tied to the client, with created, last used and expiry");
    ok(ck && n(`SELECT COUNT(*) n FROM signin_devices WHERE id = '${ck.value}'`) === 0, "and stores only its hash, never the token");
    ok(n(`SELECT COUNT(*) n FROM signin_devices WHERE member_id = '${c1.id}'`) === 2, "the browser the client set up their authenticator in is a known one too");
    const again = await signin(N1, c1.email, code);
    ok(again.status === 401, "a code that was already used is refused, from a known browser too");
  }

  // ---------------------------------------------------------------- 2 and 4
  console.log("Growing waits, and the same answers for an email with no account");
  const ghost = `nobody.${tag}@nowhere.example`;
  const X2 = await page(), G2 = await page();
  const sent = []; // every code sent for Bala, to look for in the logs afterwards
  // The same attempts, step by step, for the real account and for the email that has none.
  const real = [], unreal = [];
  const both = async (codeFor) => {
    const code = await codeFor(); sent.push(code);
    real.push(await signin(X2, c2.email, code, "203.0.113.250"));
    unreal.push(await signin(G2, ghost, wrong(), "198.51.100.250"));
    return real.at(-1);
  };
  const bad = async () => wrong(c2.secret), good = () => peek(c2.secret);
  for (let i = 0; i < 5; i++) await both(bad);
  ok(real.slice(0, 5).every((r) => r.status === 401) && real.slice(0, 4).every((r) => !r.j.wait), "the first five wrong codes are answered at once");
  ok(real[4].j.wait === 30 && /try again in 30 seconds/.test(real[4].j.error), `the fifth says the next try must wait (${real[4].j.error})`);
  const lastBefore = sql(`SELECT totp_last FROM members WHERE id = '${c2.id}'`)[0].totp_last;
  const sixth = await both(bad);
  const ra = Number(sixth.h["retry-after"]);
  ok(sixth.status === 429 && ra >= 25 && ra <= 30 && sixth.j.wait === ra && /Wait \d+ seconds/.test(sixth.j.error), `a sixth try straight away is refused with 429, a Retry-After header and the wait in words (Retry-After ${ra}: ${sixth.j.error})`);
  const early = await both(good);
  ok(early.status === 429 && failed(c2.email) === 5 && sql(`SELECT totp_last FROM members WHERE id = '${c2.id}'`)[0].totp_last === lastBefore, "the right code sent during the wait is refused without being checked");
  const waits = [], retries = [];
  for (let i = 0; i < 4; i++) {
    anHourLater(c2.email, ghost);
    waits.push((await both(bad)).j.wait);
    retries.push(Number((await both(bad)).h["retry-after"]));
  }
  ok(waits.join() === "60,120,240,480", `each further wrong code makes the wait longer: 1, 2, 4, then 8 minutes (${waits.join(", ")} seconds)`);
  ok(retries.every((r, i) => r <= waits[i] && r >= waits[i] - 5), `and Retry-After says so each time (${retries.join(", ")})`);
  anHourLater(c2.email, ghost);
  const tenth = await both(bad), eleventh = await both(bad), twelfth = await both(good);
  const untilMidnight = Number(eleventh.h["retry-after"]);
  ok(tenth.status === 401 && eleventh.status === 429 && eleventh.j.restricted === true && eleventh.j.recover === true && untilMidnight > 0 && untilMidnight <= 86_400, `after ten wrong codes a new browser is held, and is offered the emailed link (${eleventh.j.error})`);
  ok(twelfth.status === 429 && failed(c2.email) === 10, "from then on nothing from a new browser reaches the code check, not even the right code: ten in the day, as before");
  ok(audited("meet.signin.slowed", c2.email) === 1 && audited("meet.signin.restricted", c2.email) === 1, "the start of the waits and the start of the restriction are in the audit log, once each");
  ok(n(`SELECT COUNT(*) n FROM security_events WHERE kind = 'signin.guessing' AND severity = 'high' AND detail LIKE '%${c2.email}%'`) === 1, "Kayak is alerted once, as a high-severity security event");
  const alert = await mail.wait("", /signin guessing/i);
  ok(!!alert && !sent.some((c) => alert.html.includes(c)), "and the alert goes out by email to Kayak's directors, without any code in it [SIMULATED: mail provider stand-in]");
  const logged = [...sql(`SELECT detail FROM audit_log WHERE detail LIKE '%${c2.email}%'`), ...sql(`SELECT detail FROM security_events WHERE detail LIKE '%${c2.email}%'`)].map((r) => r.detail).join("\n");
  ok(logged.length > 100 && !sent.some((c) => logged.includes(c)) && !logged.includes(c2.secret), "no code that was typed appears in the audit log or the security events");

  const same = (a, b) => a.status === b.status && Object.keys(a.j).sort().join() === Object.keys(b.j).sort().join() && a.j.error.replace(/\d+/g, "N") === b.j.error.replace(/\d+/g, "N")
    && Math.abs((a.j.wait || 0) - (b.j.wait || 0)) <= 3 && Math.abs(Number(a.h["retry-after"] || 0) - Number(b.h["retry-after"] || 0)) <= 3 && !!a.h["retry-after"] === !!b.h["retry-after"];
  const differ = real.map((r, i) => (same(r, unreal[i]) ? "" : `step ${i + 1}: ${r.status} ${JSON.stringify(r.j)} / ${unreal[i].status} ${JSON.stringify(unreal[i].j)}`)).filter(Boolean);
  ok(real.length === 18 && !differ.length, `an email with no account gets the same status, words, flags and Retry-After at every one of the ${real.length} steps${differ.length ? `: ${differ[0]}` : ""}`);
  {
    const a = await askLink(X2, c2.email), b = await askLink(G2, ghost);
    const names = async (p) => (await p.context().cookies()).map((c) => c.name).sort().join();
    ok(a.status === 200 && b.status === 200 && a.t === b.t && /If that email has/.test(a.j.message) && (await names(X2)) === (await names(G2)), "asking for the emailed link gets the same answer and the same cookie whether or not the account exists");
    const got = await linkMail(c2.email);
    ok(!!got && (await mail.inbox(ghost)).length === 0, "the link is emailed to the real account only; nothing is sent for an email with no account [SIMULATED: mail provider stand-in]");
  }

  console.log("What the sign-in page shows while a try must wait");
  {
    const ghost2 = `nobody2.${tag}@nowhere.example`;
    const X = await page();
    for (let i = 0; i < 5; i++) await signin(X, ghost2, wrong());
    const U = await page("someone waiting");
    await U.click('[data-t="client"]'); await U.fill("#em", ghost2); await U.fill("#cd", wrong());
    await U.waitForSelector("#rc", { timeout: 8000 }).catch(() => {});
    const seen = await U.evaluate(() => ({ err: document.querySelector(".au-err")?.textContent || "", go: document.querySelector("#go")?.textContent || "", off: !!document.querySelector("#go")?.disabled, em: document.querySelector("#em")?.value, rc: document.querySelector("#rc")?.textContent || "" }));
    ok(/Wait \d+ seconds/.test(seen.err) && seen.off && /^Wait 0:\d\d$/.test(seen.go), `the page gives the wait in words and counts it down on the button (“${seen.go}”: ${seen.err})`);
    ok(seen.rc === "Email me a link for this browser" && seen.em === ghost2, "it offers “Email me a link for this browser”, and keeps the email that was typed");
    const a = await audit(U);
    ok(a.unnamed.length === 0 && a.sw <= a.iw, `every control on it has a name and it fits the window (${a.unnamed.join(" | ") || "all named"})`);
    await shot(U, "signin-wait");
  }

  // ---------------------------------------------------------------- 3
  console.log("Tries spread over many addresses and browsers");
  {
    const P = [await page(), await page(), await page()];
    const out = [];
    for (let i = 0; i < 5; i++) out.push((await signin(P[i % 2], c3.email, wrong(c3.secret))).status);
    const sixth = await signin(P[2], c3.email, wrong(c3.secret));
    ok(out.every((s) => s === 401) && sixth.status === 429 && sixth.j.wait > 0, "after five wrong codes from five addresses, a sixth address in a browser not yet used must wait all the same");
    for (let i = 0; i < 5; i++) { anHourLater(c3.email); out.push((await signin(P[i % 3], c3.email, wrong(c3.secret))).status); }
    anHourLater(c3.email);
    const more = [];
    for (let i = 0; i < 5; i++) more.push((await signin(i < 3 ? P[i] : await page(), c3.email, i === 4 ? await peek(c3.secret) : wrong(c3.secret))).status);
    const ips = n(`SELECT COUNT(DISTINCT ip) n FROM audit_log WHERE action = 'meet.signin.failed' AND detail LIKE '%${c3.email}%'`);
    ok(out.length === 10 && out.every((s) => s === 401) && more.every((s) => s === 429) && failed(c3.email) === 10, `ten wrong codes reach the code check for the account in a day, however many addresses and browsers they come from (${more.join(" ")} after the tenth)`);
    ok(ips === 10, `the server saw each of them come from a different address (${ips} addresses) [the local worker takes CF-Connecting-IP as sent]`);
  }

  // ---------------------------------------------------------------- 5
  console.log("Lock-out abuse: someone who knows the email uses up the wrong codes");
  const thief = await page(); // knows Dev's email and nothing else
  {
    for (let i = 0; i < 10; i++) { if (i >= 5) anHourLater(c5.email); await signin(thief, c5.email, wrong(c5.secret)); }
    const flood = [];
    for (let i = 0; i < 9; i++) flood.push(await signin(thief, c5.email, wrong(c5.secret)));
    const stranger = await signin(await page(), c5.email, await peek(c5.secret));
    ok(failed(c5.email) === 10 && flood.every((r) => r.status === 429) && /ten minutes/.test(flood.at(-1).j.error) && stranger.status === 429, "ten wrong codes, then nine more attempts: new browsers are held, and the ten-minute limit for the email is full as well");

    const before = await deviceCookie(c5.own);
    const mine = await signin(c5.own, c5.email, await right(c5.secret));
    const after = await deviceCookie(c5.own);
    const whyNot = mine.status === 200 ? "" : ` ${mine.j?.error || ""} ${sql(`SELECT detail FROM audit_log WHERE action = 'meet.signin.failed' AND detail LIKE '%${c5.email}%' ORDER BY id DESC LIMIT 1`)[0]?.detail || ""}`;
    ok(mine.status === 200 && (await api(c5.own, "/api/ws/boot")).status === 200, `the client still signs in from the browser they have used before (${mine.status}${whyNot})`);
    ok(before && after && before.value !== after.value && n(`SELECT COUNT(*) n FROM signin_devices WHERE member_id = '${c5.id}'`) === 1 && n(`SELECT COUNT(*) n FROM signin_devices WHERE id = '${sha(before.value)}'`) === 0, "signing in gives that browser a new device token, and the old one stops working");

    // The attacker asks for the link too. It goes to the client's inbox, never to the attacker.
    const asked = await askLink(thief, c5.email);
    const theirs = linkIn(await linkMail(c5.email, 1));
    ok(asked.status === 200 && theirs.length > 40 && (await signin(thief, c5.email, await peek(c5.secret))).status === 429 && (await useLink(thief, crypto.randomBytes(32).toString("base64url"))).status === 400, "the attacker gains nothing by asking for the link: it is emailed to the client, and a made-up link is refused [SIMULATED: mail provider stand-in]");

    // The client, in a browser they have never used, opens that email by mistake.
    const started = Date.now();
    const NB = await (await ctx(browser)).newPage(); watch(NB, "Dev's new browser", errs);
    await NB.goto(`${BASE}/recover/${theirs}`);
    await NB.waitForSelector(".au-err", { timeout: 8000 }).catch(() => {});
    const refusal = (await NB.textContent(".au-err").catch(() => "")) || "";
    ok(/can't be used/.test(refusal) && /different browser/.test(refusal) && (await signin(thief, c5.email, await peek(c5.secret))).status === 429, "a link somebody else asked for does not work in the client's browser, and opening it gives the attacker's browser nothing [SIMULATED: mail provider stand-in]");

    // Then asks for their own, through the page.
    await NB.goto(`${BASE}/login`);
    await NB.click('[data-t="client"]'); await NB.fill("#em", c5.email); await NB.fill("#cd", await peek(c5.secret));
    await NB.waitForSelector("#rc", { timeout: 8000 }).catch(() => {});
    ok(/Too many/.test((await NB.textContent(".au-err").catch(() => "")) || "") && (await NB.isVisible("#rc")), "the client's new browser is told why it is held and is offered “Email me a link for this browser”");
    await shot(NB, "signin-held");
    await NB.click("#rc");
    await NB.waitForSelector(".au-ok", { timeout: 8000 }).catch(() => {});
    ok(/a link is on its way/.test((await NB.textContent(".au-ok").catch(() => "")) || ""), "asking says a link is on its way, without saying whether the account exists");
    const email2 = await linkMail(c5.email, 2);
    const own = linkIn(email2);
    ok(own.length > 40 && own !== theirs && email2.to.join() === c5.email && /Meet by Kayak/.test(email2.subject) && !email2.html.includes(c5.secret), "the email goes to the account's address and carries the link, nothing else that signs anyone in [SIMULATED: mail provider stand-in]");
    await NB.goto(`${BASE}/recover/${own}`);
    await NB.waitForFunction(() => /can carry on/.test(document.querySelector(".au-ok")?.textContent || ""), null, { timeout: 8000 }).catch(() => {});
    ok(/can carry on/.test((await NB.textContent(".au-ok").catch(() => "")) || "") && NB.url() === `${BASE}/login`, `opened in the browser that asked, the link lets it carry on, and the token leaves the address bar (${NB.url()}) [SIMULATED: mail provider stand-in]`);
    ok((await api(NB, "/api/ws/boot")).status === 401 && n(`SELECT COUNT(*) n FROM sessions WHERE user_id = '${c5.id}'`) === 1, "opening the link signs nobody in: the authenticator code is still needed [SIMULATED: mail provider stand-in]");
    ok((await NB.inputValue("#em")) === c5.email, "the form already has the email [SIMULATED: mail provider stand-in]");
    await NB.fill("#cd", await right(c5.secret));
    await NB.waitForURL((u) => u.pathname === "/app", { timeout: 10000 }).catch(() => {});
    const took = Math.round((Date.now() - started) / 1000);
    ok(NB.url() === `${BASE}/app`, `with the code from their authenticator the client is in, from a new browser, ${took} seconds after opening it: no wait is imposed on the way [SIMULATED: mail provider stand-in]`);
    ok(n(`SELECT COUNT(*) n FROM signin_devices WHERE member_id = '${c5.id}'`) === 2 && !!(await deviceCookie(NB)), "that browser is now a known one [SIMULATED: mail provider stand-in]");
    ok((await signin(thief, c5.email, await peek(c5.secret))).status === 429 && failed(c5.email) === 10, "and the attacker is still held: ten wrong codes reached the check, no more");
    ok(audited("meet.signin.recovery.requested", c5.email) === 2 && audited("meet.signin.recovery.refused", c5.email) === 1 && audited("meet.signin.recovery.used", c5.email) === 1, "each request for a link, the refusal and the use are in the audit log [SIMULATED: mail provider stand-in]");
    ok(n(`SELECT COUNT(*) n FROM signin_recovery WHERE id = '${sha(theirs)}'`) === 1 && n(`SELECT COUNT(*) n FROM signin_recovery WHERE id IN ('${theirs}', '${own}') OR browser IN ('${theirs}', '${own}')`) === 0
      && n(`SELECT COUNT(*) n FROM audit_log WHERE detail LIKE '%${theirs}%' OR detail LIKE '%${own}%'`) === 0, "links are stored as hashes only, and appear in no log [SIMULATED: mail provider stand-in]");
  }

  // ---------------------------------------------------------------- 6
  console.log("The emailed link: once, 15 minutes, one browser, five tries");
  {
    // New browsers held for Esha: the state ten wrong codes leave (reached the long way in the checks above).
    sql(`INSERT OR REPLACE INTO signin_throttle (key, day, n, last_at) VALUES ('new:${c6.email}', ${today()}, 10, ${Date.now()})`);
    const B1 = await page(), B2 = await page(), B3 = await page(), B4 = await page();
    await askLink(B1, c6.email);
    const t1 = linkIn(await linkMail(c6.email, 1));
    const elsewhere = await useLink(B2, t1);
    await askLink(B2, c6.email);
    const t2 = linkIn(await linkMail(c6.email, 2));
    const crossed = await useLink(B2, t1);
    ok(t1 && t2 && elsewhere.status === 400 && crossed.status === 400 && (await signin(B2, c6.email, await peek(c6.secret))).status === 429, "a link opened in a different browser is refused, also when that browser has asked for a link of its own, and nothing is gained by trying [SIMULATED: mail provider stand-in]");
    const first = await useLink(B1, t1), second = await useLink(B1, t1);
    ok(first.status === 200 && first.j.tries === 5 && first.j.minutes === 15 && second.status === 400, "in the browser that asked it works once; used a second time it is refused [SIMULATED: mail provider stand-in]");
    ok((await useLink(B2, t1)).status === 400 && (await api(B1, "/api/ws/boot")).status === 401, "a used link is no good to any other browser, and using it signed nobody in [SIMULATED: mail provider stand-in]");
    const tries = [];
    for (let i = 0; i < 5; i++) tries.push(await signin(B1, c6.email, wrong(c6.secret)));
    const sixth = await signin(B1, c6.email, await peek(c6.secret));
    ok(tries.every((r) => r.status === 401 && !r.j.wait) && sixth.status === 429 && sixth.j.restricted === true && audited("meet.signin.recovery.spent", c6.email) === 1, "the link gives that browser five tries at the code; after five wrong ones it is a new browser again, and the right code is refused [SIMULATED: mail provider stand-in]");
    await askLink(B3, c6.email);
    const t3 = linkIn(await linkMail(c6.email, 3));
    sql(`UPDATE signin_recovery SET expires_at = '${new Date(Date.now() - 1000).toISOString()}' WHERE email = '${c6.email}' AND used_at IS NULL`); // sixteen minutes on
    const late = await useLink(B3, t3);
    ok(t3 && late.status === 400, "after 15 minutes the link is refused [SIMULATED: mail provider stand-in]");
    ok(new Set([elsewhere.j.error, crossed.j.error, second.j.error, late.j.error]).size === 1 && /Ask for a new link/.test(late.j.error), "every refusal says the same thing, and what to do next [SIMULATED: mail provider stand-in]");
    await askLink(B4, c6.email);
    const t4 = linkIn(await linkMail(c6.email, 4));
    const opened = await useLink(B4, t4);
    sql(`UPDATE signin_recovery SET grant_until = '${new Date(Date.now() - 1000).toISOString()}' WHERE id = '${sha(t4)}'`);
    ok(opened.status === 200 && (await signin(B4, c6.email, await peek(c6.secret))).status === 429, "the tries a link gives last 15 minutes too [SIMULATED: mail provider stand-in]");
    // The client's own known browser, meanwhile.
    sql(`UPDATE signin_devices SET expires_at = '${new Date(Date.now() - 1000).toISOString()}' WHERE member_id = '${c6.id}'`);
    const stale = await signin(c6.own, c6.email, await peek(c6.secret));
    sql(`UPDATE signin_devices SET expires_at = '${new Date(Date.now() + 86_400_000).toISOString()}' WHERE member_id = '${c6.id}'`);
    const live = await signin(c6.own, c6.email, await right(c6.secret));
    ok(stale.status === 429 && live.status === 200, "a device token past its expiry counts for nothing; one that has not expired signs the client in while new browsers are held");
  }

  // ---------------------------------------------------------------- 7
  console.log("The link cannot be used to flood an inbox");
  {
    const X = await page(), one = addr();
    const fromOne = [];
    for (let i = 0; i < 4; i++) fromOne.push(await askLink(X, c7.email, one));
    const other = await askLink(X, `someone.${tag}@acme.example`, one);
    ok(fromOne.slice(0, 3).every((r) => r.status === 200) && fromOne[3].status === 429 && other.status === 429 && /network/.test(fromOne[3].j.error), `one network address gets three links a day, for any accounts (${fromOne.map((r) => r.status).join(" ")}, then ${other.status} for another email)`);
    const rest = [];
    for (let i = 0; i < 4; i++) rest.push(await askLink(X, c7.email));
    await linkMail(c7.email, 5); await sleep(1500);
    const inbox = await mail.inbox(c7.email);
    ok(rest.map((r) => r.status).join() === "200,200,429,429" && /for this email today/.test(rest[2].j.error) && inbox.length === 5, `one account is emailed five links a day, whoever asks and from wherever (${inbox.length} emails after ${fromOne.length + rest.length} requests) [SIMULATED: mail provider stand-in]`);
    ok(n(`SELECT COUNT(*) n FROM security_events WHERE kind = 'signin.recovery.limit' AND detail LIKE '%${c7.email}%'`) === 1 && audited("meet.signin.recovery.limited", c7.email) === 3, "reaching the limit is a security event, and each refused request is in the audit log");
    const ghost7 = `nobody7.${tag}@nowhere.example`, G = await page();
    const forGhost = [];
    for (let i = 0; i < 6; i++) forGhost.push(await askLink(G, ghost7));
    ok(forGhost.map((r) => r.status).join() === "200,200,200,200,200,429" && forGhost[5].t === rest[2].t && forGhost[0].t === rest[0].t && (await mail.inbox(ghost7)).length === 0, "an email with no account gets the same answers at the same counts, and no email is sent [SIMULATED: mail provider stand-in]");
    ok((await signin(c7.own, c7.email, await right(c7.secret))).status === 200, "none of this touches the client's own browser, which signs in");
  }

  // ---------------------------------------------------------------- 8
  console.log("A known browser has its own limit");
  {
    const out = [];
    for (let i = 0; i < 5; i++) out.push(await signin(c8.own, c8.email, wrong(c8.secret)));
    const sixth = await signin(c8.own, c8.email, wrong(c8.secret));
    const early = await signin(c8.own, c8.email, await peek(c8.secret));
    ok(out.every((r) => r.status === 401) && out[4].j.wait === 30 && sixth.status === 429 && Number(sixth.h["retry-after"]) > 0 && !("recover" in sixth.j) && early.status === 429, "a known browser's own wrong codes: five at once, then it waits like any other, and the right code is refused during the wait");
    const elsewhere = await signin(await page(), c8.email, wrong(c8.secret));
    ok(elsewhere.status === 401 && !elsewhere.j.wait, "that wait is the browser's own: another browser is not made to wait by it");
    const waits = [];
    for (let i = 0; i < 4; i++) { sql(`UPDATE signin_devices SET last_fail = 0 WHERE member_id = '${c8.id}'`); waits.push((await signin(c8.own, c8.email, wrong(c8.secret))).j.wait); }
    sql(`UPDATE signin_devices SET last_fail = 0 WHERE member_id = '${c8.id}'`);
    const tenth = await signin(c8.own, c8.email, wrong(c8.secret));
    ok(waits.join() === "60,120,240,480" && tenth.status === 401 && n(`SELECT COUNT(*) n FROM signin_devices WHERE member_id = '${c8.id}'`) === 0 && !(await deviceCookie(c8.own)), `its waits grow the same way (${waits.join(", ")} seconds), and after ten wrong codes in a row its device token is dropped, on the server and in the browser`);
    ok(n(`SELECT COUNT(*) n FROM security_events WHERE kind = 'signin.guessing' AND user_id = '${c8.id}' AND detail LIKE '%had signed in from%'`) === 1 && n(`SELECT COUNT(*) n FROM audit_log WHERE action = 'meet.signin.device.dropped' AND user_id = '${c8.id}'`) === 1, "Kayak is alerted and the audit log says so");
    await signin(c8.own, c8.email, wrong(c8.secret));
    const from = sql(`SELECT detail FROM audit_log WHERE action = 'meet.signin.failed' AND detail LIKE '%${c8.email}%' ORDER BY id DESC LIMIT 1`)[0].detail;
    ok(/"from":"new"/.test(from) && n(`SELECT n FROM signin_throttle WHERE key = 'new:${c8.email}'`) === 2, "from then on that browser counts as a new one, in the count all new browsers share");
  }

  // ---------------------------------------------------------------- 9
  console.log("Wrong codes while setting up an authenticator");
  {
    const token = hariToken, H = { "CF-Connecting-IP": addr() };
    const id = sql(`SELECT id FROM members WHERE email = '${hari}'`)[0].id;
    const E = await page();
    const accept = (code) => api(E, "/api/auth/invite/accept", "POST", { token, code, name: "Hari Example", accept: true }, H);
    const first = (await api(E, "/api/auth/invite/check", "POST", { token }, H)).j.secret;
    const out = [];
    for (let i = 0; i < 5; i++) out.push(await accept(wrong(first)));
    const sixth = await accept(wrong(first)), early = await accept(totp(first));
    ok(out.every((r) => r.status === 400) && /try again in 30 seconds/.test(out[4].j.error) && sixth.status === 429 && Number(sixth.h["retry-after"]) > 0 && early.status === 429, "at set-up too: five wrong codes at once, then a wait, during which the right code is refused unchecked");
    for (let i = 0; i < 4; i++) { sql(`UPDATE signin_throttle SET last_at = 0 WHERE key = 'enrol:${id}'`); out.push(await accept(wrong(first))); }
    sql(`UPDATE signin_throttle SET last_at = 0 WHERE key = 'enrol:${id}'`);
    const tenth = await accept(wrong(first)), stale = await accept(totp(first));
    ok(tenth.status === 400 && tenth.j.restart === true && stale.status === 400 && sql(`SELECT totp_secret FROM members WHERE id = '${id}'`)[0].totp_secret === null && n(`SELECT COUNT(*) n FROM audit_log WHERE action = 'meet.invite.restricted' AND detail LIKE '%${id}%'`) === 1, "after ten wrong codes that set-up is cancelled: its secret is thrown away, and the audit log says so");
    const second = (await api(E, "/api/auth/invite/check", "POST", { token }, H)).j.secret;
    const done = await accept(totp(second));
    ok(second && second !== first && done.status === 200, "nobody is locked out of set-up: the invitation link starts a fresh one, which completes with the right code");
  }

  // ---------------------------------------------------------------- 10
  console.log("A burst of requests sent together");
  {
    const ghost10 = `nobody10.${tag}@nowhere.example`, X = await page();
    const got = await X.evaluate(([email]) => Promise.all(Array.from({ length: 12 }, (_, i) => fetch("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.251" }, body: JSON.stringify({ email, code: String(500_000 + i) }) }).then((r) => r.status))), [ghost10]);
    const checked = got.filter((s) => s === 401).length, refused = got.filter((s) => s === 429).length;
    const counted = sql(`SELECT n FROM signin_throttle WHERE key = 'new:${ghost10}'`)[0]?.n || 0;
    ok(checked >= 1 && checked <= 5 && checked + refused === 12 && counted === checked && failed(ghost10) === checked, `twelve wrong codes sent at the same moment get no more tries than the five that cost nothing: ${checked} were checked and counted, ${refused} refused`);
  }

  // ---------------------------------------------------------------- 11
  console.log("Known browsers die with the account");
  {
    const devices = (id) => n(`SELECT COUNT(*) n FROM signin_devices WHERE member_id = '${id}'`);
    // Turned off by the Kayak contact.
    const had2 = devices(c2.id);
    const off = await api(A, `/api/ws/people/${c2.id}/disable`, "POST", {});
    ok(had2 >= 1 && off.status === 200 && devices(c2.id) === 0 && n(`SELECT COUNT(*) n FROM signin_recovery WHERE email = '${c2.email}'`) === 0, "turning a client's access off removes their known browsers and any emailed link");
    ok((await signin(c2.own, c2.email, await peek(c2.secret))).status === 401, "their old browser then gets the answer anybody gets");
    // Authenticator reset by the Kayak contact.
    const had5 = devices(c5.id);
    const reset = await api(A, `/api/ws/people/${c5.id}/reset`, "POST", {});
    ok(had5 === 2 && reset.status === 200 && devices(c5.id) === 0 && n(`SELECT COUNT(*) n FROM signin_throttle WHERE key = 'new:${c5.email}'`) === 0, "resetting a client's authenticator removes their known browsers and starts the counts again");
    // Closed by the client. First what their download says.
    const exp = await api(N1, "/api/ws/me/export");
    const kb = exp.j?.known_browsers || [];
    const ck = await deviceCookie(N1);
    ok(kb.length === 2 && kb.every((b) => Object.keys(b).sort().join() === "first_signed_in,last_signed_in,remembered_until") && ck && !JSON.stringify(exp.j).includes(ck.value) && !JSON.stringify(exp.j).includes(sha(ck.value)), "“Download my data” lists the browsers the client has signed in from, by date only: no token and no hash");
    const closed = await api(N1, "/api/ws/me/erase", "POST", { confirm: "ERASE" });
    ok(closed.status === 200 && devices(c1.id) === 0 && n(`SELECT COUNT(*) n FROM signin_throttle WHERE key LIKE '%${c1.email}%'`) === 0 && n(`SELECT COUNT(*) n FROM signin_recovery WHERE email = '${c1.email}'`) === 0, "closing the account removes its device tokens and every sign-in count kept under its email");
    ok((await signin(N1, c1.email, await peek(c1.secret))).status === 401, "the token left in the closed account's browser opens nothing");
  }

  console.log("Nightly housekeeping");
  {
    const out = join(tmpdir(), `signin-policy-e2e-${process.pid}.mjs`);
    buildSync({ entryPoints: [`${REPO}packages/core/src/signin-policy.ts`], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
    const { signinHousekeeping } = await import(out);
    const old = "2026-06-01T00:00:00.000Z";
    sql(`INSERT INTO signin_throttle (key, day, n, last_at) VALUES ('new:old.${tag}@acme.example', ${today() - 1}, 10, 0);
      INSERT INTO signin_devices (id, member_id, created_at, last_used, expires_at) VALUES ('expired-${tag}', 'nobody', '${old}', '${old}', '${old}');
      INSERT INTO signin_recovery (id, browser, email, created_at, expires_at) VALUES ('old-${tag}', 'x', 'old.${tag}@acme.example', '${old}', '${old}')`);
    const live = n(`SELECT COUNT(*) n FROM signin_devices WHERE member_id = '${c7.id}'`);
    // The statements the staff portal runs each night against Meet's database, run here against the local one.
    for (const s of signinHousekeeping(Date.now())) { let i = 0; sql(s.sql.replace(/\?/g, () => { const v = s.bind[i++]; return typeof v === "number" ? String(v) : `'${v}'`; })); }
    ok(n(`SELECT COUNT(*) n FROM signin_throttle WHERE key = 'new:old.${tag}@acme.example'`) === 0 && n(`SELECT COUNT(*) n FROM signin_devices WHERE id = 'expired-${tag}'`) === 0 && n(`SELECT COUNT(*) n FROM signin_recovery WHERE id = 'old-${tag}'`) === 0, "yesterday's counts, expired device tokens and old links are removed");
    ok(n(`SELECT n FROM signin_throttle WHERE key = 'new:${c3.email}'`) === 10 && n(`SELECT n FROM signin_throttle WHERE key = 'mail:${c7.email}'`) >= 5 && live >= 1 && n(`SELECT COUNT(*) n FROM signin_devices WHERE member_id = '${c7.id}'`) === live, "today's counts and live device tokens stay");
    ok((await signin(await page(), c3.email, await peek(c3.secret))).status === 429, "so housekeeping hands nobody a fresh allowance of wrong codes");
  }

  ok(errs.length === 0, `no script errors on the pages used${errs.length ? `: ${errs.slice(0, 3).join(" | ")}` : ""}`);
  note("Email in this suite is a local stand-in for the provider: checks marked [SIMULATED] read emails from it. No real email was sent.");
  note("Not checked here: the Secure flag and the __Host- prefix of the cookies (HTTPS only; the local worker is http), response timing, and a real network edge setting CF-Connecting-IP.");
} finally {
  await mail.close().catch(() => {});
  await browser.close();
}
process.exit(summary());
