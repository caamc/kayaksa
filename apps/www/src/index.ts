// www.kayaksa.com: the public website, served dynamically from a Cloudflare Worker.
// Pages are rendered on the server (titles, descriptions, structured data and readable content
// for search engines and AI assistants), then the browser app takes over for smooth navigation.
import { exhibitHtml, cleanExhibit } from "./exhibit";
import { shield, securityEvent, auditFull, pruneSecurity } from "../../../packages/core/src/shield";
import { magazinePage, BUILT_IN, type Edition } from "./magazine";
import { Hono } from "hono";
import { securityHeaders, sameOrigin, HttpError, str, email as cleanEmail, rateLimit, clientIp } from "../../../packages/core/src/http";
import { randomToken, sha256hex } from "../../../packages/core/src/crypto";
import { mailEnabled, mailHtml, sendMail } from "../../../packages/core/src/mail";
import BODY from "./body.html";
import STATIC_DATA from "./site-data.json";
import { scanResume } from "./scan";
import SERVICES from "../public/assets/services.json";
import { kayApi, redact } from "./kay";
import { purgeRecordings, pack as kayPack, engineOn as kayEngineOn, recordingsOn as kayRecordingsOn } from "./kay-voice";
import { syncMemory, weeklyDrafts, dailyCleanup, seedMemory } from "./learning";
import { loadHub } from "./aihub";
import type { Env } from "./env";

type C = { Bindings: Env };
const app = new Hono<C>();
const D: any = STATIC_DATA;

app.use("*", securityHeaders({ permissions: "camera=(), microphone=(self), geolocation=(), payment=(), usb=()" }));
app.use("*", shield("www", (e) => e.DB, { allowGoodBots: true }));
app.use("/api/*", sameOrigin());
app.onError((e: any, c) => {
  const status = e instanceof HttpError ? e.status : e?.status || 500;
  if (status >= 500) console.error("www error", e?.stack || e);
  return c.json({ error: status >= 500 ? "Something went wrong on our side. Please try again, or email enquiries@kayaksa.com." : e.message }, status);
});

const LEADERSHIP_LIVE = Date.parse("2027-01-15T00:00:00+05:30");
const SV: any[] = SERVICES as any;
const site = (c: any) => (c.env.SITE_URL || "https://www.kayaksa.com").replace(/\/$/, "");
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
// Kayak Solutions: a solution is live unless site-data.json gives it "status": "soon". Its addresses are one `site`,
// or `sites` with a label each (NexaPair: India, and the UAE and other GCC countries). site.js draws the same two rules in the browser.
const isSoon = (t: any) => t?.status === "soon";
const soonText = (t: any) => (isSoon(t) ? " (Coming Soon)" : "");
const sitesOf = (t: any): string[][] => t?.sites || (t?.site ? [["", t.site]] : []);
// A link key from the service data ("nexapair", or "svc-" plus a service slug) as a real path; "" when it names nothing.
const keyPath = (k: string) => { const s = (SERVICES as any[]).find((v) => `svc-${v.slug}` === k); return s ? `/services/${s.cluster}/${s.slug}` : D.tools.some((t: any) => t.id === k) ? `/solutions/${k}` : ""; };
const listed = (a: string[]) => (a.length > 1 ? `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}` : a.join(""));

// Apex domain and old preview links go to www.
app.use("*", async (c, next) => {
  const u = new URL(c.req.url);
  if (u.hostname === "kayaksa.com") return c.redirect(`https://www.kayaksa.com${u.pathname}${u.search}`, 301);
  await next();
  // Preview addresses must never compete with www.kayaksa.com in search results.
  if (u.hostname.endsWith(".workers.dev")) { c.res = new Response(c.res.body, c.res); c.res.headers.set("X-Robots-Tag", "noindex, nofollow"); }
});

/** Site data: the built-in content plus everything published from the internal portal. */
// ---------------------------------------------------------------- Confluence editions
// Built-in issues plus those released from the internal portal. Drafts are never public, except to
// someone holding the preview link the portal generates for reviewers.
async function releasedEditions(c: any): Promise<Record<string, Edition>> {
  const out: Record<string, Edition> = { ...BUILT_IN };
  try {
    const { results } = await c.env.DB.prepare("SELECT id, data FROM editions WHERE status = 'released'").all();
    for (const r of results as any[]) try { out[r.id] = JSON.parse(r.data); } catch {}
  } catch {}
  return out;
}
async function latestEdition(c: any): Promise<Edition> {
  const all = await releasedEditions(c);
  return all[Object.keys(all).sort().pop()!];
}

async function siteData(c: any) {
  const data: any = { ...D, articles: [...D.articles] };
  const ed = await latestEdition(c);
  data.confluence = { id: ed.id, issue: ed.issue, month: ed.month, period: ed.period, coverTitle: ed.coverTitle, coverDek: ed.coverDek, coverLines: ed.coverLines, spotlight: ed.spotlight?.tool || null };
  // The featured exhibit on the Insights page: the issue's first bar or column exhibit, drawn exactly as in the magazine.
  {
    const ROT = ["photo", "pattern", "exhibit", "quote"];
    let n = 0;
    for (const [i, s] of (ed.stories || []).entries()) {
      const x = cleanExhibit(s.exhibit);
      if (!x) continue;
      n++;
      if (x.kind === "bar" || x.kind === "column") {
        const lay = s.layout || ROT[i % 4];
        data.confluence.exhibit = { story: s.title, dek: s.dek, page: 6 + i * 2 + (lay === "quote" ? 1 : 0), html: exhibitHtml(x, n, { wide: true }) };
        break;
      }
    }
  }
  try {
    const rows = await c.env.DB.prepare("SELECT id, section, cluster, pattern, mins, title, dek, body, published_at FROM articles WHERE status = 'published' ORDER BY published_at DESC LIMIT 60").all();
    const live = (rows.results as any[]).map((r) => ({ ...r, cluster: r.cluster === "tax-regulatory" ? "tax-legal-regulatory" : r.cluster, body: JSON.parse(r.body || "[]") }));
    const ids = new Set(live.map((a) => a.id));
    data.articles = [...live, ...data.articles.filter((a: any) => !ids.has(a.id))];
  } catch (e: any) {
    console.error("articles unavailable", e?.message);
  }
  // The leadership section goes live on 15 January 2027 (IST). Until then nothing about it is sent to browsers.
  const leadership = Date.now() >= LEADERSHIP_LIVE;
  data.flags = { leadership };
  data.people = leadership ? [{ initials: "AC", name: "Anuj Matushankar Choudhary", role: "Founder and Director", line: "Leads Kayak Strategic Advisors, Kayak Innovations and Kayak Technology Solutions.", tag: "" }] : [];
  data.config = { phone: c.env.CONTACT_PHONE || "", address: "A/2, 314, Shah & Nahar Industrial Estate, Delisle Road, Mumbai 400013" };
  return data;
}

