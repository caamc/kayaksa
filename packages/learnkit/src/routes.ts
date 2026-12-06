// Learning API shared by learn.kayaksa.com and internal.kayaksa.com (Kayak Learn).
// Both databases carry learn_progress, quiz_attempts and certificates tables.
import { Hono } from "hono";
import { publicCatalog, lessonOf, quizFor, grade, course, path as getPath, getCatalog, checkByte, type Course } from "./catalog";
import { certificatePdf, certificateId } from "./certificate";
import { priceList } from "./pricing";
import { packageCourse, drawExam, showExam, gradeExam, academyCertificateId, type AcademyMeta, type DrawItem } from "./academy";

export interface Learner { id: string; name: string; verified?: boolean }

export interface LearnOptions {
  internal: boolean;
  learner: (c: any) => Promise<Learner | null>;
  verifyBase: (c: any) => string; // e.g. https://learn.kayaksa.com/verify/
  onIssued?: (c: any, learner: Learner, cert: { id: string; title: string; kind: string; ref: string; issued_at: string }) => Promise<void>;
  /** Paid access. When set, lessons, assessments, progress and bytes need an active enrolment. */
  entitlements?: (c: any, learner: Learner) => Promise<Set<string>>;
  /**
   * SpeakUpSafe Academy courses (SCORM packages). Only learn.kayaksa.com serves them: it passes the private bucket
   * that holds the packages and draws their certificates. Without it these courses are left out of the catalogue.
   */
  academy?: {
    bucket: (c: any) => R2Bucket | undefined;
    certificate: (d: AcademyCertificateData) => Promise<Uint8Array>;
  };
}

export interface AcademyCertificateData {
  id: string; holder: string; title: string; code: string; badge: string; minutes: number; score: number | null; issued: Date; verifyUrl: string;
}

const ACADEMY_DRAW_OPEN_MS = 3 * 3_600_000; // an unsubmitted attempt can be resumed for three hours, then it counts as used
const meta = (crs: any): AcademyMeta | null => crs?.academy || null;

