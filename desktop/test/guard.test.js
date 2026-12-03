// The desktop app's trust rules (src/guard.js), checked without starting the app: `npm run check`.
// test/runtime.js checks the same rules again in a running app.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const G = require("../src/guard");

test("the installed app only ever shows one of Kayak's own servers, over HTTPS", () => {
  const pick = (w, packaged) => G.chooseOrigin(w, G.MEET, packaged);
  assert.equal(pick([], true), "https://meet.kayaksa.com");
  assert.equal(pick(["https://meet-staging.kayaksa.com/"], true), "https://meet-staging.kayaksa.com");
  for (const bad of ["http://meet.kayaksa.com", "https://meet.kayaksa.com.example.com", "https://example.com", "https://notkayaksa.com", "http://localhost:8704",
    "http://127.0.0.1:8704", "https://user:pw@meet.kayaksa.com", "javascript:alert(1)", "file:///etc/passwd", "kayak-app://ui/settings.html", "", null, 42, {}, "x".repeat(300)]) {
    assert.equal(pick([bad], true), "https://meet.kayaksa.com", `installed app refuses ${String(bad).slice(0, 40)}`);
  }
  // Run from source, a developer or the tests may point it at a local copy of Meet.
  assert.equal(pick(["http://127.0.0.1:8704"], false), "http://127.0.0.1:8704");
  assert.equal(pick(["http://localhost:8704/app"], false), "http://localhost:8704");
  assert.equal(pick(["http://192.168.1.5:8704"], false), "https://meet.kayaksa.com", "plain http is for this computer only, even from source");
  assert.equal(pick([null, "http://localhost:1"], false), "http://localhost:1", "the first usable choice wins");
});

test("only web and mail links are ever handed to the computer", () => {
  assert.equal(G.externalUrl("https://www.kayaksa.com/legal#privacy"), "https://www.kayaksa.com/legal#privacy");
  assert.equal(G.externalUrl("http://example.com/"), "http://example.com/");
  assert.equal(G.externalUrl("mailto:enquiries@kayaksa.com"), "mailto:enquiries@kayaksa.com");
  for (const bad of ["file:///C:/Windows/System32/calc.exe", "javascript:alert(1)", "ms-msdt:/id", "smb://server/share", "kayakmeet://join/abc-defg-hij", "kayak-app://ui/settings.html",
    "data:text/html,x", "vbscript:x", "\\\\server\\share\\x.exe", "C:\\x.exe", "", "not a link", null, undefined, 7, {}, ["https://example.com"], "https://example.com/" + "a".repeat(2100)]) {
    assert.equal(G.externalUrl(bad), null, `refuses ${String(bad).slice(0, 40)}`);
  }
});

test("the app's own screens can load their own files and nothing else", () => {
  const root = path.join(__dirname, "..", "src");
  const f = (u) => G.uiFile(u, root);
  assert.deepEqual(f("kayak-app://ui/settings.html"), { file: path.join(root, "settings.html"), type: "text/html; charset=utf-8" });
  assert.equal(f("kayak-app://ui/offline.html?back=https%3A%2F%2Fmeet.kayaksa.com%2Fapp").file, path.join(root, "offline.html"));
  assert.equal(f("kayak-app://ui/fonts/Archivo.woff2").file, path.join(root, "fonts", "Archivo.woff2"));
  assert.equal(f("kayak-app://ui/icons/mic-off.png").type, "image/png");
  assert.equal(f("kayak-app://ui/trayTemplate@2x.png").file, path.join(root, "trayTemplate@2x.png"));
  assert.equal(f("kayak-app://ui/MeetByKayak_Logo_Reversed.svg").type, "image/svg+xml");
  for (const js of ["offline.js", "picker.js", "settings.js"]) assert.ok(f(`kayak-app://ui/${js}`), js);
  for (const bad of ["kayak-app://ui/main.js", "kayak-app://ui/preload.js", "kayak-app://ui/ui-preload.js", "kayak-app://ui/store.js", "kayak-app://ui/guard.js", "kayak-app://ui/fonts/x.js",
    "kayak-app://ui/../package.json", "kayak-app://ui/..%2Fpackage.json", "kayak-app://ui/%2e%2e/build/sign-win.js", "kayak-app://ui/fonts/../main.js", "kayak-app://ui//etc/passwd",
    "kayak-app://ui/a/b/c.html", "kayak-app://ui/settings.html%00.png", "kayak-app://ui/.html", "kayak-app://ui/", "kayak-app://other/settings.html", "kayak-app://ui/package.json",
    "kayak-app://ui/fonts/OFL-Archivo.txt", "file:///etc/passwd", "https://meet.kayaksa.com/settings.html", "kayak-app://ui/C:%5CWindows%5Cwin.ini", "nonsense", null]) {
    assert.equal(f(bad), null, `refuses ${String(bad)}`);
  }
  assert.ok(G.isUi("kayak-app://ui/splash.html") && !G.isUi("kayak-app://uix/splash.html") && !G.isUi("https://kayak-app://ui/") && !G.isUi(null));
  assert.equal(G.uiPage("kayak-app://ui/picker.html?x=1"), "/picker.html");
  assert.equal(G.uiPage("https://meet.kayaksa.com/picker.html"), "");
  assert.match(G.UI_CSP, /default-src 'none'/);
  assert.doesNotMatch(G.UI_CSP, /unsafe-inline|unsafe-eval|\*/);
});

