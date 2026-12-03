// internal.kayaksa.com — Kayak's staff portal. Everything except the sign-in pages requires a
// password plus TOTP two-factor session.
import { shield, pruneSecurity, auditFull } from "../../../packages/core/src/shield";
import { Hono } from "hono";
import { securityHeaders, sameOrigin, HttpError } from "../../../packages/core/src/http";
import { learnApi } from "../../../packages/learnkit/src/routes";
import { Env, User } from "./env";
import { auth, loadUser } from "./auth";
import { me, admin } from "./admin";
import { brand, brandFiles } from "./brand";
import { tools, network } from "./directory";
import { ai } from "./assistant";
import { cards, decks } from "./studio";
import { website } from "./website";
import { security } from "./security";
import { learnSales } from "./learnsales";
import { meet } from "./meet";
import { confluence, scheduledConfluence } from "./confluence";
import { dash } from "./dash";
import { ops } from "./ops";
import { workspace } from "./workspace";
import { briefs } from "./briefs";
import { clientTools, runChecks } from "./clienttools";
import { grow, checkCompetitors } from "./grow";
import { people, runCelebrations } from "./people";
import { vault } from "./vault";
import { driveApi, drivePages } from "./gdrive";
import { settings } from "./aisettings";
import { train } from "./train";
import { signMeet } from "../../../packages/core/src/meettoken";
import { signinHousekeeping } from "../../../packages/core/src/signin-policy";
import { stagingRibbon, meetUrlFrom } from "../../../packages/core/src/site";
import { sweepTails } from "../../../packages/core/src/recording";

type V = { Bindings: Env; Variables: { user: User } };
const app = new Hono<V>();

// A staging copy says so on every page. On production this does nothing.
app.use("*", stagingRibbon());
app.use("*", securityHeaders({ noindex: true, frame: ["'self'", "blob:"], permissions: "camera=(), microphone=(self), fullscreen=(self), geolocation=(), payment=(), usb=()" }));
app.use("*", shield("internal", (e) => e.DB, { allowGoodBots: false }));
app.use("/api/*", sameOrigin());
app.onError((e: any, c) => {
  const status = e instanceof HttpError ? e.status : e?.status || 500;
  if (status >= 500) console.error("internal error", e?.stack || e);
  return c.json({ error: status >= 500 ? "Something went wrong on our side. Try again; if it keeps happening, tell an administrator." : e.message }, status);
});

app.get("/robots.txt", (c) => c.text("User-agent: *\nDisallow: /\n"));
app.get("/healthz", (c) => c.json({ ok: true, site: "internal" }));

app.route("/api/auth", auth);

// Everything below needs a full session.
const guard = async (c: any, next: any) => {
  const u = await loadUser(c);
  if (!u) {
    if (c.req.path.startsWith("/api/") || c.req.path.startsWith("/files/")) return c.json({ error: "Your session has ended. Sign in again." }, 401);
    // Keep the query for the Meet and GraphIQ hand-backs (/sso/meet?next=…) so people land where they started.
    const q = c.req.path === "/sso/meet" || c.req.path === "/sso/graphiq" ? new URL(c.req.url).search : "";
    const back = c.req.path === "/" ? "" : `?next=${encodeURIComponent(c.req.path + q)}`;
    return c.redirect(`/login${back}`, 302);
  }
  c.set("user", u);
  await next();
  c.res = new Response(c.res.body, c.res);
  if (!c.req.path.startsWith("/files/")) c.res.headers.set("Cache-Control", "private, no-store");
};

app.use("/api/me/*", guard);
app.use("/api/me", guard);
app.use("/api/admin/*", guard);
app.use("/api/brand/*", guard);
app.use("/api/tools/*", guard);
app.use("/api/tools", guard);
app.use("/api/network/*", guard);
app.use("/api/network", guard);
app.use("/api/ai/*", guard);
app.use("/api/cards/*", guard);
app.use("/api/cards", guard);
app.use("/api/decks/*", guard);
app.use("/api/decks", guard);
app.use("/api/learn/*", guard);
app.use("/api/website/*", guard);
app.use("/api/security/*", guard);
app.use("/api/learnsales/*", guard);
app.use("/api/learnsales", guard);
app.use("/api/meet/*", guard);
app.use("/api/meet", guard);
app.use("/api/confluence/*", guard);
app.use("/api/confluence", guard);
for (const p of ["dash", "ops", "workspace", "briefs", "clienttools", "grow", "people", "vault", "settings", "train"]) { app.use(`/api/${p}`, guard); app.use(`/api/${p}/*`, guard); }
app.use("/oauth/*", guard);
app.route("/api/vault/drive", driveApi);
app.route("/oauth/drive", drivePages);
app.use("/files/*", guard);
app.use("/app", guard);
app.use("/app/*", guard);

