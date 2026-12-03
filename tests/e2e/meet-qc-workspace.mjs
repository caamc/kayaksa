// The workspace under closer inspection: client sign-in and its limits on wrong codes, Meet Calls and the
// Meetings list, changing and cancelling a meeting, live updates on other people's screens, archived
// conversations, links, files and translation. Added in the December 2026 quality review, which changed
// each of these; the checks keep them as they now are.
// Run with `npm run e2e -- meet-qc-workspace`. Kayak AI is the test stand-in (lib/mock-ai.mjs).
import crypto from "node:crypto";
import { BASE, UA, ROOM, tok, launch, ctx, employee, api, totp, shot, ok, note, summary, sql, sleep } from "./lib/meet.mjs";

const browser = await launch();
const errs = [];
const tag = Date.now().toString(36).slice(-5);
const A = await employee(browser, "Anuj Agarwal", "anuj@kayaksa.com", { errs });
const R = await employee(browser, "Ria Mehta", "ria@kayaksa.com", { errs });
const K = await employee(browser, "Kabir Rao", "kabir@kayaksa.com", { errs });
const ria = (await api(R, "/api/ws/boot")).j.me, kabir = (await api(K, "/api/ws/boot")).j.me;
const n = (q) => sql(q)[0].n;
const tenMinutesLater = () => sql("DELETE FROM rate_limits WHERE key LIKE 'login:%'");

