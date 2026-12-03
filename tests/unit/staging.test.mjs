// Unit tests for staging: who email may go to, where links point, the ribbon, staging's share of the
// monthly limits, the guard that stands between the staging workflow and Cloudflare, and the synthetic
// data. Run with `npm test`. Nothing here talks to Cloudflare or sends anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { Hono } from "hono";

const bundle = (src, name) => {
  const out = join(tmpdir(), `${name}-${process.pid}.mjs`);
  buildSync({ entryPoints: [new URL(src, import.meta.url).pathname], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
  return import(out);
};
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const MAIL = await bundle("../../packages/core/src/mail.ts", "core-mail");
const SITE = await bundle("../../packages/core/src/site.ts", "core-site");
const ICS = await bundle("../../apps/meet/src/ics.ts", "meet-ics-staging");
const USAGE = await bundle("../../apps/meet/src/usage.ts", "meet-usage");
const G = await import("../../scripts/staging-guard.mjs");
const SEED = await import("../../scripts/seed-synthetic.mjs");

// ---------------------------------------------------------------- email
/** Runs sendMail with the provider replaced by a recorder. Returns what was sent and what the caller was told. */
async function send(env, to) {
  const calls = [], real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), body: JSON.parse(init.body) }); return new Response("{}", { status: 200 }); };
  try { return { result: await MAIL.sendMail({ RESEND_API_KEY: "test-key", ...env }, to, "Subject", "<p>Hello</p>"), calls }; }
  finally { globalThis.fetch = real; }
}
test("email: without MAIL_ONLY_TO nothing changes", async () => {
  const one = await send({}, "someone@client.example");
  assert.deepEqual(one.result, { sent: true });
  assert.deepEqual(one.calls[0].body.to, ["someone@client.example"]);
  const many = await send({}, "a@x.example, A@x.example ,b@y.example");
  assert.deepEqual(many.calls[0].body.to, ["a@x.example", "b@y.example"]); // de-duplicated, as before
  assert.deepEqual((await send({ RESEND_API_KEY: "" }, "a@x.example")).result, { sent: false, error: "Email is not configured." });
  assert.deepEqual((await send({}, "")).result, { sent: false, error: "No recipient addresses." });
});
test("email: with MAIL_ONLY_TO, only the listed addresses and domains are written to", async () => {
  const env = { MAIL_ONLY_TO: " Tester@Example.com, @staging.example " };
  for (const to of ["tester@example.com", "TESTER@example.com", "anyone@staging.example", "Test Person <tester@example.com>"]) {
    const r = await send(env, to);
    assert.equal(r.result.sent, true, to);
    assert.equal(r.calls.length, 1, to);
  }
  for (const to of ["other@example.com", "tester@example.com.evil.example", "anyone@sub.staging.example", "anyone@notstaging.example", "tester@example.com@evil.example", "not-an-address"]) {
    const r = await send(env, to);
    assert.equal(r.result.sent, false, to);
    assert.match(r.result.error, /approved test addresses/, to);
    assert.equal(r.calls.length, 0, `${to}: the provider must not be called`);
  }
});
test("email: one address outside the list holds the whole mail back, and the caller is told", async () => {
  const env = { MAIL_ONLY_TO: "tester@example.com" };
  for (const to of [["tester@example.com", "real.person@client.example"], "tester@example.com, real.person@client.example"]) {
    const r = await send(env, to);
    assert.equal(r.result.sent, false);
    assert.equal(r.calls.length, 0);
  }
  assert.equal((await send(env, ["tester@example.com", "TESTER@example.com"])).result.sent, true);
});
test("email: staging with no list sends nothing at all", async () => {
  const r = await send({ ENVIRONMENT: "staging" }, "anyone@example.com");
  assert.equal(r.result.sent, false);
  assert.equal(r.calls.length, 0);
  assert.equal((await send({ ENVIRONMENT: "staging", MAIL_ONLY_TO: "anyone@example.com" }, "anyone@example.com")).result.sent, true);
  assert.equal((await send({ ENVIRONMENT: "production" }, "anyone@example.com")).result.sent, true);
});

