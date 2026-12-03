// The staff portal's connection to the AI hub (packages/core/src/aiplugs.ts). Every AI call in the portal
// starts here, so no module reads a provider key from the environment itself.
import { connect, loadPlugs, sealPlug, sealable, AiHub, PLUG_KINDS, PlugKind } from "../../../packages/core/src/aiplugs";
import { Env } from "./env";

/** The portal's own copy of the plugs is sealed under a key derived from AUTH_ENCRYPTION_KEY, like authenticator secrets. */
export const hub = (env: Env): Promise<AiHub> => connect(env, { db: env.DB, secret: env.AUTH_ENCRYPTION_KEY, site: "internal" });

/**
 * Sends the plugs and the website's choices to the website's database, sealed under the secret the
 * website already shares with the portal (KAY_VOICE_KEY). Returns "" when the website can read them,
 * otherwise the reason in plain words; the website then keeps running from its deployment secrets.
 */
export async function publishToWebsite(env: Env): Promise<string> {
  if (!env.WWW_DB) return "The website database is not connected to the portal, so the website runs as deployed.";
  if (!sealable(env.KAY_VOICE_KEY)) return "The secret the portal shares with the website (KAY_VOICE_KEY) is not on the portal yet, so the website runs as deployed. Publish the website once from the deploy workflow, then press “Send to the website again”.";
  const state = await loadPlugs(env.DB, env.AUTH_ENCRYPTION_KEY);
  const at = new Date().toISOString(), w = env.WWW_DB;
  const kinds = Object.keys(state.keys) as PlugKind[];
  const routes = Object.entries(state.routes).filter(([id]) => id.startsWith("www."));
  const stmts = [
    // Replace the copy: what is no longer in the portal must not stay readable on the website.
    w.prepare(`DELETE FROM ai_plugs WHERE kind NOT IN (${kinds.map(() => "?").join(",") || "''"})`).bind(...kinds),
    w.prepare(`DELETE FROM ai_routes WHERE use_id NOT IN (${routes.map(() => "?").join(",") || "''"})`).bind(...routes.map(([id]) => id)),
  ];
  for (const k of kinds) {
    const p = state.keys[k]!; // sealed again for the website, together with its address (see sealPlug)
    stmts.push(w.prepare("INSERT INTO ai_plugs (kind, sealed, url, model, set_at) VALUES (?1,?2,?3,?4,?5) ON CONFLICT(kind) DO UPDATE SET sealed = ?2, url = ?3, model = ?4, set_at = ?5").bind(k, await sealPlug(k, p.key, env.KAY_VOICE_KEY!, p.url), p.url, p.model, at));
  }
  for (const [id, r] of routes) stmts.push(w.prepare("INSERT INTO ai_routes (use_id, plug, model, set_at) VALUES (?1,?2,?3,?4) ON CONFLICT(use_id) DO UPDATE SET plug = ?2, model = ?3, set_at = ?4").bind(id, r.plug, r.model, at));
  try { await w.batch(stmts); } catch { return "The website's database does not have the AI connections tables yet. Publish the website from the deploy workflow, then press “Send to the website again”."; }
  return "";
}

/** True when the website's copy opens with the shared secret and matches the portal's. Compares in memory; returns no key. */
export async function websiteInStep(env: Env): Promise<boolean> {
  if (!env.WWW_DB || !sealable(env.KAY_VOICE_KEY)) return false;
  const [mine, theirs] = await Promise.all([loadPlugs(env.DB, env.AUTH_ENCRYPTION_KEY), loadPlugs(env.WWW_DB, env.KAY_VOICE_KEY)]);
  if (theirs.problem) return false;
  for (const k of PLUG_KINDS) { const a = mine.keys[k], b = theirs.keys[k]; if (!!a !== !!b || (a && b && (a.key !== b.key || a.url !== b.url || a.model !== b.model))) return false; }
  const www = (r: typeof mine.routes) => JSON.stringify(Object.entries(r).filter(([id]) => id.startsWith("www.")).sort());
  return www(mine.routes) === www(theirs.routes);
}
