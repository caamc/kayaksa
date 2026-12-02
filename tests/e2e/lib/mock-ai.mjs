// A stand-in for Kayak AI (Cloudflare Workers AI) in local tests. tests/e2e/run.mjs binds it to the Meet
// worker as env.AI, so captions, translation, minutes and recaps run end to end without calling a model.
//
// Its answers are fixed and say they are simulated. A pass against this worker shows that Meet handles
// what a model returns (and what happens when a model fails). It shows nothing about the quality, speed,
// cost or availability of the real models: that needs a check against Workers AI itself.
//
// Text can carry a marker to make a model fail, so the failure paths can be tested:
//   [m2m-down]   the translation model throws        [m2m-empty]  the translation model answers nothing
//   [ai-down]    every text model throws
import { WorkerEntrypoint } from "cloudflare:workers";

let heard = 0; // spoken phrases transcribed so far (per run of the worker)
const has = (text, marker) => String(text || "").includes(`[${marker}]`);

export default class SimulatedAi extends WorkerEntrypoint {
  async fetch() { return new Response("Simulated Kayak AI for local tests. Not a model."); }

  async run(model, input = {}) {
    const name = String(model);
    if (name.includes("whisper")) {
      if (input.task === "translate") return { text: "Hello, this is a test." };
      heard++;
      // Every fourth phrase is "heard" in Hindi, so the live translation to English is exercised too.
      if (heard % 4 === 0 && !input.language) return { text: "नमस्ते, यह एक परीक्षण है।", transcription_info: { language: "hi", language_probability: 0.93 } };
      return { text: `Simulated speech, phrase ${heard}.`, transcription_info: { language: input.language || "en", language_probability: 0.98 } };
    }
    if (name.includes("m2m100")) {
      if (has(input.text, "ai-down") || has(input.text, "m2m-down")) throw new Error("simulated: the translation model is unavailable (503)");
      if (has(input.text, "m2m-empty")) return { translated_text: "" };
      return { translated_text: `[m2m ${input.source_lang || "auto"}>${input.target_lang}] ${input.text}` };
    }
    if (name.includes("llama")) {
      const msgs = Array.isArray(input.messages) ? input.messages : [];
      const system = String(msgs.find((m) => m.role === "system")?.content || "");
      const user = String(msgs.filter((m) => m.role === "user").pop()?.content || "");
      if (has(user, "ai-down")) throw new Error("simulated: the language model is unavailable (503)");
      const into = system.match(/^Translate the user's message into natural ([^.]+)\./);
      if (into) return { response: `[writer>${into[1]}] ${user}` };
      if (/meeting minutes/.test(system)) return { response: "## Summary\nSimulated minutes, written by the test stand-in for Kayak AI.\n\n## Decisions\n- None recorded.\n\n## Action items\n- None recorded.\n\n## Open questions\n- None recorded." };
      if (/summarise workplace conversations/.test(system)) return { response: "Simulated recap, written by the test stand-in for Kayak AI.\n\n**Decisions**\n- None recorded.\n\n**Action items**\n- None recorded." };
      if (/single word: ready/.test(user)) return { response: "ready" };
      return { response: "Simulated answer from the test stand-in for Kayak AI." };
    }
    throw new Error(`simulated: no such model ${name} (5007)`);
  }
}