app.route("/api/me", me);
app.route("/api/admin", admin);
app.route("/api/brand", brand);
app.route("/files/brand", brandFiles);
app.route("/api/tools", tools);
app.route("/api/network", network);
app.route("/api/ai", ai);
app.route("/api/cards", cards);
app.route("/api/decks", decks);
app.route("/api/website", website);
app.route("/api/security", security);
app.route("/api/learnsales", learnSales);
app.route("/api/meet", meet);
app.route("/api/confluence", confluence);
app.route("/api/dash", dash);
app.route("/api/ops", ops);
app.route("/api/workspace", workspace);
app.route("/api/briefs", briefs);
app.route("/api/clienttools", clientTools);
app.route("/api/grow", grow);
app.route("/api/people", people);
app.route("/api/vault", vault);
app.route("/api/settings", settings);
app.route("/api/train", train);
app.route(
  "/api/learn",
  learnApi({
    internal: true,
    learner: async (c) => {
      const u = c.get("user") as User;
      return u ? { id: u.id, name: u.name || u.email } : null;
    },
    verifyBase: (c) => `${(c.env.LEARN_URL || "https://learn.kayaksa.com").replace(/\/$/, "")}/verify/`,
    // Mirror staff certificates into the learn database so learn.kayaksa.com/verify can confirm them.
    onIssued: async (c, l, cert) => {
      const ldb = (c.env as Env).LEARN_DB;
      if (!ldb) return;
      await ldb.prepare("INSERT OR IGNORE INTO certificates (id, user_id, kind, ref_id, holder, title, issued_at) VALUES (?,?,?,?,?,?,?)")
        .bind(cert.id, `staff:${l.id}`, cert.kind, cert.ref, l.name, cert.title, cert.issued_at).run()
        .catch((e: any) => console.error("certificate mirror failed", e?.message));
    },
  }),
);
app.all("/api/*", (c) => c.json({ error: "Not found." }, 404));

// Pages
const page = (c: any, path: string) => c.env.ASSETS.fetch(new Request(new URL(path, c.req.url)));
app.get("/", async (c) => ((await loadUser(c)) ? c.redirect("/app", 302) : c.redirect("/login", 302)));
app.get("/login", (c) => page(c, "/auth.html"));
app.get("/setup", (c) => page(c, "/auth.html"));
app.get("/welcome", (c) => page(c, "/auth.html"));
app.get("/app", (c) => page(c, "/app/index.html"));
app.get("/app/", (c) => page(c, "/app/index.html"));

// Single sign-on to Meet by Kayak. Staff are already signed in here with password + two-factor; this
// hands Meet a one-time ticket that is valid for 60 seconds. Meet refuses a ticket it has seen before.
app.use("/sso/meet", guard);
app.get("/sso/meet", async (c) => {
  const u = c.get("user") as any;
  if (!c.env.MEET_SIGNING_KEY) return c.text("Meet by Kayak is not connected yet. Run the deploy workflow with meet included.", 503);
  const j = crypto.randomUUID();
  const t = await signMeet(c.env.MEET_SIGNING_KEY, { r: "sso", role: "member", n: u.name || u.email, e: u.email, x: Date.now() + 60_000, j });
  await auditFull(c as any, c.env.DB, u.id, "meet.sso.issued", null);
  const next = c.req.query("next");
  // A staging portal names its own Meet in MEET_URL, so a staging ticket is never carried to the live Meet.
  const meet = meetUrlFrom(c.env, c.req.url);
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  return c.redirect(`${meet}/auth/sso?t=${encodeURIComponent(t)}${next && /^\/[a-z0-9#/_-]*$/i.test(next) ? `&next=${encodeURIComponent(next)}` : ""}`, 302);
});

