# Meet by Kayak desktop app: release checklist

For the owner. Work down the page; write what actually happened in the **Actual** column and keep the
filled-in copy with the release. A build that has only been built is not a tested build: nothing
below may be skipped because "the build was green".

Release being tested: version `______`  ·  build run ID `______`  ·  commit `______`  ·  date `______`

## How a release moves

1. **Build** (GitHub Actions → *Desktop app* → Run workflow → *build*). Nothing is published.
2. **Test the installers from that build** on real computers (sections 3 to 6).
3. **Publish to testers** (the same workflow → *publish a tested build* → *testers*). Only apps set to the
   Beta channel see it. Test updating from the previous version (section 7).
4. **Publish to everyone at a small percentage**, watch, then widen (section 8).
5. **Turn the downloads back on** (section 9).

The publish step takes the exact files of the build you tested and refuses them if a single byte has
changed, if either system's signature was not verified, or if the build did not come from `main`.

## 1. Once, before the first build (repository settings; only the owner can do these)

| # | Do | Expected | Actual |
|---|---|---|---|
| 1.1 | Settings → Environments → create **desktop-signing**. Add yourself as required reviewer. Under "Deployment branches and tags" allow only `main` and `desktop-v*`. Move the signing secrets here from the repository secrets (names are at the top of `.github/workflows/desktop.yml`), then delete the repository-level copies. | A build waits for your approval before any step can read a signing secret; a workflow on any other branch cannot read them at all. | |
| 1.2 | The same for **desktop-release** with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Give this token write access to the `kayaksa-meet` storage bucket only, if Cloudflare allows it for your plan. | Publishing waits for your approval. | |
| 1.3 | Settings → Branches (or Rules): `main` requires a pull request, one approval that is not the author's, and the `qcqt-gate` check. Tags `desktop-v*` can be created only by you. | A change to the workflow or the app cannot reach a release build unreviewed. | |
| 1.4 | Settings → Code security: secret scanning and push protection on; Dependabot alerts on. | On. | |
| 1.5 | Confirm how 1.1.0 was signed: Windows certificate subject, and whether the Mac app was signed and notarised at all. | Windows: the new certificate has the same name, **Kayak Strategic Advisors Private Limited** (the old app only accepts an update signed with that name). Mac: signed by the same Developer ID team. If the old Mac app was **not** signed it cannot update itself: tell Mac users to install the new one by hand, and say so in the notice. | |

## 2. Build

