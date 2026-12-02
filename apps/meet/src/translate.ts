// Translation on Kayak AI (Cloudflare Workers AI), for captions, meeting chat and workspace messages.
//
// Two engines, chosen by language:
//   m2m100   a translation model that covers the 100 languages listed in M2M below; fast and literal.
//   writer   a general language model, used for the languages m2m100 does not know (Telugu and Assamese
//            among them) and whenever m2m100 fails or returns nothing.
// A translation that cannot be made is reported as a failure. The original text is never passed off as
// its own translation.
import { LANGUAGES } from "../public/assets/langs.js";

/** Languages the m2m100 model translates between (from its model card). */
export const M2M = new Set("af am ar ast az ba be bg bn br bs ca ceb cs cy da de el en es et fa ff fi fr fy ga gd gl gu ha he hi hr ht hu hy id ig ilo is it ja jv ka kk km kn ko lb lg ln lo lt lv mg mk ml mn mr ms my ne nl no ns oc or pa pl ps pt ro ru sd si sk sl so sq sr ss su sv sw ta th tl tn tr uk ur uz vi wo xh yi yo zh zu".split(" "));
// The same language under another code (Whisper says "jw" for Javanese; people write "fil" for Filipino).
const ALIAS: Record<string, string> = { fil: "tl", jw: "jv", nb: "no", nn: "no", iw: "he", in: "id", "zh-cn": "zh", "zh-tw": "zh", yue: "zh" };
const WRITER = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

export const langName = (code: string) => (LANGUAGES as Record<string, string>)[code] || (LANGUAGES as Record<string, string>)[ALIAS[code] || ""] || code.toUpperCase();
/** A language code we accept from a browser: two or three letters, or one of the aliases. */
export const langCode = (v: unknown): string => { const s = typeof v === "string" ? v.trim().toLowerCase() : ""; return /^[a-z]{2,3}$/.test(s) || ALIAS[s] ? s : ""; };
/** Which engine translates into (and from) these languages first. */
export function route(to: string, from?: string): "m2m" | "writer" {
  const t = ALIAS[to] || to, f = from ? ALIAS[from] || from : "";
  return M2M.has(t) && (!f || M2M.has(f)) ? "m2m" : "writer";
}

export interface Translated { text: string; engine: "m2m" | "writer" | ""; error?: unknown }

/** Translates `text` into `to`. `from` is a hint; without it the model works the language out. */
export async function translate(ai: Ai, text: string, to: string, from?: string): Promise<Translated> {
  const t = ALIAS[to] || to, f = from ? ALIAS[from] || from : "";
  let failure: unknown = null;
  if (route(t, f) === "m2m") {
    const r: any = await ai.run("@cf/meta/m2m100-1.2b" as any, { text, target_lang: t, ...(f ? { source_lang: f } : {}) } as any).catch((e: unknown) => { failure = e; return null; });
    const out = String(r?.translated_text || "").trim();
    if (out) return { text: out.slice(0, 4000), engine: "m2m" };
  }
  const r: any = await ai.run(WRITER as any, {
    messages: [
      { role: "system", content: `Translate the user's message into natural ${langName(t)}. Reply with the translation only, nothing else: no notes, no quotation marks. If it is already in ${langName(t)}, reply with it unchanged.` },
      { role: "user", content: text },
    ],
    max_tokens: 900,
  } as any).catch((e: unknown) => { failure = failure || e; return null; });
  const out = String(r?.response || "").trim();
  return out ? { text: out.slice(0, 4000), engine: "writer" } : { text: "", engine: "", error: failure };
}