// ------------------------------------------------------------------ structured data (schema.org)
const BASE = "https://www.kayaksa.com";
const ORG_ID = `${BASE}/#org`, SITE_ID = `${BASE}/#website`;
// The firm's own profile pages (LinkedIn company page, Crunchbase and so on). Search engines use these to tie the
// brand together; list only real profile URLs, never a site's home page.
const SOCIAL: string[] = [];
function orgNode(data: any) {
  return {
    "@type": ["Organization", "ProfessionalService"], "@id": ORG_ID, name: "Kayak Strategic Advisors Private Limited", alternateName: ["Kayak Strategic Advisors", "Kayak SA", "KayakSA", "KSA", "Kayak"],
    url: `${BASE}/`, ...(SOCIAL.length ? { sameAs: SOCIAL } : {}), email: "enquiries@kayaksa.com", logo: { "@type": "ImageObject", url: `${BASE}/assets/apple-touch-icon.png`, width: 180, height: 180 }, image: `${BASE}/assets/og.png`,
    description: "Independent, senior-led advisory firm in Mumbai and Thane: strategy and deals, tax, legal and regulatory, crisis and resilience, technology and AI, managed services and an International Desk.",
    address: { "@type": "PostalAddress", streetAddress: "A/2, 314, Shah & Nahar Industrial Estate, Delisle Road", addressLocality: "Mumbai", postalCode: "400013", addressRegion: "Maharashtra", addressCountry: "IN" },
    areaServed: [{ "@type": "Country", name: "India" }, "Worldwide"], slogan: "Clear advice for consequential decisions", knowsAbout: data.clusters.map((c: any) => c.name),
    contactPoint: [{ "@type": "ContactPoint", contactType: "sales", email: "enquiries@kayaksa.com", areaServed: "IN", availableLanguage: ["en", "hi", "mr"] }, { "@type": "ContactPoint", contactType: "careers", email: "careers@kayaksa.com" }],
    ...(data.flags?.leadership ? { founder: { "@type": "Person", name: "Anuj Matushankar Choudhary" } } : {}),
    subOrganization: [{ "@type": "Organization", name: "Kayak Learn", url: "https://learn.kayaksa.com/" }],
    brand: [{ "@type": "Brand", name: "Kayak Learn", url: "https://learn.kayaksa.com/" },
      ...data.tools.map((t: any) => ({ "@type": "Brand", name: t.name, url: t.site ? `https://${t.site}/` : `${BASE}/solutions/${t.id}` }))],
    hasOfferCatalog: { "@type": "OfferCatalog", name: "Advisory services", itemListElement: data.clusters.map((c: any) => ({ "@type": "OfferCatalog", name: c.name, url: `${BASE}/services/${c.id}` })) },
  };
}
const siteNode = () => ({ "@type": "WebSite", "@id": SITE_ID, url: `${BASE}/`, name: "Kayak Strategic Advisors", alternateName: ["Kayak SA", "KayakSA", "kayaksa.com"], inLanguage: "en-IN", publisher: { "@id": ORG_ID } });
function crumbs(list: [string, string][]) {
  return { "@type": "BreadcrumbList", itemListElement: [["Home", "/"], ...list].map(([name, path], i) => ({ "@type": "ListItem", position: i + 1, name, item: `${BASE}${path}` })) };
}
/** Everything a page says about itself, as one graph linked to the organisation and the site. */
function graph(data: any, meta: PageMeta, canonical: string) {
  const nodes: any[] = [orgNode(data), siteNode()];
  const pageNode: any = { "@type": meta.pageType || "WebPage", "@id": `${canonical}#page`, url: canonical, name: meta.title, description: meta.desc, isPartOf: { "@id": SITE_ID }, about: { "@id": ORG_ID }, inLanguage: "en-IN", primaryImageOfPage: `${BASE}/assets/og.png` };
  if (meta.crumbs?.length) { const b = { ...crumbs(meta.crumbs), "@id": `${canonical}#breadcrumb` }; nodes.push(b); pageNode.breadcrumb = { "@id": b["@id"] }; }
  nodes.push(pageNode);
  for (const x of [meta.ld].flat().filter(Boolean)) { const { "@context": _c, ...rest } = x as any; nodes.push({ ...rest, mainEntityOfPage: { "@id": `${canonical}#page` } }); }
  return { "@context": "https://schema.org", "@graph": nodes };
}
function jobPosting(j: any, data: any) {
  const C = data.clusters.find((x: any) => x.id === j.cluster);
  const months = (Number(String(j.experience).match(/\d+/)?.[0]) || 0) * 12;
  const employer = j.employer || "Kayak Strategic Advisors Private Limited";
  const extra = [j.compensation ? `<p><b>Compensation.</b> ${esc(j.compensation)}</p>` : "", j.notes ? `<p>${esc(j.notes)}</p>` : ""].join("");
  const html = `<p>${esc(j.summary)}</p><p>${esc(j.about)}</p><h3>What you will do</h3><ul>${j.do.map((x: string) => `<li>${esc(x)}</li>`).join("")}</ul><h3>What you will bring</h3><ul>${j.must.map((x: string) => `<li>${esc(x)}</li>`).join("")}</ul><h3>Good to have</h3><ul>${j.nice.map((x: string) => `<li>${esc(x)}</li>`).join("")}</ul>${extra}<p>${esc(data.careers.eeo || "")}</p>`;
  // The hiringOrganization is the actual employer (KSA, KTS, or KI); every group entity is still presented on the KSA careers page.
  return {
    "@type": "JobPosting", title: j.title, description: html, datePosted: j.posted, validThrough: `${j.validThrough}T23:59:59+05:30`, employmentType: "FULL_TIME",
    hiringOrganization: { "@type": "Organization", name: employer, sameAs: `${BASE}/`, logo: `${BASE}/assets/apple-touch-icon.png` },
    jobLocation: [{ "@type": "Place", address: { "@type": "PostalAddress", streetAddress: "A/2, 314, Shah & Nahar Industrial Estate, Delisle Road", addressLocality: "Mumbai", addressRegion: "Maharashtra", postalCode: "400013", addressCountry: "IN" } }, { "@type": "Place", address: { "@type": "PostalAddress", addressLocality: "Thane", addressRegion: "Maharashtra", addressCountry: "IN" } }],
    identifier: { "@type": "PropertyValue", name: "Kayak Strategic Advisors", value: j.id }, directApply: true, industry: "Professional services, management consulting", occupationalCategory: C?.name || "",
    experienceRequirements: { "@type": "OccupationalExperienceRequirements", monthsOfExperience: months },
    educationRequirements: { "@type": "EducationalOccupationalCredential", credentialCategory: "professional certificate", name: j.qualification },
    qualifications: j.must.join(" "), responsibilities: j.do.join(" "), skills: j.nice.join(" "),
  };
}

// ------------------------------------------------------------------ server rendering
interface PageMeta { status: number; title: string; desc: string; ssr: string; ld?: object | object[]; type?: string; crumbs?: [string, string][]; pageType?: string; image?: string }
const STATIC_PAGES: Record<string, [string, string]> = {
  services: ["Advisory services: strategy, deals, tax, risk and technology", "Advisory services from Kayak Strategic Advisors, Mumbai: strategy and deals, tax, legal and regulatory, crisis and resilience, technology and AI, managed services and the International Desk, each led by one partner."],
  industries: ["Industries we advise", "Advisory experience across financial services, healthcare and pharma, manufacturing, infrastructure, consumer, technology and the public sector in India."],
  insights: ["Insights: Confluence, the Kayak monthly", "Confluence, the Kayak monthly on strategy, risk and regulation in India: analysis of new laws, deals, enforcement and technology, with scenarios for boards and promoters."],
  about: ["About us", "Kayak Strategic Advisors: independent, senior-led advisory from Mumbai and Thane. Our values, promises and standards."],
  careers: ["Careers: advisory, technology and sales jobs", "Fourteen open roles across the Kayak Group: three M&A Advisory roles (Director, Manager, Senior Associate) with Kayak Strategic Advisors in Mumbai; senior advisory, product engineering, three paid internships, SEO and business development in Mumbai; and Marketing & Sales Solutions Leads for NexaPair and DocuVow in the UAE and Delhi NCR. Browse by practice. Kayak never charges a candidate: read the fraud warning before applying."],
  contact: ["Contact us", "Start a confidential conversation with Kayak Strategic Advisors. A senior member of the team replies within one working day."],
  legal: ["Privacy and terms", "How Kayak Strategic Advisors handles personal data, measures this site without cookies, and the terms of use."],
  solutions: ["Kayak Solutions: governance, risk and compliance software", `Thought, Designed and Developed in India for the World: ${listed(D.tools.map((t: any) => t.name))}, platforms born of Kayak's advisory practice.`],
};