| # | Do | Expected | Actual |
|---|---|---|---|
| 2.1 | Make sure `desktop/package.json` on `main` has the version you are releasing. | e.g. `1.2.0`. | |
| 2.2 | Actions → *Desktop app* → Run workflow, on `main`, *build (nothing is published)*, kind *latest*, "unsigned test build" **not** ticked. Approve the signing step when asked. | All of: *Plan*, *Check and run* (Windows and macOS), *Build and sign* (both), *SBOM, hashes and release record*, *Draft GitHub release* are green. | |
| 2.3 | Open the run summary. | "signed = yes" for both systems, a list of SHA-256 hashes, and the run ID to use for publishing. | |
| 2.4 | In the *Check and run* jobs, open the step "Run the app and test its security model". | Ends with `PASS – ACTUAL EXECUTION` on each system, 0 failed. (On macOS two parts are skipped and say so: camera/microphone and the screen picker need a person to answer the system's question. You test those by hand below.) | |
| 2.5 | In the *Build and sign* jobs, open "Check the fuses in the packaged app". | Every line `ok`: runAsNode false, NODE_OPTIONS false, inspect arguments false, onlyLoadAppFromAsar true, asar integrity true, file-protocol privileges false. | |
| 2.6 | Download the installers, `SHA256SUMS.txt` and the SBOM from the draft release (Releases → the draft) or from the run's artifacts. | Files for Windows x64, Windows ARM64, the MSI, the Mac `.dmg` and `.zip`. | |

## 3. Check the files before installing anything

| # | Do | Expected | Actual |
|---|---|---|---|
| 3.1 | Windows, PowerShell: `Get-FileHash .\Meet-by-Kayak-Setup-<version>-x64.exe -Algorithm SHA256` (and for each other file). Mac: `shasum -a 256 <file>`. | Each hash equals the line for that file in `SHA256SUMS.txt` and in the run summary. | |
| 3.2 | Windows: `Get-AuthenticodeSignature .\Meet-by-Kayak-Setup-<version>-x64.exe \| Format-List` | `Status: Valid`. Signer subject names Kayak Strategic Advisors Private Limited. A timestamp certificate is present. Repeat for the ARM64 installer and the MSI. | |
| 3.3 | Windows: right-click the installer → Properties → Digital Signatures → Details. | "This digital signature is OK." Digest algorithm sha256. | |
| 3.4 | Mac, after opening the `.dmg` (do not run the app yet): `codesign --verify --deep --strict --verbose=2 "/Volumes/Meet by Kayak/Meet by Kayak.app"` | `valid on disk` and `satisfies its Designated Requirement`. | |
| 3.5 | Mac: `spctl --assess --type execute --verbose=4 "/Volumes/Meet by Kayak/Meet by Kayak.app"` | `accepted`, `source=Notarized Developer ID`. | |
| 3.6 | Mac: `xcrun stapler validate "/Volumes/Meet by Kayak/Meet by Kayak.app"` | `The validate action worked!` | |
| 3.7 | Mac: `codesign -dv --verbose=4 "/Volumes/Meet by Kayak/Meet by Kayak.app" 2>&1 \| grep -E "Authority\|TeamIdentifier\|flags"` | Authority is your Developer ID Application; your Team ID; flags include `runtime` (hardened runtime). | |

## 4. Windows 11 (a normal user account, not an administrator)

Computer: `____________`  ·  Windows version `______`  ·  x64 / ARM64

| # | Do | Expected | Actual |
|---|---|---|---|
| 4.1 | Download through a browser (so the file carries the "from the internet" mark) and run the installer. | No "unknown publisher" warning. SmartScreen may still say the app is not commonly downloaded for a new certificate: note it if so. Installs for this user without asking for an administrator. Desktop and Start menu shortcuts appear. | |
| 4.2 | First launch. | The branded start-up screen, then the Meet sign-in page. Title bar buttons work. No error box. | |
| 4.3 | Sign in as a client (email and authenticator code). Sign out (File → Sign out). Sign in as staff (through Kayak Internal). | Each lands in the workspace. Sign out returns to the sign-in page. The staff sign-in shows the slim "Meet by Kayak" bar and returns to Meet, never to Kayak Internal's dashboard. | |
| 4.4 | Quit the app. In a browser, open a meeting link of the form `kayakmeet://join/<room>` (and click a normal `https://meet.kayaksa.com/<room>` invitation). | Windows offers to open Meet by Kayak; the app opens on that meeting's lobby. With the app already open, the same link switches it to the meeting. | |
| 4.5 | Join a meeting with a second person on another device. Camera on and off. | They see you; the camera light goes off when you turn it off. | |
| 4.6 | Microphone: speak, mute, unmute. Press Ctrl+Shift+M while another app is in front. | They hear you; mute works from any app. | |
| 4.7 | Share your screen **without** sound: Share → Entire screen. | The app's own picker appears, lists screens and windows (never Meet's own windows). They see your screen. The app shrinks to the mini window, which they do not see. | |
| 4.8 | Share **with** sound: tick "Share computer sound", play a video. | They hear the video. | |
| 4.9 | Have someone message you while the app is in the background. | A Windows notification appears; clicking it opens that conversation. The taskbar icon shows the unread count. During a meeting, chat notifications stay quiet. | |
| 4.10 | Click a link to another website in a chat message. | It opens in your default browser, not inside the app. | |
| 4.11 | Help → About. | The version you are testing; Electron 45.x. | |
| 4.12 | Close the window (it stays in the tray), reopen from the tray, then Quit from the tray. | As described. | |
| 4.12a | Quit. Switch the network off (aeroplane mode). Start the app. Switch the network back on. | The app's own "You're offline" screen, then back to Meet by itself within about 15 seconds. | |
| 4.13 | Uninstall: Settings → Apps → Installed apps → Meet by Kayak → Uninstall. | The app, its shortcuts and its start-at-login entry are gone. Your settings folder `%APPDATA%\Meet by Kayak` is kept on purpose (reinstalling keeps you signed in); delete it by hand for a clean slate. | |

### Enterprise Windows

