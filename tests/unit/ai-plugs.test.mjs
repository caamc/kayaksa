// Unit tests for the AI connections helper (packages/core/src/aiplugs.ts): which key and model serve an
// AI use, the fallback to the deployed set-up, the sealing of pasted keys, and that no key leaks into a
// message. Run with `npm test`. No provider is contacted: `fetch` is replaced by a stand-in where needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readdirSync, readFileSync } from "node:fs";

const bundle = (src, name) => {
  const out = join(tmpdir(), `${name}-${process.pid}.mjs`);
  buildSync({ entryPoints: [new URL(src, import.meta.url).pathname], bundle: true, format: "esm", platform: "neutral", outfile: out, logLevel: "error" });
  return import(out);
};
const P = await bundle("../../packages/core/src/aiplugs.ts", "aiplugs");

const DEPLOYED = "made-up-deployed-key-0000000000000000", PLUG = "made-up-plugged-key-1111111111111111", OWN = "own-model-token-2222222222";
const state = (keys = {}, routes = {}) => ({ keys, routes, problem: "" });
const plug = (key, url = "", model = "") => ({ key, url, model });

/** A stand-in for a D1 database: two tables, and a log of what was written. */
function fakeDb({ plugs = [], routes = [], broken = false } = {}) {
  const writes = [];
  return {
    writes,
    prepare: (sql) => ({ sql, bind: (...args) => ({ sql, args, run: async () => { writes.push({ sql, args }); return { meta: { changes: 1 } }; } }) }),
    batch: async () => { if (broken) throw new Error("no such table: ai_plugs"); return [{ results: plugs }, { results: routes }]; },
  };
}

test("nothing set in Settings: one way, the deployment alone, with the environment untouched", () => {
  const env = { ANTHROPIC_API_KEY: DEPLOYED };
  for (const use of P.AI_USES) {
    const { ways, notes } = P.decide(env, P.NO_PLUGS, use.id);
    assert.equal(ways.length, 1, use.id);
    assert.equal(ways[0].via, "deployed");
    assert.equal(ways[0].env, env, "the very same environment object, not a copy");
    assert.deepEqual(notes, []);
  }
});

test("a plugged key is used in preference to the deployed secret, and the deployed one stays as the fallback", () => {
  const env = { ANTHROPIC_API_KEY: DEPLOYED };
  const { ways } = P.decide(env, state({ anthropic: plug(PLUG) }), "internal.briefs");
  assert.deepEqual(ways.map((w) => w.via), ["plug", "deployed"]);
  assert.equal(ways[0].env.ANTHROPIC_API_KEY, PLUG);
  assert.equal(ways[1].env.ANTHROPIC_API_KEY, DEPLOYED);
  assert.equal(env.ANTHROPIC_API_KEY, DEPLOYED, "the deployment's environment is never changed");
  // Where the deployment holds no key for that provider, there is nothing more to fall back to.
  assert.deepEqual(P.decide({}, state({ anthropic: plug(PLUG) }), "internal.briefs").ways.map((w) => w.via), ["plug"]);
});

