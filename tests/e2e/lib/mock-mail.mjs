// A stand-in for the email provider, for the Meet suites. Meet's real sending code runs
// (packages/core/src/mail.ts) and hands each email to this small local server instead of the provider:
// run.mjs starts it and points MAIL_API_URL at it. Nothing leaves this machine, and no real key is used.
//
// It starts closed: every email is refused, as when the provider is down. That is what the suites written
// before it rely on (no email goes out, so the person inviting is handed the link). A suite that needs to
// read mail opens it first and closes it when done:
//   await mail.open();  const got = await mail.wait(address, /subject/);  await mail.close();
import http from "node:http";

/** Starts the stand-in on 127.0.0.1:port. Used by run.mjs. */
export function startMail(port) {
  let open = false; const box = [];
  const server = http.createServer((req, res) => {
    const say = (code, body) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "POST" && url.pathname === "/emails") {
      let raw = "";
      req.on("data", (d) => { raw += d; if (raw.length > 2_000_000) req.destroy(); });
      req.on("end", () => {
        if (!open) return say(503, { message: "The stand-in is closed." });
        let m; try { m = JSON.parse(raw); } catch { return say(400, { message: "Not JSON." }); }
        if (!req.headers.authorization || !Array.isArray(m.to) || !m.to.length || !m.subject || !m.html) return say(422, { message: "An email needs a key, a recipient, a subject and a body." });
        box.push({ at: Date.now(), to: m.to, from: m.from, subject: m.subject, html: m.html });
        say(200, { id: `stand-in-${box.length}` });
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/open") { open = true; box.length = 0; return say(200, { open }); }
    if (req.method === "POST" && url.pathname === "/close") { open = false; box.length = 0; return say(200, { open }); }
    if (url.pathname === "/inbox") { const to = (url.searchParams.get("to") || "").toLowerCase(); return say(200, box.filter((m) => !to || m.to.some((t) => t.toLowerCase() === to))); }
    say(404, {});
  });
  return new Promise((done, failed) => { server.on("error", failed); server.listen(port, "127.0.0.1", () => done(server)); });
}

// ---------------------------------------------------------------- for a suite
const AT = process.env.MEET_MAIL || "";
const ask = async (path, method = "GET") => {
  if (!AT) throw new Error("No email stand-in: run the suite with `npm run e2e`.");
  return (await fetch(AT + path, { method })).json();
};
export const mail = {
  /** From now on emails are accepted and kept. Starts with an empty inbox. */
  open: () => ask("/open", "POST"),
  /** Back to refusing every email. */
  close: () => ask("/close", "POST"),
  /** Emails accepted so far for one address (all of them when none is given), oldest first. */
  inbox: (to = "") => ask(`/inbox?to=${encodeURIComponent(to)}`),
  /** Waits for the `nth` email to an address whose subject matches, and returns it; null when none comes. */
  async wait(to, subject = /./, { nth = 1, ms = 8000 } = {}) {
    for (const end = Date.now() + ms; ; ) {
      const got = (await mail.inbox(to)).filter((m) => subject.test(m.subject));
      if (got.length >= nth) return got[nth - 1];
      if (Date.now() > end) return null;
      await new Promise((r) => setTimeout(r, 200));
    }
  },
};
