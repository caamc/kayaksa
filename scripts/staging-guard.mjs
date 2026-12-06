// The staging guard. It stands between the staging workflow and Cloudflare, and stops the run unless
// everything about to be touched is plainly a staging resource. See docs/staging.md.
//
//   node scripts/staging-guard.mjs names <name> [<name> ...]
//       Every name must end in "-staging". Used for each worker, database and bucket the workflow names.
//
//   node scripts/staging-guard.mjs resolve --apps meet,internal --subdomain <workers.dev name>
//                                          --meet-db <id> [--internal-db <id>] [--ai]
//       Writes apps/<app>/wrangler.staging.resolved.json from apps/<app>/wrangler.staging.jsonc: the
//       database ids and the addresses filled in, and the Kayak AI binding added only with --ai.
//
//   node scripts/staging-guard.mjs check [--ai] [--d1-list <file>] <config> [<config> ...]
//       Checks resolved settings: only "-staging" names, no production address anywhere, no scheduled
//       jobs, no setting the guard does not know. With --d1-list (the output of `wrangler d1 list --json`)
//       each database id must belong to the "-staging" database it is named for.
//
//   node scripts/staging-guard.mjs workflow <file>
//       The workflow may read two secrets only, and be started only by hand.
//
// It prints what it refused and why, and never prints a value that could be secret. Exit code 0 means
// every check passed; anything else stops the workflow before it has written anything.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
export const SUFFIX = "-staging";
export const STAGING_SECRETS = ["CLOUDFLARE_STAGING_API_TOKEN", "CLOUDFLARE_STAGING_ACCOUNT_ID"];
// Production's resources, by name. None may appear in staging settings, whole or as a value.
export const PRODUCTION_NAMES = ["kayaksa-meet", "kayaksa-internal", "kayaksa-www", "kayaksa-learn", "kayaksa-graphiq", "kayaksa-toolbar", "kayak-graphiq", "kayaksa-brand", "kayaksa-vault", "kayaksa-careers", "kayaksa-kay-voice", "kayak-graphiq-evidence", "kay-memory", "kayaksa-learn-academy"];
// Settings the guard understands. Anything else is refused until someone adds it here in a reviewed change.
const KNOWN = new Set(["$schema", "name", "main", "compatibility_date", "compatibility_flags", "workers_dev", "preview_urls", "triggers", "assets", "d1_databases", "durable_objects", "migrations", "r2_buckets", "ai", "rules", "observability", "vars"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PLACEHOLDER = /STAGING-[A-Z-]+/;

/** JSON with comments and trailing commas (wrangler.jsonc), read without a dependency. */
export function jsonc(text) {
  let out = "", i = 0, inStr = false;
  while (i < text.length) {
    const ch = text[i], next = text[i + 1];
    if (inStr) { out += ch; if (ch === "\\") out += text[++i]; else if (ch === '"') inStr = false; i++; continue; }
    if (ch === '"') { inStr = true; out += ch; i++; continue; }
    if (ch === "/" && next === "/") { while (i < text.length && text[i] !== "\n") i++; continue; }
    if (ch === "/" && next === "*") { i = text.indexOf("*/", i + 2) + 2; continue; }
    out += ch; i++;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

export const isStagingName = (n) => typeof n === "string" && /^[a-z0-9][a-z0-9-]*-staging$/.test(n) && !PRODUCTION_NAMES.includes(n);
/** Problems with a list of resource names; empty when all are staging names. */
export const badNames = (names) => names.filter((n) => !isStagingName(n)).map((n) => `"${n}" is not a staging name (it must end in ${SUFFIX})`);

/** Every kayaksa.com host named in a piece of text, leaving out email addresses (name@kayaksa.com). */
export function kayakHosts(text) {
  const out = [];
  for (const m of String(text).matchAll(/(^|[^a-z0-9.@-])((?:[a-z0-9-]+\.)*kayaksa\.com)\b/gi)) out.push(m[2].toLowerCase());
  return out;
}
/** A host is a staging host when its first label ends in "-staging" (kayaksa-meet-staging.<account>.workers.dev). */
const stagingHost = (h) => h.split(".")[0].endsWith(SUFFIX);
const strings = (v, path = "", out = []) => {
  if (typeof v === "string") out.push([path, v]);
  else if (Array.isArray(v)) v.forEach((x, i) => strings(x, `${path}[${i}]`, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) strings(x, path ? `${path}.${k}` : k, out);
  return out;
};

/**
 * Problems with one set of resolved staging settings; empty when it is safe to use.
 * `opts.ai`: the Kayak AI switch is on. `opts.d1`: the account's databases, from `wrangler d1 list --json`.
 */
export function checkConfig(cfg, opts = {}) {
  const bad = [];
  const say = (m) => bad.push(m);
  for (const k of Object.keys(cfg)) if (!KNOWN.has(k)) say(`setting "${k}" is not one the staging guard knows; add it to scripts/staging-guard.mjs in a reviewed change`);
  if (!isStagingName(cfg.name)) say(`the worker name "${cfg.name}" does not end in ${SUFFIX}`);
  if (cfg.workers_dev !== true) say("workers_dev must be true: staging is served on workers.dev, not on a kayaksa.com route");
  if (cfg.preview_urls !== false) say("preview_urls must be false");
  if ((cfg.triggers?.crons || []).length) say("staging must not run scheduled jobs (triggers.crons must be empty)");
  if (cfg.triggers && Object.keys(cfg.triggers).some((k) => k !== "crons")) say("triggers may only hold an empty crons list");
  for (const d of cfg.d1_databases || []) {
    if (!isStagingName(d.database_name)) say(`database "${d.database_name}" does not end in ${SUFFIX}`);
    if (!UUID.test(String(d.database_id)) || /^0{8}-/.test(String(d.database_id))) say(`database "${d.database_name}" has no real id yet`);
    else if (opts.d1) {
      const hit = opts.d1.find((x) => x.uuid === d.database_id);
      if (!hit) say(`the id given for "${d.database_name}" is not a database in this account`);
      else if (hit.name !== d.database_name || !isStagingName(hit.name)) say(`the id given for "${d.database_name}" belongs to the database "${hit.name}"`);
    }
  }
  for (const b of cfg.r2_buckets || []) if (!isStagingName(b.bucket_name)) say(`bucket "${b.bucket_name}" does not end in ${SUFFIX}`);
  for (const b of cfg.durable_objects?.bindings || []) if (b.script_name) say(`Durable Object "${b.name}" points at another worker ("${b.script_name}"); staging uses only its own`);
  if (cfg.ai && !opts.ai) say("the Kayak AI binding is present but the Kayak AI switch is off");
  const v = cfg.vars || {};
  if (v.ENVIRONMENT !== "staging") say('vars.ENVIRONMENT must be "staging"');
  if (!cfg.d1_databases?.length) say("no database is bound");
  for (const k of ["MEET_URL", "INTERNAL_URL"]) {
    let host = "";
    try { const u = new URL(v[k]); host = u.protocol === "https:" ? u.hostname : ""; } catch {}
    if (!host) say(`vars.${k} must be an https address`);
    else if (!stagingHost(host)) say(`vars.${k} is not a staging address`);
  }
  if ("SITE_URL" in v && v.SITE_URL !== v.INTERNAL_URL) say("vars.SITE_URL and vars.INTERNAL_URL must be the same address on the staging staff portal");
  if (cfg.name === "kayaksa-meet-staging") {
    if (v.USAGE_SHARE_PERCENT !== "5") say("vars.USAGE_SHARE_PERCENT must be 5 on staging Meet, so staging and production together stay inside the monthly Realtime allowance");
  }
  if ("MAIL_ONLY_TO" in v) say("MAIL_ONLY_TO is placed on the worker as a secret by the owner, not written in the settings");
  for (const k of Object.keys(v)) if (/(KEY|SECRET|TOKEN|PASSWORD)$/.test(k)) say(`vars.${k} looks like a secret; secrets are never written in the settings`);
  for (const [path, s] of strings(cfg)) {
    if (PLACEHOLDER.test(s)) say(`${path} still holds a placeholder`);
    if (PRODUCTION_NAMES.includes(s)) say(`${path} names the production resource "${s}"`);
    for (const h of kayakHosts(s)) if (!stagingHost(h)) say(`${path} names the production address ${h}`);
  }
  return bad;
}

/** The settings as they will be published: ids and addresses filled in; the AI binding only when asked for. */
export function resolveConfig(cfg, { subdomain, meetDb, internalDb, ai }) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(String(subdomain || ""))) throw new Error("The workers.dev name of the account is missing or not a plain name.");
  const fill = (s) => s.replaceAll("STAGING-WORKERS-SUBDOMAIN", subdomain).replaceAll("STAGING-MEET-DATABASE-ID", meetDb || "STAGING-MEET-DATABASE-ID").replaceAll("STAGING-INTERNAL-DATABASE-ID", internalDb || "STAGING-INTERNAL-DATABASE-ID");
  const walk = (v) => (typeof v === "string" ? fill(v) : Array.isArray(v) ? v.map(walk) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v);
  const out = walk(cfg);
  delete out.ai;
  if (ai) out.ai = { binding: "AI" };
  return out;
}

/** Problems with the staging workflow file itself: which secrets it reads and how it can be started. */
export function checkWorkflow(text) {
  const bad = [];
  const used = new Set([...text.matchAll(/(?<![\w/.-])secrets\.([A-Za-z0-9_]+)/g)].map((m) => m[1]));
  for (const s of used) if (!STAGING_SECRETS.includes(s)) bad.push(`the workflow reads the secret ${s}; it may read only ${STAGING_SECRETS.join(" and ")}`);
  if (/secrets\s*\[|secrets\s*:\s*inherit|toJSON\(\s*secrets/i.test(text)) bad.push("the workflow reads secrets by a route other than secrets.NAME");
  const on = /^on:\s*\n((?:[ \t]+.*\n|\s*\n)+)/m.exec(text)?.[1] || "";
  const triggers = [...on.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]);
  if (triggers.length !== 1 || triggers[0] !== "workflow_dispatch") bad.push(`the workflow must be started by hand only (workflow_dispatch); found: ${triggers.join(", ") || "none"}`);
  if (!/^ {4}environment: staging$/m.test(text)) bad.push("the job must run in the GitHub environment called staging, so the owner can require approval for it");
  if (!/^permissions:\n {2}contents: read\n(?! {2})/m.test(text)) bad.push("the workflow's permissions must be contents: read and nothing more");
  for (const m of text.matchAll(/uses:\s*([^\s#]+)/g)) if (!/@[0-9a-f]{40}$/.test(m[1])) bad.push(`the action ${m[1]} is not pinned to a full commit`);
  for (const h of kayakHosts(text.replace(/^\s*#.*$/gm, ""))) if (!stagingHost(h)) bad.push(`the workflow names the production address ${h}`);
  return [...new Set(bad)];
}

// ---------------------------------------------------------------- command line
const invoked = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invoked) {
  const [cmd, ...rest] = process.argv.slice(2);
  const flag = (name) => { const i = rest.indexOf(name); if (i < 0) return undefined; const v = rest[i + 1]; rest.splice(i, 2); return v; };
  const has = (name) => { const i = rest.indexOf(name); if (i < 0) return false; rest.splice(i, 1); return true; };
  const stop = (bad) => { for (const b of bad) console.error(`REFUSED: ${b}`); console.error(`\nThe staging guard stopped the run: ${bad.length} problem${bad.length === 1 ? "" : "s"}. Nothing has been changed.`); process.exit(1); };
  try {
    if (cmd === "names") {
      if (!rest.length) stop(["no names were given to check"]);
      const bad = badNames(rest);
      if (bad.length) stop(bad);
      console.log(`Staging guard: ${rest.length} name${rest.length === 1 ? "" : "s"} checked, all end in ${SUFFIX}.`);
    } else if (cmd === "resolve") {
      const apps = String(flag("--apps") || "").split(",").map((s) => s.trim()).filter(Boolean);
      const o = { subdomain: flag("--subdomain"), meetDb: flag("--meet-db"), internalDb: flag("--internal-db"), ai: has("--ai") };
      if (!apps.length || apps.some((a) => a !== "meet" && a !== "internal")) stop(["--apps must be meet, internal or both"]);
      for (const a of apps) {
        const out = resolveConfig(jsonc(readFileSync(join(ROOT, `apps/${a}/wrangler.staging.jsonc`), "utf8")), o);
        writeFileSync(join(ROOT, `apps/${a}/wrangler.staging.resolved.json`), JSON.stringify(out, null, 1));
        console.log(`Staging settings for ${a} written (Kayak AI ${o.ai ? "on" : "off"}).`);
      }
    } else if (cmd === "check") {
      const ai = has("--ai"), list = flag("--d1-list");
      const d1 = list ? JSON.parse(readFileSync(list, "utf8")) : undefined;
      if (!rest.length) stop(["no settings file was given to check"]);
      const bad = rest.flatMap((f) => checkConfig(jsonc(readFileSync(f, "utf8")), { ai, d1 }).map((b) => `${f}: ${b}`));
      if (bad.length) stop(bad);
      console.log(`Staging guard: ${rest.length} settings file${rest.length === 1 ? "" : "s"} checked${d1 ? " against the account's databases" : ""}. Only staging names, no production address.`);
    } else if (cmd === "workflow") {
      const bad = rest.flatMap((f) => checkWorkflow(readFileSync(f, "utf8")));
      if (!rest.length) stop(["no workflow file was given to check"]);
      if (bad.length) stop(bad);
      console.log("Staging guard: the workflow reads only the two staging secrets and starts only by hand.");
    } else {
      console.error("Usage: node scripts/staging-guard.mjs names|resolve|check|workflow … (see the top of this file)");
      process.exit(2);
    }
  } catch (e) { stop([e?.message || String(e)]); }
}