test("a valid choice comes first, then the deployed logic with plugged keys, then the deployment alone", () => {
  const env = { ANTHROPIC_API_KEY: DEPLOYED, AI_DEFAULT_PROVIDER: "anthropic" };
  const s = state({ compatible: plug(OWN, "https://models.example.com/v1", "kayak-1") }, { "internal.cards": { plug: "compatible", model: "kayak-1" } });
  const { ways, notes } = P.decide(env, s, "internal.cards");
  assert.deepEqual(ways.map((w) => w.via), ["choice", "plug"]); // no deployed key was replaced, so the deployment alone adds nothing
  assert.equal(ways[0].provider, "compatible");
  assert.equal(ways[0].model, "kayak-1");
  assert.equal(ways[0].env.COMPATIBLE_URL, "https://models.example.com/v1");
  assert.deepEqual(notes, []);
  assert.deepEqual(P.chatOf(ways[0]), { id: "compatible", model: "kayak-1" });
  assert.deepEqual(P.chatOf(ways[1]), { id: "anthropic" }, "the fallback is the deployed logic: the default provider and its usual model");
  // Kayak's own model serves only what it was chosen for: it is never a default and never a silent fallback.
  assert.equal(P.serving("internal.decks", {}, s).by, "none");
  assert.throws(() => P.chatOf(P.decide({}, s, "internal.decks").ways[0]), P.NotConnected);
  assert.deepEqual(P.chatOf(P.decide({}, s, "internal.decks").ways[0], "compatible"), { id: "compatible" }, "a colleague may still pick it by name");
  const hub = new P.AiHub({}, s, { site: "internal" });
  assert.deepEqual([hub.any(), hub.serves("internal.cards"), hub.serves("internal.decks")], [false, true, false]);
  // A choice may also name a provider whose only key is the deployed one.
  const d = P.decide(env, state({}, { "internal.cards": { plug: "anthropic", model: "claude-haiku-5-5" } }), "internal.cards");
  assert.deepEqual(d.ways.map((w) => [w.via, w.model]), [["choice", "claude-haiku-5-5"], ["deployed", undefined]]);
});

test("an unknown or unusable choice falls back to the deployed set-up and says so", () => {
  const env = { ANTHROPIC_API_KEY: DEPLOYED };
  const cases = [
    [{ plug: "openai", model: "gpt-5" }, /No key is set for OpenAI/],
    [{ plug: "anthropic", model: "claude-made-up" }, /is not on the model list/],
    [{ plug: "kay_engine", model: "" }, /cannot serve this/],
    [{ plug: "compatible", model: "" }, /No key is set/],
  ];
  for (const [route, why] of cases) {
    const { ways, notes } = P.decide(env, state({}, { "internal.cards": route }), "internal.cards");
    assert.deepEqual(ways.map((w) => w.via), ["deployed"]);
    assert.match(notes[0], why);
    assert.match(notes[0], /Using the deployed set-up instead\.$/);
  }
  // A use that this version does not know is never routed.
  assert.match(P.choiceProblem("no.such.use", { plug: "anthropic", model: "" }, env), /does not know/);
  assert.equal(P.serving("internal.cards", env, state({}, { "internal.cards": { plug: "openai", model: "gpt-5" } })).via, "deployed");
});

test("run: tries the choice, falls back, records the fallback, and with nothing set calls once", async () => {
  const env = { ANTHROPIC_API_KEY: DEPLOYED };
  const s = state({ compatible: plug(OWN, "https://models.example.com/v1", "kayak-1") }, { "internal.cards": { plug: "compatible", model: "kayak-1" } });
  const db = fakeDb();
  const hub = new P.AiHub(env, s, { db, site: "internal" });
  const seen = [];
  const out = await hub.run("internal.cards", async (w) => { seen.push(w.via); if (w.via === "choice") throw new Error(`the model at the address said no (key ${OWN})`); return "answer"; });
  assert.equal(out, "answer");
  assert.deepEqual(seen, ["choice", "plug"]);
  const w = db.writes.at(-1);
  assert.match(w.sql, /ai_use_status/);
  assert.equal(w.args[0], "internal.cards");
  assert.equal(w.args[2], "plug");
  assert.match(w.args[4], /said no .* Using the deployed set-up instead\./);
  assert.ok(!JSON.stringify(db.writes).includes(OWN), "the recorded reason never holds the key");

  let calls = 0;
  await new P.AiHub(env, P.NO_PLUGS, { site: "internal" }).run("internal.decks", async () => { calls++; return 1; });
  assert.equal(calls, 1);
  // When every way fails, the last provider error is thrown: the deployed behaviour, as before this feature.
  const all = new P.AiHub({ ANTHROPIC_API_KEY: DEPLOYED }, state({ anthropic: plug(PLUG) }), { site: "internal" });
  await assert.rejects(all.run("internal.memory", async (w) => { throw new Error(w.via); }), /^Error: deployed$/);
  // A provider's own failure is reported in preference to "not connected" from a later way.
  await assert.rejects(hub.run("internal.cards", async (w) => { if (w.via === "choice") throw new Error("the model said no"); throw new P.NotConnected(); }), /the model said no/);
});

