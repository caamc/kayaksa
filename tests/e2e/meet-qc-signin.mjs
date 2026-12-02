// First version, written before the change: shows the lock-out on the unchanged code.
import { BASE, launch, ctx, employee, client, api, totp, ok, note, summary, sql } from "./lib/meet.mjs";

const browser = await launch();
const tag = Date.now().toString(36).slice(-5);
const A = await employee(browser, "Anuj Agarwal", "anuj@kayaksa.com");
const tenMinutesLater = () => sql("DELETE FROM rate_limits WHERE key LIKE 'login:%'");
const ch = (await api(A, "/api/ws/channels", "POST", { name: `Lock-out ${tag}`, private: true })).j.id;
const email = `victim.${tag}@acme.example`;
const v = await client(browser, A, ch, "Vera Victim", email, "Acme");
await api(v.page, "/api/auth/logout", "POST", {});
await v.page.goto(`${BASE}/login`);

const attacker = await (await ctx(browser)).newPage(); await attacker.goto(`${BASE}/login`);
const seen = [];
for (let i = 0; i < 10; i++) { const r = await api(attacker, "/api/auth/login", "POST", { email, code: String(100000 + i) }, { "CF-Connecting-IP": `203.0.113.${i + 1}`, "X-Forwarded-For": `198.51.100.${i + 1}` }); seen.push(r.status); if (i === 7) tenMinutesLater(); }
note(`ten wrong codes from someone who only knows the email: ${seen.join(" ")}`);
note(`addresses the server recorded: ${[...new Set(sql(`SELECT ip FROM audit_log WHERE action = 'meet.signin.failed' AND detail LIKE '%${email}%'`).map((r) => r.ip))].join(", ")}`);
tenMinutesLater();
const r = await api(v.page, "/api/auth/login", "POST", { email, code: totp(v.secret, Date.now() + 30_000) });
ok(r.status === 200, `after someone else typed ten wrong codes, the client can still sign in from their own browser (${r.status} ${r.j?.error || ""})`);
await browser.close();
process.exit(summary());