function render(path: string, data: any): PageMeta {
  const p = decodeURIComponent(path).replace(/\/+$/, "") || "/";
  const C = (id: string) => data.clusters.find((x: any) => x.id === id);
  const T = (id: string) => data.tools.find((x: any) => x.id === id);
  const A = (id: string) => data.articles.find((x: any) => x.id === id);
  let m: RegExpMatchArray | null;
  if (p === "/") {
    return {
      status: 200, title: "Kayak Strategic Advisors", desc: "Clear, evidence-led advice on strategy, deals, regulation, risk and technology for India's boards, promoters and investors. Mumbai and Thane.",
      ssr: `<h1>Kayak Strategic Advisors</h1><p>Clear, evidence-led advice on strategy, deals, regulation, risk and technology for India's boards, promoters and investors.</p><h2>Services</h2><ul>${data.clusters.map((c: any) => `<li><a href="/services/${c.id}">${esc(c.name)}</a></li>`).join("")}</ul><h2>Kayak Solutions</h2><p>Thought, Designed and Developed in India for the World.</p><ul>${data.tools.map((t: any) => `<li><a href="/solutions/${t.id}">${esc(t.name)}</a>: ${esc(t.kind)}${soonText(t)}</li>`).join("")}</ul><h2>Confluence</h2><ul>${data.articles.slice(0, 8).map((a: any) => `<li><a href="/insights/${a.id}">${esc(a.title)}</a></li>`).join("")}</ul><p><a href="/contact">Contact us</a></p>`,
      ld: { "@type": "ItemList", name: "Kayak Strategic Advisors services", itemListElement: data.clusters.map((c: any, n: number) => ({ "@type": "ListItem", position: n + 1, name: c.name, url: `${BASE}/services/${c.id}` })) },
    };
  }
  if ((m = p.match(/^\/services\/([\w-]+)$/)) && C(m[1])) {
    const c = C(m[1]);
    return { status: 200, title: c.name, desc: (c.line || c.intro || "").slice(0, 300), ssr: `<h1>${esc(c.name)}</h1><p>${esc(c.intro || c.line || "")}</p><h2>Services</h2><ul>${SV.filter((v) => v.cluster === c.id).map((v) => `<li><a href="/services/${c.id}/${v.slug}">${esc(v.name)}</a>: ${esc(v.summary)}</li>`).join("")}</ul><p><a href="/contact">Talk to us about ${esc(c.name)}</a></p>`,
      crumbs: [["Services", "/services"], [c.name, `/services/${c.id}`]],
      ld: { "@type": "Service", name: c.name, serviceType: c.name, provider: { "@id": ORG_ID }, areaServed: { "@type": "Country", name: "India" }, description: c.intro || c.line, url: `${BASE}/services/${c.id}`,
        hasOfferCatalog: { "@type": "OfferCatalog", name: c.name, itemListElement: SV.filter((v) => v.cluster === c.id).map((v) => ({ "@type": "Offer", itemOffered: { "@type": "Service", name: v.name, url: `${BASE}/services/${c.id}/${v.slug}` } })) } } };
  }
  if ((m = p.match(/^\/services\/([\w-]+)\/([\w-]+)$/))) {
    const x = SV.find((v) => v.cluster === m![1] && v.slug === m![2]);
    if (x) {
      const cl = C(x.cluster);
      return { status: 200, title: `${x.name} | ${cl.name}`, desc: x.summary, crumbs: [["Services", "/services"], [cl.name, `/services/${cl.id}`], [x.name, `/services/${cl.id}/${x.slug}`]], ssr: `<p><a href="/services/${cl.id}">${esc(cl.name)}</a></p><h1>${esc(x.name)}</h1><p><b>${esc(x.summary)}</b></p>${x.overview.map((o: string) => `<p>${esc(o)}</p>`).join("")}<h2>When to call us</h2><ul>${x.when.map((w: string) => `<li>${esc(w)}</li>`).join("")}</ul><h2>What we do</h2><ul>${x.what.map((w: string) => `<li>${esc(w)}</li>`).join("")}</ul>${x.engagements ? `<h2>Kinds of engagement</h2><ul>${x.engagements.map((r: any) => `<li><b>${esc(r[0])}</b>: ${esc(r[1])}${r[2] && keyPath(r[2][0]) ? ` <a href="${keyPath(r[2][0])}">${esc(r[2][1])}</a>` : ""}</li>`).join("")}</ul>` : ""}<h2>How we work</h2><ol>${x.approach.map((a: string[]) => `<li><b>${esc(a[0])}</b>: ${esc(a[1])}</li>`).join("")}</ol><h2>What you receive</h2><ul>${x.deliverables.map((d: string) => `<li>${esc(d)}</li>`).join("")}</ul>${x.note ? `<p><small>${esc(x.note)}</small></p>` : ""}<p><a href="/contact">Start a confidential conversation</a></p>`,
        ld: { "@context": "https://schema.org", "@type": "Service", name: x.name, serviceType: cl.name, description: x.summary, provider: { "@id": ORG_ID }, areaServed: ["IN", "Worldwide"],
          ...(x.engagements ? { hasOfferCatalog: { "@type": "OfferCatalog", name: x.name, itemListElement: x.engagements.map((r: any) => ({ "@type": "Offer", itemOffered: { "@type": "Service", name: r[0], description: r[1] } })) } } : {}) } };
    }
  }
  if ((m = p.match(/^\/solutions\/([\w-]+)$/)) && T(m[1])) {
    const t = T(m[1]);
    return { status: 200, title: `${t.name}: ${t.kind}`, desc: (t.line || "").slice(0, 300), ssr: `<h1>${esc(t.name)}</h1>${isSoon(t) ? `<p><b>Coming Soon.</b> ${esc(t.name)} is not open to new customers yet.</p>` : ""}<p><b>${esc(t.kind)}.</b> ${esc(t.intro || t.line)}</p>${sitesOf(t).map(([l, h]) => `<p><a href="https://${esc(h)}/">${l ? `${esc(t.name)} ${esc(l)}: ${esc(h)}` : `${isSoon(t) ? "Read about" : "Visit"} ${esc(t.name)} at ${esc(h)}`}</a></p>`).join("")}<ul>${(t.modules || []).map((x: any) => `<li><b>${esc(x[1])}</b>: ${esc(String(x[2]).replace(/^\[Planned\]\s*/, "Planned: "))}</li>`).join("")}</ul>`,
      crumbs: [["Kayak Solutions", "/solutions"], [t.name, `/solutions/${t.id}`]],
      ld: { "@type": "SoftwareApplication", name: t.name, applicationCategory: "BusinessApplication", applicationSubCategory: t.kind, operatingSystem: "Web browser", description: t.intro || t.line, url: `${BASE}/solutions/${t.id}`,
        featureList: (t.modules || []).map((x: any) => x[1]), ...(sitesOf(t).length ? { sameAs: sitesOf(t).length > 1 ? sitesOf(t).map(([, h]) => `https://${h}/`) : `https://${t.site}/` } : {}), publisher: { "@type": "Organization", name: "Kayak Technology Solutions", parentOrganization: { "@id": ORG_ID } }, provider: { "@id": ORG_ID } } };
  }
  if ((m = p.match(/^\/insights\/([\w-]+)$/)) && A(m[1])) {
    const a = A(m[1]);
    const body = (a.body || []).map((x: string) => (x.startsWith("## ") ? `<h2>${esc(x.slice(3))}</h2>` : `<p>${esc(x)}</p>`)).join("");
    return { status: 200, title: a.title, desc: (a.dek || "").slice(0, 300), type: "article", crumbs: [["Insights", "/insights"], [a.title, `/insights/${a.id}`]], ssr: `<article><p>${esc(a.section)} · Confluence</p><h1>${esc(a.title)}</h1><p><em>${esc(a.dek)}</em></p>${body}${(a.sources || []).length ? `<h2>Sources</h2><ul>${a.sources.map((x: string[]) => `<li><a href="${esc(x[1])}">${esc(x[0])}</a></li>`).join("")}</ul>` : ""}</article>`,
      ld: { "@type": "Article", "@id": `${BASE}/insights/${a.id}#article`, author: { "@id": ORG_ID }, isPartOf: { "@id": SITE_ID }, inLanguage: "en-IN", image: `${BASE}/assets/og.png`, articleSection: a.section, headline: a.title, description: a.dek, datePublished: a.published_at || "2026-11-03", publisher: { "@type": "Organization", name: "Kayak Strategic Advisors", logo: { "@type": "ImageObject", url: "https://www.kayaksa.com/assets/kayak-logo.svg" } }, mainEntityOfPage: `https://www.kayaksa.com/insights/${a.id}` } };
  }
  if ((m = p.match(/^\/careers\/practice\/([\w-]+)$/)) && C(m[1])) {
    const c = C(m[1])!;
    const jobs = (data.careers.jobs || []).filter((j: any) => j.cluster === c.id);
    const n = jobs.length;
    const title = `Careers in ${c.name}`;
    const desc = n ? `${n} open ${n === 1 ? "role" : "roles"} in Kayak's ${c.name} practice. ${jobs.map((j: any) => j.title).slice(0, 3).join("; ")}.` : `Kayak's ${c.name} practice. We hire when the right person reaches us; send a general note from our careers page.`;
    return { status: 200, title, desc,
      crumbs: [["Careers", "/careers"], [c.name, `/careers/practice/${c.id}`]],
      ssr: `<p><a href="/careers">Careers</a> · <a href="/services/${c.id}">${esc(c.name)} services</a></p><h1>Careers in ${esc(c.name)}</h1><p>${n ? `${n} open ${n === 1 ? "role" : "roles"} in this practice. Each landscape and salary is set by the actual employer (Kayak Strategic Advisors, Kayak Technology Solutions or Kayak Innovations). Kayak never charges a candidate: read the <a href="/careers">fraud warning</a> before applying.` : `We are not advertising a role in this practice today. Send us a general note from the <a href="/careers#apply">careers page</a> and we will reply personally.`}</p>${n ? `<h2>Open roles</h2><ul>${jobs.map((j: any) => `<li><a href="/careers/${j.id}">${esc(j.title)}</a>${j.employer ? ` (${esc(j.employer)})` : ""}: ${esc(j.summary)}</li>`).join("")}</ul>` : ""}<p><a href="/careers#apply">Apply, or send a general note</a></p>`,
      pageType: "CollectionPage" };
  }
  if ((m = p.match(/^\/careers\/([\w-]+)$/))) {
    const j = (data.careers.jobs || []).find((x: any) => x.id === m![1]);
    if (j) return { status: 200, title: `${j.title} (${j.experience})`, desc: `${j.summary} ${j.qualification}. ${j.location}.`.slice(0, 300), crumbs: [["Careers", "/careers"], [j.title, `/careers/${j.id}`]],
      ssr: `<p><a href="/careers">Careers</a></p><h1>${esc(j.title)}</h1>${j.employer ? `<p><b>Employer:</b> ${esc(j.employer)} (a Kayak Group company)</p>` : ""}<p><b>${esc(j.summary)}</b></p><p>Experience: ${esc(j.experience)}. Qualification: ${esc(j.qualification)}. Location: ${esc(j.location)}. ${esc(j.type)}.${j.compensation ? ` Compensation: ${esc(j.compensation)}` : ""}</p><p>${esc(j.about)}</p><h2>What you will do</h2><ul>${j.do.map((x: string) => `<li>${esc(x)}</li>`).join("")}</ul><h2>What you will bring</h2><ul>${j.must.map((x: string) => `<li>${esc(x)}</li>`).join("")}</ul><h2>Good to have</h2><ul>${j.nice.map((x: string) => `<li>${esc(x)}</li>`).join("")}</ul>${j.notes ? `<p>${esc(j.notes)}</p>` : ""}<p><a href="/careers#apply">Apply for this role</a></p>`,
      ld: jobPosting(j, data) };
  }
  const key = p.slice(1);
  if (STATIC_PAGES[key]) {
    const [title, desc] = STATIC_PAGES[key];
    let extra = "";
    if (key === "services") extra = `<ul>${data.clusters.map((c: any) => `<li><a href="/services/${c.id}">${esc(c.name)}</a>: ${esc(c.line || "")}</li>`).join("")}</ul>`;
    if (key === "insights") extra = `<p><a href="/confluence/${data.confluence.id}">Open the latest issue of Confluence, the magazine</a></p><ul>${data.articles.map((a: any) => `<li><a href="/insights/${a.id}">${esc(a.title)}</a>: ${esc(a.dek || "")}</li>`).join("")}</ul>`;
    if (key === "solutions") extra = `<ul>${data.tools.map((t: any) => `<li><a href="/solutions/${t.id}">${esc(t.name)}</a>${soonText(t)}: ${esc(t.line)}</li>`).join("")}</ul>`;
    if (key === "industries") extra = data.groups.map((g: any) => `<h2>${esc(g.name)}</h2><p>${g.members.map((x: any) => esc(x.name)).join(", ")}</p>`).join("");
    if (key === "services") extra += SV.map((v) => `<p><a href="/services/${v.cluster}/${v.slug}">${esc(v.name)}</a></p>`).join("");
    if (key === "about") extra = `<h2>Values</h2><ul>${data.values.map((v: any) => `<li><b>${esc(v[1])}</b>: ${esc(v[2])}</li>`).join("")}</ul><h2>Promises</h2><ul>${data.promises.map((v: any) => `<li><b>${esc(v[0])}</b>: ${esc(v[1])}</li>`).join("")}</ul><h2>Affiliate entities</h2><ul><li><b>Kayak Innovations (OPC) Private Limited</b>: holds the intellectual property in every Kayak solution.</li><li><b>Brand Defence &amp; Integrity™</b>: the name belongs to Kayak's leadership and is currently used by Brand Defence Consulting Private Limited (Brand Defence India), known for market intelligence and IPR matters. <a href="https://www.bdiglobe.com">www.bdiglobe.com</a></li><li><b>Kayak Technology Solutions</b>: a partnership firm that develops and markets the Kayak Group's SaaS solutions, led by Tan.ai, CTO for the group.</li></ul>`;
    if (key === "careers") {
      extra = `<h2>Fraud warning</h2><p>Kayak never charges a candidate a fee, deposit, training charge, security amount, laptop fee or anything else, at any stage, for any role with Kayak Strategic Advisors Private Limited, Kayak Technology Solutions, Kayak Innovations (OPC) Private Limited, or any of our products (SayUsNow, DocuVow, NexaPair, SeeCounter, Meet by Kayak, GraphIQ, Qriocity). Every genuine role is listed on this page and on our verified LinkedIn page, and our recruiters write only from @kayaksa.com. Report suspected fraud to report-fraud@kayaksa.com and, if it has caused loss, on the National Cyber Crime Reporting Portal at <a href="https://cybercrime.gov.in" rel="noopener">cybercrime.gov.in</a> or helpline 1930.</p>`;
      if (data.careers.jobs?.length) extra += `<h2>Open roles</h2><ul>${data.careers.jobs.map((j: any) => `<li><a href="/careers/${j.id}">${esc(j.title)}</a>: ${esc(j.summary)}</li>`).join("")}</ul>`;
      if (data.careers.conduct?.length) extra += `<h2>Code of Conduct</h2><p>One code applies across Kayak Strategic Advisors, Kayak Technology Solutions and Kayak Innovations, to every role, from intern to partner.</p><ol>${data.careers.conduct.map((c: any) => `<li><b>${esc(c[1])}</b>: ${esc(c[2])}</li>`).join("")}</ol>`;
      extra += `<h2>Life at Kayak Group</h2><p>Small, senior teams across six clusters in Mumbai and Thane. Partners stay on an engagement from scoping to result. A short film and six pillars (small senior teams; six clusters, one craft; evidence then opinion; craft built on technology; two cities, one bench; partnerships that last) are on the <a href="/careers#life">Life at Kayak Group</a> section of this page.</p>`;
    }
    const pageType = key === "about" ? "AboutPage" : key === "contact" ? "ContactPage" : ["services", "industries", "insights", "solutions", "careers"].includes(key) ? "CollectionPage" : "WebPage";
    return { status: 200, title, desc, ssr: `<h1>${esc(title)}</h1><p>${esc(desc)}</p>${extra}`, crumbs: [[title.split(":")[0], `/${key}`]], pageType };
  }
  return { status: 404, title: "Page not found", desc: "The page you were looking for has moved or does not exist.", ssr: `<h1>Page not found</h1><p><a href="/">Go to the home page</a></p>` };
}