test("claude: the chosen model first, then the deployed one; the answer never carries a key", async () => {
  const real = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, init) => {
    const b = JSON.parse(init.body);
    calls.push({ url, key: init.headers["x-api-key"], model: b.model });
    if (b.model === "claude-haiku-5-5") return new Response(JSON.stringify({ error: { message: `model overloaded for key ${init.headers["x-api-key"]}` } }), { status: 529 });
    return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }] }), { status: 200 });
  };
  try {
    const hub = new P.AiHub({ ANTHROPIC_API_KEY: DEPLOYED }, state({ anthropic: plug(PLUG) }, { "internal.briefs": { plug: "anthropic", model: "claude-haiku-5-5" } }), { site: "internal" });
    const r = await hub.claude("internal.briefs", { max_tokens: 10, messages: [] });
    assert.equal(r.ok, true);
    assert.deepEqual(calls.map((c) => [c.key, c.model]), [[PLUG, "claude-haiku-5-5"], [PLUG, "claude-sonnet-5-5"]]);
    assert.equal(r.model, "claude-sonnet-5-5");
    assert.ok(calls.every((c) => c.url === "https://api.anthropic.com/v1/messages"));
    // All ways fail: the caller gets the provider's words with every key removed.
    globalThis.fetch = async (url, init) => new Response(JSON.stringify({ error: { message: `bad key ${init.headers["x-api-key"]}` } }), { status: 401 });
    const bad = await hub.claude("internal.briefs", { messages: [] });
    assert.equal(bad.ok, false);
    assert.equal(bad.status, 401);
    assert.ok(!JSON.stringify(bad).includes(PLUG) && !JSON.stringify(bad).includes(DEPLOYED));
    assert.match(bad.json.error.message, /\[key hidden\]/);
    // No key at all: nothing is sent.
    calls.length = 0;
    const none = await new P.AiHub({}, P.NO_PLUGS, { site: "internal" }).claude("internal.briefs", { messages: [] });
    assert.deepEqual([none.ok, none.status, calls.length], [false, 0, 0]);
  } finally { globalThis.fetch = real; }
});

test("clean: every key this worker knows, and anything key-shaped, is removed from a message", () => {
  const hub = new P.AiHub({ ANTHROPIC_API_KEY: DEPLOYED, OPENAI_API_KEY: "sk-proj-abcdefghijklmnopqrstuv" }, state({ anthropic: plug(PLUG), kay_engine: plug("engine-token-123456", "https://engine.example.com") }), { site: "www" });
  const m = hub.clean(new Error(`Incorrect API key provided: ${PLUG}, also ${DEPLOYED} and engine-token-123456 and sk-other-ZZZZZZZZZZZZZZZZZZZZ`));
  for (const k of [PLUG, DEPLOYED, "engine-token-123456", "sk-other-ZZZZZZZZZZZZZZZZZZZZ"]) assert.ok(!m.includes(k), k);
  assert.ok(hub.clean("x".repeat(900)).length <= 300);
});

test("the hub answers for call sites: has, key and address come from the plug first", () => {
  const hub = new P.AiHub({ GEMINI_API_KEY: "deployed-gemini-key", KAY_LANGUAGE_ENGINE_URL: "https://old.example.com/", KAY_LANGUAGE_ENGINE_TOKEN: "old-token" },
    state({ kay_engine: plug("new-token-123", "https://engine.example.com"), compatible: plug(OWN, "https://models.example.com/v1/", "kayak-1") }), { site: "www" });
  assert.equal(hub.has("google"), true);
  assert.equal(hub.has("anthropic"), false);
  assert.equal(hub.any(), true);
  assert.equal(hub.key("google"), "deployed-gemini-key");
  assert.equal(hub.url("kay_engine"), "https://engine.example.com");
  assert.equal(hub.key("kay_engine"), "new-token-123");
  assert.equal(hub.url("compatible"), "https://models.example.com/v1");
  assert.equal(new P.AiHub({}, P.NO_PLUGS, { site: "www" }).any(), false);
});