console.log("Invitations and authenticator sign-in");
{
  const ch = (await api(A, "/api/ws/channels", "POST", { name: `Delta engagement ${tag}`, private: true })).j.id;
  const email = `dev.${tag}@delta.example`;
  const inv = await api(A, `/api/ws/channels/${ch}/members`, "POST", { members: [{ email, name: "Dev Patel", org: "Delta" }] });
  const token = inv.j.invites[0].link.split("/join/")[1];
  const anon = await (await ctx(browser)).newPage(); await anon.goto(`${BASE}/login`);
  const login = (code, as = email) => api(anon, "/api/auth/login", "POST", { email: as, code });
  ok((await api(anon, "/api/auth/invite/check", "POST", { token: token.slice(0, -2) + "zz" })).status === 400, "a mistyped invitation link is refused");
  const chk = await api(anon, "/api/auth/invite/check", "POST", { token });
  ok(chk.status === 200 && chk.j.secret, "the invitation opens");
  ok((await api(anon, "/api/auth/invite/accept", "POST", { token, code: "000000", name: "Dev", accept: true })).status === 400, "a wrong authenticator code is refused at set-up");
  ok((await api(anon, "/api/auth/invite/accept", "POST", { token, code: totp(chk.j.secret), name: "Dev", accept: false })).status === 400, "the privacy notice must be accepted");
  ok((await api(anon, "/api/auth/invite/accept", "POST", { token, code: totp(chk.j.secret), name: "Dev Patel", accept: true })).status === 200, "set-up completes with the right code");
  ok((await api(anon, "/api/auth/invite/check", "POST", { token })).status === 400, "the invitation link cannot be used a second time");
  await api(anon, "/api/auth/logout", "POST", {});
  ok((await login(totp(chk.j.secret))).status === 401, "a code that was already used cannot be used again");

  console.log("Guessing the six-digit code");
  // Since December 2026 wrong codes no longer pause the email for everybody until the next day (anyone who
  // knew the email could lock the client out). They are counted per kind of browser: here, someone who knows
  // only the email, in a browser the client has never used. tests/e2e/meet-qc-signin.mjs has the rest.
  tenMinutesLater();
  const stranger = await (await ctx(browser)).newPage(); await stranger.goto(`${BASE}/login`);
  const guess = (code, as = email) => api(stranger, "/api/auth/login", "POST", { email: as, code });
  const anHourLater = (as) => sql(`UPDATE signin_throttle SET last_at = last_at - 3600000 WHERE key = 'new:${as}'; DELETE FROM rate_limits WHERE key LIKE 'login:%'`);
  // The same fifteen attempts for any email: nine at once, then one after each wait, then one more.
  const trial = async (as) => {
    const rs = [];
    for (let i = 0; i < 9; i++) rs.push(await guess(String(100000 + i), as));
    for (let i = 0; i < 5; i++) { anHourLater(as); rs.push(await guess(String(200000 + i), as)); } // someone guessing simply waits and carries on
    rs.push(await guess("300001", as));
    return rs;
  };
  const marks = (rs) => rs.map((r) => `${r.status}${r.j?.wait ? "w" : ""}${r.j?.restricted ? "r" : ""}${/ten minutes/.test(r.j?.error || "") ? "t" : ""}`).join(" ");
  const real = await trial(email);
  ok(real.slice(0, 5).every((r) => r.status === 401) && real[5].status === 429 && real[5].j.wait > 0 && Number(real[5].h["retry-after"]) === real[5].j.wait && /Wait \d+ seconds/.test(real[5].j.error), `after five wrong codes the next try must wait, and is told how long (${real[5].j.error})`);
  ok(real[8].status === 429 && /ten minutes/.test(real[8].j.error), "more than eight attempts in ten minutes for one email are still told to wait ten minutes");
  ok(real[13].status === 401 && real[14].status === 429 && real[14].j.restricted === true && !("paused" in real[14].j), "after ten wrong codes in a day, browsers the client has never used are held for that email");
  const good = () => totp(chk.j.secret, Date.now() + 30_000);
  ok((await guess(good())).status === 429, "while they are held, even the right code is refused from such a browser (so guessing gains nothing)");
  ok(n(`SELECT COUNT(*) n FROM security_events WHERE kind = 'signin.guessing' AND detail LIKE '%${email}%'`) === 1, "Kayak is alerted once, as a high-severity security event");
  ok(n(`SELECT COUNT(*) n FROM audit_log WHERE action = 'meet.signin.restricted' AND detail LIKE '%${email}%'`) === 1 && n(`SELECT COUNT(*) n FROM audit_log WHERE action = 'meet.signin.failed' AND detail LIKE '%${email}%'`) >= 10, "every failed sign-in, and the start of the restriction, is in the audit log");
  // An address with no account behaves the same, so the answers never reveal who has an account.
  tenMinutesLater();
  const ghost = `nobody.${tag}@nowhere.example`;
  const unreal = await trial(ghost);
  ok(marks(unreal) === marks(real) && marks(real) === "401 401 401 401 401w 429w 429w 429w 429t 401w 401w 401w 401w 401 429r", `an email with no account gets exactly the same answers (${marks(unreal)})`);
  // The next day (UTC) the count starts again.
  sql(`UPDATE signin_throttle SET day = day - 1 WHERE key = 'new:${email}'`); tenMinutesLater();
  // …through the sign-in page itself, opened with a forwarding address that points at another site.
  const lp = await (await ctx(browser)).newPage(); await lp.goto(`${BASE}/login?next=//evil.example/x`);
  await lp.click('[data-t="client"]'); await lp.fill("#em", email); await lp.fill("#cd", good());
  await lp.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 10000 }).catch(() => {});
  ok(lp.url() === `${BASE}/app`, `the next day the right code signs the client in, and the page goes to the workspace, never to another site (${lp.url()})`);
  ok(n(`SELECT COUNT(*) n FROM signin_throttle WHERE key = 'new:${email}' AND n > 0`) === 0, "a right code is not counted as a wrong one");
  const emp = await login("123456", "anuj@kayaksa.com");
  ok(emp.status === 400 && emp.j.sso === true, "a Kayak employee's email on the client form is pointed to Kayak Internal");

  console.log("Single sign-on tickets and the session");
  const sso = (claims, extra = "") => `${BASE}/auth/sso?t=${encodeURIComponent(tok({ r: "sso", role: "member", n: "Zed", e: "zed@kayaksa.com", x: Date.now() + 60000, j: crypto.randomUUID(), ...claims }))}${extra}`;
  const open = async (url) => { const p = await (await ctx(browser)).newPage(); await p.goto(url); return p; };
  const t1 = sso({});
  const p1 = await open(t1); ok(p1.url().endsWith("/app"), "a fresh single sign-on ticket signs the employee in");
  ok((await open(t1)).url().includes("/login"), "the same ticket cannot be used twice");
  ok((await open(sso({ x: Date.now() + 86400e3 }))).url().includes("/login"), "a ticket valid for longer than two minutes is refused");
  ok((await open(sso({ r: ROOM, role: "host" }))).url().includes("/login"), "a meeting invitation cannot be used as a sign-in ticket");
  ok(new URL((await open(sso({}, "&next=//evil.example"))).url()).host === new URL(BASE).host, "sign-in never forwards to another site");
  const ck = (await p1.context().cookies()).find((c) => /kmeet/.test(c.name));
  ok(ck && ck.httpOnly && ck.sameSite === "Lax", "the session cookie is HttpOnly and SameSite=Lax");
  await api(p1, "/api/auth/logout", "POST", {});
  ok((await fetch(`${BASE}/api/ws/boot`, { headers: { "User-Agent": UA, Cookie: `${ck.name}=${ck.value}` } })).status === 401, "after signing out, the old session cookie no longer works");
}

