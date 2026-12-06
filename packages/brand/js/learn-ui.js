// Learning player shared by learn.kayaksa.com and Kayak Learn on the internal portal.
import { $, $$, api, esc, html, raw, ico, toast, setBusy } from "/_shared/js/ui.js";

const md = (t) => {
  const h = window.marked ? window.marked.parse(t || "") : esc(t || "");
  return window.DOMPurify ? window.DOMPurify.sanitize(h) : h;
};
const mins = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}` : `${m} min`);

let CAT = null, ME = null;
async function catalog(apiBase) { if (!CAT) CAT = await api(`${apiBase}/catalog`); return CAT; }
async function me(apiBase, fresh) { if (!ME || fresh) ME = await api(`${apiBase}/me`, { authRedirect: false }).catch(() => ({ signedIn: false, lessons: {}, quizzes: {}, certificates: [] })); return ME; }

function courseState(c) {
  const done = new Set(ME.lessons[c.id] || []);
  const lessons = c.lessons.filter((l) => done.has(l.id)).length;
  const q = ME.quizzes[c.id];
  const cert = ME.certificates.find((x) => x.kind === "course" && x.ref_id === c.id);
  const pct = Math.round(((lessons + (q?.passed ? 1 : 0)) / (c.lessons.length + 1)) * 100);
  return { done, lessons, quiz: q, cert, pct };
}
// Paid access (learn.kayaksa.com). Without CAT.pricing (the staff portal) everything is open.
const paid = () => !!CAT.pricing;
const owns = (cid) => !paid() || (ME.enrolled || []).includes(cid);
const priceOf = (kind, id) => CAT.pricing?.items[`${kind}:${id}`];
const inr = (p) => "₹" + Math.round(p / 100).toLocaleString("en-IN");
function priceTag(kind, id, big) {
  const p = priceOf(kind, id);
  if (!p) return "";
  return `<span class="price${big ? " big" : ""}"><s>${inr(p.list)}</s> <b>${inr(p.offer)}</b> <em>${p.discountPct}% off</em>${big ? `<small>+ ${Math.round(CAT.pricing.gstRate * 100)}% GST · ${inr(Math.round(p.offer * (1 + CAT.pricing.gstRate)))} in all</small>` : ""}</span>`;
}
const lock = () => (paid() ? `<span class="lock" title="Enrol to open">${ico("lock")}</span>` : "");

const topicOf = (id) => CAT.topics.find((t) => t.id === id) || { name: id, color: "#17807E" };

/**
 * opts: { base: "#/learn" or "#", apiBase: "/api/learn", signIn: () => void | null, internal: bool }
 * route: array of hash parts after base, e.g. ["course","ethics-101","lesson","l1"]
 */
export async function renderLearn(main, route, opts) {
  await Promise.all([catalog(opts.apiBase), me(opts.apiBase, true)]);
  const [kind, id, sub, subId] = route;
  if (kind === "path") return pathPage(main, id, opts);
  const ac = kind === "course" && CAT.courses.find((x) => x.id === id && x.academy);
  if (ac && (sub === "play" || sub === "lesson")) return playPage(main, id, opts);
  if (ac && sub === "quiz") return academyExamPage(main, id, opts);
  if (kind === "course" && sub === "lesson") return lessonPage(main, id, subId, opts);
  if (kind === "course" && sub === "quiz") return quizPage(main, id, opts);
  if (kind === "course") return coursePage(main, id, opts);
  if (kind === "byte") return bytePage(main, id, opts);
  if (kind === "certificates") return certsPage(main, opts);
  if (kind === "bytes") return bytesPage(main, opts);
  return homePage(main, opts, route[0] === "topic" ? id : null);
}

function paywall(main, c, opts) {
  main.innerHTML = `<div class="page lesson"><a href="${L(opts, "course", c.id)}" class="small">${ico("chevron")} ${esc(c.title)}</a>
    <div class="buy stack"><span class="eyebrow">${ico("lock")} Enrol to continue</span><h1>${esc(c.title)}</h1><p class="lead">${esc(c.summary)}</p>${priceTag("course", c.id, true)}
    <div class="row"><button class="btn btn-accent" data-enrol="course:${esc(c.id)}">Enrol now ${ico("arrow")}</button>${ME.signedIn ? "" : `<button class="btn btn-ghost" id="si">Already enrolled? Sign in</button>`}</div></div></div>`;
  $("#si")?.addEventListener("click", opts.signIn);
}

const L = (opts, ...p) => `${opts.base}/${p.join("/")}`.replace(/\/+/g, "/").replace("#/", "#/");

function courseCard(c, opts) {
  const t = topicOf(c.topic), s = courseState(c);
  return `<a class="course-card" href="${L(opts, "course", c.id)}"><span class="band-top" style="background:${esc(t.color)}"></span><div class="body">
    ${c.academy ? `<img class="ac-badge" src="/academy-badges/${esc(c.academy.code)}.png" alt="" width="64" height="64" loading="lazy">` : ""}
    <span class="eyebrow" style="color:${esc(t.color)}">${esc(t.name)}${c.audience === "internal" ? " · Kayak staff" : ""}</span><h3>${esc(c.title)}</h3><p class="small muted">${esc(c.summary)}</p>
    <div class="row small faint" style="margin-top:auto">${ico("clock")} ${mins(c.minutes)} · ${c.lessons.length} ${c.academy ? "modules with videos" : "lessons"} · ${esc(c.level)}</div>
    ${paid() ? (owns(c.id) ? `<span class="badge accent">Enrolled</span>` : priceTag("course", c.id)) : ""}
    ${ME.signedIn && s.pct ? `<div class="progress" aria-label="${s.pct}% complete"><i style="width:${s.pct}%"></i></div>` : ""}
    ${s.cert ? `<span class="badge ok">${ico("award")} Certificate earned</span>` : ""}</div></a>`;
}

function homePage(main, opts, topic) {
  const paths = CAT.paths.filter((p) => !topic || p.topic === topic);
  const courses = CAT.courses.filter((c) => !topic || c.topic === topic);
  main.innerHTML = `<div class="page">
    ${opts.hero || ""}
    <div class="chips" role="navigation" aria-label="Topics"><a class="chip${topic ? "" : " on"}" href="${L(opts)}">All topics</a>${CAT.topics.map((t) => `<a class="chip${topic === t.id ? " on" : ""}" href="${L(opts, "topic", t.id)}">${esc(t.name)}</a>`).join("")}</div>
    ${ME.signedIn ? `<div class="row between"><p class="muted">${ME.certificates.length ? `You have earned ${ME.certificates.length} certificate${ME.certificates.length === 1 ? "" : "s"}.` : "Complete every lesson and pass the assessment to earn a certificate of participation."}</p><a class="btn btn-ghost btn-sm" href="${L(opts, "certificates")}">${ico("award")} My certificates</a></div>` : ""}
    <section class="stack"><div class="stack-sm"><span class="eyebrow">Learning paths</span><h2>Build a complete skill</h2></div>
      <div class="grid wide">${paths.map((p) => {
        const cs = p.courses.map((id) => CAT.courses.find((c) => c.id === id)).filter(Boolean);
        const done = cs.filter((c) => courseState(c).cert).length;
        const pc = ME.certificates.find((x) => x.kind === "path" && x.ref_id === p.id);
        return `<a class="course-card" href="${L(opts, "path", p.id)}"><span class="band-top" style="background:${esc(p.color)};height:12px"></span><div class="body"><span class="eyebrow" style="color:${esc(p.color)}">Learning path · ${cs.length} courses</span><h3 style="font-size:1.35rem">${esc(p.title)}</h3><p class="muted">${esc(p.summary)}</p>
          <div class="row small faint" style="margin-top:auto">${ico("clock")} ${mins(cs.reduce((n, c) => n + c.minutes, 0))}${ME.signedIn ? ` · ${done} of ${cs.length} complete` : ""}</div>${paid() && !cs.every((c) => owns(c.id)) ? priceTag("path", p.id) : ""}${pc ? `<span class="badge ok">${ico("award")} Path certificate</span>` : ""}</div></a>`;
      }).join("")}</div></section>
    <section class="stack"><div class="stack-sm"><span class="eyebrow">Courses</span><h2>All courses</h2></div><div class="grid wide">${courses.map((c) => courseCard(c, opts)).join("")}</div></section>
    <section class="stack"><div class="row between"><div class="stack-sm"><span class="eyebrow">Awareness bytes</span><h2>Two minutes, one idea</h2></div><a href="${L(opts, "bytes")}">All bytes ${ico("arrow")}</a></div>
      <div class="grid">${CAT.bytes.filter((b) => !topic || b.topic === topic).slice(0, 6).map((b) => byteCard(b, opts)).join("")}</div></section>
  </div>`;
}

function byteCard(b, opts) {
  const t = topicOf(b.topic);
  return `<a class="card link stack-sm" href="${L(opts, "byte", b.id)}" style="border-left:4px solid ${esc(t.color)}"><span class="eyebrow" style="color:${esc(t.color)}">${esc(t.name)} · ${b.minutes} min ${paid() && !(ME.enrolled || []).length ? lock() : ""}</span><h3>${esc(b.title)}</h3>${b.teaser ? `<p class="small muted">${esc(b.teaser)}</p>` : ""}</a>`;
}

function bytesPage(main, opts) {
  main.innerHTML = `<div class="page"><a href="${L(opts)}" class="small">${ico("chevron")} All learning</a><div class="stack-sm"><span class="eyebrow">Awareness bytes</span><h1>Two minutes, one idea</h1><p class="lead">Short reads with a single check question, for the moments between meetings.</p></div>
    <div class="grid">${CAT.bytes.map((b) => byteCard(b, opts)).join("")}</div></div>`;
}

function pathPage(main, id, opts) {
  const p = CAT.paths.find((x) => x.id === id);
  if (!p) return (main.innerHTML = `<div class="page"><div class="empty">Learning path not found.</div></div>`);
  const cs = p.courses.map((cid) => CAT.courses.find((c) => c.id === cid)).filter(Boolean);
  const pc = ME.certificates.find((x) => x.kind === "path" && x.ref_id === p.id);
  main.innerHTML = `<div class="page"><a href="${L(opts)}" class="small">${ico("chevron")} All learning</a>
    <section class="hero" style="background:${esc(p.color)}"><div class="stack" style="max-width:720px;position:relative;z-index:1"><span class="eyebrow" style="color:#F5C46D">Learning path</span><h1>${esc(p.title)}</h1><p class="serif" style="font-size:1.1rem">${esc(p.summary)}</p>
      <p class="small" style="color:#E3EEEC">${cs.length} courses · ${mins(cs.reduce((n, c) => n + c.minutes, 0))} · Certificate of participation when every course is complete</p></div></section>
    ${paid() && !cs.every((c) => owns(c.id)) ? `<div class="buy row between"><div class="stack-sm"><span class="eyebrow">Enrol in the whole path</span>${priceTag("path", p.id, true)}<span class="small muted">${cs.length} courses · ${CAT.pricing.accessMonths} months' access · course and path certificates</span></div><button class="btn btn-accent" data-enrol="path:${esc(p.id)}">Enrol in the path ${ico("arrow")}</button></div>` : ""}
    ${pc ? `<div class="note ok row between"><span>${ico("award")} You completed this path on ${new Date(pc.issued_at).toLocaleDateString("en-IN")}.</span><a class="btn btn-primary btn-sm" href="${opts.apiBase}/certificates/${pc.id}/pdf">${ico("download")} Certificate</a></div>` : ""}
    <ol class="stack" style="list-style:none;padding:0;margin:0">${cs.map((c, i) => `<li class="row" style="align-items:stretch;flex-wrap:nowrap"><span class="tile-ico" style="font:800 1.1rem var(--display)">${i + 1}</span><div style="flex:1;min-width:0">${courseCard(c, opts)}</div></li>`).join("")}</ol></div>`;
}

function coursePage(main, id, opts) {
  const c = CAT.courses.find((x) => x.id === id);
  if (!c) return (main.innerHTML = `<div class="page"><div class="empty">Course not found.</div></div>`);
  if (c.academy) return academyCoursePage(main, c, opts);
  const t = topicOf(c.topic), s = courseState(c);
  const nextLesson = c.lessons.find((l) => !s.done.has(l.id)) || c.lessons[0];
  const allDone = s.lessons === c.lessons.length;
  main.innerHTML = `<div class="page"><a href="${L(opts)}" class="small">${ico("chevron")} All learning</a>
    <div class="split"><div class="stack">
      <span class="eyebrow" style="color:${esc(t.color)}">${esc(t.name)} · ${esc(c.level)}</span><h1>${esc(c.title)}</h1><p class="lead">${esc(c.summary)}</p>
      <div class="row small muted">${ico("clock")} ${mins(c.minutes)} · ${c.lessons.length} lessons · assessment (pass mark ${c.quiz.pass}%)</div>
      <div class="card stack-sm"><h3>You will be able to</h3><ul style="margin:0;padding-left:18px">${c.outcomes.map((o) => `<li>${esc(o)}</li>`).join("")}</ul></div>
      ${s.cert ? `<div class="note ok row between"><span>${ico("award")} Certificate earned.</span><a class="btn btn-primary btn-sm" href="${opts.apiBase}/certificates/${s.cert.id}/pdf">${ico("download")} Download certificate</a></div>` : ""}
      ${owns(c.id) ? `<div class="row">${ME.signedIn || !opts.signIn ? `<a class="btn btn-primary" href="${L(opts, "course", c.id, "lesson", nextLesson.id)}">${s.lessons ? "Continue" : "Start the course"} ${ico("arrow")}</a>` : `<button class="btn btn-primary" id="si">Sign in to start</button>`}
      ${allDone || s.quiz ? `<a class="btn btn-ghost" href="${L(opts, "course", c.id, "quiz")}">${ico("check")} ${s.quiz?.passed ? "Retake the assessment" : "Take the assessment"}</a>` : ""}</div>` : ""}
      ${paid() && owns(c.id) ? `<p class="small muted">${ico("check")} You are enrolled. <a href="#/purchases">Purchases and invoices</a></p>` : ""}
    </div>
    <div class="stack">
    ${paid() && !owns(c.id) ? `<div class="buy stack-sm"><span class="eyebrow">Enrol</span>${priceTag("course", c.id, true)}
      <ul class="incl"><li>${ico("check")} ${c.lessons.length} expert lessons, ${mins(c.minutes)}</li><li>${ico("check")} Graded assessment with explanations</li><li>${ico("check")} Verifiable certificate of participation</li><li>${ico("check")} The full awareness-bytes library</li><li>${ico("check")} ${CAT.pricing.accessMonths} months' access · GST invoice</li></ul>
      <button class="btn btn-accent btn-block" data-enrol="course:${esc(c.id)}">Enrol now ${ico("arrow")}</button>
      ${(CAT.paths.find((p) => p.courses.includes(c.id))) ? `<a class="small" href="${L(opts, "path", CAT.paths.find((p) => p.courses.includes(c.id)).id)}">Or take the full learning path</a>` : ""}
      <span class="small faint">Secure payment by card, UPI or net banking. ${inr(priceOf("course", c.id).list)} is our standard price, and you see the full amount with GST before you pay. <a href="#/terms">Honest pricing, terms and refunds</a></span></div>` : ""}
    <div class="card stack-sm"><h3>Lessons</h3><ol style="list-style:none;margin:0;padding:0">${c.lessons.map((l, i) => `<li style="border-bottom:1px solid var(--line)"><a class="row" style="padding:12px 4px;text-decoration:none;color:var(--fg);flex-wrap:nowrap" href="${L(opts, "course", c.id, "lesson", l.id)}"><span class="badge ${s.done.has(l.id) ? "ok" : ""}">${s.done.has(l.id) ? "Done" : i + 1}</span><span style="flex:1">${esc(l.title)}</span><span class="small faint">${l.minutes} min</span>${owns(c.id) ? "" : lock()}</a></li>`).join("")}
      <li><a class="row" style="padding:12px 4px;text-decoration:none;color:var(--fg)" href="${L(opts, "course", c.id, "quiz")}"><span class="badge ${s.quiz?.passed ? "ok" : "accent"}">${s.quiz?.passed ? "Passed" : "Quiz"}</span><span style="flex:1">Assessment · ${c.quiz.count} questions${s.quiz ? ` · best ${s.quiz.best}%` : ""}</span>${owns(c.id) ? "" : lock()}</a></li></ol></div></div></div></div>`;
  $("#si")?.addEventListener("click", opts.signIn);
}

async function lessonPage(main, cid, lid, opts) {
  const c = CAT.courses.find((x) => x.id === cid);
  if (!c) return (main.innerHTML = `<div class="page"><div class="empty">Course not found.</div></div>`);
  const i = c.lessons.findIndex((l) => l.id === lid);
  if (!owns(cid)) return paywall(main, c, opts);
  const { lesson } = await api(`${opts.apiBase}/courses/${cid}/lessons/${lid}`);
  const next = c.lessons[i + 1];
  const s = courseState(c);
  main.innerHTML = `<div class="page"><a href="${L(opts, "course", cid)}" class="small">${ico("chevron")} ${esc(c.title)}</a>
    <div class="row small muted">Lesson ${i + 1} of ${c.lessons.length} · ${lesson.minutes} min</div><div class="progress"><i style="width:${Math.round(((i + 1) / c.lessons.length) * 100)}%"></i></div>
    <article class="lesson stack"><h1>${esc(lesson.title)}</h1><div class="md">${md(lesson.body)}</div></article>
    <div class="row between lesson"><span></span><div class="row">
      ${ME.signedIn ? `<button class="btn btn-primary" id="done">${s.done.has(lid) ? "Next" : "Mark complete and continue"} ${ico("arrow")}</button>` : opts.signIn ? `<button class="btn btn-primary" id="si">Sign in to save progress</button>` : ""}</div></div></div>`;
  $("#si")?.addEventListener("click", opts.signIn);
  $("#done")?.addEventListener("click", async (e) => {
    setBusy(e.currentTarget, true, "Saving…");
    try {
      const r = await api(`${opts.apiBase}/progress`, { body: { courseId: cid, lessonId: lid } });
      if (r.issued?.length) { toast(`Certificate earned: ${r.issued.map((x) => x.title).join(", ")}. Find it in My certificates.`, "ok", 8000); ME = null; location.hash = L(opts, "certificates"); return; }
      location.hash = next ? L(opts, "course", cid, "lesson", next.id) : L(opts, "course", cid, "quiz");
    } catch (err) { toast(err.message, "err"); setBusy(e.currentTarget, false); }
  });
}

async function quizPage(main, cid, opts) {
  const c = CAT.courses.find((x) => x.id === cid);
  if (!c) return (main.innerHTML = `<div class="page"><div class="empty">Course not found.</div></div>`);
  if (!ME.signedIn) { main.innerHTML = `<div class="page"><div class="empty stack" style="align-items:center"><p>Sign in to take the assessment and earn your certificate.</p>${opts.signIn ? `<button class="btn btn-primary" id="si">Sign in</button>` : ""}</div></div>`; $("#si")?.addEventListener("click", opts.signIn); return; }
  if (!owns(cid)) return paywall(main, c, opts);
  const quiz = await api(`${opts.apiBase}/courses/${cid}/quiz`);
  main.innerHTML = `<div class="page lesson"><a href="${L(opts, "course", cid)}" class="small">${ico("chevron")} ${esc(c.title)}</a>
    <div class="stack-sm"><span class="eyebrow">Assessment</span><h1>${esc(c.title)}</h1><p class="muted">${quiz.questions.length} questions. Pass mark ${quiz.pass}%. You can retake it.</p></div>
    <form class="stack" id="qf">${quiz.questions.map((q, i) => `<fieldset class="card stack-sm" style="margin:0"><legend class="label" style="font-size:1rem;padding:0 4px">${i + 1}. ${esc(q.q)}</legend>${q.options.map((o, j) => `<label class="qopt" data-q="${i}" data-o="${j}"><input type="radio" name="q${i}" value="${j}" required><span>${esc(o)}</span></label>`).join("")}<p class="small" data-why="${i}" hidden></p></fieldset>`).join("")}
    <div class="row"><button class="btn btn-primary" type="submit">Submit answers</button></div></form><div id="res"></div></div>`;
  $("#qf").onsubmit = async (e) => {
    e.preventDefault();
    const answers = quiz.questions.map((_, i) => Number(new FormData(e.target).get(`q${i}`)));
    const btn = e.submitter; setBusy(btn, true, "Marking…");
    try {
      const r = await api(`${opts.apiBase}/courses/${cid}/quiz`, { body: { answers } });
      r.review.forEach((rv, i) => {
        $$(`[data-q="${i}"]`).forEach((el) => { el.classList.remove("right", "wrong"); if (Number(el.dataset.o) === rv.answer) el.classList.add("right"); else if (Number(el.dataset.o) === answers[i]) el.classList.add("wrong"); });
        const w = $(`[data-why="${i}"]`); w.hidden = false; w.innerHTML = `<b>${rv.correct ? "Correct." : "Not quite."}</b> ${esc(rv.why)}`;
      });
      const cert = r.issued?.find((x) => x.kind === "course");
      const pathCert = r.issued?.find((x) => x.kind === "path");
      $("#res").innerHTML = `<div class="note ${r.passed ? "ok" : "warn"} stack-sm"><h3>${r.passed ? "You passed" : "Not this time"}: ${r.score}% (${r.right} of ${r.total})</h3>
        ${r.passed ? (r.lessonsOutstanding ? `<p>Complete every lesson to receive your certificate.</p>` : r.verifyEmail ? `<p>Confirm your email address to receive your certificate. We have sent you a link; your certificate is issued as soon as you confirm.</p>` : cert ? `<p>Your certificate of participation is ready.</p><a class="btn btn-primary btn-sm" href="${opts.apiBase}/certificates/${cert.id}/pdf">${ico("download")} Download certificate</a>` : `<p>You already hold the certificate for this course.</p>`) : `<p>You need ${quiz.pass}%. Review the explanations above and try again.</p>`}
        ${pathCert ? `<p>${ico("award")} You also completed the learning path <b>${esc(pathCert.title)}</b>. <a href="${opts.apiBase}/certificates/${pathCert.id}/pdf">Download the path certificate</a>.</p>` : ""}</div>`;
      $("#res").scrollIntoView({ behavior: "smooth" });
      me(opts.apiBase, true);
    } catch (err) { toast(err.message, "err"); }
    finally { setBusy(btn, false); }
  };
}

async function bytePage(main, id, opts) {
  const b = CAT.bytes.find((x) => x.id === id);
  if (!b) return (main.innerHTML = `<div class="page"><div class="empty">Not found.</div></div>`);
  const t = topicOf(b.topic);
  if (paid() && !(ME.enrolled || []).length) {
    main.innerHTML = `<div class="page lesson"><a href="${L(opts, "bytes")}" class="small">${ico("chevron")} Awareness bytes</a><span class="eyebrow" style="color:${esc(t.color)}">${esc(t.name)} · ${b.minutes} min</span><h1>${esc(b.title)}</h1><p class="lead">${esc(b.teaser || "")}…</p>
      <div class="buy stack-sm"><span class="eyebrow">${ico("lock")} Included with every enrolment</span><p>The full library of awareness bytes opens with any Kayak Learn course or learning path.</p><div class="row"><a class="btn btn-accent" href="${L(opts)}">See the courses</a>${ME.signedIn ? "" : `<button class="btn btn-ghost" id="si">I'm already enrolled: sign in</button>`}</div></div></div>`;
    $("#si")?.addEventListener("click", opts.signIn);
    return;
  }
  if (b.body === undefined) b.body = (await api(`${opts.apiBase}/bytes/${id}`)).body;
  main.innerHTML = `<div class="page lesson"><a href="${L(opts, "bytes")}" class="small">${ico("chevron")} Awareness bytes</a><span class="eyebrow" style="color:${esc(t.color)}">${esc(t.name)} · ${b.minutes} min</span><h1>${esc(b.title)}</h1>
    <div class="md">${md(b.body)}</div><div class="card stack-sm"><span class="eyebrow">Quick check</span><p><b>${esc(b.check.q)}</b></p>${b.check.options.map((o, j) => `<button class="qopt" data-o="${j}" style="text-align:left;font:inherit;color:inherit">${esc(o)}</button>`).join("")}<p class="small" id="why" hidden></p></div></div>`;
  $$("[data-o]", main).forEach((el) => (el.onclick = async () => {
    const r = await api(`${opts.apiBase}/bytes/${id}/check`, { body: { answer: Number(el.dataset.o) } });
    $$("[data-o]", main).forEach((x) => { x.classList.remove("right", "wrong"); if (Number(x.dataset.o) === r.answer) x.classList.add("right"); });
    if (!r.correct) el.classList.add("wrong");
    const w = $("#why"); w.hidden = false; w.innerHTML = `<b>${r.correct ? "Correct." : "Not quite."}</b> ${esc(r.why)}`;
  }));
}

function certsPage(main, opts) {
  main.innerHTML = `<div class="page"><a href="${L(opts)}" class="small">${ico("chevron")} All learning</a><div class="stack-sm"><span class="eyebrow">Certificates</span><h1>My certificates</h1><p class="lead">Each certificate carries an ID that anyone can verify at learn.kayaksa.com/verify.</p></div>
    ${ME.certificates.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Title</th><th>Type</th><th>Issued</th><th>ID</th><th></th></tr></thead><tbody>${ME.certificates.map((c) => `<tr><td><b>${esc(c.title)}</b></td><td>${c.kind === "path" ? "Learning path" : "Course"}</td><td>${new Date(c.issued_at).toLocaleDateString("en-IN")}</td><td><code>${esc(c.id)}</code></td><td><a class="btn btn-ghost btn-sm" href="${opts.apiBase}/certificates/${c.id}/pdf">${ico("download")} PDF</a></td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">No certificates yet. Finish a course and pass its assessment to earn one.</div>`}</div>`;
}

// ---------------------------------------------------------------- SpeakUpSafe Academy
// An Academy course is a SCORM package. It plays in a frame on this site, and this page gives it the SCORM 1.2
// connection it looks for (window.API): progress is saved on the server so the learner can carry on anywhere,
// and Kayak Learn's own extension (API.kayakLearn) is told when each module is opened and finished. The final
// assessment is drawn, held and marked on the server.

const AC_RULES = (c) => `${c.quiz.count} questions drawn from a bank of 100 · pass mark ${c.quiz.pass}% · ${c.quiz.attempts} attempts`;

function academyCoursePage(main, c, opts) {
  const s = courseState(c);
  const allDone = s.lessons === c.lessons.length;
  const enrolled = owns(c.id);
  main.innerHTML = `<div class="page"><a href="${L(opts)}" class="small">${ico("chevron")} All learning</a>
    <div class="split"><div class="stack">
      <div class="row" style="gap:14px;align-items:center;flex-wrap:nowrap"><img src="/academy-badges/${esc(c.academy.code)}.png" alt="" width="88" height="88"><div class="stack-sm"><span class="eyebrow" style="color:#0155D6">SpeakUpSafe Academy with Kayak Learn · ${esc(c.academy.code)} · ${esc(c.level)}</span><h1 style="margin:0">${esc(c.title)}</h1></div></div>
      <p class="lead">${esc(c.summary)}</p>
      <div class="row small muted">${ico("clock")} ${mins(c.minutes)} · ${c.lessons.length} modules · ${AC_RULES(c)}</div>
      <div class="card stack-sm"><h3>You will be able to</h3><ul style="margin:0;padding-left:18px">${c.outcomes.map((o) => `<li>${esc(o)}</li>`).join("")}</ul></div>
      <div class="card stack-sm"><h3>How it works</h3><ul style="margin:0;padding-left:18px"><li>Each module has a video you cannot skip forward, a quiz round, a reading, a second quiz round and a short game. Get 2 of 3 right in each round; if both tries miss, the module starts again from its video.</li><li>When every module is finished, the final assessment opens here: ${AC_RULES(c)}. Questions and answer order change on every attempt.</li><li>Pass to receive a certificate of completion from SpeakUpSafe Academy and Kayak Learn, signed by Anuj Matushankar Choudhary, Founder, SpeakUpSafe, with a QR code anyone can scan to check it, and a digital badge.</li></ul></div>
      ${s.cert ? `<div class="note ok row between"><span>${ico("award")} Certificate earned.</span><a class="btn btn-primary btn-sm" href="${opts.apiBase}/certificates/${s.cert.id}/pdf">${ico("download")} Download certificate</a></div>` : ""}
      ${enrolled ? `<div class="row">${ME.signedIn || !opts.signIn ? `<a class="btn btn-primary" href="${L(opts, "course", c.id, "play")}">${ico("play")} ${s.lessons ? "Continue in the course player" : "Start the course"}</a>` : `<button class="btn btn-primary" id="si">Sign in to start</button>`}
      ${allDone || s.quiz ? `<a class="btn btn-ghost" href="${L(opts, "course", c.id, "quiz")}">${ico("check")} Final assessment</a>` : ""}</div>` : ""}
      ${paid() && enrolled ? `<p class="small muted">${ico("check")} You are enrolled. <a href="#/purchases">Purchases and invoices</a></p>` : ""}
    </div>
    <div class="stack">
    ${paid() && !enrolled ? `<div class="buy stack-sm"><span class="eyebrow">Enrol</span>${priceTag("course", c.id, true)}
      <ul class="incl"><li>${ico("check")} ${c.lessons.length} video modules with quiz rounds, readings and games, ${mins(c.minutes)}</li><li>${ico("check")} Final assessment: ${AC_RULES(c)}</li><li>${ico("check")} Co-branded certificate of completion with a QR check, and a digital badge</li><li>${ico("check")} The full awareness-bytes library</li><li>${ico("check")} ${CAT.pricing.accessMonths} months' access · GST invoice</li></ul>
      <button class="btn btn-accent btn-block" data-enrol="course:${esc(c.id)}">Enrol now ${ico("arrow")}</button>
      ${(CAT.paths.find((p) => p.courses.includes(c.id))) ? `<a class="small" href="${L(opts, "path", CAT.paths.find((p) => p.courses.includes(c.id)).id)}">Or take the full programme</a>` : ""}
      <span class="small faint">Secure payment by card, UPI or net banking. You see the full amount with GST before you pay. <a href="#/terms">Honest pricing, terms and refunds</a></span></div>` : ""}
    <div class="card stack-sm"><h3>Modules</h3><ol style="list-style:none;margin:0;padding:0">${c.lessons.map((l, i) => `<li style="border-bottom:1px solid var(--line)"><a class="row" style="padding:12px 4px;text-decoration:none;color:var(--fg);flex-wrap:nowrap" href="${L(opts, "course", c.id, "play")}"><span class="badge ${s.done.has(l.id) ? "ok" : ""}">${s.done.has(l.id) ? "Done" : i + 1}</span><span style="flex:1">${esc(l.title)}</span><span class="small faint">${l.minutes} min</span>${enrolled ? "" : lock()}</a></li>`).join("")}
      <li><a class="row" style="padding:12px 4px;text-decoration:none;color:var(--fg)" href="${L(opts, "course", c.id, "quiz")}"><span class="badge ${s.quiz?.passed ? "ok" : "accent"}">${s.quiz?.passed ? "Passed" : "Exam"}</span><span style="flex:1">Final assessment · ${c.quiz.count} questions${s.quiz ? ` · best ${s.quiz.best}%` : ""}</span>${enrolled ? "" : lock()}</a></li></ol></div></div></div></div>`;
  $("#si")?.addEventListener("click", opts.signIn);
}

let PLAYER_FLUSH = null;
async function playPage(main, cid, opts) {
  const c = CAT.courses.find((x) => x.id === cid);
  if (!owns(cid)) return paywall(main, c, opts);
  if (!ME.signedIn) { main.innerHTML = `<div class="page"><div class="empty stack" style="align-items:center"><p>Sign in to open the course player.</p>${opts.signIn ? `<button class="btn btn-primary" id="si">Sign in</button>` : ""}</div></div>`; $("#si")?.addEventListener("click", opts.signIn); return; }
  const info = await api(`${opts.apiBase}/courses/${cid}/academy`);
  if (!info.available) {
    main.innerHTML = `<div class="page lesson"><a href="${L(opts, "course", cid)}" class="small">${ico("chevron")} ${esc(c.title)}</a><div class="note warn stack-sm"><h2>This course is being prepared</h2><p>Its course player is being published. Please try again a little later, or write to learn@kayaksa.com.</p></div></div>`;
    return;
  }
  installScorm(cid, info, opts);
  main.innerHTML = `<div class="page ac-play"><div class="row between"><a href="${L(opts, "course", cid)}" class="small">${ico("chevron")} ${esc(c.title)}</a><span class="small faint">Your progress is saved as you go.</span></div>
    <iframe class="ac-frame" src="${esc(info.src)}" title="${esc(c.title)}: course player" allow="fullscreen" allowfullscreen referrerpolicy="same-origin"></iframe></div>`;
}

function installScorm(cid, info, opts) {
  if (PLAYER_FLUSH) PLAYER_FLUSH(true);
  const name = String(info.student.name || "").trim();
  const parts = name.split(/\s+/);
  const vals = {
    "cmi.core.student_id": info.student.id,
    "cmi.core.student_name": parts.length > 1 ? `${parts.slice(-1)[0]}, ${parts.slice(0, -1).join(" ")}` : name,
    "cmi.core.lesson_status": info.state.status || "not attempted", "cmi.core.entry": info.state.data ? "resume" : "ab-initio",
    "cmi.core.lesson_mode": "normal", "cmi.core.credit": "credit", "cmi.suspend_data": info.state.data || "", "cmi.core.lesson_location": "",
    "cmi.core.score.raw": "", "cmi.core.score.min": "0", "cmi.core.score.max": "100", "cmi.launch_data": "",
  };
  let dirty = false, timer = 0, last = 0, live = true;
  const send = (keepalive) => {
    if (!dirty) return;
    dirty = false;
    fetch(`${opts.apiBase}/courses/${encodeURIComponent(cid)}/academy/state`, { method: "PUT", credentials: "same-origin", keepalive: !!keepalive, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: vals["cmi.suspend_data"], status: vals["cmi.core.lesson_status"] }) })
      .then((r) => { if (!r.ok) dirty = true; }).catch(() => { dirty = true; });
  };
  const commit = () => { clearTimeout(timer); const now = Date.now(); if (now - last > 8000) { last = now; send(); } else timer = setTimeout(() => { last = Date.now(); send(); }, 8000); };
  const leave = () => { if (!location.hash.includes(`/course/${cid}/play`) && !location.hash.includes(`/course/${cid}/lesson`)) { PLAYER_FLUSH?.(true); } };
  PLAYER_FLUSH = (keepalive) => { clearTimeout(timer); send(keepalive); if (keepalive) { live = false; removeEventListener("hashchange", leave); removeEventListener("pagehide", onHide); PLAYER_FLUSH = null; } };
  const onHide = () => send(true);
  addEventListener("hashchange", leave);
  addEventListener("pagehide", onHide);
  const post = (path, body) => api(`${opts.apiBase}${path}`, { body });
  window.API = {
    LMSInitialize: () => "true",
    LMSFinish: () => { send(true); return "true"; },
    LMSGetValue: (k) => (k in vals ? String(vals[k]) : ""),
    LMSSetValue: (k, v) => { if (!live) return "false"; vals[k] = String(v); if (k === "cmi.suspend_data" || k === "cmi.core.lesson_status") dirty = true; return "true"; },
    LMSCommit: () => { commit(); return "true"; },
    LMSGetLastError: () => "0", LMSGetErrorString: () => "", LMSGetDiagnostic: () => "",
    kayakLearn: {
      v: 1,
      exam: { max: info.exam.max, used: info.exam.used, passed: info.exam.passed, locked: info.exam.locked, best: info.exam.best },
      open: (i) => post(`/courses/${encodeURIComponent(cid)}/academy/open`, { lessonId: `m${i + 1}` }),
      moduleDone: (i) => post("/progress", { courseId: cid, lessonId: `m${i + 1}` }).then((r) => {
        if (r.issued?.length) toast(`Certificate earned: ${r.issued.map((x) => x.title).join(", ")}. Find it in My certificates.`, "ok", 8000);
        return r;
      }),
      openExam: () => { location.hash = L(opts, "course", cid, "quiz"); },
      coursePage: () => { location.hash = L(opts, "course", cid); },
    },
  };
}

async function academyExamPage(main, cid, opts) {
  const c = CAT.courses.find((x) => x.id === cid);
  if (!ME.signedIn) { main.innerHTML = `<div class="page"><div class="empty stack" style="align-items:center"><p>Sign in to take the final assessment.</p>${opts.signIn ? `<button class="btn btn-primary" id="si">Sign in</button>` : ""}</div></div>`; $("#si")?.addEventListener("click", opts.signIn); return; }
  if (!owns(cid)) return paywall(main, c, opts);
  const st = await api(`${opts.apiBase}/courses/${cid}/quiz`);
  const cert = ME.certificates.find((x) => x.kind === "course" && x.ref_id === cid);
  const left = Math.max(0, st.max - st.used);
  const head = `<a href="${L(opts, "course", cid)}" class="small">${ico("chevron")} ${esc(c.title)}</a>
    <div class="stack-sm"><span class="eyebrow">Final assessment · SpeakUpSafe Academy with Kayak Learn</span><h1>${esc(c.title)}</h1><p class="muted">${st.size} questions drawn for you from a bank of 100, covering every module. Pass mark ${st.pass}%. An attempt counts as soon as you start it; you can move between questions and change answers until you submit.</p></div>
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))"><div class="card stack-sm"><span class="eyebrow">Attempts left</span><b style="font-size:1.6rem">${st.passed ? "–" : `${left} of ${st.max}`}</b></div><div class="card stack-sm"><span class="eyebrow">Pass mark</span><b style="font-size:1.6rem">${st.pass}%</b></div><div class="card stack-sm"><span class="eyebrow">Best so far</span><b style="font-size:1.6rem">${st.best == null ? "–" : st.best + "%"}</b></div></div>`;
  let body;
  if (st.passed) body = `<div class="note ok stack-sm"><h3>You passed with ${st.best}%</h3>${cert ? `<p>Your certificate of completion is ready.</p><a class="btn btn-primary btn-sm" href="${opts.apiBase}/certificates/${cert.id}/pdf">${ico("download")} Download certificate</a> <a class="btn btn-ghost btn-sm" href="/academy-badges/${esc(c.academy.code)}.png" download="${esc(c.academy.code)}-SpeakUpSafe-Academy-badge.png">${ico("download")} Digital badge</a>` : `<p>Confirm your email address to receive your certificate. We have sent you a link.</p>`}</div>`;
  else if (st.locked) body = `<div class="note danger stack-sm"><h3>You have used all ${st.max} attempts</h3><p>Your best score was ${st.best}%. Write to learn@kayaksa.com and the course team will review a reset. You can still open the course player to review the videos and readings.</p></div>`;
  else if (!st.ready) body = `<div class="note warn stack-sm"><h3>Finish every module first</h3><p>The final assessment opens when every module is finished in the course player.</p><a class="btn btn-primary btn-sm" href="${L(opts, "course", cid, "play")}">${ico("play")} Open the course player</a></div>`;
  else body = `${st.used && st.scores.length ? `<div class="note warn">${ico("info")} Your last score was ${st.scores[st.scores.length - 1]}%. ${left === 1 ? "This is your last attempt." : "Review the modules before you try again."}</div>` : ""}<div class="row"><button class="btn btn-primary" id="go">${st.open ? `Continue attempt ${st.used}` : `Start attempt ${st.used + 1} of ${st.max}`} ${ico("arrow")}</button></div>`;
  main.innerHTML = `<div class="page lesson">${head}${body}<div id="exam"></div></div>`;
  $("#go")?.addEventListener("click", async (e) => {
    setBusy(e.currentTarget, true, "Drawing your questions…");
    let ex;
    try { ex = await api(`${opts.apiBase}/courses/${cid}/exam/start`, { body: {} }); } catch (err) { toast(err.message, "err"); setBusy(e.currentTarget, false); return; }
    main.innerHTML = `<div class="page lesson"><a href="${L(opts, "course", cid)}" class="small">${ico("chevron")} ${esc(c.title)}</a><div class="stack-sm"><span class="eyebrow">Final assessment · attempt ${ex.attempt} of ${ex.max}</span><h1>${esc(c.title)}</h1><p class="muted">${ex.questions.length} questions. Pass mark ${ex.pass}%. Unanswered questions count as wrong.</p></div>
      <form class="stack" id="qf">${ex.questions.map((q, i) => `<fieldset class="card stack-sm" style="margin:0"><legend class="label" style="font-size:1rem;padding:0 4px">${i + 1}. ${esc(q.q)}</legend>${q.options.map((o, j) => `<label class="qopt" data-q="${i}" data-o="${j}"><input type="radio" name="q${i}" value="${j}"><span>${esc(o)}</span></label>`).join("")}<p class="small" data-why="${i}" hidden></p></fieldset>`).join("")}
      <div class="row"><button class="btn btn-primary" type="submit">Submit the assessment</button></div></form><div id="res"></div></div>`;
    $("#qf").onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const answers = ex.questions.map((_, i) => (fd.get(`q${i}`) == null ? -1 : Number(fd.get(`q${i}`))));
      const miss = answers.filter((x) => x < 0).length;
      if (miss && !confirm(`${miss} question${miss > 1 ? "s are" : " is"} not answered and will count as wrong. Submit anyway?`)) return;
      const btn = ev.submitter; setBusy(btn, true, "Marking…");
      try {
        const r = await api(`${opts.apiBase}/courses/${cid}/quiz`, { body: { drawId: ex.drawId, answers } });
        r.review.forEach((rv, i) => { const w = $(`[data-why="${i}"]`); w.hidden = false; w.innerHTML = rv.correct ? `<b>${ico("check")} Correct.</b>` : `<b>Not this time.</b> Review the module this question comes from.`; });
        $$("#qf input").forEach((x) => (x.disabled = true)); btn.remove();
        const cert2 = r.issued?.find((x) => x.kind === "course");
        $("#res").innerHTML = `<div class="note ${r.passed ? "ok" : "warn"} stack-sm"><h3>${r.passed ? "You passed" : "Not passed this time"}: ${r.score}% (${r.right} of ${r.total})</h3>
          ${r.passed ? (r.verifyEmail ? `<p>Confirm your email address to receive your certificate. We have sent you a link.</p>` : cert2 ? `<p>Your certificate of completion is ready.</p><a class="btn btn-primary btn-sm" href="${opts.apiBase}/certificates/${cert2.id}/pdf">${ico("download")} Download certificate</a>` : `<p>Your certificate is in My certificates.</p>`)
            : r.locked ? `<p>That was your last attempt. Write to learn@kayaksa.com and the course team will review a reset.</p>` : `<p>You need ${ex.pass}%. You have ${r.max - r.attempt} attempt${r.max - r.attempt === 1 ? "" : "s"} left, each with new questions. <a href="${L(opts, "course", cid, "play")}">Review the modules</a> first.</p><a class="btn btn-ghost btn-sm" href="${L(opts, "course", cid, "quiz")}">Back to the assessment page</a>`}</div>`;
        $("#res").scrollIntoView({ behavior: "smooth" });
        me(opts.apiBase, true);
      } catch (err) { toast(err.message, "err"); setBusy(btn, false); }
    };
  });
}