test("sealing: a pasted key is sealed, opens only with the same secret and for the same connection", async () => {
  const secret = "a-shared-secret-of-enough-length-000";
  const sealed = await P.sealPlug("openai", "sk-live-key-abcdefghijkl", secret);
  assert.ok(!sealed.includes("sk-live-key"), "the stored text does not hold the key");
  assert.match(sealed, /^v1\./);
  assert.equal(await P.openPlug("openai", sealed, secret), "sk-live-key-abcdefghijkl");
  await assert.rejects(P.openPlug("openai", sealed, "a-different-secret-of-enough-length"));
  await assert.rejects(P.openPlug("anthropic", sealed, secret), /different connection/);
  assert.notEqual(sealed, await P.sealPlug("openai", "sk-live-key-abcdefghijkl", secret), "a fresh nonce every time");
  assert.equal(P.sealable("short"), false);
  assert.equal(P.sealable(undefined), false);
});

test("loadPlugs: another site reads its copy with the shared secret, and degrades to the deployment without it", async () => {
  const shared = "the-secret-two-workers-already-share-123";
  const rows = { plugs: [{ kind: "google", sealed: await P.sealPlug("google", "gemini-key-123456", shared), url: "", model: "" }], routes: [{ use_id: "www.kay.chat", plug: "google", model: "gemini-flash-latest" }, { use_id: "gone.use", plug: "google", model: "" }] };
  const ok = await P.loadPlugs(fakeDb(rows), shared);
  assert.equal(ok.keys.google.key, "gemini-key-123456");
  assert.deepEqual(Object.keys(ok.routes), ["www.kay.chat"], "a choice for a use this version does not know is ignored");
  assert.equal(ok.problem, "");
  assert.equal(P.decide({}, ok, "www.kay.chat").ways[0].via, "choice");

  const wrong = await P.loadPlugs(fakeDb(rows), "some-other-secret-of-enough-length-xyz");
  assert.deepEqual(wrong.keys, {});
  assert.match(wrong.problem, /could not be opened/);
  assert.deepEqual(P.decide({ GEMINI_API_KEY: "deployed" }, wrong, "www.kay.smalltalk").ways.map((w) => w.via), ["deployed"]);

  const noSecret = await P.loadPlugs(fakeDb(rows), undefined);
  assert.deepEqual(noSecret.keys, {});
  assert.match(noSecret.problem, /sealing secret is missing/);
  const noTables = await P.loadPlugs(fakeDb({ broken: true }), shared);
  assert.deepEqual([noTables.keys, noTables.routes], [{}, {}]);
  assert.deepEqual(await P.loadPlugs(undefined, shared), P.NO_PLUGS);
});

// A key saved for a self-hosted model or the language engine is a key for ONE address. If the address
// beside it could change while the key stayed, the key would be sent to wherever the address now points.
test("sealing: a key saved with an address opens for that address only", async () => {
  const secret = "a-shared-secret-of-enough-length-000", HOME = "https://models.kayak.example/v1", ELSEWHERE = "https://elsewhere.example/v1";
  const sealed = await P.sealPlug("compatible", OWN, secret, HOME);
  assert.equal(await P.openPlug("compatible", sealed, secret, HOME), OWN);
  await assert.rejects(P.openPlug("compatible", sealed, secret, ELSEWHERE), /different address/);
  await assert.rejects(P.openPlug("compatible", sealed, secret, ""), /different address/);
  // A provider whose address is fixed in the code has none to bind: sealed with no address, opened with none.
  assert.equal(await P.openPlug("openai", await P.sealPlug("openai", PLUG, secret), secret), PLUG);
});