function page(c: any, meta: PageMeta, data: any, path: string) {
  const base = site(c);
  const canonical = `${base}${path === "/" ? "/" : path.replace(/\/+$/, "")}`;
  // The home page title carries the short names people search for ("Kayak SA"). Keep it in step with site.js.
  const full = meta.title === "Kayak Strategic Advisors" ? "Kayak Strategic Advisors (Kayak SA) | Advisory in Mumbai and Thane" : `${meta.title} | Kayak Strategic Advisors`;
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  const head = `<!doctype html><html lang="en-IN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(full)}</title><meta name="description" content="${esc(meta.desc)}"><link rel="canonical" href="${esc(canonical)}">
${c.env.GOOGLE_SITE_VERIFICATION ? `<meta name="google-site-verification" content="${esc(c.env.GOOGLE_SITE_VERIFICATION)}">` : ""}${c.env.BING_SITE_VERIFICATION ? `<meta name="msvalidate.01" content="${esc(c.env.BING_SITE_VERIFICATION)}">` : ""}
<meta name="robots" content="${meta.status === 404 ? "noindex" : "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1"}"><link rel="alternate" hreflang="en-IN" href="${esc(canonical)}"><link rel="alternate" hreflang="x-default" href="${esc(canonical)}">
<meta property="og:site_name" content="Kayak Strategic Advisors"><meta property="og:title" content="${esc(meta.title)}"><meta property="og:description" content="${esc(meta.desc)}"><meta property="og:url" content="${esc(canonical)}"><meta property="og:type" content="${meta.type || "website"}"><meta property="og:image" content="${base}/assets/og.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="Kayak Strategic Advisors"><meta property="og:locale" content="en_IN"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(meta.title)}"><meta name="twitter:description" content="${esc(meta.desc)}"><meta name="twitter:image" content="${base}/assets/og.png">
<meta name="theme-color" content="#0E2F3C">
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
<link rel="preload" href="/_shared/fonts/Archivo.woff2" as="font" type="font/woff2" crossorigin><link rel="preload" href="/assets/logos.json" as="fetch" crossorigin><link rel="preload" href="/assets/services.json?v=4" as="fetch" crossorigin>${path === "/" ? '<link rel="preload" href="/assets/hero/kayak-1536.webp" as="image" media="(min-width: 761px)"><link rel="preload" href="/assets/hero/kayak-960.webp" as="image" media="(max-width: 760px)">' : ""}
<link rel="stylesheet" href="/assets/site.css?v=${VERSION}">
${meta.status === 200 ? `<script type="application/ld+json">${JSON.stringify(graph(data, meta, canonical)).replace(/</g, "\\u003c")}</script>` : ""}
<script type="application/json" id="site-data">${json}</script>
<script type="module" src="/assets/site.js?v=${VERSION}"></script>
</head><body>`;
  return new Response(head + BODY.replace("{{SSR}}", `<div class="page ssr">${meta.ssr}</div>`) + "</body></html>", {
    status: meta.status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=0, s-maxage=120, must-revalidate" },
  });
}
const VERSION = "2026-12-03a";