// Single sign-on to Kayak GraphIQ, the same way as Meet: a 60-second, one-time signed ticket.
// GraphIQ manages its own roles (Admin, Approver, Analyst, Viewer); `ir` tells it the portal role.
app.use("/sso/graphiq", guard);
app.get("/sso/graphiq", async (c) => {
  const u = c.get("user") as any;
  if (!c.env.GRAPHIQ_SIGNING_KEY) return c.text("Kayak GraphIQ is not connected yet. Run the deploy workflow with graphiq included.", 503);
  const t = await signMeet(c.env.GRAPHIQ_SIGNING_KEY, { r: "graphiq", role: "member", n: u.name || u.email, e: u.email, x: Date.now() + 60_000, j: crypto.randomUUID(), ir: u.role } as any);
  await auditFull(c as any, c.env.DB, u.id, "graphiq.sso.issued", null);
  const next = c.req.query("next");
  const gq = new URL(c.req.url).hostname.endsWith("kayaksa.com") ? "https://graphiq.kayaksa.com" : "http://localhost:8705";
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  return c.redirect(`${gq}/auth/sso?t=${encodeURIComponent(t)}${next && /^\/app[a-z0-9#/_-]*$/i.test(next) ? `&next=${encodeURIComponent(next)}` : ""}`, 302);
});

// Static files. App code and the shared design system are public (they hold no data); /app/* is guarded above.
app.all("*", async (c) => {
  const res = await c.env.ASSETS.fetch(c.req.raw);
  if (res.status === 404) return c.text("Not found", 404);
  return res;
});

export default {
  fetch: app.fetch,
  async scheduled(e: ScheduledEvent, env: Env) {
    // Every 15 minutes: client tools monitoring. The rest runs once a day, at 01:30 to 01:45 UTC.
    await runChecks(env.DB).catch((err) => console.error("monitors", err?.message));
    const t = new Date(e.scheduledTime);
    if (!(t.getUTCHours() === 1 && t.getUTCMinutes() >= 30 && t.getUTCMinutes() < 45)) return;
    await pruneSecurity(env.DB);
    if (env.WWW_DB) await pruneSecurity(env.WWW_DB).catch(() => {});
    // Confluence: after the 25th, Kayak AI drafts the next issue on its own. It is never released without approval.
    await scheduledConfluence(env).catch((e) => console.error("confluence", e?.message));
    await runCelebrations(env).catch((e) => console.error("celebrations", e?.message));
    await checkCompetitors(env).catch((e) => console.error("competitors", e?.message));
    // Kayak Meet housekeeping (meet.kayaksa.com has no cron of its own; the account allows five).
    if (env.MEET_DB) {
      await pruneSecurity(env.MEET_DB).catch(() => {});
      // Short rate-limit counters are cleared. Sign-in counters are not short: today's counts of wrong codes and
      // of emailed sign-in links stay, so this job cannot hand a guesser a fresh allowance; counts from earlier
      // days, and known browsers and emailed links past their expiry, are removed. (codefail: is where the
      // count was kept until December 2026. Today's are left alone in case Meet is published after this portal.)
      await env.MEET_DB.prepare("DELETE FROM rate_limits WHERE key NOT LIKE 'codefail:%' OR window < ?").bind(Math.floor(Date.now() / 86_400_000)).run().catch(() => {});
      for (const s of signinHousekeeping(Date.now())) await env.MEET_DB.prepare(s.sql).bind(...s.bind).run().catch(() => {});
      // Sessions past their expiry are removed.
      await env.MEET_DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(new Date().toISOString()).run().catch(() => {});
      await env.MEET_DB.prepare("UPDATE meetings SET status = 'ended', ended_at = COALESCE(ended_at, ?) WHERE status = 'live' AND started_at < ?").bind(new Date().toISOString(), new Date(Date.now() - 12 * 3_600_000).toISOString()).run().catch(() => {});
    }
    // Recording checkpoints are deleted as recordings are closed. Any still in storage after a week belong to nothing.
    if (env.MEET_REC) await sweepTails(env.MEET_REC).catch((e) => console.error("meet recording checkpoints", e?.message));
  },
};