| # | Do | Expected | Actual |
|---|---|---|---|
| 4.20 | Windows 10 22H2 (if any client still runs it): install, launch, join a meeting. | Works as on Windows 11. | |
| 4.21 | MSI, as an administrator: `msiexec /i Meet-by-Kayak-Setup-<version>.msi /qn` (or deploy through Intune / Group Policy). | Installs for all users of the machine. A standard user can run it. | |
| 4.22 | Policy file `%ProgramData%\Kayak\Meet\policy.json` with `{ "autoUpdate": false, "proxy": "manual", "proxyRules": "<your proxy>:8080" }`. | Settings shows those two as "Set by your organisation" and they cannot be changed. The app connects through the proxy. | |
| 4.23 | Put `"server": "https://example.com"` in the policy file and start the app. | The app ignores it and opens meet.kayaksa.com (only a Kayak address is accepted). Remove the line afterwards. | |
| 4.24 | On a machine behind your corporate proxy / TLS inspection. | Meetings connect. If your proxy re-signs HTTPS with a certificate the machine trusts, the app works; if the machine does not trust it, the app shows its offline screen rather than continuing unsafely. | |

## 5. macOS

Do this on an **Apple silicon** Mac and on an **Intel** Mac (it is one universal app).
Mac 1: `____________` macOS `____` Apple silicon  ·  Mac 2: `____________` macOS `____` Intel

macOS 13 (Ventura) is now the oldest version the app runs on. On macOS 12 or older it will not open: check that the download page says so.

| # | Do | Expected | Actual (Apple silicon) | Actual (Intel) |
|---|---|---|---|---|
| 5.1 | Download the `.dmg` with a browser, open it, drag the app to Applications, open it. | macOS says the app was downloaded from the internet and checked by Apple, with an Open button. **No** "cannot be opened because the developer cannot be verified". | | |
| 5.2 | First launch. | Start-up screen, then the sign-in page. | | |
| 5.3 | Sign in as a client, sign out, sign in as staff. | As 4.3. | | |
| 5.4 | Open a `kayakmeet://join/<room>` link from Safari, app closed and app open. | The app opens on that meeting. | | |
| 5.5 | Join a meeting. Camera. | macOS asks once for camera access; after Allow, they see you. | | |
| 5.6 | Microphone, and ⌘⇧M from another app. | macOS asks once for microphone access; mute works from any app. | | |
| 5.7 | Share your screen (no sound). | macOS 15 and later: the system's own picker. Older: the app's picker, after you allow Screen Recording in System Settings → Privacy & Security. They see your screen; the mini window is not in the share. | | |
| 5.8 | Share with sound. | Not offered on macOS (the tick box is absent). If macOS asks about "system audio recording", note exactly what it says. | | |
| 5.9 | Notifications: have someone message you. | A macOS notification (allow it the first time). Clicking opens the conversation. The dock icon shows the unread count. Since Electron 42 notifications only work in a signed app: if none appears, the signature is the first thing to check. | | |
| 5.10 | Click a link to another website. | Opens in your default browser. | | |
| 5.11 | Meet by Kayak → About. | The version you are testing. | | |
| 5.12 | Start at login: Settings → General → "Open when I sign in", then log out and in. | The app starts. ("Start in the background" has no effect on macOS 13 and later: the system no longer lets an app ask for it. Note what you see.) | | |
| 5.12a | Quit. Switch Wi-Fi off. Start the app. Switch Wi-Fi back on. | The app's own "You're offline" screen, then back to Meet by itself. | | |
| 5.13 | Uninstall: quit, drag the app to the Bin. | Gone. Settings remain in `~/Library/Application Support/Meet by Kayak` until you delete them. | | |

## 6. Checks that the hardening is really in the installed app (either system)

These should all "fail safe". They need a terminal; five minutes in total.

| # | Do | Expected | Actual |
|---|---|---|---|
| 6.1 | Windows (PowerShell): `$env:ELECTRON_RUN_AS_NODE=1; & "$env:LOCALAPPDATA\Programs\Meet by Kayak\Meet by Kayak.exe" -e "console.log('node')"` then close that PowerShell window. Mac: `ELECTRON_RUN_AS_NODE=1 "/Applications/Meet by Kayak.app/Contents/MacOS/Meet by Kayak" -e "console.log('node')"` | The app simply starts as normal (or focuses the copy already open). It does **not** print `node`. | |
| 6.2 | Start it with `--inspect=9229 --remote-debugging-port=9222` added, then open `http://127.0.0.1:9229/json` and `http://127.0.0.1:9222/json` in a browser. | Nothing answers on either port. | |
| 6.3 | Set `KAYAK_MEET_URL=https://example.com` and start the app from that terminal. | It opens meet.kayaksa.com as always. | |
| 6.4 | Quit the app. Make a copy of `resources\app.asar` (Mac: `Contents/Resources/app.asar`), change one byte of the original with any editor, start the app. Put the copy back afterwards (on a Mac, reinstall instead: the change breaks the signature). | The app refuses to start. | |

## 7. Update from the previous version (publish to testers first)

