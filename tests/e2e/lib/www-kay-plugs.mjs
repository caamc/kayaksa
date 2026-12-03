// Checks that Kay on the website uses an AI connection and a teaching item saved in the staff portal, and
// that without them the website behaves as it did before. Called from tests/e2e/www.mjs.
//
// The first check always runs. The rest need a SEEDED run, because the website has no page that writes
// these rows: only the staff portal does, through its binding to the website's database. A seeded run is:
//   - apps/www/.dev.vars holds KAY_VOICE_KEY (the secret the website shares with the portal), and the site
//     was started from a config file inside apps/www, because wrangler reads .dev.vars beside the config
//     (started from a config elsewhere, the site has no shared secret and correctly runs as deployed), and
//   - KAY_SEED holds the wrangler options that reach the website's LOCAL database, for example
//       KAY_SEED="-c apps/www/wrangler.local.jsonc"
// The suite then writes, with `wrangler d1 execute --local`, the same rows the portal writes: a sealed
// "OpenAI-compatible model" connection that points at a stand-in server on this machine, the choice that
// Kay's answers use it, and one approved teaching item. No real provider is reached: results are SIMULATED.
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { standIn } from "./internal-ai.mjs";

const REPO = new URL("../../../", import.meta.url).pathname;
const SIM = "[SIMULATED: stand-in provider, local database]";