// ------------------------------------------------------------------ consent (DPDP Act, 2023)
// Kay asks for consent at the moment a purpose becomes relevant, one purpose at a time. Each
// decision is recorded against a random visitor id from the browser, with the notice version;
// no name, email or IP address is stored with it. Withdrawing is as easy as agreeing (s.6(4)).
const NOTICE_VERSION = "KSA-PN-2026-11";
const PURPOSES = ["personalise", "kay_memory", "updates", "followup"];
app.post("/api/consent", async (c) => {
  const ip = clientIp(c);
  if (!(await rateLimit(c.env.DB, `consent:${ip}`, 60, 3600))) return c.json({ error: "Too many requests." }, 429);
  const b: any = await c.req.json().catch(() => ({}));
  const vid = str(b.vid, 40);
  if (!/^[a-z0-9-]{16,40}$/i.test(vid) || !PURPOSES.includes(b.purpose)) return c.json({ error: "Not understood." }, 400);
  await c.env.DB.prepare("INSERT INTO consents (vid, purpose, granted, trigger, notice_version, page, at) VALUES (?,?,?,?,?,?,?)")
    .bind(vid, b.purpose, b.granted ? 1 : 0, str(b.trigger, 40), NOTICE_VERSION, str(b.page, 200), new Date().toISOString()).run();
  return c.json({ ok: true, notice: NOTICE_VERSION });
});

// ------------------------------------------------------------------ forms
const okEmail = (e: string) => !!cleanEmail(e);
// A résumé from the careers form: { name, data (base64) }. PDF, DOC or DOCX, at most 2 MB, identified by its first bytes.
const MAX_CV = 2 * 1024 * 1024;
function resumeFile(r: any): { bytes: Uint8Array; ext: string; type: string; name: string } | { error: string } {
  const name = str(r.name, 120).replace(/[^\w .()-]/g, "_") || "resume";
  const data = String(r.data || "");
  if (!data || data.length > Math.ceil(MAX_CV / 3) * 4 + 8) return { error: "Résumés can be up to 2 MB." };
  let bytes: Uint8Array;
  try { const bin = atob(data); bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); } catch { return { error: "The résumé couldn't be read. Please try again." }; }
  if (bytes.length > MAX_CV) return { error: "Résumés can be up to 2 MB." };
  if (bytes.length < 200) return { error: "The résumé file looks empty." };
  const head = (n: number) => String.fromCharCode(...bytes.subarray(0, n));
  if (head(5) === "%PDF-") return { bytes, ext: "pdf", type: "application/pdf", name };
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return { bytes, ext: "doc", type: "application/msword", name };
  if (head(4) === "PK\x03\x04" && /\.docx$/i.test(name)) {
    // A .docx is a zip; it must contain the Word document part.
    const sample = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 200_000)));
    if (sample.includes("word/")) return { bytes, ext: "docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", name };
  }
  return { error: "Please attach your résumé as a PDF or a Word document (.pdf, .doc or .docx)." };
}

