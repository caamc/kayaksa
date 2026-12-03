// The download page. Whether downloads are offered at all is decided in one place, desktop-release.js.
// Paused (also what the page shows with no script): the notice, and a button to Meet in the browser.
// Open: puts the right installer first and shows the current version. Falls back gracefully before the first release.
import { desktopDownloadsOpen, olderThan, DESKTOP_SAFE_FROM, DESKTOP_PAUSED_NOTICE } from "./desktop-release.js";
const $ = (s) => document.querySelector(s);
const ua = navigator.userAgent;
const mac = /Mac OS X|Macintosh/.test(ua) && !/iPhone|iPad/.test(ua);
const win = /Windows/.test(ua);
if (mac) $("#osname").textContent = "Mac";
else if (win) $("#osname").textContent = "Windows";
$("#paused p").textContent = DESKTOP_PAUSED_NOTICE; // the same words everywhere, from the one file

if (desktopDownloadsOpen()) {
  if (mac) {
    $("#primary").href = "/download/latest/mac"; $("#primary").textContent = "Download for Mac";
    $("#secondary").href = "/download/latest/win"; $("#secondary").textContent = "Download for Windows";
  }
  fetch("/download/release.json").then((r) => r.json()).then((r) => {
    $("#ver").hidden = false;
    // Nothing released yet, or only a build from before the rebuilt app: the notice stays, no download is offered.
    if (!r.version || olderThan(r.version, DESKTOP_SAFE_FROM)) {
      $("#paused").hidden = true;
      $("#cta").hidden = false;
      $("#cta").innerHTML = `<a class="mk-btn p" href="/login">Use Meet by Kayak on the web</a>`;
      $("#ver").textContent = "The desktop app is being prepared for release. Until then, Meet by Kayak works fully in Chrome, Edge, Safari and Firefox.";
      return;
    }
    $("#paused").hidden = true;
    $("#cta").hidden = false;
    document.querySelectorAll("[data-dl]").forEach((el) => (el.hidden = false));
    $("#ver").innerHTML = `Version ${String(r.version).replace(/[^\w.-]/g, "")} · released ${new Date(r.at).toLocaleDateString(undefined, { dateStyle: "medium" })}. Or <a href="/login" style="color:#fff">use it in your browser</a>.`;
  }).catch(() => {});
}