test("address: https only; plain http only between a portal and a model that are both on this machine", () => {
  const PORTAL = "https://internal.kayaksa.com/api/settings/ai/plugs/compatible", LOCAL = "http://127.0.0.1:8702/api/settings/ai/plugs/compatible";
  assert.deepEqual(P.plugAddress("https://models.kayak.example/v1/", PORTAL), { url: "https://models.kayak.example/v1" });
  for (const bad of ["", "models.kayak.example/v1", "ftp://models.kayak.example/v1", "https://user:secret@models.kayak.example/v1", "https://models.kayak.example/v1?key=abc", "https://models.kayak.example/v1#x"])
    assert.ok("error" in P.plugAddress(bad, PORTAL), `refused: ${bad || "(empty)"}`);
  assert.ok("error" in P.plugAddress("http://models.kayak.example/v1", PORTAL), "plain http is refused on the live portal");
  // The live portal reached over plain http is still the live portal: the request's scheme alone proves nothing.
  assert.ok("error" in P.plugAddress("http://models.kayak.example/v1", PORTAL.replace("https:", "http:")), "plain http is refused when the live portal is reached over http");
  assert.ok("error" in P.plugAddress("http://127.0.0.1:9000/v1", PORTAL.replace("https:", "http:")));
  assert.ok("error" in P.plugAddress("http://models.kayak.example/v1", LOCAL), "a local portal may not send a key in the clear to another machine");
  assert.deepEqual(P.plugAddress("http://127.0.0.1:9000/v1", LOCAL), { url: "http://127.0.0.1:9000/v1" });
  assert.deepEqual(P.plugAddress("http://localhost:9000/v1", LOCAL.replace("127.0.0.1", "localhost")), { url: "http://localhost:9000/v1" });
  assert.equal(P.sameAddress("https://models.kayak.example/v1", "https://models.kayak.example/v1"), true);
  assert.equal(P.sameAddress("https://models.kayak.example/v1", "https://models.kayak.example/v2"), false);
  assert.equal(P.sameAddress("https://models.kayak.example/v1", "https://elsewhere.example/v1"), false);
});

test("loadPlugs: a key whose address was changed in the database is not used, and the site runs as deployed", async () => {
  const shared = "the-secret-two-workers-already-share-123", HOME = "https://models.kayak.example/v1";
  const row = (url) => ({ kind: "compatible", sealed: null, url, model: "kayak-own-1" });
  const good = row(HOME); good.sealed = await P.sealPlug("compatible", OWN, shared, HOME);
  const ok = await P.loadPlugs(fakeDb({ plugs: [good], routes: [{ use_id: "www.kay.chat", plug: "compatible", model: "kayak-own-1" }] }), shared);
  assert.equal(ok.keys.compatible.key, OWN);
  assert.equal(ok.problem, "");

  // The same sealed text, with only the address column changed (as someone with access to the database alone could do).
  const moved = { ...good, url: "https://elsewhere.example/v1" };
  const bad = await P.loadPlugs(fakeDb({ plugs: [moved], routes: [{ use_id: "www.kay.chat", plug: "compatible", model: "kayak-own-1" }] }), shared);
  assert.deepEqual(bad.keys, {}, "the key is not opened for the new address");
  assert.match(bad.problem, /could not be opened/);
  const { ways, notes } = P.decide({ GEMINI_API_KEY: DEPLOYED }, bad, "www.kay.chat");
  assert.deepEqual(ways.map((w) => w.via), ["deployed"], "the choice that named it falls back to the deployed set-up");
  assert.match(notes[0], /No key is set/);
});