app.post("/api/forms", async (c) => {
  const ip = clientIp(c);
  if (!(await rateLimit(c.env.DB, `form:${ip}`, 12, 3600))) return c.json({ error: "Too many submissions from this network. Please email enquiries@kayaksa.com." }, 429);
  const b: any = await c.req.json().catch(() => ({}));
  const f = b.fields || {};
  if (f.website || (b.t && Date.now() - Number(b.t) < 2500)) { // honeypot or faster than a human: pretend success to bots
    await securityEvent(c, c.env.DB, "www", { kind: "form.bot", severity: "low", detail: { form: str(b.kind, 20) } });
    return c.json({ ok: true });
  }
  const kind = String(b.kind || "");
  const now = new Date().toISOString();
  const country = (c.req.raw as any).cf?.country || "";

  if (kind === "subscribe" || kind === "cases") {
    const e = cleanEmail(f.email);
    if (!e) return c.json({ error: "Please enter a valid email address." }, 400);
    if (kind === "cases" && f.consent !== true) return c.json({ error: "Please tick the consent box." }, 400);
    const list = kind === "cases" ? "seecounter" : "confluence";
    const filters = kind === "cases" ? { keyword: str(f.keyword, 100), category: str(f.category, 100) } : {};
    const freq = ["instant", "daily", "weekly"].includes(f.frequency) ? f.frequency : "weekly";
    const token = randomToken(24);
    const pending = mailEnabled(c.env);
    await c.env.DB.prepare(`INSERT INTO subscribers (id, email, list, filters, frequency, status, token_hash, consent_at, created_at, confirmed_at) VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(email, list) DO UPDATE SET filters = excluded.filters, frequency = excluded.frequency, token_hash = excluded.token_hash, status = CASE WHEN subscribers.status = 'active' THEN 'active' ELSE excluded.status END, consent_at = excluded.consent_at`)
      .bind(crypto.randomUUID(), e, list, JSON.stringify(filters), freq, pending ? "pending" : "active", await sha256hex(token), now, now, pending ? null : now).run();
    await auditFull(c, c.env.DB, null, `www.${list}.subscribed`, { email: e.replace(/^(.).*(@.*)$/, "$1***$2"), frequency: freq });
    if (pending) {
      const name = list === "seecounter" ? "SeeCounter alerts" : "Confluence";
      await sendMail(c.env, e, `Confirm your subscription to ${name}`, mailHtml({ site: "WWW", title: `Confirm your subscription to ${name}`,
        intro: list === "seecounter" ? "Please confirm that you would like SeeCounter alerts about new counterfeiting actions that match your filters." : "Please confirm that you would like Confluence, the Kayak monthly on strategy, risk and the decisions between them, on the first Tuesday of each month.",
        action: { label: "Confirm subscription", url: `${site(c)}/s/${token}` }, outro: "If you did not ask for this, ignore this email and nothing will happen." }));
      return c.json({ ok: true, message: "Thank you. Please check your inbox and confirm your subscription." });
    }
    return c.json({ ok: true, message: list === "seecounter" ? "Thank you. You are subscribed to SeeCounter alerts." : "Thank you. You are on the list for Confluence." });
  }

  if (kind === "contact" || kind === "career") {
    const name = str(f.name, 100), e = cleanEmail(f.email), msg = str(f.msg, 4000);
    if (!name || !e || !msg) return c.json({ error: "Please add your name, a valid email address and a message." }, 400);
    if (f.consent !== true) return c.json({ error: "Please tick the consent box so that we can reply." }, 400);
    const link = str(f.link, 300);
    if (link && !/^https:\/\//i.test(link)) return c.json({ error: "Links must start with https://" }, 400);
    // Careers: professional associations and references are required (they appear on every role on this page).
    const assoc = kind === "career" ? str(f.assoc, 3000) : "";
    if (kind === "career" && !assoc) return c.json({ error: "Please list your professional associations and two referees. These appear in the Professional associations and references field on the form." }, 400);
    const stored = assoc ? `PROFESSIONAL ASSOCIATIONS AND REFERENCES\n${assoc}\n\n---\n\nABOUT THE APPLICANT\n${msg}` : msg;
    const id = crypto.randomUUID();
    // Careers: a résumé, PDF or Word, up to 2 MB, checked by its contents rather than its name.
    let cv: { key: string; name: string; size: number } | null = null;
    const forRole = kind === "career" && f.role && !/^General/.test(String(f.role));
    if (kind === "career" && f.resume && typeof f.resume === "object") {
      const r = resumeFile(f.resume);
      if ("error" in r) return c.json({ error: r.error }, 400);
      if (!c.env.CV) return c.json({ error: "Résumé upload isn't available at the moment. Please email it to careers@kayaksa.com." }, 503);
      // Scanned before anything is kept: a file with macros, scripts, embedded objects or remote content is refused.
      const scan = await scanResume(r.bytes, r.ext);
      if (!scan.ok) {
        await securityEvent(c, c.env.DB, "www", { kind: "upload.blocked", severity: "medium", detail: { form: "career", type: r.ext, size: r.bytes.length, reasons: scan.reasons } });
        return c.json({ error: `Your résumé wasn't accepted because the file ${scan.reasons[0]}. Please save it again as a plain PDF (File → Save as PDF, or Print → Save as PDF) and upload that.` }, 400);
      }
      const key = `cv/${now.slice(0, 7)}/${id}.${r.ext}`;
      await c.env.CV.put(key, r.bytes, { httpMetadata: { contentType: r.type }, customMetadata: { enquiry: id, name: r.name, scan: "clean", engine: "kayak-cv-scan/1", scanned_at: now } });
      cv = { key, name: r.name, size: r.bytes.length };
    } else if (forRole) return c.json({ error: "Please attach your résumé (PDF or Word, up to 2 MB)." }, 400);
    await c.env.DB.prepare("INSERT INTO enquiries (id, kind, source, name, email, organisation, phone, area, message, link, transcript, page, country, consent_at, created_at, notice_version, purpose, resume_key, resume_name, resume_size) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(id, kind, b.source === "kay" ? "kay" : "form", name, e, str(f.org, 160), str(f.phone, 40), str(kind === "career" && f.role && !/^General/.test(String(f.role)) ? `Role: ${f.role}` : f.cluster, 120), stored, link, str(b.transcript, 12000), str(b.page, 200), country, now, now,
        NOTICE_VERSION, kind === "career" ? "Considering you for a role at Kayak" : "Replying to your enquiry", cv?.key || null, cv?.name || null, cv?.size || null).run();
    await auditFull(c, c.env.DB, null, `www.${kind}.submitted`, { id, via: b.source === "kay" ? "kay" : "form", page: str(b.page, 200) });
    if (mailEnabled(c.env)) {
      const rows = [["Name", name], ["Email", e], ["Organisation", str(f.org, 160)], ["Phone", str(f.phone, 40)], ["Role", kind === "career" ? str(f.role, 120) : ""], ["Area", str(f.cluster, 120)], ["Link", link], ["Résumé", cv ? `${cv.name} (${Math.round(cv.size / 1024)} KB), in Kayak Internal` : ""], ["Came via", b.source === "kay" ? "Kay" : "Website form"]].filter((r) => r[1]);
      const emailBody = kind === "career" && assoc
        ? `<table cellpadding="4">${rows.map((r) => `<tr><td style="color:#4E6470">${esc(r[0])}</td><td><b>${esc(r[1])}</b></td></tr>`).join("")}</table><h3 style="margin:14px 0 4px;color:#0E2F3C">Professional associations and references</h3><p style="white-space:pre-wrap;margin:0 0 16px">${esc(assoc)}</p><h3 style="margin:14px 0 4px;color:#0E2F3C">About the applicant</h3><p style="white-space:pre-wrap;margin:0">${esc(msg)}</p>`
        : `<table cellpadding="4">${rows.map((r) => `<tr><td style="color:#4E6470">${esc(r[0])}</td><td><b>${esc(r[1])}</b></td></tr>`).join("")}<p style="white-space:pre-wrap">${esc(msg)}</p>`;
      // Career applications are always routed to the Director (Anuj Choudhary), by Kayak policy.
      // Contact enquiries go to the general ENQUIRY_TO mailbox when set.
      const recipients: string[] = kind === "career"
        ? ["Anuj@kayaksa.com", "ca.anuj.choudhary@outlook.com", ...(c.env.ENQUIRY_TO ? [c.env.ENQUIRY_TO] : [])]
        : (c.env.ENQUIRY_TO ? [c.env.ENQUIRY_TO] : []);
      if (recipients.length) c.executionCtx.waitUntil(sendMail(c.env, recipients, `${kind === "career" ? (f.role && !/^General/.test(String(f.role)) ? `Application, ${str(f.role, 80)}` : "Careers note") : "New enquiry"}: ${name}${f.org ? `, ${str(f.org, 80)}` : ""}`, mailHtml({ site: "WWW",
        title: kind === "career" ? "A new careers note" : "A new enquiry",
        intro: emailBody,
        action: { label: "Open in Kayak Internal", url: "https://internal.kayaksa.com/app#/website" }, outro: "Reply within one working day, as the website promises." })).then(() => {}));
    }
    return c.json({ ok: true });
  }
  return c.json({ error: "Unknown form." }, 400);
});

app.get("/s/:token", async (c) => {
  const h = await sha256hex(c.req.param("token").slice(0, 100));
  const r = await c.env.DB.prepare("UPDATE subscribers SET status = 'active', confirmed_at = ? WHERE token_hash = ? AND status != 'unsubscribed' RETURNING list").bind(new Date().toISOString(), h).first<any>();
  return c.html(notice(r ? "Subscription confirmed" : "This link has expired", r ? `Thank you. You are subscribed to ${r.list === "seecounter" ? "SeeCounter alerts" : "Confluence"}. Every email includes a one-click unsubscribe link.` : "Please subscribe again from the website."));
});
app.get("/u/:token", async (c) => {
  const h = await sha256hex(c.req.param("token").slice(0, 100));
  const r = await c.env.DB.prepare("UPDATE subscribers SET status = 'unsubscribed', unsubscribed_at = ? WHERE token_hash = ? RETURNING list").bind(new Date().toISOString(), h).first<any>();
  return c.html(notice(r ? "You are unsubscribed" : "Link not recognised", r ? "You will not receive any more of these emails. You can subscribe again at any time." : "If you keep receiving emails, write to enquiries@kayaksa.com."));
});
const notice = (title: string, text: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} | Kayak Strategic Advisors</title><link rel="stylesheet" href="/assets/site.css"></head><body><main style="max-width:640px;margin:12vh auto;padding:0 20px;font-family:var(--sans)"><p style="letter-spacing:.2em;font-weight:800">KAYAK</p><h1>${esc(title)}</h1><p>${esc(text)}</p><p><a href="/">Go to the home page</a></p></main></body></html>`;

// ------------------------------------------------------------------ SeeCounter cases
app.get("/api/cases", async (c) => {
  const q = str(c.req.query("q"), 100).toLowerCase(), action = str(c.req.query("action"), 40), status = str(c.req.query("status"), 10);
  const where = ["published = 1"], args: any[] = [];
  if (q) { where.push("(lower(title) LIKE ?1 OR lower(summary) LIKE ?1 OR lower(brand) LIKE ?1 OR lower(category) LIKE ?1 OR lower(jurisdiction) LIKE ?1 OR lower(authority) LIKE ?1)"); args.push(`%${q}%`); }
  if (action) { where.push(`action = ?${args.length + 1}`); args.push(action); }
  if (status === "ongoing" || status === "closed") { where.push(`status = ?${args.length + 1}`); args.push(status); }
  const [rows, total] = await Promise.all([
    c.env.DB.prepare(`SELECT id, title, summary, brand, category, action, status, jurisdiction, authority, action_date, source_url FROM cases WHERE ${where.join(" AND ")} ORDER BY action_date DESC LIMIT 50`).bind(...args).all(),
    c.env.DB.prepare("SELECT COUNT(*) n FROM cases WHERE published = 1").first<any>(),
  ]);
  return c.json({ cases: rows.results, total: total?.n || 0 }, 200, { "Cache-Control": "public, max-age=60" });
});

// ------------------------------------------------------------------ cookieless statistics
app.post("/api/a", async (c) => {
  const text = await c.req.text();
  if (text.length > 2000) return c.body(null, 204);
  let b: any; try { b = JSON.parse(text); } catch { return c.body(null, 204); }
  const ip = clientIp(c);
  if (!(await rateLimit(c.env.DB, `a:${await sha256hex(ip + (c.env.STATS_SALT || "kayak"))}`, 120, 600))) return c.body(null, 204);
  const day = new Date().toISOString().slice(0, 10);
  const path = String(b.p || "/").slice(0, 120).replace(/[^\w\/-]/g, "");
  const db = c.env.DB;
  if (b.t === "pv") {
    const ua = c.req.header("User-Agent") || "";
    if (/bot|crawl|spider|preview|headless/i.test(ua)) return c.body(null, 204);
    const device = Number(b.w) < 700 ? "mobile" : Number(b.w) < 1100 ? "tablet" : "desktop";
    const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : /Firefox\//.test(ua) ? "Firefox" : "Other";
    const ref = String(b.r || "").toLowerCase().replace(/^www\./, "").slice(0, 80) || "direct";
    const country = (c.req.raw as any).cf?.country || "XX";
    const up = (dim: string, v: string) => db.prepare("INSERT INTO stat_dims (day, dim, value, n) VALUES (?,?,?,1) ON CONFLICT(day, dim, value) DO UPDATE SET n = n + 1").bind(day, dim, v);
    await db.batch([
      db.prepare("INSERT INTO stat_views (day, path, views) VALUES (?,?,1) ON CONFLICT(day, path) DO UPDATE SET views = views + 1").bind(day, path),
      up("referrer", ref), up("country", country), up("device", device), up("browser", browser), up("hour", String(new Date().getUTCHours())),
      ...(b.u ? [up("campaign", String(b.u).toLowerCase().replace(/[^a-z0-9_.\/-]/g, "").slice(0, 60) || "other")] : []),
    ]);
  } else if (b.t === "cwv") {
    const n = (v: any) => (Number.isFinite(Number(v)) ? Number(v) : null);
    await db.prepare("INSERT INTO stat_vitals (day, path, lcp, cls, inp, ttfb) VALUES (?,?,?,?,?,?)").bind(day, path, n(b.lcp), n(b.cls), n(b.inp), n(b.ttfb)).run();
  }
  return c.body(null, 204);
});

// Visitors can rate Kay's answers; low ratings feed the weekly review.
app.post("/api/kay/feedback", async (c) => {
  if (!(await rateLimit(c.env.DB, `kayfb:${clientIp(c)}`, 30, 3600))) return c.json({ ok: true });
  const b: any = await c.req.json().catch(() => ({}));
  const rating = b.rating === 1 ? 1 : b.rating === -1 ? -1 : 0;
  if (!rating) return c.json({ error: "Rating missing." }, 400);
  await c.env.DB.prepare("INSERT INTO kay_feedback (at, rating, question, answer, comment) VALUES (?,?,?,?,?)").bind(new Date().toISOString(), rating, redact(str(b.question, 500)), str(b.answer, 2000), redact(str(b.comment, 500))).run();
  return c.json({ ok: true });
});
app.route("/api/kay", kayApi(siteData));
app.get("/api/health", async (c) => { const h = await loadHub(c.env); return c.json({ ok: true, site: "www", kay: h.serves("www.kay.chat"), voice: h.has("google") || h.has("openai") || !!c.env.AI, kayAi: !!c.env.AI, languageEngine: kayEngineOn(c.env), recordings: kayRecordingsOn(c.env), pack: [...kayPack(c.env)] }); });
app.all("/api/*", (c) => c.json({ error: "Not found." }, 404));

// Brand Defence & Integrity's official logo, served from its own website and cached at the edge.
app.get("/assets/affiliates/bdi-logo.svg", async (c) => {
  const cache = (caches as any).default as Cache;
  const key = new Request("https://www.kayaksa.com/assets/affiliates/bdi-logo.svg");
  const hit = await cache.match(key);
  if (hit) return hit;
  const r = await fetch("https://www.bdiglobe.com/brand/bdi-logo.svg", { cf: { cacheTtl: 86400 } } as any);
  if (!r.ok) return c.text("Not found", 404);
  const out = new Response(await r.text(), { headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" } });
  c.executionCtx.waitUntil(cache.put(key, out.clone()));
  return out;
});
app.get("/tools", (c) => c.redirect("/solutions", 301));
app.get("/tools/:id", (c) => c.redirect(`/solutions/${c.req.param("id")}`, 301));

// ------------------------------------------------------------------ SEO and AI discoverability
// Confluence, the magazine: one page per edition, read as a book.
app.get("/confluence", async (c) => c.redirect(`/confluence/${(await latestEdition(c)).id}`, 302));
app.get("/confluence/:id", async (c) => {
  const id = c.req.param("id");
  const preview = c.req.query("preview");
  if (preview) {
    const row: any = await c.env.DB.prepare("SELECT data, status, preview_token FROM editions WHERE id = ?").bind(id).first().catch(() => null);
    if (row?.data && row.preview_token && row.preview_token.length >= 24 && preview === row.preview_token) {
      const m = magazinePage(JSON.parse(row.data), site(c), { preview: row.status !== "released" });
      return c.html(m.html, 200, { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" });
    }
    return c.text("This preview link is not valid.", 404);
  }
  const all = await releasedEditions(c);
  if (!all[id]) return c.redirect(`/confluence/${(await latestEdition(c)).id}`, 302);
  return c.html(magazinePage(all[id], site(c)).html, 200, { "Cache-Control": "public, max-age=300" });
});

// The cluster was renamed from "Tax & Regulatory" to "Tax, Legal & Regulatory" in November 2026.
app.get("/services/tax-regulatory", (c) => c.redirect("/services/tax-legal-regulatory", 301));
app.get("/services/tax-regulatory/:slug", (c) => c.redirect(`/services/tax-legal-regulatory/${c.req.param("slug")}`, 301));
// The KSA Toolbar's Office manifests link to these addresses for its privacy statement and terms.
app.get("/privacy", (c) => c.redirect("/legal", 301));
app.get("/terms", (c) => c.redirect("/legal#terms", 301));
app.get("/robots.txt", (c) => c.text(`# Search engines and AI assistants are welcome. Scrapers and SEO harvesters are not, and are blocked.\n${["SemrushBot", "AhrefsBot", "MJ12bot", "DotBot", "Bytespider", "PetalBot", "BLEXBot", "DataForSeoBot", "serpstatbot", "MegaIndex", "CCBot", "Diffbot", "omgili", "Timpibot", "ImagesiftBot"].map((b) => `User-agent: ${b}\nDisallow: /\n`).join("\n")}\nUser-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${site(c)}/sitemap.xml\n`));
// IndexNow (Bing, Yandex, Seznam and others): the key is public by design; the deploy pings it with the sitemap.
export const indexNowKey = async (host: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("indexnow:" + host)))].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
app.use("/:file", async (c, next) => {
  const f = c.req.param("file");
  if (!/^[0-9a-f]{32}\.txt$/.test(f)) return next();
  const key = await indexNowKey(new URL(c.req.url).hostname);
  return f === `${key}.txt` ? c.text(key) : c.notFound();
});
// Bing's file-based verification, when the code is set.
app.get("/BingSiteAuth.xml", (c) => (c.env.BING_SITE_VERIFICATION ? c.body(`<?xml version="1.0"?>\n<users><user>${esc(c.env.BING_SITE_VERIFICATION)}</user></users>`, 200, { "Content-Type": "application/xml" }) : c.notFound()));
app.get("/sitemap.xml", async (c) => {
  const data = await siteData(c);
  const base = site(c);
  const paths = ["/", ...Object.keys(STATIC_PAGES).map((k) => `/${k}`), ...(data.careers.jobs || []).map((j: any) => `/careers/${j.id}`), ...data.clusters.map((x: any) => `/careers/practice/${x.id}`), ...data.clusters.map((x: any) => `/services/${x.id}`), ...SV.map((x) => `/services/${x.cluster}/${x.slug}`), ...data.tools.map((x: any) => `/solutions/${x.id}`), ...data.articles.map((x: any) => `/insights/${x.id}`), ...Object.keys(await releasedEditions(c)).map((id) => `/confluence/${id}`)];
  const mod: Record<string, string> = {};
  for (const a of data.articles) if (a.published_at) mod[`/insights/${a.id}`] = String(a.published_at).slice(0, 10);
  for (const j of data.careers.jobs || []) mod[`/careers/${j.id}`] = j.posted;
  const built = VERSION.slice(0, 10);
  return c.body(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map((p) => `<url><loc>${base}${p}</loc><lastmod>${mod[p] || built}</lastmod></url>`).join("")}</urlset>`, 200, { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" });
});
// A plain-text summary for AI assistants (https://llmstxt.org), kept in step with the site.
app.get("/llms.txt", async (c) => {
  const d = await siteData(c);
  const base = site(c);
  const t = [`# Kayak Strategic Advisors`, ``, `> Kayak Strategic Advisors Private Limited is an independent, senior-led Indian advisory firm in Mumbai and Thane. It advises boards, promoters and investors on strategy and deals, tax and regulation, crisis and resilience, technology and AI, managed services and cross-border work. Contact: enquiries@kayaksa.com.`, ``,
    `## Services`, ...d.clusters.map((x: any) => `- [${x.name}](${base}/services/${x.id}): ${x.line || ""}`), ``,
    `## Services in detail`, ...SV.map((x) => `- [${x.name}](${base}/services/${x.cluster}/${x.slug}): ${x.summary}`), ``,
    `## Kayak Solutions (Thought, Designed and Developed in India for the World)`, ...d.tools.map((x: any) => `- [${x.name}](${base}/solutions/${x.id}): ${x.kind}${soonText(x)}. ${x.line}${sitesOf(x).length > 1 ? ` ${sitesOf(x).map(([l, h]) => `${l}: https://${h}`).join("; ")}.` : ""}`), ``,
    `## Confluence (monthly insights)`, ...d.articles.map((x: any) => `- [${x.title}](${base}/insights/${x.id}): ${x.dek || ""}`), ``,
    `## Careers`, `- [All open roles](${base}/careers): the main careers page, with a fraud warning (Kayak never charges a candidate), 'Life at Kayak Group' section and the application form.`, ...d.clusters.map((x: any) => {
      const n = (d.careers.jobs || []).filter((j: any) => j.cluster === x.id).length;
      return `- [Careers in ${x.name}](${base}/careers/practice/${x.id}): ${n} open ${n === 1 ? "role" : "roles"} in Kayak's ${x.name} practice.`;
    }), ``,
    `## About`, `- [About us](${base}/about)`, `- [Contact](${base}/contact)`, `- [Kayak Learn: professional courses with verifiable certificates](https://learn.kayaksa.com)`, `- Affiliates: Kayak Innovations (OPC) Private Limited (holds the IP of Kayak's solutions); Brand Defence & Integrity™ (www.bdiglobe.com); Kayak Technology Solutions, a partnership firm that develops and markets Kayak's SaaS solutions, led by Tan.ai (https://tanai.online), CTO for the group.`];
  return c.text(t.join("\n"), 200, { "Cache-Control": "public, max-age=3600" });
});

