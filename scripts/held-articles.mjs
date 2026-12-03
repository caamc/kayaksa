// Holds Confluence articles back from the website, and puts them back after a fact check.
//
//   node scripts/held-articles.mjs hold <name> "<reason>" <id> [<id> ...]
//       moves the articles out of apps/www/src/site-data.json into apps/www/content/held/<name>.json
//   node scripts/held-articles.mjs restore <name> [YYYY-MM-DD]
//       puts them back where they were, removes the held file, and (if a date is given) sets it as their published date
//
// Everything the public site shows about an article comes from `articles` in site-data.json: its page, the lists,
// the sitemap (and so IndexNow), llms.txt and what Kay is told. The site imports nothing from content/held, so a held
// article's address answers "not found" and it is listed nowhere. Run the tests after either step.
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// The two paths can be pointed elsewhere, which is how the unit test tries a restore without touching the real files.
const SITE = process.env.HELD_SITE_DATA || join(ROOT, "apps/www/src/site-data.json");
const DIR = process.env.HELD_DIR || join(ROOT, "apps/www/content/held");
const [mode, name, ...rest] = process.argv.slice(2);
const stop = (msg) => { console.error(msg); process.exit(1); };
if (!["hold", "restore"].includes(mode) || !/^[\w-]+$/.test(name || "")) stop('Usage: held-articles.mjs hold <name> "<reason>" <id> [...]   or   held-articles.mjs restore <name> [YYYY-MM-DD]');

const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const write = (p, v) => writeFileSync(p, JSON.stringify(v, null, 1) + "\n"); // the form site-data.json is kept in
const FILE = join(DIR, `${name}.json`);
const data = read(SITE);

if (mode === "hold") {
  const [reason, ...ids] = rest;
  if (!reason || !ids.length) stop("Give a reason and at least one article id.");
  if (existsSync(FILE)) stop(`${FILE} already exists. Restore it first, or choose another name.`);
  const missing = ids.filter((id) => !data.articles.some((a) => a.id === id));
  if (missing.length) stop(`Not in site-data.json: ${missing.join(", ")}`);
  // Each article remembers the one it followed, so a restore puts it back in the same place.
  const held = data.articles.map((a, i) => ({ after: i ? data.articles[i - 1].id : null, article: a })).filter((x) => ids.includes(x.article.id));
  data.articles = data.articles.filter((a) => !ids.includes(a.id));
  mkdirSync(DIR, { recursive: true });
  write(FILE, { note: `Held back from the website. The site does not read this file. To put these articles back: node scripts/held-articles.mjs restore ${name}`, held_on: new Date().toISOString().slice(0, 10), reason, articles: held });
  write(SITE, data);
  console.log(`Held ${held.length} article(s) in ${FILE}`);
} else {
  if (!existsSync(FILE)) stop(`${FILE} does not exist: nothing is held under that name.`);
  const date = rest[0];
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) stop("The date must be YYYY-MM-DD.");
  const held = read(FILE).articles;
  const clash = held.filter((x) => data.articles.some((a) => a.id === x.article.id)).map((x) => x.article.id);
  if (clash.length) stop(`Already in site-data.json: ${clash.join(", ")}`);
  for (const { after, article } of held) {
    const at = after === null ? 0 : data.articles.findIndex((a) => a.id === after) + 1; // if the neighbour has gone, the article goes first
    data.articles.splice(at, 0, date && article.published_at ? { ...article, published_at: date } : article);
  }
  write(SITE, data);
  rmSync(FILE);
  console.log(`Restored ${held.length} article(s) to ${SITE}`);
}
