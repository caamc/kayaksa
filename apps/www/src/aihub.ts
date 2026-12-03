// The website's connection to the AI hub (packages/core/src/aiplugs.ts). Kay and the weekly learning job
// ask the hub which key and model to use, so nothing here reads a provider key from the environment itself.
//
// The staff portal writes this site's copy of the AI connections into this site's database, sealed under
// KAY_VOICE_KEY (the secret the two already share). Without that secret, without the tables, or with
// nothing saved, the hub holds the deployment's own keys only and the site behaves as it always has.
import { connect, AiHub, NO_PLUGS } from "../../../packages/core/src/aiplugs";
import { relevant, teachPrompt } from "../../../packages/core/src/teach";
import type { Env } from "./env";

const latest = new WeakMap<object, AiHub>();
/** Reads the connections. Call once at the start of a request or job that uses AI. */
export async function loadHub(env: Env): Promise<AiHub> {
  const h = await connect(env, { db: env.DB, secret: env.KAY_VOICE_KEY, site: "www" });
  latest.set(env, h);
  return h;
}
/** The hub last read (the connections are the same for every visitor); before any read, the deployment alone. */
export const kai = (env: Env): AiHub => latest.get(env) || new AiHub(env, NO_PLUGS, { site: "www" });

/**
 * Teaching items approved for website visitors that fit this question, as a section for Kay's
 * instructions. Only items the staff portal marked for visitors are ever in this database. Counts the use.
 */
export async function kayTeaching(env: Env, question: string): Promise<string> {
  const rows = await env.DB.prepare("SELECT id, kind, question, answer FROM kay_teach WHERE status = 'approved' ORDER BY updated_at DESC LIMIT 400").all<any>().catch(() => null);
  if (!rows?.results.length) return "";
  const picked = relevant(rows.results.map((r: any) => ({ ...r, status: "approved" as const, audience: "visitors" as const })), question, "visitors");
  if (picked.length) await env.DB.batch(picked.map((p: any) => env.DB.prepare("UPDATE kay_teach SET uses = uses + 1, last_used = ? WHERE id = ?").bind(new Date().toISOString(), p.id))).catch(() => {});
  return teachPrompt(picked);
}
