// The desktop app's downloads: ONE switch, in this one file. The download page, the product page, the
// workspace and the server (src/index.ts imports this file too) all read it from here.
//
//   "paused"  no page offers a download; /download/latest/... sends people to the notice instead.
//   "open"    the download buttons are back.
//
// Paused in December 2026: the desktop app (1.1.0) was built on a version of Electron that no longer
// gets security fixes. The app is being rebuilt on a supported one, signed, and tested on real Windows
// and Mac computers. Change this to "open" in the release pull request, and only there, once every
// step of desktop/RELEASE.md has passed. To stop the downloads again, set it back to "paused".
export const DESKTOP_DOWNLOADS = "paused";

// The first version of the rebuilt app. Installers older than this are never served again, whatever
// the switch says, and people still running an older app are told so inside Meet.
export const DESKTOP_SAFE_FROM = "1.2.0";

// The words people see. Short and plain: what is happening, what to do meanwhile, what happens next.
export const DESKTOP_PAUSED_NOTICE = "The desktop app is being updated for security. Until it is ready, please use Meet in your browser: it has every feature. If you already have the app, the update will install itself when it is ready.";
export const DESKTOP_OLD_APP_NOTICE = "This desktop app is being updated for security. Until the update installs itself, please use Meet in your browser: it has every feature.";

export const desktopDownloadsOpen = () => DESKTOP_DOWNLOADS === "open";

/** "1.10.0" is newer than "1.9.3". Only the three numbers count ("-beta.1" and the like are ignored).
 *  Something that is not a version is never called older. */
export function olderThan(version, min) {
  const n = (s) => (/(\d+)\.(\d+)\.(\d+)/.exec(String(s)) || []).slice(1, 4).map(Number);
  const a = n(version), b = n(min);
  if (a.length < 3 || b.length < 3) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}