// ------------------------------------------------------------------ pages
app.get("*", async (c) => {
  const path = new URL(c.req.url).pathname;
  if (/\.[a-z0-9]{2,5}$/i.test(path) || path.startsWith("/_shared/")) {
    const res = await c.env.ASSETS.fetch(c.req.raw);
    if (res.status === 404) return c.text("Not found", 404);
    const out = new Response(res.body, res);
    if (/\/(_shared\/fonts|assets\/kay-\d+)/.test(path) || /\?v=/.test(c.req.url)) out.headers.set("Cache-Control", "public, max-age=31536000, immutable");
    else out.headers.set("Cache-Control", "public, max-age=3600");
    return out;
  }
  const data = await siteData(c);
  return page(c, render(path, data), data, path);
});

export default {
  fetch: app.fetch,
  // Daily housekeeping: drop stale rate-limit rows and keep detailed speed samples for 90 days.
  async scheduled(e: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    if (e.cron === "17 * * * *") { await seedMemory(env); await syncMemory(env); return; }
    if (e.cron === "45 3 * * 1") { await weeklyDrafts(env, await siteData({ env } as any)).catch((x) => console.error("weekly drafts", x?.message)); return; }
    // Daily housekeeping: drop stale rate-limit rows and keep detailed speed samples for 90 days.
    const cutoff = new Date(Date.now() - 90 * 86400_000).toISOString().slice(0, 10);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM stat_vitals WHERE day < ?").bind(cutoff),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM enquiries WHERE created_at < ? AND status IN ('closed','spam')").bind(new Date(Date.now() - 3 * 365 * 86400_000).toISOString()),
      env.DB.prepare("DELETE FROM consents WHERE at < ?").bind(new Date(Date.now() - 7 * 365 * 86400_000).toISOString()),
    ]);
    await dailyCleanup(env);
    await pruneSecurity(env.DB);
    // What Kay heard: deleted when its retention date passes, unless under a legal hold.
    await purgeRecordings(env).catch((x) => console.error("kay recordings purge", x?.message));
  },
};