console.log("Meet Calls and the Meetings list");
{
  sql("DELETE FROM rate_limits WHERE key LIKE 'call:%'");
  const c1 = (await api(A, "/api/wsx/calls", "POST", { to: [ria.id] })).j;
  ok((await api(R, `/api/ws/poll?since=0`)).j.ring.some((x) => x.id === c1.id), "the person called sees the call ringing");
  await api(R, `/api/wsx/calls/${c1.id}/decline`, "POST", {});
  ok(!(await api(R, `/api/ws/poll?since=0`)).j.ring.some((x) => x.id === c1.id), "declining stops the ringing");
  const c2 = (await api(A, "/api/wsx/calls", "POST", { to: [ria.id], video: true })).j;
  await api(A, `/api/wsx/calls/${c2.id}/end`, "POST", { timeout: true });
  const c3 = (await api(A, "/api/wsx/calls", "POST", { to: [ria.id] })).j;
  const ans = await api(R, `/api/wsx/calls/${c3.id}/answer`, "POST", {});
  ok(ans.status === 200 && ans.j.url === `/${c3.room}`, "answering gives the room to join");
  ok((await api(R, "/api/ws/meetings")).j.upcoming.every((m) => m.id !== c3.room), "a call in progress is not listed as a meeting");
  await api(R, `/api/wsx/calls/${c3.id}/end`, "POST", {}); await api(A, `/api/wsx/calls/${c3.id}/end`, "POST", {});
  const calls = (await api(R, "/api/wsx/calls")).j.calls;
  const st = (id) => calls.find((c) => c.id === id)?.state;
  ok(st(c1.id) === "declined" && st(c2.id) === "missed" && st(c3.id) === "ended", `call history shows declined, missed and ended calls (${st(c1.id)}, ${st(c2.id)}, ${st(c3.id)})`);
  const rooms = [c1.room, c2.room, c3.room];
  const lists = [(await api(R, "/api/ws/meetings")).j, (await api(A, "/api/ws/meetings")).j];
  ok(lists.every((l) => ![...l.upcoming, ...(l.recent || [])].some((m) => rooms.includes(m.id))), "finished calls do not appear under Meetings, upcoming or recent");
  const rows = sql(`SELECT id, status, kind FROM meetings WHERE id IN (${rooms.map((x) => `'${x}'`).join(",")})`);
  ok(rows.length === 3 && rows.every((r) => r.kind === "call" && r.status !== "scheduled"), `a call's room is kept as a call, and closed when the call is over (${rows.map((r) => r.status).join(", ")})`);
  ok((await api(R, `/api/room/${c1.room}`)).status !== 200, "the room of a declined call can no longer be joined");

  console.log("Scheduling, the calendar file, changing and cancelling");
  const inst = (await api(A, "/api/ws/meetings", "POST", {})).j.id;
  ok((await api(A, "/api/ws/meetings")).j.upcoming.some((m) => m.id === inst), "a meeting started with Meet now is listed while it is fresh");
  sql(`UPDATE meetings SET created_at = '${new Date(Date.now() - 13 * 3600e3).toISOString()}' WHERE id = '${inst}'`);
  ok(!(await api(A, "/api/ws/meetings")).j.upcoming.some((m) => m.id === inst), "…and drops off the list after half a day");
  const ch = (await api(A, "/api/ws/channels", "POST", { name: `Steering ${tag}`, private: true, members: [{ id: ria.id }] })).j.id;
  const title = "Board; review, Q3 with the audit committee, the statutory auditors and the independent directors of the company";
  const when = new Date(Date.now() + 2 * 864e5); when.setUTCMinutes(0, 0, 0);
  const sch = (await api(A, "/api/ws/meetings", "POST", { channel_id: ch, title, startsAt: when.toISOString(), duration: 45, invitees: "a@x.example; b@y.example , not-an-email" })).j.id;
  const det = (await api(A, `/api/ws/meetings/${sch}`)).j;
  ok(det.meeting.invitees.length === 2 && det.guestLink?.includes(`/${sch}?t=`), "a scheduled meeting keeps valid invitee emails and gives the host a guest link");
  const ics = (await api(A, `/api/ws/meetings/${sch}/ics`)).t;
  const lines = ics.split("\r\n");
  const unfolded = ics.replace(/\r\n[ \t]/g, "").split("\r\n");
  ok(lines[0] === "BEGIN:VCALENDAR" && unfolded.includes("END:VCALENDAR") && unfolded.includes(`SUMMARY:${title.replace(/([;,])/g, "\\$1")}`) && unfolded.some((l) => /^DTSTART:\d{8}T\d{6}Z$/.test(l)), "the calendar file is valid and escapes punctuation in the title");
  ok(lines.every((l) => Buffer.byteLength(l) <= 75) && ics.endsWith("\r\n"), "no line in the calendar file is longer than the 75 bytes the standard allows (long ones are folded)");
  // changing
  const later = new Date(+when + 3 * 3600e3);
  ok((await api(R, `/api/ws/meetings/${sch}`, "PATCH", { title: "Hijacked" })).status === 403, "only the host can change a meeting");
  ok((await api(A, `/api/ws/meetings/${sch}`, "PATCH", { startsAt: "not a date" })).status === 400, "a date that isn't one is refused");
  const moved = await api(A, `/api/ws/meetings/${sch}`, "PATCH", { title: "Board review, Q3", startsAt: later.toISOString(), duration: 60 });
  const after = (await api(R, "/api/ws/meetings")).j.upcoming.find((m) => m.id === sch);
  ok(moved.status === 200 && after?.title === "Board review, Q3" && after.starts_at === later.toISOString() && after.duration_min === 60, "the host changes the title, time and length; everyone's list shows the change");
  ok((await api(A, `/api/ws/meetings/${sch}`)).j.url.endsWith(`/${sch}`), "the meeting keeps its address when it is moved");
  const told = (await api(R, `/api/ws/channels/${ch}/messages`)).j.messages.filter((m) => m.kind !== "text").map((m) => m.body).join(" | ");
  ok(/Board review, Q3/.test(told) && /moved|changed|renamed/i.test(told), "the conversation is told about the change");
  // in the page: the menu on a meeting offers the change
  await A.goto(`${BASE}/app#meetings`); await A.reload(); await A.waitForSelector(`[data-mm="${sch}"]`);
  await A.click(`[data-mm="${sch}"]`); await A.locator(".menu button", { hasText: "Change the time, title or who can join" }).click();
  await A.fill("#et", "Board review, Q3 (final)"); await shot(A, "qc-change-meeting"); await A.locator("dialog[open] button", { hasText: "Save changes" }).click();
  ok(await A.waitForSelector("text=Board review, Q3 (final)", { timeout: 8000 }).then(() => true).catch(() => false), "the host can change a meeting from its menu on the Meetings screen");
  // cancelling
  ok((await api(R, `/api/ws/meetings/${sch}/cancel`, "POST", {})).status === 403, "only the host can cancel");
  ok((await api(A, `/api/ws/meetings/${sch}/cancel`, "POST", {})).status === 200, "the host cancels");
  ok((await api(A, `/api/room/${sch}`)).status === 404, "a cancelled meeting can no longer be opened");
  ok((await api(A, `/api/ws/meetings/${sch}/cancel`, "POST", {})).status === 409 && (await api(A, `/api/ws/meetings/${sch}`, "PATCH", { title: "Back again" })).status === 404, "a cancelled meeting cannot be cancelled again, or changed back into one");
  const done = (await api(A, "/api/ws/meetings", "POST", { channel_id: ch, title: "Already held" })).j.id;
  sql(`UPDATE meetings SET status = 'ended', started_at = '${new Date(Date.now() - 3600e3).toISOString()}', ended_at = '${new Date().toISOString()}' WHERE id = '${done}'`);
  ok((await api(A, `/api/ws/meetings/${done}/cancel`, "POST", {})).status === 409 && sql(`SELECT status FROM meetings WHERE id = '${done}'`)[0].status === "ended", "a meeting that has been held cannot be cancelled afterwards: its record stays");
}