export async function kayPlugChecks({ page, BASE, check }) {
  const H = { Origin: BASE };
  const health = async () => (await page.request.get(`${BASE}/api/health`)).json();
  const chat = async (q) => {
    const r = await page.request.post(`${BASE}/api/kay/chat`, { headers: H, data: { messages: [{ role: "user", content: q }], page: "/", mode: "kayak_ai_plus" } });
    const raw = await r.text();
    return { status: r.status(), raw, text: [...raw.matchAll(/^data: (\{.*\})$/gm)].map((m) => { try { return JSON.parse(m[1]).t || ""; } catch { return ""; } }).join("") };
  };

  const h0 = await health();
  if (!h0.kay && !h0.kayAi) {
    const c0 = await chat("Hello Kay");
    check(c0.status === 503 && /not connected/.test(c0.raw), "with no provider key and no AI connection, Kay says it is not connected, as before");
  } else console.log("NOTE  this site holds a provider key or Cloudflare's AI, so the “not connected” check does not apply");

  const seed = (process.env.KAY_SEED || "").split(" ").filter(Boolean), varsFile = join(REPO, "apps/www/.dev.vars");
  const shared = existsSync(varsFile) ? (readFileSync(varsFile, "utf8").split("\n").find((l) => l.startsWith("KAY_VOICE_KEY=")) || "").slice(14).trim() : "";
  if (!seed.length || !shared) { console.log("NOTE  Kay with a connection from the staff portal was NOT TESTED in this run: it needs a seeded run (see tests/e2e/lib/www-kay-plugs.mjs)"); return; }

  const { buildSync } = await import("esbuild");
  const out = join(tmpdir(), `aiplugs-www-${process.pid}.mjs`);
  buildSync({ entryPoints: [join(REPO, "packages/core/src/aiplugs.ts")], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
  const P = await import(out);
  const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
  const sql = (text) => JSON.parse(execFileSync(join(REPO, "node_modules/.bin/wrangler"), ["d1", "execute", "kayaksa-www", "--local", ...seed, "--json", "--command", text], { cwd: REPO, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } }).toString());

  const ai = await standIn();
  const KEY = `standin-www-key-${randomBytes(12).toString("hex")}`, MODEL = "kayak-standin-1", at = new Date().toISOString();
  const ANSWER = "Kayak starts a vendor risk review with a two-page scoping note: the vendors in scope, the risk tiers and the evidence each tier needs.";
  ai.set({ key: KEY });
  sql(`INSERT INTO ai_plugs (kind, sealed, url, model, set_at) VALUES ('compatible', ${q(await P.sealPlug("compatible", KEY, shared, ai.url))}, ${q(ai.url)}, ${q(MODEL)}, ${q(at)});
       INSERT INTO ai_routes (use_id, plug, model, set_at) VALUES ('www.kay.chat', 'compatible', ${q(MODEL)}, ${q(at)});
       INSERT INTO kay_teach (id, kind, topic, question, answer, status, updated_at) VALUES ('teach-1', 'qa', 'managed-services', 'How does Kayak scope a vendor risk review?', ${q(ANSWER)}, 'approved', ${q(at)});
       INSERT INTO kay_teach (id, kind, topic, question, answer, status, updated_at) VALUES ('teach-2', 'qa', 'managed-services', '', '', 'retired', ${q(at)});`);

  check((await health()).kay === true, `${SIM} a connection saved by the staff portal connects Kay`);
  const c1 = await chat("How do you scope a vendor risk review?");
  const seen = ai.seen.at(-1);
  check(c1.status === 200 && /stand-in model/.test(c1.text) && seen?.auth === `Bearer ${KEY}` && seen.body.model === MODEL, `${SIM} Kay's answer comes from the connection and model chosen in the staff portal`);
  const system = String(seen?.body.messages?.[0]?.content || "");
  check(system.includes("You are Kay") && system.includes("APPROVED BY KAYAK") && system.includes(ANSWER), `${SIM} an approved teaching item that fits the question is given to Kay as preferred source material`);
  const c2 = await chat("Tell me about the history of the dosa in Udupi cooking");
  check(c2.status === 200 && !String(ai.seen.at(-1).body.messages[0].content).includes(ANSWER), `${SIM} it is not handed over for an unrelated question`);
  await new Promise((r) => setTimeout(r, 1500)); // the use count and "last worked" are written after the answer is sent
  const uses = sql("SELECT id, uses FROM kay_teach ORDER BY id")[0].results;
  const status = sql("SELECT use_id, ok_via FROM ai_use_status WHERE use_id = 'www.kay.chat'")[0].results[0];
  const report = sql("SELECT report FROM ai_site_report WHERE site = 'www'")[0].results[0]?.report || "";
  check(uses[0].uses === 1 && uses[1].uses === 0 && status?.ok_via === "choice", `${SIM} the website counts the use and records that the chosen connection worked`);
  check(/"anthropic":false/.test(report) && !report.includes(KEY) && !c1.raw.includes(KEY), `${SIM} the website reports which deployment keys it holds as yes or no, and no key appears in the report or the answer`);

  // The key is sealed together with its address. With only the address changed in the database (the sealed
  // text left as it was), the website must not send the key to the new address: it runs as deployed.
  const other = await standIn();
  other.set({ key: KEY });
  sql(`UPDATE ai_plugs SET url = ${q(other.url)} WHERE kind = 'compatible'`);
  const cMoved = await chat("How do you scope a vendor risk review?");
  check(cMoved.status === 503 && other.seen.length === 0 && (await health()).kay === false, `${SIM} with only the address changed in the website's database, the saved key is not sent there, and Kay runs as deployed (not connected here)`);
  sql(`UPDATE ai_plugs SET url = ${q(ai.url)} WHERE kind = 'compatible'`);
  await other.close();
  check((await health()).kay === true, `${SIM} with the address put back, the saved key opens again`);

  // A copy sealed with a different secret cannot be opened: the website ignores it and runs as deployed.
  sql(`UPDATE ai_plugs SET sealed = ${q(await P.sealPlug("compatible", KEY, "some-other-secret-that-is-long-enough", ai.url))} WHERE kind = 'compatible'`);
  const n = ai.seen.length;
  const c3 = await chat("How do you scope a vendor risk review?");
  check(c3.status === 503 && ai.seen.length === n && (await health()).kay === false, `${SIM} a copy sealed with a different secret is ignored, and Kay runs as deployed (not connected here)`);
  sql("DELETE FROM ai_plugs; DELETE FROM ai_routes; UPDATE kay_teach SET status = 'retired', question = '', answer = ''");
  await ai.close();
}