test("a message is read only if it is a small piece of plain data", () => {
  assert.ok(G.small([]) && G.small([{ title: "Hello", body: "x".repeat(300) }]) && G.small([null, 3, "a"]));
  assert.ok(!G.small(["x".repeat(9000)]), "too long");
  assert.ok(!G.small([10n]), "not plain data");
  const loop = {}; loop.self = loop;
  assert.ok(!G.small([loop]), "refers to itself");
  assert.ok(!G.small([new Array(5000).fill("ab")]), "too many parts");
  assert.ok(G.SOURCE_ID.test("screen:0:0") && G.SOURCE_ID.test("window:123456:0") && !G.SOURCE_ID.test("screen:0:0; rm") && !G.SOURCE_ID.test("web-contents-media-stream://1:2"));
  assert.ok(G.ACCOUNT_ID.test("k3j9x0ab") && !G.ACCOUNT_ID.test("../../x") && !G.ACCOUNT_ID.test("") && !G.ACCOUNT_ID.test("A".repeat(17)));
  assert.ok(G.ROOM_ID.test("abc-defg-hij") && !G.ROOM_ID.test("abc/defg") && !G.ROOM_ID.test("a?b=c#dddd"));
  assert.equal(G.str("abc", 3), "abc"); assert.equal(G.str("abcd", 3), null); assert.equal(G.str(3, 3), null);
});

test("a notification can only open a page on Kayak's own server", () => {
  const o = "https://meet.kayaksa.com";
  assert.equal(G.appPath("/app#c/42", o), "https://meet.kayaksa.com/app#c/42");
  for (const bad of ["//example.com/x", "https://example.com", "app", "/\\example.com", "/a\nb", "", null, 5, "/" + "a".repeat(400), "javascript:alert(1)"]) assert.equal(G.appPath(bad, o), null, `refuses ${String(bad).slice(0, 30)}`);
  assert.equal(new URL(G.appPath("/@example.com/x", o)).origin, o);
});

test("only documents, pictures, sound and video open straight from the downloads list", () => {
  for (const ok of ["notes.pdf", "Minutes.DOCX", "/home/a/b/recording.webm", "C:\\Users\\a\\Downloads\\budget.xlsx", "photo.JPG", "invite.ics"]) assert.ok(G.opensDirectly(ok), ok);
  for (const no of ["setup.exe", "run.bat", "x.cmd", "x.msi", "x.ps1", "x.vbs", "x.js", "x.jar", "x.lnk", "x.scr", "x.hta", "x.app", "x.command", "x.sh", "x.dmg", "x.pkg", "x.html", "x.svg",
    "x.docm", "x.xlsm", "x.url", "x.reg", "x.pdf.exe", "noextension", "", null]) assert.ok(!G.opensDirectly(no), String(no));
});

test("a setting is kept only if it exists and its value is of the right kind", () => {
  const yes = [["theme", "dark"], ["openAtLogin", true], ["meetingReminderMinutes", 10], ["proxy", "manual"], ["proxyRules", "proxy.example.com:8080"], ["updateChannel", "beta"],
    ["accounts", [{ id: "k3j9x0ab", label: "Client work" }]], ["activeAccount", "main"], ["activeAccount", "k3j9x0ab"], ["shortcuts", { toggleMute: "Ctrl+M" }], ["mainLabel", "Me"]];
  const no = [["theme", "neon"], ["openAtLogin", "yes"], ["openAtLogin", 1], ["meetingReminderMinutes", 1e9], ["meetingReminderMinutes", 2.5], ["meetingReminderMinutes", "5"], ["proxy", "pac"],
    ["proxyRules", "x".repeat(400)], ["proxyRules", "a\nb"], ["updateChannel", "nightly"], ["accounts", null], ["accounts", [{ id: "../../x", label: "x" }]], ["accounts", new Array(5).fill({ id: "a", label: "a" })],
    ["accounts", "main"], ["activeAccount", "../x"], ["shortcuts", null], ["shortcuts", ["a"]], ["server", "https://example.com"], ["__proto__", {}], ["constructor", true], ["toString", "x"], ["nope", 1]];
  for (const [k, v] of yes) assert.ok(G.validSetting(k, v), `${k} = ${JSON.stringify(v)}`);
  for (const [k, v] of no) assert.ok(!G.validSetting(k, v), `${k} = ${JSON.stringify(v)}`);
});

test("updates are taken only from Kayak's download address, and on Windows only with a publisher to check against", () => {
  const good = { provider: "generic", url: "https://meet.kayaksa.com/download/win", channel: "latest", publisherName: ["Kayak Strategic Advisors Private Limited"] };
  assert.equal(G.updateFeedProblem(good, "win32"), null);
  assert.equal(G.updateFeedProblem({ ...good, url: "https://meet.kayaksa.com/download/mac", publisherName: undefined }, "darwin"), null);
  assert.equal(G.updateFeedProblem({ ...good, publisherName: undefined }, "win32"), "publisher");
  assert.equal(G.updateFeedProblem({ ...good, publisherName: [] }, "win32"), "publisher");
  assert.equal(G.updateFeedProblem({ ...good, publisherName: "  " }, "win32"), "publisher");
  for (const url of ["http://meet.kayaksa.com/download/win", "https://example.com/download/win", "https://meet.kayaksa.com.example.com/download/win", "https://meet.kayaksa.com/elsewhere", "", undefined]) {
    assert.equal(G.updateFeedProblem({ ...good, url }, "win32"), "feed", String(url));
  }
  assert.equal(G.updateFeedProblem({ ...good, provider: "github" }, "win32"), "feed");
  assert.equal(G.updateFeedProblem(null, "win32"), "feed");
});
