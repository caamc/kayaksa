# Meet by Kayak — desktop app (Windows and macOS)

A hardened Electron shell around meet.kayaksa.com that adds what a browser tab cannot:

| Feature | Windows | macOS |
|---|---|---|
| Global shortcuts (mute, camera, hand, share, show app), all changeable | ✓ | ✓ |
| Screen-share picker (screen or window); computer sound | ✓ (with sound) | ✓ (system picker on macOS 15+) |
| Mini window while sharing, always on top, hidden from the share | ✓ | ✓ |
| Meeting controls in the taskbar preview (mute, camera, share, leave) | ✓ | menu bar |
| Unread badge | taskbar overlay | dock badge |
| Tray / menu-bar app, start at login, start in background | ✓ | ✓ |
| `kayakmeet://join/<room>` deep links | ✓ | ✓ |
| Proxy (system, direct, manual), data saver, hardware acceleration switch | ✓ | ✓ |
| IT policy file that locks settings | `%ProgramData%\Kayak\Meet\policy.json` | `/Library/Application Support/Kayak/Meet/policy.json` |
| Auto-update from meet.kayaksa.com/download, never during a meeting | ✓ | ✓ (needs signing) |
| MSI for Intune / Group Policy | ✓ | — |

## Security
Built on a supported Electron (45; the versions are pinned exactly in `package.json` and `package-lock.json`).

- The site runs with `contextIsolation`, `sandbox` and no Node.js. It reaches the app only through
  `preload.js` (`window.kayakDesktop`), and only from Kayak's origin.
- Every message from a page is checked in `main.js` before it is read: which window sent it, from which
  address, the top page only, and that what it sent is a few kilobytes of plain data of the right kind.
  The rules are in `src/guard.js`.
- The window shows Meet (and Kayak's staff sign-in steps) and nothing else. Every other link opens in the
  browser, and only web and mail links (`http`, `https`, `mailto`) are ever handed to the computer.
- Camera, microphone, screen and notification permissions are granted to Kayak's origin only; everything
  else (location, USB, MIDI and so on) is refused. Bad TLS certificates are refused. `<webview>` is blocked.
- The app's own screens (start-up, offline, Settings, the screen picker) are served from `kayak-app://ui`,
  a fixed list of files with a content security policy; they are not `file://` pages.
- In the installed app the server address cannot be moved off Kayak's domain by an environment variable or
  a policy file, Node.js debugging and Chromium's remote-control port are off, and the program only loads
  its code from the sealed `app.asar` (Electron fuses, set in `electron-builder.yml`).
- Updates come from `meet.kayaksa.com/download` over HTTPS, must be signed by Kayak (Windows: the
  publisher name is checked; macOS: the same developer), and an older version is never installed.
- No telemetry.

## Tests
| Command | What it does |
|---|---|
| `npm run check` | Syntax of every file, and the trust rules in `src/guard.js` (`test/guard.test.js`). |
| `npm run test:runtime` | Starts the real app from source against a stand-in server on this computer and checks the security model in the running program. Needs a display (starts Xvfb on Linux if there is none). |
| `npm run test:packaged` | Linux only: packages the app unsigned into a throw-away folder, reads its fuses and checks that the packaged program ignores `KAYAK_MEET_URL`, `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`, `--inspect` and `--remote-debugging-port`. |
| `node test/fuses.js "<packaged app>"` | Reads the fuses out of any packaged build (the workflow runs it on the Windows and macOS builds). |

None of these is evidence that an installer works: that is `RELEASE.md`.

## Policy file example
```json
{ "autoUpdate": true, "updateChannel": "latest", "proxy": "manual", "proxyRules": "proxy.client.com:8080", "allowSignOut": true }
```

## Building and releasing
`RELEASE.md` is the checklist. In short: GitHub Actions → **Desktop app** → Run workflow builds, signs and
verifies the installers and keeps them with their SHA-256 hashes and an SBOM; nothing is published. After
the installers have been tested on real computers, the same workflow publishes those exact files, to
testers first and then to everyone in stages. The workflow only ever starts by hand or from a
`desktop-vX.Y.Z` tag. Signing secrets are listed at the top of `.github/workflows/desktop.yml`.

Dependencies are installed with `npm ci` from `package-lock.json`. To change one, edit the exact version
in `package.json`, run `npm install --package-lock-only`, and commit both files.

Local run: `cd desktop && npm ci && KAYAK_MEET_URL=http://localhost:8704 npm start`
(`KAYAK_MEET_URL` is honoured only when the app is run from source like this, never in an installed app).