console.log("Who a meeting is listed for");
{
  // An invitation is for exactly the email invited. (The list used to be matched with a pattern, in which
  // an underscore in someone's email stood for any character.)
  const Q = await employee(browser, "Quality Check", `qc_user.${tag}@kayaksa.com`, { errs });
  const near = (await api(A, "/api/ws/meetings", "POST", { title: `Not for you ${tag}`, startsAt: new Date(Date.now() + 864e5).toISOString(), invitees: [`qcXuser.${tag}@kayaksa.com`] })).j.id;
  const mine = (await api(A, "/api/ws/meetings", "POST", { title: `For you ${tag}`, startsAt: new Date(Date.now() + 864e5).toISOString(), invitees: [`qc_user.${tag}@kayaksa.com`] })).j.id;
  const up = (await api(Q, "/api/ws/meetings")).j.upcoming.map((m) => m.id);
  ok(up.includes(mine) && !up.includes(near), "a meeting is listed for the people invited to it, and not for someone whose email merely looks similar");
  await Q.context().close();
}

console.log("Other people's screens keep up");
const ch = (await api(A, "/api/ws/channels", "POST", { name: `Live ${tag}`, private: true, members: [{ id: ria.id }, { id: kabir.id }] })).j.id;
const say = async (p, body, extra = {}) => (await api(p, `/api/ws/channels/${ch}/messages`, "POST", { body, ...extra })).j.id;
{
  const m1 = await say(A, `Budget is approved ${tag}`);
  await R.goto(`${BASE}/app#c/${ch}`); await R.reload(); await R.waitForSelector(`text=Budget is approved ${tag}`); // Ria has it open and just watches
  const seen = (fn, arg, t = 12000) => R.waitForFunction(fn, arg, { timeout: t }).then(() => true).catch(() => false);
  const shows = (emoji) => seen((e) => [...document.querySelectorAll("#main *")].some((x) => x.children.length === 0 && x.textContent.includes(e)), emoji);
  await api(A, `/api/ws/messages/${m1}/react`, "POST", { emoji: "👍" });
  ok(await shows("👍"), "the first reaction appears on a colleague's open screen");
  await sleep(1500);
  await api(K, `/api/ws/messages/${m1}/react`, "POST", { emoji: "🎉" });
  ok(await shows("🎉"), "a second person's reaction appears too, without reloading");
  await sleep(1200);
  await api(K, `/api/ws/messages/${m1}/react`, "POST", { emoji: "🎉" });
  ok(await seen((e) => ![...document.querySelectorAll("#main *")].some((x) => x.children.length === 0 && x.textContent.includes(e)), "🎉"), "taking a reaction back disappears from a colleague's open screen");
  const marked = () => R.evaluate((t) => /\(edited\)/.test([...document.querySelectorAll("#main .msg, #main [data-mid], #main article, #main li, #main div")].filter((e) => e.textContent.includes(t)).pop()?.textContent || ""), `Budget is approved ${tag}`);
  ok(!(await marked()), "a message that was only reacted to is not marked as edited");
  await sleep(1200);
  await api(A, `/api/ws/messages/${m1}`, "PATCH", { body: `Budget is approved ${tag} - revised` });
  ok(await seen((t) => document.querySelector("#main").textContent.includes(t), `Budget is approved ${tag} - revised`), "an edit appears on a colleague's open screen");
  ok(await marked(), "…and an edited message is marked as edited, even when it has reactions");
  await sleep(1200);
  await api(K, `/api/ws/messages/${m1}/pin`, "POST", { pin: true });
  ok(await seen(() => /pinned a message/.test(document.querySelector("#main").textContent)), "a pin is announced on a colleague's open screen");
  const m2 = await say(K, `Short-lived note ${tag}`);
  ok(await seen((t) => document.querySelector("#main").textContent.includes(t), `Short-lived note ${tag}`), "a new message appears");
  await sleep(1200);
  await api(K, `/api/ws/messages/${m2}`, "DELETE");
  ok(await seen((t) => !document.querySelector("#main").textContent.includes(t), `Short-lived note ${tag}`), "a deleted message disappears from a colleague's open screen");
  await K.goto(`${BASE}/app#meetings`); await K.reload(); await K.waitForSelector(".rail");
  await say(A, `Ping for Kabir ${tag}`);
  ok(await K.waitForFunction(() => /\d/.test(document.querySelector('.rail [data-v="chat"] .dot')?.textContent || ""), null, { timeout: 12000 }).then(() => true).catch(() => false), "an unread badge appears for someone on another screen");
  // The check for changes asks only for what changed since last time, however long the history is.
  const first = (await api(R, "/api/ws/poll?since=0")).j;
  const again = await api(R, `/api/ws/poll?since=${first.since}&at=${encodeURIComponent(first.at)}`);
  ok(again.status === 200 && again.j.messages.length === 0 && again.j.edits.length === 0 && again.j.at >= first.at, "checking for changes when nothing has changed returns nothing to redraw");
}