// ---------------------------------------------------------------- addresses
test("addresses: production is the default when no variable is set", () => {
  assert.equal(SITE.meetUrl({}), "https://meet.kayaksa.com");
  assert.equal(SITE.internalUrl({}), "https://internal.kayaksa.com");
  assert.equal(SITE.internalUrl({}, "https://meet.kayaksa.com/login"), "https://internal.kayaksa.com");
  assert.equal(SITE.meetUrlFrom({}, "https://internal.kayaksa.com/sso/meet"), "https://meet.kayaksa.com");
  // Local development keeps its ports, as before.
  assert.equal(SITE.internalUrl({}, "http://localhost:8704/login"), "http://localhost:8702");
  assert.equal(SITE.meetUrlFrom({}, "http://localhost:8702/sso/meet"), "http://localhost:8704");
});
test("addresses: a staging copy uses its own, and never falls through to production by its host name", () => {
  const env = { ENVIRONMENT: "staging", MEET_URL: "https://kayaksa-meet-staging.example.workers.dev/", INTERNAL_URL: "https://kayaksa-internal-staging.example.workers.dev" };
  assert.equal(SITE.meetUrl(env), "https://kayaksa-meet-staging.example.workers.dev");
  assert.equal(SITE.internalUrl(env, "https://kayaksa-meet-staging.example.workers.dev/login"), "https://kayaksa-internal-staging.example.workers.dev");
  assert.equal(SITE.meetUrlFrom(env, "https://kayaksa-internal-staging.example.workers.dev/sso/meet"), "https://kayaksa-meet-staging.example.workers.dev");
  // Even on a kayaksa.com host name, the variable wins.
  assert.equal(SITE.meetUrlFrom(env, "https://internal-staging.kayaksa.com/sso/meet"), "https://kayaksa-meet-staging.example.workers.dev");
});
test("addresses: a value that is not a plain https address is ignored", () => {
  for (const bad of ["", "meet.example.com", "javascript:alert(1)", "http://meet.example.com", "ftp://x.example", "//x.example", 42, null])
    assert.equal(SITE.siteOrigin(bad, "https://fallback.example"), "https://fallback.example", String(bad));
  assert.equal(SITE.siteOrigin("https://a.example/path?q=1#h", "x"), "https://a.example");
  assert.equal(SITE.siteOrigin("http://localhost:8704", "x"), "http://localhost:8704");
});
test("addresses: the calendar file carries the site it was made on", () => {
  const mt = { id: "abc-defg-hjk", title: "Review", starts_at: "2026-12-10T04:30:00.000Z", duration_min: 45, host_name: "Sample Staff 0001", host_email: "staff0001@example.com" };
  const prod = ICS.meetingIcs(mt, SITE.meetUrl({}), "2026-12-03T00:00:00.000Z").replace(/\r\n /g, "");
  assert.match(prod, /UID:abc-defg-hjk@meet\.kayaksa\.com\r\n/);
  assert.match(prod, /URL:https:\/\/meet\.kayaksa\.com\/abc-defg-hjk\r\n/);
  const stg = ICS.meetingIcs(mt, SITE.meetUrl({ MEET_URL: "https://kayaksa-meet-staging.example.workers.dev" }), "2026-12-03T00:00:00.000Z").replace(/\r\n /g, "");
  assert.match(stg, /UID:abc-defg-hjk@kayaksa-meet-staging\.example\.workers\.dev\r\n/);
  assert.match(stg, /URL:https:\/\/kayaksa-meet-staging\.example\.workers\.dev\/abc-defg-hjk\r\n/);
  assert.ok(!stg.includes("meet.kayaksa.com"), "a staging calendar file must not mention the live site");
});
test("addresses: the worker code no longer writes the live addresses into links", () => {
  // The two defaults live in one place (packages/core/src/site.ts). Anything else that spells out a live
  // address in a link would send staging users to production.
  const files = ["../../apps/meet/src/auth.ts", "../../apps/meet/src/calendar.ts", "../../apps/meet/src/workspace.ts", "../../apps/meet/src/ics.ts", "../../apps/internal/src/meet.ts", "../../apps/internal/src/confluence.ts", "../../packages/core/src/shield.ts", "../../apps/meet/public/assets/login.js"];
  for (const f of files) {
    const code = read(f).split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    assert.ok(!/https:\/\/(meet|internal)\.kayaksa\.com/.test(code), `${f} still spells out a live address`);
  }
  assert.ok(!/internal\.kayaksa\.com/.test(read("../../apps/internal/src/index.ts").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n").replace(/"\/sso\/graphiq"[\s\S]*$/, "")), "the Meet sign-in hand-off must use the configured address");
});

// ---------------------------------------------------------------- the ribbon
const pageApp = (env) => {
  const app = new Hono();
  app.use("*", SITE.stagingRibbon());
  app.get("/page", (c) => c.html("<!doctype html><html><head><title>T</title></head><body class=\"x\"><main>Hi</main></body></html>"));
  app.get("/data", (c) => c.json({ ok: true }));
  app.get("/gone", (c) => c.html("<body>nope</body>", 404));
  return (path) => app.request(path, {}, env);
};
test("ribbon: every staging page says 'Staging: test data only' and is closed to search engines", async () => {
  const get = pageApp({ ENVIRONMENT: "staging" });
  const r = await get("/page"), html = await r.text();
  assert.equal(r.status, 200);
  assert.match(html, /<body class="x"><div id="staging-ribbon" role="note"[^>]*>Staging: test data only<\/div><main>Hi<\/main>/);
  assert.match(html, /pointer-events:none/); // it must never block a control under it
  assert.equal(r.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.match(r.headers.get("Content-Type"), /text\/html/);
  const j = await get("/data");
  assert.deepEqual(await j.json(), { ok: true }); // data is left alone
  assert.equal(j.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(SITE.withRibbon(SITE.withRibbon("<body></body>")).match(/staging-ribbon/g).length, 1);
});
test("ribbon: production pages are not touched", async () => {
  for (const env of [{}, { ENVIRONMENT: "production" }, { ENVIRONMENT: "Staging " }]) {
    const r = await pageApp(env)("/page"), html = await r.text();
    assert.ok(!html.includes("staging-ribbon"));
    assert.equal(r.headers.get("X-Robots-Tag"), null);
  }
});

// ---------------------------------------------------------------- staging's share of the monthly limits
test("usage: without USAGE_SHARE_PERCENT the limits are exactly as before", () => {
  assert.equal(USAGE.share({}), 1);
  assert.equal(USAGE.limitOf({}, "bytes"), 950e9);
  assert.equal(USAGE.limitOf({}, "av_min"), 9500);
  const v = USAGE.view({ bytes: 0, av_min: 0, audio_min: 0, rec_av_min: 0, rec_audio_min: 0, rtp_min: 0 }, {});
  assert.deepEqual(v.meters.map((m) => [m.id, m.limit, m.stopsAt]), [["bytes", 950, 947], ["av_min", 9500, 9440], ["audio_min", 9500, 9440], ["rec_av_min", 95, 93], ["rec_audio_min", 95, 93], ["rtp_min", 95, 93]]);
});
test("usage: staging's 5% keeps staging and production together inside 1,000 GB", async () => {
  const env = { USAGE_SHARE_PERCENT: "5" };
  assert.equal(USAGE.limitOf(env, "bytes"), 47.5e9);
  assert.ok(USAGE.LIMITS.bytes.limit + USAGE.limitOf(env, "bytes") < 1000e9);
  assert.ok(USAGE.LIMITS.av_min.limit + USAGE.limitOf(env, "av_min") < 10_000);
  for (const k of Object.keys(USAGE.LIMITS)) assert.ok(USAGE.limitOf(env, k) - USAGE.LIMITS[k].reserve > 0, `${k}: something must be left after the reserve`);
  const used = (bytes) => ({ bytes, av_min: 0, audio_min: 0, rec_av_min: 0, rec_audio_min: 0, rtp_min: 0 });
  assert.equal(await USAGE.allow(env, "bytes", 0, used(44e9)), true);
  assert.equal(await USAGE.allow(env, "bytes", 0, used(44.6e9)), false); // 47.5 GB less the 3 GB reserve
  assert.equal(await USAGE.allow({}, "bytes", 0, used(44.6e9)), true); // production is not affected
});
test("usage: the share can only lower a limit, and nonsense gives the smallest share", () => {
  for (const [v, want] of [["100", 1], ["50", 0.5], ["5", 0.05], ["500", 0.05], ["0", 0.05], ["-10", 0.05], ["abc", 0.05], ["4", 0.05], ["", 1], [undefined, 1]])
    assert.equal(USAGE.share({ USAGE_SHARE_PERCENT: v }), want, String(v));
});

// ---------------------------------------------------------------- the guard
const resolved = (app, o = {}) => G.resolveConfig(G.jsonc(read(`../../apps/${app}/wrangler.staging.jsonc`)), { subdomain: "example-acct", meetDb: "3f2b1c4d-1111-4222-8333-444455556666", internalDb: "7a7a7a7a-1111-4222-8333-444455556666", ...o });
test("guard: names must end in -staging", () => {
  assert.deepEqual(G.badNames(["kayaksa-meet-staging", "kayaksa-internal-staging", "kayaksa-brand-staging"]), []);
  for (const n of ["kayaksa-meet", "kayaksa-internal", "kayaksa-meet-staging-2", "staging", "-staging", "kayaksa meet-staging", "KAYAKSA-MEET-STAGING", "kayaksa-meet-staging;x", "", "kayaksa-meet-stagin"])
    assert.equal(G.badNames([n]).length, 1, n);
});
test("guard: the staging settings pass once filled in, and only with staging names and addresses", () => {
  for (const app of ["meet", "internal"]) {
    const cfg = resolved(app);
    assert.deepEqual(G.checkConfig(cfg), [], app);
    assert.ok(cfg.name.endsWith("-staging"));
    assert.ok(!cfg.ai, "Kayak AI is off unless its switch is on");
    assert.ok(!cfg.routes, "staging has no kayaksa.com route");
    assert.deepEqual(G.kayakHosts(JSON.stringify(cfg)), [], "no kayaksa.com address anywhere in staging settings");
    assert.equal(cfg.vars.ENVIRONMENT, "staging");
  }
  assert.deepEqual(resolved("internal").triggers, { crons: [] });
  assert.equal(resolved("internal").vars.SUPERADMIN_EMAILS, "staging-admin@example.com");
  // As committed (not yet filled in) the settings are refused: nothing can be published from them by mistake.
  assert.ok(G.checkConfig(G.jsonc(read("../../apps/meet/wrangler.staging.jsonc"))).length > 0);
});
test("guard: Kayak AI is bound only when its switch is on", () => {
  const on = resolved("meet", { ai: true });
  assert.deepEqual(on.ai, { binding: "AI" });
  assert.deepEqual(G.checkConfig(on, { ai: true }), []);
  assert.match(G.checkConfig(on).join("\n"), /Kayak AI switch is off/);
});
test("guard: anything that points at production is refused", () => {
  const breakIt = (change) => { const c = resolved("meet"); change(c); return G.checkConfig(c).join("\n"); };
  assert.match(breakIt((c) => { c.name = "kayaksa-meet"; }), /does not end in -staging/);
  assert.match(breakIt((c) => { c.d1_databases[0].database_name = "kayaksa-meet"; }), /database "kayaksa-meet"/);
  assert.match(breakIt((c) => { c.r2_buckets[0].bucket_name = "kayaksa-meet"; }), /bucket "kayaksa-meet"/);
  assert.match(breakIt((c) => { c.routes = [{ pattern: "meet.kayaksa.com", custom_domain: true }]; }), /not one the staging guard knows[\s\S]*production address meet\.kayaksa\.com/);
  assert.match(breakIt((c) => { c.vars.MEET_URL = "https://meet.kayaksa.com"; }), /MEET_URL is not a staging address/);
  assert.match(breakIt((c) => { c.vars.INTERNAL_URL = "https://internal.kayaksa.com"; }), /production address internal\.kayaksa\.com/);
  assert.match(breakIt((c) => { c.vars.LEARN = "see https://learn.kayaksa.com/verify"; }), /production address learn\.kayaksa\.com/);
  assert.match(breakIt((c) => { c.vars.ENVIRONMENT = "production"; }), /ENVIRONMENT must be "staging"/);
  assert.match(breakIt((c) => { delete c.vars.ENVIRONMENT; }), /ENVIRONMENT must be "staging"/);
  assert.match(breakIt((c) => { c.durable_objects.bindings[0].script_name = "kayaksa-meet"; }), /points at another worker/);
  assert.match(breakIt((c) => { c.triggers = { crons: ["*/15 * * * *"] }; }), /scheduled jobs/);
  assert.match(breakIt((c) => { c.services = [{ binding: "X", service: "kayaksa-internal" }]; }), /not one the staging guard knows/);
  assert.match(breakIt((c) => { c.workers_dev = false; }), /workers_dev must be true/);
  assert.match(breakIt((c) => { c.vars.USAGE_SHARE_PERCENT = "100"; }), /USAGE_SHARE_PERCENT must be 5/);
  assert.match(breakIt((c) => { c.vars.RESEND_API_KEY = "x"; }), /looks like a secret/);
  assert.match(breakIt((c) => { c.d1_databases[0].database_id = "00000000-0000-0000-0000-000000000003"; }), /no real id yet/);
  // The sender's mailbox is on kayaksa.com and is allowed: it is an email address, not a site.
  assert.deepEqual(G.kayakHosts("Kayak STAGING <no-reply@kayaksa.com>"), []);
  assert.deepEqual(G.kayakHosts("see https://meet.kayaksa.com/x and kayaksa.com, not meet-staging.kayaksa.com.evil"), ["meet.kayaksa.com", "kayaksa.com", "meet-staging.kayaksa.com"]);
});
test("guard: a database id must belong to the staging database it is named for", () => {
  const cfg = resolved("meet");
  const own = [{ uuid: "3f2b1c4d-1111-4222-8333-444455556666", name: "kayaksa-meet-staging" }, { uuid: "99999999-1111-4222-8333-444455556666", name: "kayaksa-meet" }];
  assert.deepEqual(G.checkConfig(cfg, { d1: own }), []);
  assert.match(G.checkConfig(cfg, { d1: [{ uuid: "3f2b1c4d-1111-4222-8333-444455556666", name: "kayaksa-meet" }] }).join("\n"), /belongs to the database "kayaksa-meet"/);
  assert.match(G.checkConfig(cfg, { d1: [] }).join("\n"), /not a database in this account/);
});
test("guard: the staging workflow starts only by hand and reads only the two staging secrets", () => {
  const wf = read("../../.github/workflows/deploy-staging.yml");
  assert.deepEqual(G.checkWorkflow(wf), []);
  assert.match(wf, /"ALL DEPLOYMENTS MUST ALWAYS BE MANUAL\. NO AUTOMATIC DEPLOYMENTS UNDER ANY CIRCUMSTANCES\."/);
  assert.match(wf, /permissions:\n {2}contents: read\n/);
  assert.match(wf, /persist-credentials: false/);
  assert.match(wf, /concurrency:\n {2}group: deploy-staging/);
  // Each metered switch is a boolean that starts off.
  for (const sw of ["kayak_ai", "townhall_media", "turn_relay", "real_email"]) assert.match(wf, new RegExp(`${sw}:\\n\\s+description: "METERED[^\\n]*\\n\\s+type: boolean\\n\\s+default: false`), sw);
  // What a person types never goes straight into a script.
  for (const run of wf.split(/\n\s+run: \|\n/).slice(1)) assert.ok(!/\$\{\{\s*(inputs|github\.event\.inputs)\./.test(run.split(/\n {6}- /)[0]), "an input is pasted into a script");
  // The guard refuses the same file with any other way of starting it, or any other secret.
  assert.match(G.checkWorkflow(wf.replace("on:\n  workflow_dispatch:", "on:\n  push:\n    branches: [main]\n  workflow_dispatch:")).join("\n"), /by hand only/);
  assert.match(G.checkWorkflow(wf.replace("on:\n  workflow_dispatch:", "on:\n  schedule:\n    - cron: '0 3 * * *'\n  workflow_dispatch:")).join("\n"), /by hand only/);
  assert.match(G.checkWorkflow(wf + "\n# x\n          T: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n").join("\n"), /reads the secret CLOUDFLARE_API_TOKEN/);
  assert.match(G.checkWorkflow(wf.replace(/actions\/checkout@[0-9a-f]{40}/, "actions/checkout@v7")).join("\n"), /not pinned/);
  assert.ok(G.checkWorkflow(read("../../.github/workflows/deploy.yml")).length > 0, "the production workflow is not a staging workflow");
});
test("production settings are untouched by staging", () => {
  // Staging lives in its own files. The production settings still name production and nothing staging.
  for (const app of ["meet", "internal"]) {
    const prod = read(`../../apps/${app}/wrangler.jsonc`);
    assert.ok(!/staging/i.test(prod), `${app}: the production settings mention staging`);
    assert.equal(G.jsonc(prod).name, `kayaksa-${app}`);
  }
});

// ---------------------------------------------------------------- synthetic data
test("synthetic data: only made-up people at example.com, in three sizes, the same every time", () => {
  const small = SEED.generate("small"), again = SEED.generate("small");
  assert.deepEqual(small.statements, again.statements);
  const sql = small.statements.join("\n");
  const addresses = sql.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
  assert.ok(addresses.length > 20);
  assert.deepEqual([...new Set(addresses.map((a) => a.split("@")[1]))], ["example.com"]);
  assert.ok(!/kayaksa|anuj|hotmail|outlook|gmail/i.test(sql), "a real name or domain is in the synthetic data");
  for (const m of sql.matchAll(/'(Sample (?:Staff|Client) \d{4})'/g)) assert.match(m[1], /^Sample (Staff|Client) \d{4}$/);
  assert.ok(!/totp_secret|INSERT INTO sessions|INSERT INTO cal_links|INSERT INTO integrations/.test(sql), "no sign-in secret, session or token is written");
  assert.ok(small.statements.every((s) => s.length < 100_000), "each statement fits D1's 100 KB limit");
  assert.ok(small.total < SEED.generate("representative").total);
  assert.ok(SEED.SIZES.large.messages >= 100_000);
  assert.throws(() => SEED.generate("huge"), /No such size/);
});
test("synthetic data: it holds every case migration 0012 changes", () => {
  const sql = SEED.generate("small").statements.join("\n");
  assert.match(sql, /'recording'\)/); // a recording in mid-upload
  assert.match(sql, /'fil'/); // the old code for Filipino
  assert.match(sql, /INSERT INTO calls /);
  assert.match(sql, /'(missed|declined|cancelled)'\)/);
  assert.match(sql, /'\{\}'/); // reactions added and removed
  assert.match(sql, /"👍"/);
  assert.ok(!/last_part_at/.test(sql), "the seed must load on the schema as it was before 0012");
  assert.match(SEED.roomId("syn", 46656 + 5), /^[a-z0-9]{3}-[a-z0-9]{4}-[a-z0-9]{3}$/);
});
