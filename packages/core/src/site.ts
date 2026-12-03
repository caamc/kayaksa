// Where each site lives, and what a staging copy does differently.
//
// Production needs no setting: the addresses below are the defaults, so a worker without these variables
// behaves exactly as before. A staging copy (wrangler.staging.jsonc in apps/meet and apps/internal) sets
// ENVIRONMENT = "staging" and its own addresses, so that no link, calendar file, redirect or sign-in
// hand-off made there ever points at the live service. See docs/staging.md.
import type { MiddlewareHandler } from "hono";

export const PRODUCTION = { meet: "https://meet.kayaksa.com", internal: "https://internal.kayaksa.com" } as const;
export interface SiteEnv { ENVIRONMENT?: string; MEET_URL?: string; INTERNAL_URL?: string }

export const isStaging = (env: { ENVIRONMENT?: string } | undefined | null) => env?.ENVIRONMENT === "staging";

/** A site address from a variable: scheme and host only, no trailing slash. Anything else gives the fallback. */
export function siteOrigin(value: unknown, fallback: string): string {
  try {
    const u = new URL(String(value || ""));
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    return u.protocol === "https:" || (u.protocol === "http:" && local) ? u.origin : fallback;
  } catch { return fallback; }
}
// Without a variable: the live address on kayaksa.com, the usual local port anywhere else (as before).
const byHost = (reqUrl: string | undefined, live: string, local: string) => (!reqUrl || new URL(reqUrl).hostname.endsWith("kayaksa.com") ? live : local);

/** Meet's own address, for the links it writes into emails, calendar events and calendar files. */
export const meetUrl = (env: SiteEnv) => siteOrigin(env.MEET_URL, PRODUCTION.meet);
/** Meet's address as the staff portal hands people over to it (single sign-on). */
export const meetUrlFrom = (env: SiteEnv, reqUrl: string) => siteOrigin(env.MEET_URL, byHost(reqUrl, PRODUCTION.meet, "http://localhost:8704"));
/** The staff portal's address: where Meet sends Kayak staff to sign in, and where alert emails link to. */
export const internalUrl = (env: SiteEnv, reqUrl?: string) => siteOrigin(env.INTERNAL_URL, byHost(reqUrl, PRODUCTION.internal, "http://localhost:8702"));

export const RIBBON_TEXT = "Staging: test data only";
const RIBBON = `<div id="staging-ribbon" role="note" style="position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:2147483647;background:#B3261E;color:#fff;font:700 12px/1.3 Arial,sans-serif;letter-spacing:.3px;padding:4px 14px;border-radius:0 0 8px 8px;white-space:nowrap;pointer-events:none">${RIBBON_TEXT}</div>`;
/** The page with the ribbon as the first thing in its body. It takes no clicks, so nothing under it is blocked. */
export function withRibbon(html: string): string {
  if (html.includes('id="staging-ribbon"')) return html;
  const m = /<body\b[^>]*>/i.exec(html);
  return m ? html.slice(0, m.index + m[0].length) + RIBBON + html.slice(m.index + m[0].length) : html + RIBBON;
}

/**
 * On a staging copy only: every page carries the ribbon, and nothing may be indexed by a search engine.
 * Register it first, so it has the last word on the response. On production it does nothing at all.
 */
export function stagingRibbon(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    if (!isStaging(c.env as SiteEnv) || c.res.status === 101) return;
    const page = c.req.method === "GET" && c.res.status === 200 && (c.res.headers.get("Content-Type") || "").startsWith("text/html");
    // Responses from the static-assets binding have immutable headers; copy before editing.
    c.res = page ? new Response(withRibbon(await c.res.text()), c.res) : new Response(c.res.body, c.res);
    if (page) c.res.headers.delete("Content-Length");
    c.res.headers.set("X-Robots-Tag", "noindex, nofollow");
  };
}