| # | Do | Expected | Actual |
|---|---|---|---|
| 7.1 | On a Windows PC and a Mac that still have **1.1.0** installed: open Meet → Settings → Updates → Release channel → **Beta**. | Saved. The workspace shows the one-line notice that the desktop app is being updated for security. | |
| 7.2 | Actions → *Desktop app* → Run workflow → *publish a tested build*, the run ID from 2.3, audience *testers*. Approve. | Green. The summary lists the same hashes as 2.3. The download page is unchanged (still paused). | |
| 7.3 | In the 1.1.0 app: Settings → Updates → Check for updates. | "Downloading Meet by Kayak <version>…", then "ready. Restart to finish updating." | |
| 7.4 | Restart when asked. | The app comes back as the new version (About), still signed in, settings kept. The notice is gone. | |
| 7.5 | Windows only: confirm in the run log of 7.3, or by trying, that the update installed without an "unknown publisher" prompt. | No prompt. If the old app says the update "is not signed by the application owner", the certificate name differs from 1.1.0's: stop, see 1.5. | |
| 7.6 | Repeat 4.5 to 4.9 (or 5.5 to 5.9) briefly on the updated app. | Still work after an update, not only after a fresh install. | |
| 7.7 | **Recovery after a failed update.** On a spare 1.1.0 machine on Beta: start the update, and switch the network off halfway through the download. Switch it back on later. | The app keeps working on 1.1.0, says it could not check for updates, and completes the update on a later check. Nothing half-installed. | |
| 7.8 | **Recovery, second case.** Let the update download fully ("ready"), then end the app from Task Manager / Activity Monitor instead of restarting, and start it again. | It starts (old or new version), is not broken, and reaches the new version at the next restart. If it ever cannot start: reinstalling from the installer in 2.6 over the top restores it with settings intact. Record whether that was needed. | |

## 8. Publish to everyone, in stages

| # | Do | Expected | Actual |
|---|---|---|---|
| 8.1 | Run the workflow → *publish a tested build*, same run ID, audience *everyone*, rollout **10**. | Green. About one installed app in ten is offered the update at its next check (every four hours, or "Check for updates"). | |
| 8.2 | Wait at least a working day. Ask the people who received it; watch for reports. | No reports of the app failing to start, sign in, or join. | |
| 8.3 | Run it again with rollout **50**, then **100**, with the same pause between. | Each run only rewrites the small update files; the installers are not uploaded again differently (their hashes are checked every time). | |

## 9. Turn the downloads back on

| # | Do | Expected | Actual |
|---|---|---|---|
| 9.1 | In a pull request, change one word in `apps/meet/public/assets/desktop-release.js`: `DESKTOP_DOWNLOADS = "open"`. Attach this filled-in checklist. Have it reviewed and merged. | The Meet test suite `meet-qc-tour` passes with the switch open. | |
| 9.2 | Publish Meet (Actions → *Deploy* → `meet`). | https://meet.kayaksa.com/download shows the Download buttons and the version; the product page and the workspace offer the desktop app again. | |
| 9.3 | Download from the live page on a clean machine and repeat 3.1 to 3.2 (or 3.4 to 3.5). | The live files are the tested files (same hashes). | |

## 10. If something goes wrong after publishing (rollback)

The installed apps never go back to an older version by themselves, and are built not to (an old
version is one with known faults). So rollback means: stop the spread, then fix forward.

1. **Stop the spread now.** Run the workflow → *publish a tested build*, same run ID, audience *everyone*,
   rollout **0**. No further app is offered the update. (Minutes.)
2. **Stop new downloads.** Set `DESKTOP_DOWNLOADS = "paused"` in `desktop-release.js`, merge, deploy Meet.
   The download page shows the notice again and people use Meet in the browser, which has every feature.
3. **People already on the bad version** keep it until a newer one exists. Build the fix as the next
   version number (for an emergency, the last good code with a higher version number is enough), run
   this checklist's sections 2, 3, 6 and 7 on it, and publish it. They update to it automatically.
4. Every publish keeps a copy of the update files it replaced, under `desktop/history/<time>/` in the
   storage bucket, in case the exact previous state is ever needed for investigation.
5. One machine that will not start after an update: reinstall the last good installer over the top.
   Settings and sign-in are kept.

## Sign-off

| | Name | Date | Result |
|---|---|---|---|
| Windows 11 tested by | | | |
| Enterprise Windows tested by | | | |
| macOS Apple silicon tested by | | | |
| macOS Intel tested by | | | |
| Update from 1.1.0 tested by | | | |
| Approved for everyone by (owner) | | | |