export function learnApi(o: LearnOptions) {
  const app = new Hono<any>();
  const visible = (audience: string) => o.internal || audience === "public";
  /** A course this site can show: its audience allows it, and an Academy course only where packages are served. */
  const shown = (crs: Course | null | undefined): crs is Course => !!crs && visible(crs.audience) && (!crs.academy || !!o.academy);

  async function need(c: any): Promise<Learner> {
    const l = await o.learner(c);
    if (!l) throw Object.assign(new Error("Sign in to save your progress."), { status: 401 });
    return l;
  }
  app.onError((e: any, c) => c.json({ error: e.message || "Something went wrong." }, e.status || 500));

  // Access control for paid learning. Staff (internal) have everything.
  async function owned(c: any, l: Learner): Promise<Set<string> | null> {
    return o.entitlements ? o.entitlements(c, l) : null;
  }
  async function mustOwn(c: any, courseId: string): Promise<Learner> {
    const l = await o.learner(c);
    if (!o.entitlements) { if (!l) throw Object.assign(new Error("Sign in to save your progress."), { status: 401 }); return l; }
    if (!l) throw Object.assign(new Error("Sign in and enrol to open this course."), { status: 401 });
    const set = await owned(c, l);
    if (!set!.has(courseId)) throw Object.assign(new Error("Enrol in this course to open its lessons and assessment."), { status: 402 });
    return l;
  }

  app.get("/catalog", (c) => {
    const cat: any = publicCatalog(o.internal, !!o.academy);
    if (o.entitlements) {
      cat.bytes = cat.bytes.map((b: any) => ({ ...b, body: undefined, teaser: String(b.body || "").replace(/[#*_>`\[\]]/g, "").split(/\n\s*\n/)[0].slice(0, 220) }));
      cat.pricing = priceList();
    }
    return c.json(cat);
  });

  app.get("/bytes/:id", async (c) => {
    const bt = getCatalog().bytes.find((x) => x.id === c.req.param("id"));
    if (!bt || !visible(bt.audience || "public")) return c.json({ error: "Not found." }, 404);
    if (o.entitlements) {
      const l = await o.learner(c);
      if (!l) return c.json({ error: "Sign in to read awareness bytes. They come with every Kayak Learn enrolment." }, 401);
      if (!(await owned(c, l))!.size) return c.json({ error: "Awareness bytes come with every Kayak Learn enrolment. Enrol in any course to unlock the full library." }, 402);
    }
    return c.json({ body: bt.body });
  });

  app.get("/courses/:id/lessons/:lesson", async (c) => {
    const crs = course(c.req.param("id"));
    if (!shown(crs)) return c.json({ error: "Course not found." }, 404);
    if (o.entitlements) await mustOwn(c, crs.id);
    const l = lessonOf(crs.id, c.req.param("lesson"));
    if (!l) return c.json({ error: "Lesson not found." }, 404);
    return c.json({ lesson: l });
  });

  app.get("/courses/:id/quiz", async (c) => {
    const crs = course(c.req.param("id"));
    if (!shown(crs)) return c.json({ error: "Course not found." }, 404);
    if (meta(crs)) {
      const l = await mustOwn(c, crs!.id);
      return c.json({ academy: true, ...(await examStatus(c, l, crs)) });
    }
    if (o.entitlements) await mustOwn(c, crs!.id);
    return c.json(quizFor(crs!.id));
  });

  app.get("/me", async (c) => {
    const l = await o.learner(c);
    if (!l) return c.json({ signedIn: false, lessons: {}, quizzes: {}, certificates: [], enrolled: [] });
    const db = c.env.DB as D1Database;
    const [lp, qa, ce] = await Promise.all([
      db.prepare("SELECT course_id, lesson_id FROM learn_progress WHERE user_id = ?").bind(l.id).all<any>(),
      db.prepare("SELECT course_id, MAX(score) best, MAX(passed) passed FROM quiz_attempts WHERE user_id = ? GROUP BY course_id").bind(l.id).all<any>(),
      db.prepare("SELECT id, kind, ref_id, title, issued_at FROM certificates WHERE user_id = ? ORDER BY issued_at DESC").bind(l.id).all<any>(),
    ]);
    const lessons: Record<string, string[]> = {};
    for (const r of lp.results) (lessons[r.course_id] ||= []).push(r.lesson_id);
    const quizzes: Record<string, { best: number; passed: boolean }> = {};
    for (const r of qa.results) quizzes[r.course_id] = { best: r.best, passed: !!r.passed };
    const own = await owned(c, l);
    return c.json({ signedIn: true, name: l.name, verified: l.verified !== false, lessons, quizzes, certificates: ce.results, enrolled: own ? [...own] : null });
  });

  async function issue(c: any, l: Learner, kind: "course" | "path", ref: string, title: string) {
    const db = c.env.DB as D1Database;
    const have = await db.prepare("SELECT id FROM certificates WHERE user_id = ? AND kind = ? AND ref_id = ?").bind(l.id, kind, ref).first<any>();
    if (have) return null;
    const academy = kind === "course" && meta(course(ref));
    const id = academy ? academyCertificateId() : certificateId();
    const at = new Date().toISOString();
    await db.prepare("INSERT INTO certificates (id, user_id, kind, ref_id, holder, title, issued_at) VALUES (?,?,?,?,?,?,?)").bind(id, l.id, kind, ref, l.name, title, at).run();
    if (academy) {
      // The certificate prints the score of the attempt that passed.
      const best = await db.prepare("SELECT MAX(score) s FROM exam_draws WHERE user_id = ? AND course_id = ? AND passed = 1").bind(l.id, ref).first<any>();
      await db.prepare("UPDATE certificates SET score = ? WHERE id = ?").bind(best?.s ?? null, id).run();
    }
    await o.onIssued?.(c, l, { id, title, kind, ref, issued_at: at } as any);
    return { id, kind, title };
  }

  /** Issues every certificate the learner has earned but not yet received. */
  async function award(c: any, l: Learner) {
    if (l.verified === false) return [];
    const db = c.env.DB as D1Database;
    const [lp, qa] = await Promise.all([
      db.prepare("SELECT course_id, lesson_id FROM learn_progress WHERE user_id = ?").bind(l.id).all<any>(),
      db.prepare("SELECT DISTINCT course_id FROM quiz_attempts WHERE user_id = ? AND passed = 1").bind(l.id).all<any>(),
    ]);
    const lessons = new Map<string, Set<string>>();
    for (const r of lp.results) (lessons.get(r.course_id) || lessons.set(r.course_id, new Set()).get(r.course_id)!).add(r.lesson_id);
    const passed = new Set(qa.results.map((r: any) => r.course_id));
    const complete = new Set<string>();
    const issued: any[] = [];
    const own = await owned(c, l);
    for (const crs of getCatalog().courses) {
      if (!shown(crs) || !passed.has(crs.id) || (own && !own.has(crs.id))) continue;
      const done = lessons.get(crs.id);
      if (!crs.lessons.every((x) => done?.has(x.id))) continue;
      complete.add(crs.id);
      const cc = await issue(c, l, "course", crs.id, crs.title);
      if (cc) issued.push(cc);
    }
    for (const p of getCatalog().paths) {
      const pcs = p.courses.filter((id) => shown(course(id)));
      if (!visible(p.audience) || !pcs.length || !pcs.every((id) => complete.has(id))) continue;
      const pc = await issue(c, l, "path", p.id, p.title);
      if (pc) issued.push(pc);
    }
    return issued;
  }

  app.post("/progress", async (c) => {
    const l = await need(c);
    const b = await c.req.json().catch(() => ({}));
    const crs = course(String(b.courseId || ""));
    if (!crs || !shown(crs) || !lessonOf(crs.id, String(b.lessonId || ""))) return c.json({ error: "Lesson not found." }, 404);
    if (o.entitlements) await mustOwn(c, crs.id);
    const am = meta(crs);
    if (am) {
      // A module is finished in the course player. It cannot be finished sooner than its video runs.
      const i = crs.lessons.findIndex((x) => x.id === b.lessonId);
      const op = await (c.env.DB as D1Database).prepare("SELECT opened_at FROM academy_opens WHERE user_id = ? AND course_id = ? AND lesson_id = ?").bind(l.id, crs.id, b.lessonId).first<any>();
      if (!op) return c.json({ error: "Open this module in the course player and watch its video first." }, 409);
      const early = (am.minSeconds[i] || 0) * 1000 - (Date.now() - Date.parse(op.opened_at));
      if (early > 0) return c.json({ error: `This module was opened ${Math.round((Date.now() - Date.parse(op.opened_at)) / 1000)} seconds ago. Its video alone runs ${am.minSeconds[i]} seconds, so it cannot be finished yet.` }, 409);
    }
    await c.env.DB.prepare("INSERT OR IGNORE INTO learn_progress (user_id, course_id, lesson_id, done_at) VALUES (?,?,?,?)").bind(l.id, crs.id, b.lessonId, new Date().toISOString()).run();
    return c.json({ ok: true, issued: await award(c, l) });
  });

  app.post("/claim", async (c) => {
    const l = await need(c);
    if (l.verified === false) return c.json({ issued: [], verifyEmail: true });
    return c.json({ issued: await award(c, l) });
  });

  app.post("/courses/:id/quiz", async (c) => {
    const l = await need(c);
    const crs = course(c.req.param("id"));
    if (!crs || !shown(crs)) return c.json({ error: "Course not found." }, 404);
    if (o.entitlements) await mustOwn(c, crs.id);
    const b = await c.req.json().catch(() => ({}));
    if (meta(crs)) return submitExam(c, l, crs, b);
    const answers = Array.isArray(b.answers) ? b.answers.map((x: unknown) => (Number.isInteger(x) ? Number(x) : -1)).slice(0, 50) : [];
    const db = c.env.DB as D1Database;
    const recent = await db.prepare("SELECT COUNT(*) n FROM quiz_attempts WHERE user_id = ? AND course_id = ? AND at > ?").bind(l.id, crs.id, new Date(Date.now() - 3_600_000).toISOString()).first<any>();
    if ((recent?.n ?? 0) >= 10) return c.json({ error: "You have tried this assessment 10 times in the last hour. Take a break and review the lessons." }, 429);
    const g = grade(crs.id, answers)!;
    await db.prepare("INSERT INTO quiz_attempts (user_id, course_id, score, passed, at) VALUES (?,?,?,?,?)").bind(l.id, crs.id, g.score, g.passed ? 1 : 0, new Date().toISOString()).run();
    if (!g.passed) return c.json({ ...g, issued: [] });
    const done = await db.prepare("SELECT lesson_id FROM learn_progress WHERE user_id = ? AND course_id = ?").bind(l.id, crs.id).all<any>();
    const doneSet = new Set(done.results.map((r: any) => r.lesson_id));
    const lessonsOutstanding = !crs.lessons.every((x) => doneSet.has(x.id));
    const issued = lessonsOutstanding ? [] : await award(c, l);
    return c.json({ ...g, issued, lessonsOutstanding, verifyEmail: !lessonsOutstanding && l.verified === false });
  });

  app.post("/bytes/:id/check", async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const bt = getCatalog().bytes.find((x) => x.id === c.req.param("id"));
    if (!bt || !visible(bt.audience || "public")) return c.json({ error: "Not found." }, 404);
    if (o.entitlements) { const l = await need(c); if (!(await owned(c, l))!.size) return c.json({ error: "Enrol in any course to use awareness bytes." }, 402); }
    const r = checkByte(bt.id, Number(b.answer));
    return r ? c.json(r) : c.json({ error: "Not found." }, 404);
  });

  app.get("/certificates/:id/pdf", async (c) => {
    const l = await need(c);
    const row = await (c.env.DB as D1Database).prepare("SELECT * FROM certificates WHERE id = ? AND user_id = ?").bind(c.req.param("id"), l.id).first<any>();
    if (!row) return c.json({ error: "Certificate not found." }, 404);
    const am = row.kind === "course" ? meta(course(row.ref_id)) : null;
    if (am && o.academy) {
      const crs = course(row.ref_id)!;
      const bytes = await o.academy.certificate({ id: row.id, holder: row.holder, title: row.title, code: am.code, badge: am.badge, minutes: crs.minutes, score: row.score ?? null, issued: new Date(row.issued_at), verifyUrl: o.verifyBase(c) + row.id });
      return new Response(bytes, {
        headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="SpeakUpSafe-Academy-Certificate-${row.id}.pdf"`, "Cache-Control": "private, no-store" },
      });
    }
    const minutes = row.kind === "course" ? course(row.ref_id)?.minutes : getPath(row.ref_id)?.courses.reduce((n, id) => n + (course(id)?.minutes || 0), 0);
    const bytes = await certificatePdf({ id: row.id, holder: row.holder, title: row.title, kind: row.kind, issued: new Date(row.issued_at), minutes, verifyUrl: o.verifyBase(c) + row.id });
    return new Response(bytes, {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="Kayak-Certificate-${row.id}.pdf"`, "Cache-Control": "private, no-store" },
    });
  });

  app.get("/verify/:id", async (c) => {
    const id = String(c.req.param("id")).toUpperCase().slice(0, 20);
    const row = await (c.env.DB as D1Database).prepare("SELECT id, kind, holder, title, issued_at FROM certificates WHERE id = ?").bind(id).first<any>();
    if (!row) return c.json({ valid: false }, 404);
    return c.json({ valid: true, ...row });
  });

  // ---------------------------------------------------------------- SpeakUpSafe Academy

  /** Where the learner stands in the final assessment. Every draw is an attempt. */
  async function examStatus(c: any, l: Learner, crs: any) {
    const am = meta(crs)!;
    const db = c.env.DB as D1Database;
    const rows = (await db.prepare("SELECT id, created_at, submitted_at, score, passed FROM exam_draws WHERE user_id = ? AND course_id = ? ORDER BY created_at").bind(l.id, crs.id).all<any>()).results;
    const open = rows.find((r) => !r.submitted_at && Date.now() - Date.parse(r.created_at) < ACADEMY_DRAW_OPEN_MS) || null;
    const passed = rows.some((r) => r.passed === 1);
    const scores = rows.filter((r) => r.submitted_at).map((r) => r.score as number);
    const done = new Set((await db.prepare("SELECT lesson_id FROM learn_progress WHERE user_id = ? AND course_id = ?").bind(l.id, crs.id).all<any>()).results.map((r: any) => r.lesson_id));
    return {
      pass: am.examPass, size: am.examSize, max: am.examAttempts, used: rows.length, passed, best: scores.length ? Math.max(...scores) : null,
      scores, locked: !passed && rows.length >= am.examAttempts && !open, open: open ? open.id : null,
      ready: crs.lessons.every((x: any) => done.has(x.id)),
    };
  }

  async function academyCourse(c: any, crs: any) {
    const bucket = o.academy?.bucket(c);
    if (!bucket) throw Object.assign(new Error("This course is not available on this site."), { status: 404 });
    const pkg = await packageCourse(bucket, meta(crs)!.code).catch((e) => { console.error("academy package", e?.message); return null; });
    if (!pkg) throw Object.assign(new Error("This course is being prepared. Please try again a little later."), { status: 503 });
    return pkg;
  }

  app.get("/courses/:id/academy", async (c) => {
    const crs = course(c.req.param("id"));
    if (!shown(crs) || !meta(crs)) return c.json({ error: "Course not found." }, 404);
    const l = await mustOwn(c, crs!.id);
    const am = meta(crs)!;
    const bucket = o.academy!.bucket(c);
    const pkg = bucket ? await packageCourse(bucket, am.code).catch(() => null) : null;
    const db = c.env.DB as D1Database;
    const st = await db.prepare("SELECT data, status FROM academy_state WHERE user_id = ? AND course_id = ?").bind(l.id, crs!.id).first<any>();
    return c.json({
      available: !!pkg, code: am.code, version: pkg?.version || am.version, src: `/academy/${encodeURIComponent(am.code)}/index.html`,
      student: { id: l.id, name: l.name }, state: { data: st?.data || "", status: st?.status || "" }, exam: await examStatus(c, l, crs),
    });
  });

  app.put("/courses/:id/academy/state", async (c) => {
    const crs = course(c.req.param("id"));
    if (!shown(crs) || !meta(crs)) return c.json({ error: "Course not found." }, 404);
    const l = await mustOwn(c, crs!.id);
    const b = await c.req.json().catch(() => ({}));
    const data = typeof b.data === "string" ? b.data : "";
    if (data.length > 64_000) return c.json({ error: "Too much saved progress." }, 413);
    const status = ["incomplete", "completed", "passed", "failed", "browsed", "not attempted"].includes(b.status) ? b.status : "";
    await c.env.DB.prepare("INSERT INTO academy_state (user_id, course_id, data, status, updated_at) VALUES (?,?,?,?,?) ON CONFLICT (user_id, course_id) DO UPDATE SET data = excluded.data, status = excluded.status, updated_at = excluded.updated_at")
      .bind(l.id, crs!.id, data, status, new Date().toISOString()).run();
    return c.json({ ok: true });
  });

  app.post("/courses/:id/academy/open", async (c) => {
    const crs = course(c.req.param("id"));
    if (!shown(crs) || !meta(crs)) return c.json({ error: "Course not found." }, 404);
    const l = await mustOwn(c, crs!.id);
    const b = await c.req.json().catch(() => ({}));
    if (!lessonOf(crs!.id, String(b.lessonId || ""))) return c.json({ error: "Module not found." }, 404);
    await c.env.DB.prepare("INSERT OR IGNORE INTO academy_opens (user_id, course_id, lesson_id, opened_at) VALUES (?,?,?,?)").bind(l.id, crs!.id, b.lessonId, new Date().toISOString()).run();
    return c.json({ ok: true });
  });

  /** Starts an attempt (or returns the one in progress): ten questions drawn for this learner. */
  app.post("/courses/:id/exam/start", async (c) => {
    const crs = course(c.req.param("id"));
    if (!shown(crs) || !meta(crs)) return c.json({ error: "Course not found." }, 404);
    const l = await mustOwn(c, crs!.id);
    const am = meta(crs)!;
    const st = await examStatus(c, l, crs);
    if (st.passed) return c.json({ error: "You have already passed this assessment." }, 409);
    if (!st.ready) return c.json({ error: "Finish every module in the course player first." }, 409);
    const pkg = await academyCourse(c, crs);
    const db = c.env.DB as D1Database;
    if (st.open) {
      const row = await db.prepare("SELECT items FROM exam_draws WHERE id = ?").bind(st.open).first<any>();
      return c.json({ drawId: st.open, attempt: st.used, max: am.examAttempts, pass: am.examPass, questions: showExam(pkg.bank, JSON.parse(row.items)) });
    }
    if (st.locked) return c.json({ error: `You have used all ${am.examAttempts} attempts. Write to learn@kayaksa.com and the course team will review a reset.` }, 423);
    const seenRows = (await db.prepare("SELECT items FROM exam_draws WHERE user_id = ? AND course_id = ?").bind(l.id, crs!.id).all<any>()).results;
    const seen = new Set<string>(seenRows.flatMap((r: any) => (JSON.parse(r.items) as DrawItem[]).map((x) => x.id)));
    const items = drawExam(pkg.bank, pkg.modules.length, am.examSize, seen);
    const id = crypto.randomUUID();
    await db.prepare("INSERT INTO exam_draws (id, user_id, course_id, version, items, created_at) VALUES (?,?,?,?,?,?)").bind(id, l.id, crs!.id, pkg.version, JSON.stringify(items), new Date().toISOString()).run();
    return c.json({ drawId: id, attempt: st.used + 1, max: am.examAttempts, pass: am.examPass, questions: showExam(pkg.bank, items) });
  });

  async function submitExam(c: any, l: Learner, crs: any, b: any) {
    const am = meta(crs)!;
    const db = c.env.DB as D1Database;
    const row = await db.prepare("SELECT * FROM exam_draws WHERE id = ? AND user_id = ? AND course_id = ?").bind(String(b.drawId || ""), l.id, crs.id).first<any>();
    if (!row) return c.json({ error: "This attempt was not found. Start the assessment again." }, 404);
    if (row.submitted_at) return c.json({ error: "This attempt has already been submitted." }, 409);
    if (Date.now() - Date.parse(row.created_at) >= ACADEMY_DRAW_OPEN_MS) return c.json({ error: "This attempt was started more than three hours ago and has closed. It counts as used." }, 410);
    const pkg = await academyCourse(c, crs);
    const items = JSON.parse(row.items) as DrawItem[];
    const answers = Array.isArray(b.answers) ? b.answers.slice(0, items.length).map((x: unknown) => (Number.isInteger(x) ? Number(x) : -1)) : [];
    const g = gradeExam(pkg.bank, items, answers, am.examPass);
    const at = new Date().toISOString();
    // Only the first submission counts: the update matches an attempt that is still open.
    const upd = await db.prepare("UPDATE exam_draws SET submitted_at = ?, score = ?, passed = ? WHERE id = ? AND submitted_at IS NULL").bind(at, g.score, g.passed ? 1 : 0, row.id).run();
    if (!upd.meta.changes) return c.json({ error: "This attempt has already been submitted." }, 409);
    await db.prepare("INSERT INTO quiz_attempts (user_id, course_id, score, passed, at) VALUES (?,?,?,?,?)").bind(l.id, crs.id, g.score, g.passed ? 1 : 0, at).run();
    const st = await examStatus(c, l, crs);
    const issued = g.passed && st.ready ? await award(c, l) : [];
    // Only right or wrong per question: the answers stay in the bank, so later attempts still test the learner.
    return c.json({ ...g, review: g.review.map((r) => ({ correct: r.correct })), issued, lessonsOutstanding: !st.ready, verifyEmail: g.passed && l.verified === false, attempt: st.used, max: am.examAttempts, locked: st.locked });
  }

  return app;
}