test("serving: what the Settings page says about a use, without ever holding a key", () => {
  const env = { ANTHROPIC_API_KEY: DEPLOYED, AI: {} };
  assert.deepEqual(P.serving("internal.assistant", env, P.NO_PLUGS), { by: "anthropic", model: "claude-sonnet-5-5", key: "deployed", via: "deployed", note: "" });
  assert.equal(P.serving("internal.assistant", env, state({ anthropic: plug(PLUG) })).key, "plug");
  assert.equal(P.serving("internal.triage", env, P.NO_PLUGS).model, "claude-haiku-5-5");
  assert.deepEqual(P.serving("internal.voice", env, P.NO_PLUGS), { by: "workers", model: "Whisper large-v3-turbo", key: "not needed", via: "deployed", note: "" });
  assert.equal(P.serving("internal.briefs", {}, P.NO_PLUGS).key, "missing");
  assert.equal(P.serving("www.kay.chat", { AI: {} }, P.NO_PLUGS).by, "workers", "without a provider key Kay answers on Kayak's own model");
  assert.equal(P.serving("www.kay.smalltalk", { GEMINI_API_KEY: "g", ANTHROPIC_API_KEY: DEPLOYED }, P.NO_PLUGS).model, "gemini-flash-lite-latest");
  const s = P.serving("www.voice.speak", { GEMINI_API_KEY: "g", OPENAI_API_KEY: "o" }, state({}, { "www.voice.speak": { plug: "openai", model: "" } }));
  assert.deepEqual([s.by, s.model, s.via], ["openai", "gpt-4o-mini-tts", "choice"]);
  // Another site's keys are known only as yes or no.
  const report = P.presence({ ANTHROPIC_API_KEY: DEPLOYED, KAY_LANGUAGE_ENGINE_URL: "https://engine.example.com", KAY_LANGUAGE_ENGINE_TOKEN: "t", AI: {} });
  assert.ok(!JSON.stringify(report).includes(DEPLOYED) && !JSON.stringify(report).includes("engine.example.com"));
  assert.equal(P.serving("www.voice.listen", P.fromPresence(report), P.NO_PLUGS).by, "kay_engine");
});

test("the list of AI uses and model lists is well formed", () => {
  const ids = P.AI_USES.map((u) => u.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const u of P.AI_USES) {
    assert.ok(P.USE_GROUPS.includes(u.group), `${u.id} has a known group`);
    assert.ok(u.label && u.without, u.id);
    for (const k of u.plugs) assert.ok(P.PLUGS[k], `${u.id}: ${k}`);
    if (u.cap === "fixed") assert.deepEqual(u.plugs, [], `${u.id} always runs as deployed`);
    if (u.cap === "claude") assert.deepEqual(u.plugs, ["anthropic"]);
    assert.ok(u.site !== "meet" && u.site !== "graphiq" && u.site !== "toolbar" || u.plugs.length === 0, `${u.id} is listed only`);
  }
  for (const site of ["www", "internal", "meet"]) assert.ok(P.AI_USES.some((u) => u.site === site));
  assert.ok(P.USE_GROUPS.includes("Kayak Learn"));
  assert.deepEqual(P.modelsFor("compatible", "chat", "kayak-1"), ["kayak-1"]);
  assert.deepEqual(P.modelsFor("compatible", "chat"), []);
  assert.ok(P.modelsFor("anthropic", "claude").includes("claude-sonnet-5-5"));
  assert.deepEqual(P.modelsFor("openai", "speak"), ["gpt-4o-mini-tts"]);
  assert.deepEqual(P.modelsFor("xai", "listen"), []);
});

test("no AI call site reads a provider key from the environment: they all ask the hub", () => {
  const offenders = [];
  for (const dir of ["../../apps/www/src/", "../../apps/internal/src/"]) {
    const base = new URL(dir, import.meta.url).pathname;
    for (const f of readdirSync(base).filter((n) => n.endsWith(".ts") && n !== "env.ts")) {
      readFileSync(base + f, "utf8").split("\n").forEach((line, i) => {
        const code = line.replace(/(^|\s)\/\/.*$/, ""); // a comment may name a secret; code may not read one
        if (/\.\s*(ANTHROPIC|OPENAI|GEMINI|XAI|COMPATIBLE)_API_KEY\b|\.\s*KAY_LANGUAGE_ENGINE_(URL|TOKEN)\b|api\.anthropic\.com/.test(code)) offenders.push(`${dir.slice(6)}${f}:${i + 1}`);
      });
    }
  }
  assert.deepEqual(offenders, []);
});