console.log("Links, archived conversations and files");
{
  await say(A, `See https://medium.com/@Kabir Rao and https://example.com/@Ria for details, cc @Kabir Rao`);
  await say(A, `Profile link https://www.linkedin.com/in/@Ria`);
  sql(`UPDATE members SET name = 'Ria' WHERE id = '${ria.id}'`);
  await R.reload(); await R.waitForSelector(".rail"); await sleep(1500);
  const links = await R.evaluate(() => [...document.querySelectorAll("#main a[href^=http]")].map((a) => a.getAttribute("href")));
  ok(links.includes("https://medium.com/@Kabir") && links.includes("https://example.com/@Ria") && links.includes("https://www.linkedin.com/in/@Ria") && links.every((h) => !/[<>"]|span/.test(h)), "a link that contains @ and a colleague's name still works as a link");
  ok(await R.evaluate(() => [...document.querySelectorAll("#main .mention")].some((m) => m.textContent === "@Kabir Rao")), "…and a real @mention next to it is still marked as a mention");
  sql(`UPDATE members SET name = 'Ria Mehta' WHERE id = '${ria.id}'`);
  await api(A, `/api/ws/channels/${ch}`, "PATCH", { archived: true });
  const post = await api(R, `/api/ws/channels/${ch}/messages`, "POST", { body: "still here?" });
  ok(post.status === 403 && /archived/.test(post.j.error), "an archived conversation no longer accepts messages, and says why");
  ok((await api(R, `/api/ws/channels/${ch}/tasks`, "POST", { title: "late task" })).status === 403 && (await api(R, "/api/ws/meetings", "POST", { channel_id: ch, title: "late meeting" })).status === 403, "…nor new tasks or meetings");
  ok((await api(R, `/api/ws/channels/${ch}/messages`)).status === 200, "it can still be read");
  await api(A, `/api/ws/channels/${ch}`, "PATCH", { topic: "new topic" });
  ok(sql(`SELECT archived FROM channels WHERE id = '${ch}'`)[0].archived === 1, "changing the topic of an archived conversation does not bring it back");
  const outsider = await api(K, `/api/ws/channels/${(await api(A, "/api/ws/channels", "POST", { name: `Closed ${tag}`, private: true, archived: true })).j.id}/messages`, "POST", { body: "hello" });
  ok(outsider.status === 403 && !/archived/.test(outsider.j?.error || ""), "someone outside a conversation is not told whether it is archived");
  const ch2 = (await api(A, "/api/ws/channels", "POST", { name: `Files ${tag}`, private: true })).j.id;
  const put = (name, type, body = "x") => A.evaluate(async ([ch, name, type, body]) => (await fetch(`/api/ws/channels/${ch}/files`, { method: "POST", headers: { "X-File-Name": name, "Content-Type": type }, body })).status, [ch2, name, type, body]);
  ok((await put("%E0%A4%A", "text/plain")) === 400, "a file with a garbled name is refused politely");
  for (const [name, want] of [["report.pdf", 200], ["macro.exe", 400], ["page.html", 400], ["script.js", 400], ["archive.zip", 200], ["shortcut.lnk", 400]]) ok((await put(encodeURIComponent(name), "application/octet-stream")) === want, `${name}: ${want === 200 ? "accepted" : "refused"}`);
  ok((await put("image.svg", "image/svg+xml", "<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>")) === 200, "image.svg: accepted");
  const f = (await api(A, `/api/ws/channels/${ch2}/files`)).j.files.find((x) => /svg/.test(x.name));
  const h = await A.evaluate(async (id) => { const r = await fetch(`/files/${id}?inline=1`); return { type: r.headers.get("content-type"), disp: r.headers.get("content-disposition"), csp: r.headers.get("content-security-policy") }; }, f.id);
  ok(/octet-stream/.test(h.type) && /^attachment/.test(h.disp) && /sandbox/.test(h.csp), "an SVG is only ever served as a download, never shown as a page");
}

console.log("Translation and recaps (Kayak AI simulated)");
{
  const tr = (text, to) => api(A, "/api/ws/translate", "POST", { text, to });
  const langs = await A.evaluate(async () => { const m = await import("/assets/langs.js"); return { read: m.READ_IN, names: m.LANGUAGES }; });
  ok(langs.read.length >= 100 && ["hi", "mr", "te", "ta", "bn", "gu", "kn", "ml", "pa", "ur", "or", "as", "ne", "sd"].every((k) => langs.read.includes(k)), `people can read in ${langs.read.length} languages, including 14 Indian languages`);
  let r = await tr("Good morning", "hi");
  ok(r.status === 200 && r.j.to === "hi" && r.j.text === "[m2m auto>hi] Good morning", "a language the translation model knows goes to the translation model");
  r = await tr("Good morning", "te");
  ok(r.status === 200 && r.j.text === "[writer>Telugu] Good morning", "Telugu, which the translation model does not know, goes to the language model instead");
  r = await tr("Good morning", "tl");
  ok(r.status === 200 && /^\[m2m auto>tl\]/.test(r.j.text), "Filipino is translated (under its standard code)");
  r = await tr("Good morning [m2m-down]", "hi");
  ok(r.status === 200 && /^\[writer>Hindi\]/.test(r.j.text), "when the translation model fails, the language model takes over");
  r = await tr("Good morning [ai-down]", "hi");
  ok(r.status === 502 && /couldn't be translated into Hindi/.test(r.j.error) && !JSON.stringify(r.j).includes("Good morning"), "when translation fails altogether it says so, instead of handing back the original as if translated");
  ok((await api(A, "/api/ws/me", "PATCH", { lang: "te" })).status === 200 && sql(`SELECT lang FROM members WHERE email = 'anuj@kayaksa.com'`)[0].lang === "te", "Telugu can be chosen as the language to read in");
  await api(A, "/api/ws/me", "PATCH", { lang: "xx" });
  ok(sql(`SELECT lang FROM members WHERE email = 'anuj@kayaksa.com'`)[0].lang === "te", "a language that isn't on the list is ignored");
  await api(A, "/api/ws/me", "PATCH", { lang: "en" });
  const ch3 = (await api(A, "/api/ws/channels", "POST", { name: `Recap ${tag}`, private: true })).j.id;
  for (const body of ["We agreed the fee.", "Draft goes out on Friday."]) await api(A, `/api/ws/channels/${ch3}/messages`, "POST", { body });
  r = await api(A, `/api/ws/channels/${ch3}/summary`, "POST", {});
  ok(r.status === 200 && /Simulated recap/.test(r.j.summary), "a recap of a conversation is written (simulated)");
  // in the page: translate a message from its menu
  await A.goto(`${BASE}/app#settings`); await A.reload(); await A.waitForSelector(".rail"); await sleep(800);
  const text = await A.evaluate(() => document.querySelector("#main")?.innerText || "");
  ok(!/\b45 languages\b|14 Indian languages and English/.test(text), "Settings no longer quotes the old language counts");
}

console.log("script errors:", errs.slice(0, 6));
ok(errs.length === 0, "no script errors");
await browser.close();
process.exit(summary());
