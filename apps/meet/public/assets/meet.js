// Kayak Meet client. Browser-to-browser audio and video over WebRTC (end-to-end encrypted with
// DTLS-SRTP), Kayak's own signalling over a WebSocket, live captions, recording and feedback.
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const app = $("#app");

// ---------------------------------------------------------------- icons
const P = {
  sparkle: '<path d="M12 3l1.9 4.8L19 9.5l-4.1 3.2L16.2 18 12 15.3 7.8 18l1.3-5.3L5 9.5l5.1-1.7z"/>',
  mic: '<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/><path d="M19 11a7 7 0 0 1-14 0M12 18v3"/>',
  micOff: '<path d="M3 3l18 18M9 9v3a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.9-.8M19 11a7 7 0 0 1-1.1 3.8M5 11a7 7 0 0 0 10.6 6M12 18v3"/>',
  cam: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3z"/>',
  camOff: '<path d="M3 3l18 18M16 16v0a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h1M10 6h4a2 2 0 0 1 2 2v2l5-3v10"/>',
  screen: '<rect x="3" y="4" width="18" height="12" rx="1"/><path d="M8 20h8M12 16v4M9 10l3-3 3 3M12 7v6"/>',
  hand: '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11V4a1.5 1.5 0 0 1 3 0v7M14 11V5.5a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7h-.5A6.5 6.5 0 0 1 4 16l-1.5-3.5a1.5 1.5 0 0 1 2.6-1.5L8 14"/>',
  chat: '<path d="M4 5h16v11H8l-4 4z"/>',
  people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6"/>',
  cc: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 10.5a2.5 2.5 0 1 0 0 3M17 10.5a2.5 2.5 0 1 0 0 3"/>',
  rec: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5" fill="currentColor"/>',
  more: '<circle cx="5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="19" cy="12" r="1.3" fill="currentColor"/>',
  smile: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/>',
  leave: '<path d="M3 15c5-5 13-5 18 0l-2.5 2.5-3-1.5v-3a12 12 0 0 0-7 0v3l-3 1.5z"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="1"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  send: '<path d="M4 12l16-8-6 16-2-6z"/>',
  layout: '<rect x="3" y="4" width="18" height="16"/><path d="M3 10h18M10 10v10"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  copy: '<rect x="8" y="8" width="12" height="12"/><path d="M16 8V4H4v12h4"/>',
  qa: '<path d="M4 5h16v11h-7l-5 4v-4H4z"/><path d="M10 9a2 2 0 1 1 2.6 1.9c-.4.2-.6.5-.6.9v.4M12 14h.01"/>',
  rooms: '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/>',
  voice: '<path d="M3 12h2M7 8v8M11 5v14M15 8v8M19 10v4M21 12h0"/>',
  avatar: '<circle cx="12" cy="9" r="4.5"/><path d="M4 21a8 8 0 0 1 16 0M10 8.5h.01M14 8.5h.01M10.5 11a2 2 0 0 0 3 0"/>',
  notes: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 12h7M9 16h5"/>',
  up: '<path d="M12 5l7 8h-4v6H9v-6H5z"/>',
  dl: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
};
const ic = (n) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${P[n]}</svg>`;

// ---------------------------------------------------------------- state
const room = location.pathname.slice(1);
import { STUDIO_DEFAULT, filterOf as studioFilter, isActive as studioActive, needsMask, drawFrame, constraints as camConstraints } from "./studio-engine.js";
import { LANGUAGES, READ_IN } from "./langs.js";
import { accessLabel, accessLine } from "./access.js";
import * as WD from "./watchdog.js";
const QS = new URLSearchParams(location.search);
let token = QS.get("t");
// Cast to a screen: a TV or room display joins to show the meeting, with no camera or microphone.
const SCREEN = QS.get("screen") === "1" ? (QS.get("name") || "Screen").slice(0, 60) : null;
try { if (token) sessionStorage.setItem("km:" + room, token); else token = sessionStorage.getItem("km:" + room); } catch {}
if (location.search) history.replaceState(null, "", location.pathname); // keep the invitation out of screenshots and shared screens

const S = {
  info: null, me: null, name: "", ws: null, ice: [], relay: false,
  local: null, micOn: true, camOn: true, screen: null, hand: false,
  peers: new Map(), // id -> { info, pc, polite, makingOffer, ignoreOffer, settingAnswer, streams:{cam,screens:{}}, screenIds:[], quality, and the watchdog's: epoch, w, v, relayOnly, theirLite }
  screens: [], // screens I am presenting (up to 4 across the whole room)
  room: {}, panel: null, unread: 0, lobby: [], chat: [], captions: [], transcript: [],
  layout: "auto", rec: null, saving: new Set(), cap: null, ended: false, leaving: false, stats: { rtt: [], loss: [] }, joinedAt: 0, retries: 0,
  capLang: (() => { try { const v = localStorage.getItem("km:caplang"); return v !== null ? v : localStorage.getItem("km:en") === "0" ? "" : "en"; } catch { return "en"; } })(),
  devices: { mic: localStorage.getItem("km:mic") || "", cam: localStorage.getItem("km:cam") || "" },
  qa: [], br: null, myLang: "", liveQ: null,
};

const api = async (path, opts = {}) => {
  const r = await fetch(path, { ...opts, headers: { "X-Meet-Token": token || "", ...(opts.body && !(opts.body instanceof Blob) && !(opts.body instanceof ArrayBuffer) ? { "Content-Type": "application/json" } : {}), ...(opts.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Request failed (${r.status})`), { code: j.code || "", status: r.status });
  return j;
};

function toast(text, kind = "", ms = 5000, actions = "") {
  let box = $(".kt-toasts");
  if (!box) { box = document.createElement("div"); box.className = "kt-toasts"; box.setAttribute("role", "status"); document.body.append(box); }
  const t = document.createElement("div");
  t.className = "kt " + kind;
  t.innerHTML = `<span>${esc(text)}</span>${actions}`;
  box.append(t);
  if (ms) setTimeout(() => t.remove(), ms);
  return t;
}
const initials = (n) => String(n || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";

// ---------------------------------------------------------------- start
init();
async function init() {
  // No invitation link: join with the Meet by Kayak account you are signed in with, if it is entitled.
  try { S.info = await api(`/api/room/${room}`); }
  catch (e) {
    // Say what is actually in the way, and what to do about it.
    if (e.code === "signin") return signInToJoin();
    // A meeting no link can open: the person signs in as themselves, then comes straight back here.
    if (e.code === "account") return signInToJoin("Sign in with the account this meeting was shared with", "An invitation link can't open this meeting. It is for the people it was shared with, each signed in to their own Meet by Kayak account.");
    if (e.code === "uninvited") return fatal("This invitation no longer opens this meeting.", "You are no longer on this meeting's guest list. Ask the host to invite you again.");
    if (e.code === "not_invited") return fatal("This meeting hasn't been shared with you.", "You're signed in, but the host hasn't invited your account to this meeting. Ask the host to invite you, or open the guest link they sent you.", `<a class="kb primary" href="/app">Back to your workspace</a>`);
    if (e.code === "none" || e.code === "cancelled") return fatal(e.code === "cancelled" ? "This meeting was cancelled." : "We couldn't find this meeting.", e.code === "cancelled" ? "The host cancelled it. Check with them for a new time." : "Check the address with the host: a meeting code looks like abc-defg-hij.", token ? "" : `<a class="kb" href="/app">Open Meet by Kayak</a>`);
    return fatal("We couldn't open this meeting.", e.message);
  }
  desktopBridge();
  document.title = `${S.info.title} · Meet by Kayak`;
  S.name = S.info.name || localStorage.getItem("km:name") || "";
  prejoin();
}

function signInToJoin(title = "Sign in to join this meeting", text = "This meeting is for people signed in to Meet by Kayak who were invited to it. If you were sent a guest link, open that link instead.") {
  app.innerHTML = `<div class="km-center"><img src="/_shared/logos/MeetByKayak_Logo_Reversed.svg" alt="Meet by Kayak" class="km-logo-big"><h1 style="font:800 1.5rem var(--display);margin:0">${esc(title)}</h1><p class="km-muted">${esc(text)}</p><a class="kb primary" href="/login?next=${encodeURIComponent("/" + room)}">Sign in</a></div>`;
}
// Highly confidential meetings: the server refuses recording, captions and minutes; the page says so first.
const closedMeeting = () => S.info?.access === "confidential";
const CLOSED_NOTE = "This meeting is Highly confidential, so it is not recorded, captioned or transcribed, and no minutes are written.";

// ---------------------------------------------------------------- Windows / Mac app
// Tells the desktop app what is happening (taskbar buttons, tray, mini window, no sleep during calls)
// and takes its commands from global shortcuts. Does nothing in a normal browser.
const DESK = window.kayakDesktop || null;
function deskState() {
  DESK?.meeting({ inMeeting: !!S.me && !S.ended && !S.leaving, muted: !S.micOn, camera: S.camOn, sharing: S.screens.length > 0, hand: S.hand, title: S.info?.title || "" });
}
function desktopBridge() {
  if (!DESK) return;
  DESK.onCommand((cmd, arg) => {
    if (!S.me || S.ended) return;
    if (cmd === "toggleMute") setMic(!S.micOn);
    else if (cmd === "toggleCamera") setCam(!S.camOn);
    else if (cmd === "raiseHand") toggleHand();
    else if (cmd === "shareScreen") toggleScreen();
    else if (cmd === "leave") leave();
    else if (cmd === "mini") document.body.classList.toggle("mini", !!arg);
  });
  DESK.prefs().then((p) => { if (p?.joinMuted) S.micOn = false; if (p?.joinCameraOff) S.camOn = false; }).catch(() => {});
}

function fatal(title, detail, actions = "") {
  app.innerHTML = `<div class="km-center"><img src="/_shared/logos/MeetByKayak_Logo_Reversed.svg" alt="Meet by Kayak" class="km-logo-big"><h1 style="font:800 1.5rem var(--display);margin:0">${esc(title)}</h1><p class="km-muted">${esc(detail)}</p>${actions}</div>`;
  $("[data-reload]")?.addEventListener("click", () => location.reload()); // the page's security policy allows no inline handlers
}

// ---------------------------------------------------------------- pre-join
async function getMedia() {
  const { audio, video } = camConstraints(S.devices);
  try { return await navigator.mediaDevices.getUserMedia({ audio, video }); }
  catch (e) {
    try { const a = await navigator.mediaDevices.getUserMedia({ audio }); S.camOn = false; toast("No camera found, or access was refused. You can join with audio only."); return a; }
    catch { S.micOn = false; S.camOn = false; toast("Camera and microphone are blocked. Allow them in the browser's address bar to be seen and heard.", "warn", 9000); return new MediaStream(); }
  }
}

let meterStop = null;
function meter(stream, el) {
  meterStop?.();
  const t = stream.getAudioTracks()[0];
  if (!t || !el) return;
  const ac = new AudioContext(); const an = ac.createAnalyser(); an.fftSize = 256;
  ac.createMediaStreamSource(new MediaStream([t])).connect(an);
  const d = new Uint8Array(an.frequencyBinCount); let run = true;
  const tick = () => { if (!run) return; an.getByteTimeDomainData(d); let m = 0; for (const v of d) m = Math.max(m, Math.abs(v - 128)); el.style.height = Math.min(100, m * 1.6) + "%"; requestAnimationFrame(tick); };
  tick();
  meterStop = () => { run = false; ac.close(); };
}

async function prejoin() {
  if (SCREEN) {
    S.local = new MediaStream(); S.micOn = false; S.camOn = false; S.name = S.info.name || SCREEN;
    app.innerHTML = `<div class="pre" style="place-content:center;text-align:center"><div><img src="/_shared/logos/MeetByKayak_Logo_Reversed.svg" alt="Meet by Kayak" width="240"><h1>${esc(S.info.title)}</h1><p class="km-muted">${S.info.role === "guest" && S.info.lobby ? "Waiting for the host to let this screen in…" : "Connecting this screen…"}</p></div></div>`;
    try { const ice = await api(`/api/ice/${room}`); S.ice = ice.iceServers; S.relay = ice.relay; S.iceAt = Date.now(); } catch { S.ice = [{ urls: ["stun:stun.cloudflare.com:3478"] }]; }
    return connect();
  }
  S.local = await getMedia();
  await applyStudio();
  const devs = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const label = { audioinput: "Microphone", videoinput: "Camera", audiooutput: "Speaker" };
  const opt = (kind, cur) => devs.filter((d) => d.kind === kind).map((d, i) => `<option value="${esc(d.deviceId)}"${d.deviceId === cur ? " selected" : ""}>${esc(d.label || `${label[kind]} ${i + 1}`)}</option>`).join("");
  const outs = devs.filter((d) => d.kind === "audiooutput");
  const canPickSpeaker = outs.length > 0 && "setSinkId" in HTMLMediaElement.prototype;
  const isClient = S.info.kind === "client";
  app.innerHTML = `
  <div class="top"><img src="/_shared/logos/MeetByKayak_Logo_Reversed.svg" alt="Meet by Kayak"><span class="title"></span><span class="pill e2e">${ic("lock")} Encrypted</span></div>
  <div class="pre">
    <div class="pre-video"><video id="pv" autoplay playsinline muted></video><div class="off" id="poff" hidden>Camera is off</div><div class="meter" aria-hidden="true"><i id="pm"></i></div>
      <div class="pre-bar"><button class="kc" id="pmic" aria-pressed="true" aria-label="Microphone">${ic("mic")}</button><button class="kc" id="pcam" aria-pressed="true" aria-label="Camera">${ic("cam")}</button><button class="kc" id="pstudio" aria-label="Camera studio and backgrounds" data-tip="Camera studio">${ic("sparkle")}</button></div></div>
    <div class="pre-side">
      <span class="pill" style="justify-self:start">${isClient ? "Client meeting" : { webinar: "Webinar", townhall: "Town hall", call: "Call" }[S.info.kind] || "Kayak meeting"}${S.info.startsAt ? " · " + new Date(S.info.startsAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : ""}</span>
      <h1>${esc(S.info.title)}</h1>
      <p class="km-muted">Hosted by ${esc(S.info.host)}</p>
      <p class="km-muted" id="acc" style="margin:0"><b>${esc(accessLabel(S.info.access))} meeting.</b> ${esc(closedMeeting() ? CLOSED_NOTE : S.info.wait ? "The host lets each guest in." : S.info.role === "host" ? accessLine(S.info.access) : "")}</p>
      ${S.info.name ? `<p>Joining as <b>${esc(S.info.name)}</b></p>` : `<div class="field"><label for="nm">Your name</label><input class="input" id="nm" maxlength="60" autocomplete="name" value="${esc(S.name)}" placeholder="As you'd like others to see it"></div>`}
      <div class="devs"><div class="field"><label for="dmic">Microphone</label><select class="input" id="dmic">${opt("audioinput", S.devices.mic)}</select></div><div class="field"><label for="dcam">Camera</label><select class="input" id="dcam">${opt("videoinput", S.devices.cam)}</select></div>${canPickSpeaker ? `<div class="field"><label for="dspk">Speaker</label><div style="display:flex;gap:8px"><select class="input" id="dspk" style="flex:1">${opt("audiooutput", S.sinkId)}</select><button class="kb" type="button" id="dtest" title="Play a test sound">Test</button></div></div>` : ""}</div>
      <button class="kb primary" id="join">${S.info.role === "guest" && S.info.lobby ? "Ask to join" : "Join now"}</button>
      <p class="note">Audio and video are encrypted and go directly between participants' browsers (in a town hall, through Kayak's media service). If the host turns on captions, speech is sent to Kayak's own servers to be transcribed. Everyone sees a notice when a meeting is recorded. <a href="https://www.kayaksa.com/legal" target="_blank" rel="noopener">Privacy</a></p>
    </div>
  </div>`;
  $(".top .title").textContent = "";
  const v = $("#pv"); v.srcObject = S.local;
  meter(S.local, $("#pm"));
  const sync = () => {
    S.local.getAudioTracks().forEach((t) => (t.enabled = S.micOn));
    S.local.getVideoTracks().forEach((t) => (t.enabled = S.camOn));
    $("#pmic").className = "kc" + (S.micOn ? "" : " off"); $("#pmic").innerHTML = ic(S.micOn ? "mic" : "micOff"); $("#pmic").setAttribute("aria-pressed", S.micOn);
    $("#pcam").className = "kc" + (S.camOn ? "" : " off"); $("#pcam").innerHTML = ic(S.camOn ? "cam" : "camOff"); $("#pcam").setAttribute("aria-pressed", S.camOn);
    $("#poff").hidden = S.camOn && S.local.getVideoTracks().length > 0;
  };
  sync();
  $("#pmic").onclick = () => { S.micOn = !S.micOn; sync(); };
  $("#pcam").onclick = () => { S.camOn = !S.camOn; sync(); };
  const swap = async () => {
    S.devices = { mic: $("#dmic").value, cam: $("#dcam").value };
    try { localStorage.setItem("km:mic", S.devices.mic); localStorage.setItem("km:cam", S.devices.cam); } catch {}
    stopCamTracks(); S.local.getTracks().forEach((t) => t.stop());
    S.local = await getMedia(); await applyStudio(); v.srcObject = S.local; meter(S.local, $("#pm")); sync();
  };
  $("#dmic").onchange = swap; $("#dcam").onchange = swap;
  $("#pstudio").onclick = () => openStudio();
  if (canPickSpeaker) {
    $("#dspk").onchange = () => setSpeaker($("#dspk").value);
    $("#dtest").onclick = async () => {
      // A short tone through the chosen speaker, so people can check they'll hear the meeting.
      try { const ac = new AudioContext(); const o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = 440; g.gain.value = 0.0001; o.connect(g); const dst = ac.createMediaStreamDestination(); g.connect(dst); g.connect(ac.destination);
        const el = new Audio(); el.srcObject = dst.stream; if (el.setSinkId && $("#dspk").value) await el.setSinkId($("#dspk").value).catch(() => {}); el.play().catch(() => {});
        o.start(); g.gain.exponentialRampToValueAtTime(0.25, ac.currentTime + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.5); o.stop(ac.currentTime + 0.5);
        toast("Playing a test sound through your speaker.");
        setTimeout(() => { ac.close(); el.srcObject = null; }, 800);
      } catch { toast("Couldn't play a test sound."); }
    };
  }
  $("#join").onclick = async () => {
    const n = S.info.name || $("#nm")?.value.trim();
    if (!n) { $("#nm").focus(); return toast("Add your name so others know who you are."); }
    S.name = n; try { localStorage.setItem("km:name", n); } catch {}
    $("#join").disabled = true;
    meterStop?.();
    try { const ice = await api(`/api/ice/${room}`); S.ice = ice.iceServers; S.relay = ice.relay; S.iceAt = Date.now(); } catch { S.ice = [{ urls: ["stun:stun.cloudflare.com:3478"] }]; }
    connect();
  };
  // Meet Calls: an answered or placed call goes straight in, with the camera on only for video calls.
  let callCam = null; try { callCam = sessionStorage.getItem("km:callcam"); sessionStorage.removeItem("km:callcam"); } catch {}
  if (callCam !== null && (S.info.name || $("#nm")?.value.trim())) { S.camOn = callCam === "1"; sync(); $("#join").click(); }
}

// ---------------------------------------------------------------- signalling
function connect() {
  clearTimeout(S.retryTimer); S.retryTimer = null;
  if (S.ended || S.leaving) return; // left, or the meeting ended, while a reconnection was waiting its turn
  const proto = location.protocol === "https:" ? "wss" : "ws";
  // After a dropped connection, the rejoin ticket from the last welcome takes this person straight back to
  // their place: no second wait in the lobby, and no ghost of the old connection left on other screens.
  const ws = new WebSocket(`${proto}://${location.host}/ws/${room}?t=${encodeURIComponent(token || "")}&name=${encodeURIComponent(S.name)}${S.rejoin ? `&rejoin=${encodeURIComponent(S.rejoin)}` : ""}`);
  S.ws = ws; S.heardAt = Date.now(); S.probeAt = 0;
  ws.onmessage = (e) => { if (S.ws !== ws || ws.lost) return; S.heardAt = Date.now(); S.probeAt = 0; let m; try { m = JSON.parse(e.data); } catch { return; } onMsg(m); };
  ws.onclose = (e) => socketLost(ws, e.code);
  // Every check-in is also a question: "are you still there?". The watchdog reconnects if no answer comes.
  ws.onopen = () => { S.retries = 0; S.ping = setInterval(() => { send({ t: "ping" }); S.probeAt ||= Date.now(); }, 25000); };
}
// The meeting's own connection has gone: the browser said so (ws.onclose), or it stopped answering and the
// watchdog gave up on it (a connection can die without the browser noticing for a minute or more, when
// Wi-Fi changes for instance). Either way: tidy up and rejoin, with the rejoin ticket from the last welcome.
function socketLost(ws, code) {
  if (S.ws !== ws || ws.lost) return; // an older connection that has since been replaced, or one already dealt with
  ws.lost = true;
  clearInterval(S.ping);
  if (S.ended || S.leaving || [4000, 4001, 4003, 4004, 4005, 4006].includes(code)) return;
  for (const id of [...S.peers.keys()]) dropPeer(id);
  S.dropped = true;
  if (S.retries++ < 8) { toast("Reconnecting…", "warn", 3000); S.retryTimer = setTimeout(connect, Math.min(1000 * 2 ** S.retries, 15000)); }
  else { S.ended = true; if (S.rec) stopRecording(); cleanup(); fatal("You've been disconnected.", "Check your internet connection, then open the meeting again.", `<button class="kb primary" data-reload>Try again</button>`); }
}
const send = (m) => { if (S.ws?.readyState === 1) S.ws.send(JSON.stringify(m)); };

function onMsg(m) {
  switch (m.t) {
    case "waiting": return waitingRoom(m);
    case "welcome":
      S.me = m.you; S.room = m.room || {}; S.joinedAt ||= Date.now(); S.qa = m.qa || []; S.br = m.br || null; S.rejoin = m.rejoin || null;
      if (!$(".stage")) roomUi();
      // Tell the room how things really stand: after a reconnect a hand may be up and screens may be shared.
      send({ t: "state", mic: S.micOn, cam: S.camOn, hand: S.hand, screen: S.screens.length, vc: voiceOn(), av: !!S.avatar.on });
      if (S.rec) send({ t: "room", recording: true, rec: S.rec.id }); // still recording through the drop
      else if (isHost() && !S.recChecked) { S.recChecked = true; recRecover(); } // a recording this page was making before it was reloaded
      if (S.dropped) { S.dropped = false; toast("You're back in the meeting.", "", 3000); }
      if (S.room.sfu) sfuStart();
      if (S.voice !== "natural") applyVoice().then(() => send({ t: "state", vc: voiceOn() }));
      for (const p of m.peers) addPeer(p);
      refreshRoom(); render(); return;
    case "join": addPeer(m.peer); render(); if (together(m.peer)) chime(); return;
    case "leave": dropPeer(m.id); render(); renderPanel(); return;
    case "peer": {
      if (m.peer.id === S.me?.id) { const before = S.me.br || null; S.me = { ...S.me, ...m.peer }; if ((S.me.br || null) !== before) movedRoom(before); render(); renderPanel(); return; }
      const x = S.peers.get(m.peer.id);
      if (x) { const wasHand = x.info.hand, wasBr = x.info.br || null; x.info = m.peer; if (m.peer.hand && !wasHand && together(m.peer)) toast(`${m.peer.name} raised a hand ✋`); if ((m.peer.br || null) !== wasBr) regroup(); if (S.room.sfu) sfuSubscribe(x); }
      render(); renderPanel(); return;
    }
    case "qa": { const before = S.qa; S.qa = m.list; qaNotify(before); if (S.panel === "qa") renderPanel(); bar(); drawLiveQ(); return; }
    case "breakouts": { const was = S.br; S.br = m.br; brNotify(was); regroup(); render(); renderPanel(); bar(); return; }
    case "brMsg": if (m.text) toast(`${m.by} to all rooms: ${m.text}`, "warn", 15000); return;
    case "brHelp": { chime(); toast(`${m.name} asks for help in ${m.room}.`, "warn", 15000, m.key ? `<button class="kb sm" data-brgo="${esc(m.key)}">Join ${esc(m.room)}</button>` : ""); $$("[data-brgo]").forEach((b) => (b.onclick = () => { send({ t: "brMove", key: b.dataset.brgo }); b.closest(".kt")?.remove(); })); return; }
    case "toast": return void toast(m.text || "");
    case "signal": return onSignal(m.from, m.data);
    case "chat": S.chat.push(m); if (S.capLang && m.from !== S.me?.id && !(S.capLang === "en" && looksEnglish(m.text))) api(`/api/translate/${room}`, { method: "POST", body: JSON.stringify({ text: m.text, to: S.capLang }) }).then((r) => { if (r.text && r.text !== m.text) { m.en = r.text; renderPanel(); } }).catch(() => {}); if (S.panel !== "chat" && m.from !== S.me?.id) { S.unread++; toast(`${m.name}: ${m.text.slice(0, 80)}`, "", 4000); } renderPanel(); badge(); return;
    case "react": return floatReact(m.e);
    case "caption": translateCaption(m); S.captions.push(m); placeLine(m); S.captions = S.captions.slice(-3); drawCaptions(); if (S.panel === "transcript") renderPanel(); setTimeout(() => { S.captions = S.captions.filter((x) => x !== m); drawCaptions(); }, 7000); return;
    case "lobby": { const n = m.list.length > S.lobby.length; S.lobby = m.list; if (n) { chime(); toast(`${m.list[m.list.length - 1].name} is waiting to join.`, "warn", 8000); } renderPanel(); badge(); return; }
    case "room": { const before = S.room; S.room = m.room; refreshRoom(before, m.by); return; }
    case "screenFull": { const last = S.screens[S.screens.length - 1]; if (last) stopScreen(last.id); toast(`Up to ${MAX_SCREENS} screens can be shared at once.`, "warn"); return; }
    case "muteRequest": if (S.micOn) { setMic(false); toast(`${m.by} muted you. Unmute when you're ready to speak.`); } return;
    case "removed": S.ended = true; if (S.rec) stopRecording(); cleanup(); return fatal("The host removed you from this meeting.", "");
    case "denied": S.ended = true; cleanup(); return fatal("The host didn't admit you to this meeting.", "If you think this is a mistake, contact the host.");
    case "full": S.ended = true; cleanup(); return fatal("This meeting is full.", m.townhall ? `This town hall holds up to ${m.limit} people.` : `Meet by Kayak rooms hold up to ${m.limit} people with video. Ask the host to run it as a town hall for larger audiences.`);
    case "ended": S.ended = true; if (S.rec) stopRecording(); cleanup(); return endScreen(`The meeting was ended by ${m.by}.`);
    // Kayak's monthly Cloudflare Realtime limits (see usage.ts on the server)
    case "capped": S.ended = true; cleanup(); return fatal("This town hall is paused for the rest of the month.", "Kayak's monthly allowance for large meetings has been used. Ask the host to hold it as a regular meeting (up to 12 people with video).");
    case "sfuStop": { try { S.sfu?.pc.close(); } catch {} S.sfu = null; S.sfuW = WD.watch(Date.now()); for (const x of S.peers.values()) { x.streams = { screens: {} }; x.pulled = new Map(); } render(); return void toast("Kayak's monthly allowance for town halls has been used, so this town hall's audio and video have stopped. Chat and Q&A still work.", "warn", 0); }
    case "turnStop": return turnStop();
  }
}

function waitingRoom(m) {
  S.me = m.you;
  app.innerHTML = `<div class="km-center"><img src="/_shared/logos/MeetByKayak_Logo_Reversed.svg" alt="Meet by Kayak" class="km-logo-big"><h1 style="font:800 1.5rem var(--display);margin:0">${esc(m.title)}</h1>
    <p class="km-muted">${m.hostHere ? "The host knows you're here and will let you in shortly." : "The meeting hasn't started yet. You'll join as soon as the host lets you in."}</p><span class="pill"><i class="spinner"></i> Waiting to join</span><button class="kb" id="wl">Leave</button></div>`;
  $("#wl").onclick = () => { S.leaving = true; S.ws?.close(); cleanup(); fatal("You left the waiting room.", ""); };
}

// ---------------------------------------------------------------- peers (perfect negotiation)
// Everyone is in S.peers (the roster). A direct connection exists only with the people you can see
// and hear: everyone, or just your own breakout room while rooms are open. In a town hall there are
// no direct connections at all; media goes through Cloudflare Realtime instead (see "town halls").
const together = (info) => !S.br?.open || (info.br || null) === (S.me?.br || null);
const pcs = () => [...[...S.peers.values()].map((x) => x.pc), S.sfu?.pc].filter(Boolean);
function addPeer(info) {
  if (S.peers.has(info.id) || info.id === S.me.id) return;
  const x = { info, pc: null, polite: S.me.id > info.id, makingOffer: false, ignoreOffer: false, settingAnswer: false, streams: { screens: {} }, screenIds: [], quality: "good", pulled: new Map(),
    epoch: 0, relayOnly: false, fresh: null, theirLite: false, kbps: null, w: WD.watch(Date.now()), v: WD.videoWatch() };
  S.peers.set(info.id, x);
  if (S.room.sfu) return sfuSubscribe(x);
  if (together(info)) pair(x);
}
// Everything two browsers tell each other about their connection carries the number of the connection it is
// about (x.epoch, which goes up each time the watchdog rebuilds that connection), so that a late message
// about the old connection is never applied to its replacement.
const sig = (x, data) => send({ t: "signal", to: x.info.id, data: { ...data, e: x.epoch } });
const pcConfig = (x) => ({ iceServers: S.ice, bundlePolicy: "max-bundle", iceTransportPolicy: x.relayOnly ? "relay" : "all" });
// Two people who should be connected: ONE of them starts the connection (the one with the smaller id), and
// the other answers. When both started at once, one had to back off its first offer, and a browser that
// backs off before it has found its first network path can fail to find any: that pair then had no sound
// or picture until someone rejoined. If the starter's offer hasn't come after a few seconds (their page is
// in the background, say), the other one starts after all.
function pair(x) {
  clearTimeout(x.wait);
  if (!x.polite) return link(x);
  x.wait = setTimeout(() => { if (!x.pc && S.peers.get(x.info.id) === x && !S.room.sfu && together(x.info)) link(x); }, 4000);
}
function unlink(x) {
  clearTimeout(x.wait);
  x.pc?.close(); x.pc = null; x.streams = { screens: {} }; x.makingOffer = false; x.ignoreOffer = false; x.settingAnswer = false; x.theirLite = false; x.kbps = null;
  const a = S.audio?.get(x.info.id); if (a) { a.srcObject = null; a.remove(); S.audio.delete(x.info.id); }
}
function regroup() {
  if (S.room.sfu) return;
  for (const x of S.peers.values()) { const t = together(x.info); if (t && !x.pc && !x.fresh) pair(x); else if (!t) unlink(x); }
  tuneBitrate();
}
function link(x) {
  clearTimeout(x.wait);
  const info = x.info;
  const pc = new RTCPeerConnection(pcConfig(x));
  x.pc = pc;
  for (const t of S.local.getTracks()) pc.addTrack(t, S.local);
  for (const st of S.screens) for (const t of st.getTracks()) pc.addTrack(t, st);
  // (Each of these checks that this is still the connection in use: the watchdog may have replaced it.)
  pc.onnegotiationneeded = async () => {
    if (x.pc !== pc) return;
    try { x.makingOffer = true; await pc.setLocalDescription(); if (x.pc === pc) sig(x, { sdp: pc.localDescription, screenIds: myScreenIds() }); }
    catch (e) { if (x.pc === pc) console.warn(e); } finally { if (x.pc === pc) x.makingOffer = false; }
  };
  pc.onicecandidate = ({ candidate }) => candidate && x.pc === pc && sig(x, { candidate });
  pc.ontrack = ({ track, streams }) => {
    if (x.pc !== pc) return;
    const st = streams[0] || new MediaStream([track]);
    if (x.screenIds.includes(st.id)) x.streams.screens[st.id] = st; else if (!x.streams.cam || x.streams.cam.id === st.id) x.streams.cam = st; else x.streams.screens[st.id] = st;
    // Audio plays through a dedicated, always-present element, never the video tile, so it keeps
    // playing through every layout change (screen share, speaker view, camera off, phones).
    if (track.kind === "audio") playAudio(info.id, st);
    track.onended = track.onmute = () => render();
    track.onunmute = () => render();
    render();
    if (S.rec) S.rec.addStream(st);
  };
  // A connection that fails is repaired by the watchdog (see "the connection watchdog"): it looks at once.
  pc.onconnectionstatechange = () => { if (x.pc !== pc) return; watchPeers(); render(); };
  tuneBitrate();
}

async function onSignal(from, data) {
  const x = S.peers.get(from);
  if (!x || S.room.sfu || !data || typeof data !== "object") return;
  if (data.fix !== undefined) return onFix(x, data);
  // Which connection is this about? (Pages loaded before the watchdog existed send no number: taken as current.)
  const e = Number.isSafeInteger(data.e) ? data.e : null;
  const stale = () => e !== null && e < x.epoch;
  if (stale()) return;
  if (e !== null && e > x.epoch) {
    // About a newer connection than ours: their notice that they were rebuilding it never reached us. Their
    // offer starts us afresh; anything else waits for that offer.
    if (data.sdp?.type !== "offer") return;
    unlink(x); x.epoch = e;
  }
  if (data.lite !== undefined) { x.theirLite = !!data.lite; return render(); }
  if (!x.pc) {
    if (!together(x.info)) return;
    // A rebuild is waiting for fresh servers: this message is for the connection it is about to make.
    if (x.fresh) { await x.fresh; if (S.peers.get(from) !== x || stale() || S.room.sfu || !together(x.info)) return; }
    if (!x.pc) link(x);
  }
  const pc = x.pc;
  try {
    if (Array.isArray(data.screenIds)) x.screenIds = data.screenIds.slice(0, 4).map(String);
    else if (data.screenId !== undefined) x.screenIds = data.screenId ? [String(data.screenId)] : []; // older clients
    if (data.sdp) {
      // An offer collides with ours only while ours is unanswered. While the answer to ours is being applied
      // (x.settingAnswer) the connection still reads "have-local-offer", but it will be stable by the time a
      // new offer is set, so that offer is taken, not ignored. (Ignoring it left the other side waiting for
      // ever: now and then a shared screen never reached someone who joined or reconnected.)
      const ready = !x.makingOffer && (pc.signalingState === "stable" || x.settingAnswer);
      const collision = data.sdp.type === "offer" && !ready;
      x.ignoreOffer = !x.polite && collision;
      if (x.ignoreOffer) return;
      x.settingAnswer = data.sdp.type === "answer";
      try { await pc.setRemoteDescription(data.sdp); } finally { if (x.pc === pc) x.settingAnswer = false; }
      if (data.sdp.type === "offer") { await pc.setLocalDescription(); if (x.pc === pc) sig(x, { sdp: pc.localDescription, screenIds: myScreenIds() }); }
      // A stream may have arrived before we knew it was a screen share.
      reconcileScreens(x);
      render();
    } else if (data.screenIds || data.screenId !== undefined) { reconcileScreens(x); render();
    } else if (data.candidate) {
      try { await pc.addIceCandidate(data.candidate); } catch (e) { if (!x.ignoreOffer && x.pc === pc) console.warn(e); }
    }
  } catch (e) { if (x.pc === pc) console.warn("signal", e); }
}

function dropPeer(id) {
  const x = S.peers.get(id);
  if (!x) return;
  clearTimeout(x.wait);
  x.pc?.close();
  if (S.sfu && x.pulled?.size) sfuClose([...x.pulled.values()]);
  S.peers.delete(id);
  const a = S.audio?.get(id); if (a) { a.srcObject = null; a.remove(); S.audio.delete(id); }
  tuneBitrate();
}

// ---------------------------------------------------------------- the connection watchdog
// Notices a connection that is stuck ("new" or "connecting" for too long, "disconnected", "failed", or
// closed underneath us) and repairs it, one step at a time: find a new network path; then a new connection
// for that one person, with fresh servers; then the same through Kayak's relay only, if the server offered
// one; then stop, say so, and try again when the network changes or the person asks. What to do and when is
// decided in watchdog.js, where every limit is named; this part looks once a second and carries it out.
//
// What a repair may and may not do: it works on the media connection between two people who are both in
// the meeting already, over the meeting's own connection and with the ids the server gave them. It admits
// nobody, brings nobody back, and adds no one to the room. Camera, microphone, shared screens and a raised
// hand are not part of the connection, so they are exactly as they were when it comes back.
const stateOf = (x) => (!x.pc ? "none" : x.pc.signalingState === "closed" ? "closed" : !x.pc.getTransceivers().length ? "idle" : x.pc.connectionState || x.pc.iceConnectionState);
const signalling = () => S.ws?.readyState === 1 && !S.ws.lost;
let iceBusy = null;
/** Servers for a repair: the relay's passwords last an hour, so ones fetched a while ago may no longer work. */
function freshIce() {
  if (Date.now() - (S.iceAt || 0) < WD.LIMITS.iceReuseMs) return Promise.resolve();
  return (iceBusy ||= (async () => {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), WD.LIMITS.iceTimeoutMs);
    try { const ice = await api(`/api/ice/${room}`, { signal: stop.signal }); if (Array.isArray(ice.iceServers) && ice.iceServers.length) { S.ice = ice.iceServers; S.relay = !!ice.relay; S.iceAt = Date.now(); } }
    catch {} // no answer in time: carry on with the servers in hand
    finally { clearTimeout(t); iceBusy = null; }
  })());
}
function refreshServers(x) {
  const pc = x.pc;
  return freshIce().then(() => { if (pc && x.pc === pc) try { pc.setConfiguration(pcConfig(x)); } catch {} });
}
// Step 1: a new network path on the same connection. The new offer goes through the usual negotiation.
function restart(x) {
  const pc = x.pc;
  sig(x, { fix: x.w.attempts, kind: "restart" });
  refreshServers(x).then(() => { if (pc && x.pc === pc) try { pc.restartIce(); } catch {} });
}
// Steps 2 and 3: a new connection for this one person. Both sides drop the old one; then, as when they first
// met, one starts and the other answers (pair). `announce`: this side decided; otherwise the other side did.
function rebuild(x, relayOnly, announce) {
  if (announce) { x.epoch++; sig(x, { fix: x.w.attempts, kind: "rebuild", relay: !!relayOnly }); }
  unlink(x);
  const e = x.epoch;
  const mine = (x.fresh = freshIce().then(() => {
    if (x.fresh === mine) x.fresh = null;
    if (S.peers.get(x.info.id) !== x || x.epoch !== e || x.pc || S.ended || S.leaving || S.room.sfu || !together(x.info)) return;
    x.relayOnly = !!relayOnly && !!S.relay; // through the relay only when the server really offered one
    pair(x);
  }));
}
// The other person has begun a repair: count it, and for a rebuild drop our end of the old connection too.
function onFix(x, d) {
  if (!together(x.info) || (d.kind !== "restart" && d.kind !== "rebuild")) return;
  const now = Date.now(), newer = d.kind === "rebuild" && Number.isSafeInteger(d.e) && d.e > x.epoch;
  if (newer && now - (x.fixAt || 0) < 1000) return; // nobody rebuilds this often
  x.w = WD.heard(x.w, { now, n: d.fix });
  if (newer) { x.fixAt = now; x.epoch = d.e; rebuild(x, !!d.relay, false); }
  else if (d.kind === "restart" && x.pc) refreshServers(x);
  render();
}
/** One look at every direct connection. Returns true while any is being repaired. */
function watchPeers() {
  if (S.ended || S.leaving || !S.me || S.room.sfu) return false;
  const now = Date.now(), online = navigator.onLine !== false, sigOk = signalling(), cam = S.camOn && S.local.getVideoTracks().length > 0;
  const lost = []; let draw = false, busy = false;
  for (const x of S.peers.values()) {
    if (!together(x.info)) { if (x.w.phase !== "ok" || x.w.attempts) x.w = WD.watch(now); continue; }
    const was = x.w.phase, wasCls = x.w.cls;
    const { w, action: a } = WD.step(x.w, { now, state: stateOf(x), lead: !x.polite, relay: !!S.relay, online, signalling: sigOk, rand: Math.random() });
    x.w = w;
    if (a?.do === "restart") restart(x);
    else if (a?.do === "rebuild") rebuild(x, a.relayOnly, true);
    else if (a?.do === "giveUp") lost.push(x);
    // Back after several repairs: sound only at first. Back at all: what is sent (and whether video is
    // paused) is set again on the connection, and said again to the other person.
    if (a?.do === "recovered" && a.audioOnly && !x.v.paused) { x.v = WD.pauseVideo(x.v, now, "repairs"); videoPaused(x, true, cam); }
    else if (w.cls === "up" && wasCls !== "up") { tuneBitrate(); if (x.v.paused) sig(x, { lite: true }); }
    const v = WD.video(x.v, { now, up: w.cls === "up", cam, kbps: x.kbps });
    x.v = v.v;
    if (v.action) videoPaused(x, v.action === "pause", cam);
    if (w.phase !== was) draw = true;
    if (w.phase === "repairing") busy = true;
  }
  if (lost.length) {
    const one = lost.length === 1 ? lost[0] : null;
    toast(`Couldn't reconnect you ${one ? `and ${one.info.name}` : `to ${lost.length} people`}. Check your internet connection, then choose Try again. If that doesn't help, leave and rejoin the meeting.`, "warn", 20000, `<button class="kb sm" data-retry="${one ? esc(one.info.id) : "all"}">Try again</button>`);
  }
  if (draw) render();
  return busy;
}
// Camera video to one person is paused (their connection kept failing, or has no room for it) or back again.
// Sound carries on. This never touches the camera or microphone themselves: those are the person's choice.
function videoPaused(x, paused, cam) {
  tuneBitrate();
  sig(x, { lite: paused });
  if (cam) toast(paused ? `Your video to ${x.info.name} is paused so the sound stays clear. It comes back by itself when the connection is steady.` : `Your video to ${x.info.name} is back.`, "", paused ? 7000 : 3000);
  render();
}
/** The room's one timer: connections, the meeting's own connection, and (every few seconds) statistics. */
function watchTick() {
  if (S.ended || S.leaving) return;
  const now = Date.now(), gap = now - (S.tickAt || now);
  S.tickAt = now;
  const busy = S.room.sfu ? watchSfu(now) : watchPeers();
  const act = WD.socket({ now, open: signalling(), heardAt: S.heardAt || 0, probeAt: S.probeAt || 0, want: busy, gap });
  if (act === "probe") { send({ t: "ping" }); S.probeAt = now; }
  else if (act === "lost") { const ws = S.ws; try { ws.close(4100, "no answer"); } catch {} socketLost(ws, 4100); }
  if (now - (S.statsAt || 0) >= WD.LIMITS.statsMs) { S.statsAt = now; pollStats(); }
}
/** Try again now: the network came back (everyone), or the person asked (one person, or everyone). */
function retryNow(only) {
  if (S.ended || S.leaving || !S.me) return;
  if (S.retryTimer) { S.retries = 0; return connect(); } // the meeting's own connection was waiting to reconnect: go now
  const now = Date.now();
  if (!only && signalling()) { send({ t: "ping" }); S.probeAt = now; } // the network may have changed under a connection that looks open
  for (const x of S.peers.values()) if ((!only || x === only) && together(x.info)) x.w = WD.kick(x.w, now);
  if (!only && S.sfu) S.sfuW = WD.kick(S.sfuW, now);
  watchTick(); render();
}
function netOffline() {
  if (S.ended || S.leaving || !S.me) return;
  S.offToast?.remove();
  S.offToast = toast("You're offline. Check your Wi-Fi or mobile data. The meeting reconnects by itself when you're back online.", "warn", 0);
}
function netOnline() {
  if (S.ended || S.leaving || !S.me) return;
  if (S.offToast) { S.offToast.remove(); S.offToast = null; toast("You're back online. Reconnecting…", "", 4000); }
  retryNow();
}
function retryClick(e) {
  const b = e.target.closest?.("[data-retry]");
  if (!b || S.ended || S.leaving) return;
  const who = b.dataset.retry, x = S.peers.get(who);
  b.closest(".kt")?.remove();
  if (who === "all" || who === "townhall") retryNow(); else if (x) retryNow(x);
}

// ---------------------------------------------------------------- camera studio and backgrounds
// A processing step between the camera and the call: light, contrast, colour, warmth, soft focus,
// framing, and a background (blur or a Kayak office). Nothing is processed until someone changes a
// setting; untouched, the camera goes out exactly as it comes in. Backgrounds use Google's open-source
// MediaPipe selfie segmentation, served from Kayak's own site; if it can't load, the rest still works.
const STUDIO0 = STUDIO_DEFAULT;
S.studio = (() => { try { return { ...STUDIO0, ...JSON.parse(localStorage.getItem("km:studio") || "{}") }; } catch { return { ...STUDIO0 }; } })();
const BACKGROUNDS = [["boardroom", "Boardroom"], ["meeting-room", "Meeting room"], ["open-office", "Open office"], ["lounge", "Lounge"], ["teal-studio", "Teal studio"], ["window-desk", "Window desk"], ["deep-current", "Deep Current"], ["open-water", "Open Water"], ["sea-mist", "Sea Mist"]];
const canStudio = (() => { try { return "filter" in document.createElement("canvas").getContext("2d"); } catch { return false; } })();
const studioOn = () => !!(S.avatar?.on || studioActive(S.studio));
let PROC = null; // { raw, video, canvas, ctx, out, timer, busy }
let bgImg = null, bgKey = "";
function saveStudio() { try { localStorage.setItem("km:studio", JSON.stringify(S.studio)); } catch {} }
const filterOf = studioFilter;
function loadBg(key) {
  if (!key.startsWith("kayak-") || bgKey === key) return;
  bgKey = key; const im = new Image(); im.onload = () => { if (bgKey === key) bgImg = im; }; im.src = `/assets/bg/${key}.jpg`;
}
function loadScript(src) { return new Promise((res, rej) => { const el = document.createElement("script"); el.src = src; el.onload = res; el.onerror = () => rej(new Error("load")); document.head.append(el); }); }
async function loadSegmenter() {
  if (S.seg) return S.seg;
  if (S.segLoading) return S.segLoading;
  S.segLoading = (async () => {
    await loadScript("/seg/selfie_segmentation.js");
    const seg = new window.SelfieSegmentation({ locateFile: (f) => `/seg/${f}` });
    seg.setOptions({ modelSelection: 1 });
    seg.onResults((r) => { S.segMask = r.segmentationMask; });
    await seg.initialize();
    S.seg = seg;
    return seg;
  })();
  try { return await S.segLoading; } catch (e) { S.segLoading = null; throw e; }
}
function startProc(raw) {
  const st = raw.getSettings ? raw.getSettings() : {};
  const W = st.width || 1280, H = st.height || 720;
  const video = document.createElement("video"); video.muted = true; video.playsInline = true; video.srcObject = new MediaStream([raw]); video.play().catch(() => {});
  const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d"); // needs transparency: the person is cut out, then the background is drawn behind
  const out = canvas.captureStream(24).getVideoTracks()[0];
  PROC = { raw, video, canvas, ctx, out, busy: false };
  PROC.timer = setInterval(drawProc, 1000 / 24);
}
function stopProc() {
  if (!PROC) return;
  clearInterval(PROC.timer); PROC.video.srcObject = null;
  const p = PROC; PROC = null; return p;
}
function drawProc() {
  const p = PROC; if (!p) return;
  const { video, ctx, canvas } = p, W = canvas.width, H = canvas.height, t = S.studio;
  if (S.avatar?.on) { trackAvatar(video); drawAvatar(ctx, W, H); return; }
  drawFrame(ctx, canvas, video, t, { mask: needsMask(t) ? S.segMask : null, bgImg });
  if (needsMask(t) && S.seg && !p.busy) { p.busy = true; S.seg.send({ image: video }).catch(() => {}).finally(() => { if (PROC === p) p.busy = false; }); }
}
function swapVideo(oldT, newT) {
  if (oldT) S.local.removeTrack(oldT);
  if (newT) S.local.addTrack(newT);
  for (const pc of pcs()) for (const sd of pc.getSenders()) if (oldT && sd.track === oldT) sd.replaceTrack(newT);
  if (S.sfu && newT && newT.kind === "video" && !oldT) sfuPublish();
  const pv = $("#pv"); if (pv) { pv.srcObject = null; pv.srcObject = S.local; }
  if ($("#grid")) render();
}
// Turn the processing on or off to match the settings (called after any camera change).
async function applyStudio() {
  const want = canStudio && studioOn() && S.camOn;
  const cur = S.local?.getVideoTracks()[0];
  if (want && !PROC && cur && cur.readyState === "live") { startProc(cur); swapVideo(cur, PROC.out); }
  else if (!want && PROC) { const p = stopProc(); swapVideo(p.out, p.raw.readyState === "live" ? p.raw : null); p.out.stop(); }
  if (want && S.studio.bg.startsWith("kayak-")) loadBg(S.studio.bg);
  if (want && needsMask(S.studio) && !S.seg) {
    try { await loadSegmenter(); }
    catch { toast("Backgrounds aren't available on this device right now. Your other camera settings still apply.", "warn", 7000); S.studio.bg = "none"; saveStudio(); }
  }
}
// The raw camera track behind the studio (or the camera itself when the studio is off).
const rawCam = () => PROC?.raw || S.local?.getVideoTracks()[0];
function stopCamTracks() { const p = stopProc(); if (p) { p.out.stop(); p.raw.stop(); S.local.removeTrack(p.out); } }

function openStudio() {
  const d = document.createElement("dialog"); d.className = "studio";
  const t = S.studio;
  const slider = (k, label, min, max, step = 1) => `<label class="sl"><span>${label}<output id="o-${k}">${t[k]}</output></span><input type="range" id="s-${k}" min="${min}" max="${max}" step="${step}" value="${t[k]}"></label>`;
  d.innerHTML = `<div class="st-wrap"><div class="st-prev"><video id="stv" autoplay playsinline muted></video><span class="st-tag">${ic("lock")} Preview · only you see this</span></div>
    <div class="st-side"><header><h2>Camera studio</h2><button class="kb sm" id="stx" aria-label="Close">${ic("x")}</button></header>
    ${canStudio ? `<p class="km-muted st-note">Look your best on every call. Leave everything untouched and your camera works exactly as normal. For 25+ more controls, presets, your own backgrounds and face blur, open <a href="/studio" target="_blank" rel="noopener">Meet Studio</a>.</p>
    <div class="st-group"><h3>Light</h3>${slider("bright", "Brightness", -40, 40)}${slider("contrast", "Contrast", -40, 40)}<label class="tg"><input type="checkbox" id="s-light" ${t.light ? "checked" : ""}> Low-light boost</label></div>
    <div class="st-group"><h3>Colour</h3>${slider("sat", "Colour", -50, 50)}${slider("warm", "Warmth", -50, 50)}</div>
    <div class="st-group"><h3>Touch-up &amp; framing</h3>${slider("soft", "Soft focus", 0, 100)}${slider("zoom", "Framing (zoom)", 1, 1.8, 0.05)}</div>
    <div class="st-group"><h3>Background</h3><div class="bgs"><button data-bg="none" class="${t.bg === "none" ? "on" : ""}"><span>None</span></button><button data-bg="blur" class="${t.bg === "blur" ? "on" : ""}"><span>Blur</span></button>${BACKGROUNDS.map(([k, n]) => `<button data-bg="kayak-${k}" class="${t.bg === "kayak-" + k ? "on" : ""}" style="background-image:url(/assets/bg/kayak-${k}-thumb.jpg)" title="${n}"><span>${n}</span></button>`).join("")}</div></div>
    <div class="st-foot"><button class="kb" id="streset">Reset to standard</button><button class="kb primary" id="stdone">Done</button></div>`
    : `<p class="km-muted st-note">Camera studio and backgrounds need Chrome, Edge or Firefox, or the Meet by Kayak desktop app. Your camera works as normal here.</p><div class="st-foot"><button class="kb primary" id="stdone">OK</button></div>`}</div></div>`;
  document.body.append(d); d.showModal();
  const v = $("#stv", d); v.srcObject = S.local;
  const close = () => { d.close(); d.remove(); };
  $("#stx", d) && ($("#stx", d).onclick = close); $("#stdone", d).onclick = close;
  d.addEventListener("cancel", close);
  const changed = async () => { saveStudio(); await applyStudio(); v.srcObject = S.local; };
  for (const k of ["bright", "contrast", "sat", "warm", "soft", "zoom"]) { const el = $("#s-" + k, d); if (el) el.oninput = () => { t[k] = Number(el.value); $("#o-" + k, d).textContent = k === "zoom" ? `${Math.round(t[k] * 100)}%` : t[k] > 0 ? `+${t[k]}` : t[k]; changed(); }; }
  $("#s-light", d) && ($("#s-light", d).onchange = (e) => { t.light = e.target.checked; changed(); });
  $$("[data-bg]", d).forEach((b) => (b.onclick = () => { t.bg = b.dataset.bg; $$("[data-bg]", d).forEach((x) => x.classList.toggle("on", x === b)); changed(); }));
  $("#streset", d) && ($("#streset", d).onclick = () => { Object.assign(t, STUDIO0); saveStudio(); applyStudio().then(() => { close(); openStudio(); }); });
}

// ---------------------------------------------------------------- audio sink
// One hidden <audio> per remote participant, kept in the DOM for the whole call so their sound is
// never interrupted by what the video grid happens to be showing. If the browser blocks autoplay,
// a single tap on the "Enable sound" bar starts every one of them.
S.audio = new Map();
try { S.sinkId = localStorage.getItem("km:spk") || ""; } catch {}
let audioBlocked = false;
function audioSink() { let s = $("#sink"); if (!s) { s = document.createElement("div"); s.id = "sink"; s.style.display = "none"; document.body.append(s); } return s; }
function playAudio(id, stream) {
  let a = S.audio.get(id);
  if (!a) { a = document.createElement("audio"); a.autoplay = true; a.playsInline = true; audioSink().append(a); S.audio.set(id, a); }
  if (a.srcObject !== stream) a.srcObject = stream;
  if (S.sinkId && a.setSinkId) a.setSinkId(S.sinkId).catch(() => {});
  a.play?.().catch(() => { if (!audioBlocked) { audioBlocked = true; soundBar(); } });
}
function soundBar() {
  if ($("#soundbar")) return;
  const b = document.createElement("button");
  b.id = "soundbar"; b.className = "soundbar";
  b.innerHTML = `${ic("mic")} Tap to enable sound`;
  b.onclick = () => { audioBlocked = false; for (const a of S.audio.values()) a.play?.().catch(() => {}); b.remove(); };
  document.body.append(b);
}
// Let people choose which speaker/headphones the meeting plays through, where the browser allows it.
async function setSpeaker(id) {
  S.sinkId = id; try { localStorage.setItem("km:spk", id); } catch {}
  for (const a of S.audio.values()) if (a.setSinkId) await a.setSinkId(id).catch(() => {});
}

// Fewer people, more quality: share the uplink across everyone we send to.
// The watchdog's part: camera video is not sent to someone it is paused for (x.v.paused); sound and shared
// screens still are. The camera itself stays as the person set it.
function tuneBitrate() {
  const n = Math.max(1, S.peers.size);
  const kbps = n <= 1 ? 1800 : n <= 3 ? 900 : n <= 6 ? 500 : 300;
  const scale = n <= 1 ? 1 : n <= 3 ? 1.5 : n <= 6 ? 2 : 3;
  const paused = new Set([...S.peers.values()].filter((x) => x.pc && x.v.paused).map((x) => x.pc));
  for (const pc of pcs()) for (const s of pc.getSenders()) {
    if (s.track?.kind !== "video") continue;
    const isScreen = !!s.track && isMyScreenTrack(s.track);
    const p = s.getParameters(); if (!p.encodings?.length) p.encodings = [{}];
    p.encodings[0].maxBitrate = (isScreen ? Math.max(kbps * 1.5, 1200) : kbps) * 1000;
    if (!isScreen) { p.encodings[0].scaleResolutionDownBy = scale; p.encodings[0].active = !paused.has(pc); }
    s.setParameters(p).catch(() => {});
  }
}

// ---------------------------------------------------------------- media controls
function setMic(on) {
  S.micOn = on;
  S.local.getAudioTracks().forEach((t) => (t.enabled = on));
  send({ t: "state", mic: on });
  bar(); render();
  if (S.cap) { S.cap.paused = !on; if (CAP.state !== "error" && CAP.state !== "blocked") capStatus(on ? "listening" : "nomic"); }
}
async function setCam(on) {
  S.camOn = on;
  if (!on && PROC) { const old = PROC.out; stopCamTracks(); for (const pc of pcs()) for (const s of pc.getSenders()) if (s.track === old) s.replaceTrack(null); }
  let t = S.local.getVideoTracks()[0];
  if (!on && t) { t.stop(); S.local.removeTrack(t); for (const pc of pcs()) for (const s of pc.getSenders()) if (s.track === t) s.replaceTrack(null); }
  if (on) {
    try {
      const v = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24 }, ...(S.devices.cam ? { deviceId: { exact: S.devices.cam } } : {}) } });
      t = v.getVideoTracks()[0]; S.local.addTrack(t);
      for (const pc of pcs()) {
        const s = pc === S.sfu?.pc ? S.sfu.camSender : pc.getSenders().find((x) => (x.track === null || x.track?.kind === "video") && !isMyScreenTrack(x.track) && x.__cam !== false);
        if (s) await s.replaceTrack(t); else if (pc !== S.sfu?.pc) pc.addTrack(t, S.local);
      }
      if (S.sfu && !S.sfu.camSender) sfuPublish();
      tuneBitrate();
      await applyStudio();
    } catch { S.camOn = false; toast("The camera couldn't start. Check that no other app is using it."); }
  }
  send({ t: "state", cam: S.camOn });
  bar(); render();
}
// ---------------------------------------------------------------- multi-screen share
// Up to 4 screens at once across the whole room, from one person or several (a deck, a spreadsheet,
// a contract and a dashboard side by side). The server enforces the limit too.
const MAX_SCREENS = 4;
const myScreenIds = () => S.screens.map((st) => st.id);
const isMyScreenTrack = (t) => S.screens.some((st) => st.getTracks().includes(t));
const othersScreens = () => [...S.peers.values()].filter((x) => together(x.info)).reduce((a, x) => a + (Number(x.info.screen) || 0), 0);
function reconcileScreens(x) {
  if (x.streams.cam && x.screenIds.includes(x.streams.cam.id)) { x.streams.screens[x.streams.cam.id] = x.streams.cam; x.streams.cam = null; }
  for (const id of Object.keys(x.streams.screens)) if (!x.screenIds.includes(id)) delete x.streams.screens[id];
}
function announceScreens() {
  for (const x of S.peers.values()) if (x.pc) sig(x, { screenIds: myScreenIds() });
  send({ t: "state", screen: S.screens.length });
}
// The Share button: start sharing, or (when already sharing) choose to add another screen or stop one.
function toggleScreen(e) {
  if (!S.screens.length) return addScreen();
  const items = [];
  if (S.screens.length + othersScreens() < MAX_SCREENS) items.push([`${ic("screen")} Share another screen (${S.screens.length + othersScreens()} of ${MAX_SCREENS})`, addScreen]);
  S.screens.forEach((st, i) => items.push([`${ic("x")} Stop sharing ${esc(screenLabel(st, i))}`, () => stopScreen(st.id)]));
  if (S.screens.length > 1) items.push([`${ic("x")} Stop all sharing`, stopAllScreens]);
  const anchor = e?.currentTarget || $("#bscr") || $("#bmore");
  if (anchor) menu(anchor, items); else stopAllScreens();
}
const screenLabel = (st, i) => (st.getVideoTracks()[0]?.label || `screen ${i + 1}`).replace(/^(screen|window|web-contents-media-stream):\S*/i, `screen ${i + 1}`).slice(0, 40);
async function addScreen() {
  if (S.screens.length + othersScreens() >= MAX_SCREENS) return toast(`Up to ${MAX_SCREENS} screens can be shared at once. Ask someone to stop sharing first.`, "warn");
  let st;
  try { st = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15 } }, audio: S.screens.length === 0 }); }
  catch { return; }
  const vt = st.getVideoTracks()[0];
  if (vt && "contentHint" in vt) vt.contentHint = "detail";
  if (vt) vt.onended = () => stopScreen(st.id);
  S.screens.push(st);
  for (const { pc } of S.peers.values()) if (pc) for (const t of st.getTracks()) pc.addTrack(t, st);
  if (S.sfu) sfuPublish();
  announceScreens();
  tuneBitrate(); bar(); render();
  if (S.screens.length > 1) toast(`You're presenting ${S.screens.length} screens. Everyone sees them side by side.`);
}
function stopScreen(id) {
  const st = S.screens.find((x) => x.id === id);
  if (!st) return;
  const tracks = st.getTracks();
  tracks.forEach((t) => t.stop());
  for (const { pc } of S.peers.values()) if (pc) for (const sd of pc.getSenders()) if (tracks.includes(sd.track)) pc.removeTrack(sd);
  if (S.sfu) sfuUnpublish(tracks);
  S.screens = S.screens.filter((x) => x !== st);
  announceScreens();
  bar(); render();
}
function stopAllScreens() { for (const st of [...S.screens]) stopScreen(st.id); }
function toggleHand() { S.hand = !S.hand; send({ t: "state", hand: S.hand }); bar(); render(); }

// ---------------------------------------------------------------- room UI
function roomUi() {
  app.innerHTML = `
  <div class="top"><img src="/_shared/logos/MeetByKayak_Logo_Reversed.svg" alt="Meet by Kayak"><span class="title" id="ttl"></span>
    <span class="pill hide-sm" id="accpill" title="${esc(closedMeeting() ? CLOSED_NOTE : accessLine(S.info.access))}">${esc(accessLabel(S.info.access))}</span>
    <span class="pill rec" id="recpill" hidden><i></i> Recording<span id="recstat"></span></span><span class="pill" id="cappill" hidden>${ic("cc")} <span id="captxt">Captions on</span></span>
    <span class="pill e2e hide-sm" title="Audio and video are encrypted. They travel directly between browsers, or through Kayak's media service in a town hall. With captions on, speech is also sent to Kayak's servers to be transcribed.">${ic("lock")} Encrypted</span><span class="pill" id="clock">0:00</span></div>
  <div class="main"><div class="stage"><div class="grid" id="grid"></div><div class="caps" id="caps" aria-live="polite"></div></div><aside class="side" id="side" hidden></aside></div>
  <div class="bar" id="bar"></div>`;
  $("#ttl").textContent = S.info.title;
  setInterval(() => { const s = Math.floor((Date.now() - S.joinedAt) / 1000); $("#clock") && ($("#clock").textContent = `${Math.floor(s / 3600) ? Math.floor(s / 3600) + ":" : ""}${String(Math.floor(s / 60) % 60).padStart(Math.floor(s / 3600) ? 2 : 1, "0")}:${String(s % 60).padStart(2, "0")}`); }, 1000);
  // One timer watches every connection and reads their statistics; leaving stops it (cleanup).
  S.tick = setInterval(watchTick, WD.LIMITS.tickMs);
  window.addEventListener("offline", netOffline); window.addEventListener("online", netOnline);
  document.addEventListener("click", retryClick);
  if (navigator.onLine === false) netOffline();
  speakingLoop();
  window.addEventListener("resize", layoutGrid);
  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.target.closest("input,textarea")) return;
    if (e.key.toLowerCase() === "d") { e.preventDefault(); setMic(!S.micOn); }
    if (e.key.toLowerCase() === "e") { e.preventDefault(); setCam(!S.camOn); }
  });
  // Closing the tab while a recording is running or still being saved would lose its last seconds: ask first.
  window.addEventListener("beforeunload", (e) => { if (S.rec || S.saving.size) { e.preventDefault(); e.returnValue = ""; } });
  window.addEventListener("pagehide", (e) => { if (e.persisted) return; S.leaving = true; S.ws?.close(); });
  bar();
}

const isHost = () => S.me?.role === "host";
function bar() {
  deskState();
  const b = $("#bar"); if (!b) return;
  b.innerHTML = `
    <button class="kc ${S.micOn ? "" : "off"}" id="bmic" data-tip="${S.micOn ? "Mute" : "Unmute"} (Ctrl+D)" aria-label="${S.micOn ? "Mute" : "Unmute"}" aria-pressed="${!S.micOn}">${ic(S.micOn ? "mic" : "micOff")}</button>
    <button class="kc ${S.camOn ? "" : "off"}" id="bcam" data-tip="${S.camOn ? "Turn camera off" : "Turn camera on"} (Ctrl+E)" aria-label="${S.camOn ? "Turn camera off" : "Turn camera on"}" aria-pressed="${!S.camOn}">${ic(S.camOn ? "cam" : "camOff")}</button>
    <button class="kc ${S.screens.length ? "on" : ""} hide-sm" id="bscr" data-tip="${S.screens.length ? `Presenting ${S.screens.length} · share more or stop` : "Share screen"}" aria-label="Share screen">${ic("screen")}${S.screens.length > 1 ? `<span class="badge">${S.screens.length}</span>` : ""}</button>
    <button class="kc ${S.hand ? "on" : ""} hide-sm" id="bhand" data-tip="${S.hand ? "Lower hand" : "Raise hand"}" aria-label="${S.hand ? "Lower hand" : "Raise hand"}" aria-pressed="${S.hand}">${ic("hand")}</button>
    <button class="kc hide-sm" id="breact" data-tip="React" aria-label="React">${ic("smile")}</button>
    <span class="sep"></span>
    <button class="kc ${S.room.captions ? "on" : ""} hide-sm" id="bcc" data-tip="${isHost() ? (S.room.captions ? "Turn captions off" : "Turn captions on") : "Transcript"}" aria-label="Captions">${ic("cc")}</button>
    ${isHost() ? `<button class="kc ${S.rec ? "off" : ""} hide-sm" id="brec" data-tip="${!recType() ? "This browser can't record" : S.rec ? "Stop recording" : "Record"}" aria-label="${recType() ? "Record" : "Record: not available in this browser"}"${recType() ? "" : ' aria-disabled="true" style="opacity:.5"'}>${ic("rec")}</button>` : ""}
    <button class="kc" id="bchat" data-tip="Chat" aria-label="Chat">${ic("chat")}${S.unread ? `<span class="badge">${S.unread}</span>` : ""}</button>
    ${qaInBar() ? `<button class="kc ${S.panel === "qa" ? "on" : ""}" id="bqa" data-tip="Q&amp;A" aria-label="Questions and answers">${ic("qa")}${qaOpen() ? `<span class="badge">${qaOpen()}</span>` : ""}</button>` : ""}
    <button class="kc" id="bppl" data-tip="People" aria-label="People">${ic("people")}${isHost() && S.lobby.length ? `<span class="badge">${S.lobby.length}</span>` : `<span class="badge" style="background:#ffffff30;color:#fff">${[...S.peers.values()].filter((x) => together(x.info)).length + 1}</span>`}</button>
    <button class="kc" id="bmore" data-tip="More" aria-label="More options">${ic("more")}</button>
    <button class="kc leave" id="bleave" aria-label="Leave the meeting">${ic("leave")} <span class="hide-sm">Leave</span></button>`;
  $("#bmic").onclick = () => setMic(!S.micOn);
  $("#bcam").onclick = () => setCam(!S.camOn);
  $("#bscr").onclick = toggleScreen;
  $("#bhand").onclick = toggleHand;
  const react = (anchor) => menu(anchor, ["👍", "👏", "🎉", "❤️", "😂", "🙏"].map((x) => [x, () => send({ t: "react", e: x })]), true);
  const captions = () => (closedMeeting() ? toast(CLOSED_NOTE, "warn", 7000) : isHost() ? send({ t: "room", captions: !S.room.captions }) : panel("transcript"));
  $("#breact").onclick = (e) => react(e.currentTarget);
  $("#bcc").onclick = captions;
  $("#brec") && ($("#brec").onclick = () => (S.rec ? stopRecording() : startRecording()));
  $("#bchat").onclick = () => panel("chat");
  $("#bqa") && ($("#bqa").onclick = () => panel("qa"));
  $("#bppl").onclick = () => panel("people");
  // On a phone, the controls that don't fit on the bar are the first things in More.
  const phone = !$("#bhand").offsetParent;
  $("#bmore").onclick = (e) => menu(e.currentTarget, [
    ...(phone ? [
      [`${ic("hand")} ${S.hand ? "Lower hand" : "Raise hand"}`, toggleHand],
      [`${ic("smile")} React`, () => setTimeout(() => react($("#bmore")), 0)],
      [`${ic("cc")} ${isHost() ? (S.room.captions ? "Turn captions off" : "Turn captions on") : "Captions and transcript"}`, captions],
      ...(isHost() ? [[`${ic("rec")} ${!recType() ? "Record (not available in this browser)" : S.rec ? "Stop recording" : "Record"}`, () => (S.rec ? stopRecording() : startRecording())]] : []),
    ] : []),
    [`${ic("layout")} ${S.layout === "speaker" ? "Grid view" : "Speaker view"}`, () => { S.layout = S.layout === "speaker" ? "auto" : "speaker"; render(); }],
    [`${ic("notes")} Notes.AI transcript`, () => panel("transcript")],
    ...(qaInBar() ? [] : [[`${ic("qa")} Q&amp;A`, () => panel("qa")]]),
    ...(isHost() && !S.room.sfu ? [[`${ic("rooms")} Breakout rooms${S.br?.open ? " · open" : ""}`, () => panel("rooms")]] : []),
    ...(!isHost() && S.br?.open && S.br.self ? [[`${ic("rooms")} Choose a breakout room`, () => panel("rooms")]] : []),
    [`${ic("voice")} Voice changer${voiceOn() ? ` · ${esc(VOICES[S.voice]?.[0] || "")}` : ""}`, (e) => voiceMenu()],
    [`${ic("avatar")} Kayak Avatar${S.avatar.on ? " · on" : ""}`, openAvatar],
    [`${ic("globe")} Caption language: ${S.capLang ? langName(S.capLang) : "Off"}`, () => { if (S.panel !== "transcript") panel("transcript"); setTimeout(() => $("#ten")?.focus(), 50); }],
    [`${ic("screen")} ${S.screens.length ? "Share another screen or stop" : "Share screen"}`, toggleScreen],
    [`${ic("sparkle")} Camera studio &amp; backgrounds`, openStudio],
    ...(isHost() ? [
      [`${ic("micOff")} Mute everyone`, () => send({ t: "muteAll" })],
      [`${ic("lock")} ${S.room.locked ? "Unlock meeting" : "Lock meeting"}`, () => send({ t: "room", locked: !S.room.locked })],
      [`${ic("people")} ${S.room.lobby ? "Let guests in directly" : "Hold guests in the waiting room"}`, () => send({ t: "room", lobby: !S.room.lobby })],
    ] : []),
    [`${ic("gear")} Connection details`, showStats],
  ]);
  $("#bleave").onclick = (e) => (isHost() ? menu(e.currentTarget, [["Leave the meeting", () => leave()], ["End the meeting for everyone", () => { send({ t: "end" }); }]]) : leave());
}
function badge() { bar(); }

function menu(anchor, items, row = false) {
  $(".menu")?.remove();
  const m = document.createElement("div");
  m.className = "menu"; m.setAttribute("role", "menu");
  if (row) m.style.cssText = "display:flex;padding:6px";
  m.innerHTML = items.map(([l], i) => `<button role="menuitem" data-i="${i}"${row ? ' style="font-size:1.6rem;padding:8px"' : ""}>${l}</button>`).join("");
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(innerWidth - m.offsetWidth - 8, r.left + r.width / 2 - m.offsetWidth / 2)) + "px";
  m.style.bottom = innerHeight - r.top + 10 + "px";
  m.style.position = "fixed";
  m.onclick = (e) => { const b = e.target.closest("[data-i]"); if (!b) return; m.remove(); items[+b.dataset.i][1](); };
  setTimeout(() => document.addEventListener("click", function off(e) { if (!m.contains(e.target)) { m.remove(); document.removeEventListener("click", off); } }), 0);
  m.querySelector("button")?.focus();
}

function refreshRoom(before = {}, by) {
  $("#recpill") && ($("#recpill").hidden = !S.room.recording);
  $("#cappill") && ($("#cappill").hidden = !S.room.captions);
  if (S.room.recording && !before.recording) toast(`${S.room.recording} started recording this meeting. Everyone can see this notice.`, "warn", 8000);
  if (!S.room.recording && before.recording) toast("Recording stopped.");
  if (S.room.captions && !before.captions) { toast(`Captions are on. Speech is transcribed on Kayak's own servers and kept as the meeting transcript.${S.capLang ? ` Captions are shown in ${langName(S.capLang)}; change it under Transcript.` : ""}`, "", 8000); startCaptions(); }
  if (!S.room.captions && before.captions) { toast("Captions are off."); stopCaptions(); }
  if (S.room.locked !== before.locked && by) toast(S.room.locked ? `${by} locked the meeting. New guests wait to be admitted.` : `${by} unlocked the meeting.`);
  if (S.room.lobby !== before.lobby && by && isHost() && before.lobby !== undefined) toast(S.room.lobby ? "Guests now wait in the lobby until a host admits them." : "Guests now join directly.");
  bar();
}

// ---------------------------------------------------------------- tiles and layout
function tileFor(key, { name, stream, me, screen, mic, cam, hand, quality, vc, av, conn = "", lite = "" }) {
  let t = document.querySelector(`.tile[data-k="${key}"]`);
  if (!t) {
    t = document.createElement("div");
    t.className = "tile" + (me ? " me" : "") + (screen ? " screen" : "");
    t.dataset.k = key;
    // Always muted: sound comes from the dedicated audio sink, never the tile, so audio survives
    // every layout change. (The local tile would echo anyway.)
    t.innerHTML = `<video autoplay playsinline muted></video><div class="av"><span></span></div><div class="name"><b></b></div><div class="flags"></div><div class="cx" role="status" hidden></div>`;
  }
  // The connection to this person, when the watchdog is repairing it or has stopped trying. Redrawn only
  // when it changes, so a screen reader hears it once and the button keeps the keyboard's place.
  const cx = t.querySelector(".cx");
  if (cx.dataset.s !== conn) {
    cx.dataset.s = conn; cx.hidden = !conn;
    cx.innerHTML = conn === "fixing" ? `<span><i class="spinner"></i> Reconnecting…</span>` : conn === "lost" ? `<span>Connection lost</span><button class="kb sm" data-retry="${esc(key)}">Try again</button>` : "";
  }
  const v = t.querySelector("video");
  if (stream && v.srcObject !== stream) { v.srcObject = stream; v.play?.().catch(() => {}); }
  const hasVideo = screen || (cam && stream?.getVideoTracks().some((x) => x.readyState === "live" && !x.muted));
  v.style.visibility = hasVideo ? "visible" : "hidden";
  t.querySelector(".av").hidden = !!hasVideo;
  t.querySelector(".av span").textContent = initials(name);
  t.querySelector(".name b").textContent = screen ? (name.includes(" · screen ") ? name : `${name} is presenting`) : name + (me ? " (you)" : "");
  t.querySelector(".name").innerHTML = `${!screen && !mic ? ic("micOff") : ""}<b>${esc(screen ? (name.includes(" · screen ") ? name : `${name} is presenting`) : name + (me ? " (you)" : ""))}</b>${quality && quality !== "good" ? `<span class="q ${quality}" title="Connection is ${quality}"><i></i><i></i><i></i></span>` : ""}`;
  t.querySelector(".flags").innerHTML = (!screen && hand ? `<span class="hand" aria-label="Hand raised">✋</span>` : "")
    + (lite === "theirs" ? `<span class="fl" title="Their video to you is paused while their connection recovers. It comes back by itself.">Audio only</span>` : lite === "mine" ? `<span class="fl" title="Your video to this person is paused so the sound stays clear. It comes back by itself.">Your video is paused</span>` : "")
    + (!screen && av ? `<span class="fl" title="Appearing as a Kayak Avatar">${ic("avatar")} Avatar</span>` : "") + (!screen && vc ? `<span class="fl" title="Using the voice changer">${ic("voice")} Voice changed</span>` : "");
  return t;
}

function render() {
  const g = $("#grid"); if (!g) return;
  const tiles = [];
  const screens = [];
  S.screens.forEach((st, i) => screens.push(tileFor("me:screen:" + st.id, { name: S.name + (S.screens.length > 1 ? ` · screen ${i + 1}` : ""), stream: st, me: true, screen: true })));
  const seen = [...S.peers].filter(([, x]) => together(x.info));
  for (const [id, x] of seen) {
    if (!x.info.screen) continue;
    const list = Object.values(x.streams.screens).filter((st) => st.getVideoTracks().some((t) => t.readyState === "live"));
    list.forEach((st, i) => screens.push(tileFor(id + ":screen:" + st.id, { name: x.info.name + (list.length > 1 ? ` · screen ${i + 1}` : ""), stream: st, screen: true })));
  }
  tiles.push(tileFor("me", { name: S.name, stream: S.local, me: true, mic: S.micOn, cam: S.camOn, hand: S.hand, vc: voiceOn(), av: S.avatar.on }));
  // A town hall shows up to 24 video tiles (people speaking or presenting first); everyone is still heard.
  const shown = S.room.sfu ? seen.sort(([a], [b]) => (b === S.loudest) - (a === S.loudest)).slice(0, 24) : seen;
  for (const [id, x] of shown) tiles.push(tileFor(id, { name: x.info.name, stream: x.streams.cam, mic: x.info.mic, cam: x.info.cam && !x.theirLite, hand: x.info.hand, quality: x.quality, vc: x.info.vc, av: x.info.av,
    conn: S.room.sfu ? "" : x.w.phase === "repairing" ? "fixing" : x.w.phase === "gaveUp" ? "lost" : "", lite: x.theirLite && x.info.cam ? "theirs" : x.v.paused && S.camOn ? "mine" : "" }));
  drawBrBanner();
  const keep = new Set([...tiles, ...screens]);
  $$(".tile").forEach((t) => !keep.has(t) && t.remove());
  let spot = null;
  if (screens.length > 1) {
    let sg = $("#sgrid");
    if (!sg) { sg = document.createElement("div"); sg.className = "screens-grid"; sg.id = "sgrid"; }
    sg.dataset.n = Math.min(4, screens.length);
    sg.replaceChildren(...screens.slice(0, 4));
    spot = sg;
  } else spot = screens[0] || (S.layout === "speaker" && S.peers.size ? tiles.find((t) => t.dataset.k === S.loudest) || tiles[1] : null);
  g.classList.toggle("spot", !!spot);
  if (spot) {
    let strip = $("#strip");
    if (!strip) { strip = document.createElement("div"); strip.className = "strip"; strip.id = "strip"; }
    g.replaceChildren(spot, strip);
    strip.replaceChildren(...[...(screens.length > 1 ? [] : screens), ...tiles].filter((t) => t !== spot));
    spot.style.width = ""; spot.style.aspectRatio = "auto";
  } else {
    g.replaceChildren(...tiles);
    tiles.forEach((t) => (t.style.aspectRatio = ""));
    layoutGrid();
  }
  if (S.rec) S.rec.tiles = () => [...(spot ? [spot] : []), ...tiles.filter((t) => t !== spot)];
}

// The best grid for N tiles in the space available, keeping 16:9.
function layoutGrid() {
  const g = $("#grid"); if (!g || g.classList.contains("spot")) return;
  const n = g.children.length, W = g.clientWidth, H = g.clientHeight || innerHeight - 160, gap = 10;
  let best = { cols: 1, w: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const w = Math.min((W - gap * (cols - 1)) / cols, ((H - gap * (rows - 1)) / rows) * (16 / 9));
    if (w > best.w) best = { cols, w };
  }
  g.style.gridTemplateColumns = `repeat(${best.cols}, ${Math.floor(best.w)}px)`;
}

// Who is speaking: a highlight for everyone, and the speaker view follows the loudest voice.
function speakingLoop() {
  const ac = new AudioContext();
  const an = new Map();
  const attach = (key, stream) => {
    const t = stream?.getAudioTracks()[0];
    if (!t) return;
    const prev = an.get(key);
    if (prev?.track === t) return;
    try { const a = ac.createAnalyser(); a.fftSize = 512; ac.createMediaStreamSource(new MediaStream([t])).connect(a); an.set(key, { a, track: t, d: new Uint8Array(a.fftSize), lvl: 0 }); } catch {}
  };
  setInterval(() => {
    if (ac.state === "suspended") ac.resume().catch(() => {});
    attach("me", S.local);
    for (const [id, x] of S.peers) if (x.pc || S.room.sfu) attach(id, x.streams.cam);
    let loud = null, max = 0.02;
    for (const [k, o] of an) {
      if (k !== "me" && !S.peers.has(k)) { an.delete(k); continue; }
      o.a.getByteTimeDomainData(o.d);
      let s = 0; for (const v of o.d) s += ((v - 128) / 128) ** 2;
      o.lvl = o.lvl * 0.6 + Math.sqrt(s / o.d.length) * 0.4;
      const on = o.lvl > 0.03 && (k !== "me" || S.micOn);
      document.querySelector(`.tile[data-k="${k}"]`)?.classList.toggle("speaking", on);
      if (on && o.lvl > max && k !== "me") { max = o.lvl; loud = k; }
    }
    if (loud && loud !== S.loudest) { S.loudest = loud; if (S.layout === "speaker") render(); }
  }, 200);
}

function floatReact(e) {
  const el = document.createElement("div");
  el.className = "react"; el.textContent = e; el.style.left = 10 + Math.random() * 70 + "%";
  $(".stage")?.append(el); setTimeout(() => el.remove(), 3000);
}
function capText(m) {
  if (!S.capLang || m.lang === S.capLang) return null;
  return S.capLang === "en" ? m.en || null : m.tr || null;
}
function drawCaptions() {
  const c = $("#caps"); if (!c) return;
  c.innerHTML = S.captions.map((m) => { const t = capText(m); return t ? `<p><b>${esc(m.name)}</b>${esc(t)}<br><small style="opacity:.7">${esc(m.text)} · ${esc(langName(m.lang))}</small></p>` : `<p><b>${esc(m.name)}</b>${esc(m.text)}</p>`; }).join("");
}
// Each viewer gets captions in their own language. English comes with the caption from the server;
// any other language is translated for this viewer only (nothing is stored per viewer).
function translateCaption(m) {
  if (!S.capLang || S.capLang === "en" || m.lang === S.capLang || !m.text) return;
  api(`/api/translate/${room}`, { method: "POST", body: JSON.stringify({ text: m.text, to: S.capLang, from: m.lang || undefined }) })
    .then((r) => { if (r.text) { m.tr = r.text; drawCaptions(); if (S.panel === "transcript") renderPanel(); } })
    .catch((e) => { if (!S.trTold) { S.trTold = true; toast(`Captions can't be shown in ${langName(S.capLang)} right now: ${e?.message || "translation did not answer"} The original words are shown instead.`, "warn", 9000); } });
}

let lastChime = 0;
function chime() {
  if (Date.now() - lastChime < 1500) return; lastChime = Date.now();
  try { const ac = new AudioContext(); const o = ac.createOscillator(); const g = ac.createGain(); o.frequency.value = 660; g.gain.setValueAtTime(0.06, ac.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.4); o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.4); } catch {}
}

// ---------------------------------------------------------------- side panel
function panel(name) {
  S.panel = S.panel === name ? null : name;
  if (S.panel === "chat") S.unread = 0;
  $("#side").hidden = !S.panel;
  renderPanel(); bar(); setTimeout(layoutGrid, 0);
}
function renderPanel() {
  const s = $("#side"); if (!s || !S.panel) return;
  const head = (t) => `<header><h2>${t}</h2><button class="kb sm" id="pclose" aria-label="Close">${ic("x")}</button></header>`;
  if (S.panel === "chat") {
    s.innerHTML = head("Chat") + `<div class="body" id="cb">${S.chat.length ? S.chat.map((m) => `<div class="msg"><b>${esc(m.from === S.me.id ? "You" : m.name)}<time>${new Date(m.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time></b><p>${linkify(esc(m.text))}</p>${m.en ? `<p class="km-muted" style="font-size:.9rem">${ic("globe")} ${esc(m.en)}</p>` : m.from !== S.me.id && !looksEnglish(m.text) ? `<button class="kb sm" data-tr="${S.chat.indexOf(m)}" style="justify-self:start">Translate to English</button>` : ""}</div>`).join("") : `<p class="km-muted">Messages are seen by everyone in the meeting and are not saved after it ends.</p>`}</div>
      <form id="cf"><input class="input" id="ci" maxlength="2000" placeholder="Message everyone" autocomplete="off" aria-label="Message"><button class="kb primary sm" aria-label="Send">${ic("send")}</button></form>`;
    const b = $("#cb"); b.scrollTop = b.scrollHeight;
    $$("[data-tr]", s).forEach((x) => (x.onclick = async () => { x.disabled = true; x.textContent = "Translating…"; const m = S.chat[+x.dataset.tr]; try { m.en = (await api(`/api/translate/${room}`, { method: "POST", body: JSON.stringify({ text: m.text }) })).en || "(no translation)"; } catch (e) { m.en = e.message; } renderPanel(); }));
    $("#cf").onsubmit = (e) => { e.preventDefault(); const v = $("#ci").value.trim(); if (v) { send({ t: "chat", text: v }); $("#ci").value = ""; } };
    $("#ci").focus();
  } else if (S.panel === "people") {
    const ppl = [{ id: S.me.id, name: S.name + " (you)", role: S.me.role, mic: S.micOn, hand: S.hand, me: true, av: S.avatar.on, vc: voiceOn() }, ...[...S.peers.values()].map((x) => x.info)];
    s.innerHTML = head(`People (${ppl.length})`) + `<div class="body">
      ${isHost() && S.lobby.length ? `<div class="lobbybox"><b>Waiting to join (${S.lobby.length})</b>${S.lobby.map((l) => `<div class="person"><div class="who"><b>${esc(l.name)}</b>${l.email ? `<small>${esc(l.email)}</small>` : ""}${l.note === "removed" ? `<small>Removed from this meeting earlier</small>` : ""}</div><div class="acts"><button class="kb sm primary" data-admit="${l.id}">Admit</button><button class="kb sm" data-deny="${l.id}">Deny</button></div></div>`).join("")}${S.lobby.length > 1 ? `<button class="kb sm" id="admitall">Admit everyone</button>` : ""}</div>` : ""}
      ${ppl.map((p) => `<div class="person"><span class="av" style="width:34px;height:34px;border-radius:50%;background:#17807E;display:grid;place-items:center;font-weight:700;flex:none">${esc(initials(p.name))}</span><div class="who"><b>${esc(p.name)}</b><small>${p.role === "host" ? "Host" : p.role === "guest" ? "Guest" : "Kayak"}${p.hand ? " · ✋" : ""}${S.br?.open ? ` · ${esc(roomName(p.me ? S.me.br : p.br))}` : ""}${p.av ? " · Avatar" : ""}${p.vc ? " · Voice changed" : ""}</small></div>
        <span aria-label="${p.mic ? "Microphone on" : "Muted"}">${ic(p.mic ? "mic" : "micOff")}</span>
        ${isHost() && !p.me ? `<div class="acts"><button class="kb sm" data-pm="${p.id}" aria-label="More for ${esc(p.name)}">${ic("more")}</button></div>` : ""}</div>`).join("")}
      <button class="kb sm" id="invite">${ic("copy")} Copy meeting address</button></div>`;
    $$("[data-admit]", s).forEach((b) => (b.onclick = () => send({ t: "admit", id: b.dataset.admit })));
    $$("[data-deny]", s).forEach((b) => (b.onclick = () => send({ t: "deny", id: b.dataset.deny })));
    $("#admitall") && ($("#admitall").onclick = () => send({ t: "admitAll" }));
    $$("[data-pm]", s).forEach((b) => (b.onclick = () => { const p = S.peers.get(b.dataset.pm)?.info; menu(b, [["Ask to unmute / mute", () => send({ t: "mute", id: p.id })], ...(p.role === "member" ? [["Make co-host", () => send({ t: "host", id: p.id })]] : []), ["Remove from meeting", () => send({ t: "remove", id: p.id })]]); }));
    $("#invite").onclick = () => { navigator.clipboard.writeText(location.origin + location.pathname).then(() => toast("Meeting address copied. People you invited join with their Meet by Kayak account; guests need the guest link.")).catch(() => toast(location.origin + location.pathname)); };
  } else if (S.panel === "transcript") {
    const langs = {}; for (const m of S.transcript) if (m.lang) langs[m.lang] = (langs[m.lang] || 0) + 1;
    s.innerHTML = head(`${ic("notes")} Notes.AI`) + `<div class="body" id="tb">
      <p class="capstat" id="capstat" role="status">${esc(capLine())}</p>
      <p class="km-muted" style="font-size:.85rem;margin:0">Every phrase is transcribed in the language it was spoken - Notes.AI detects it automatically, line by line, even when people switch languages.</p>
      ${Object.keys(langs).length ? `<div class="langs">${Object.entries(langs).sort((a, b) => b[1] - a[1]).map(([l, n]) => `<span class="lchip">${esc(langName(l))} · ${n}</span>`).join("")}</div>` : ""}
      <label class="row" style="display:grid;gap:4px;font-size:.9rem" for="ten">Show captions in<select class="input" id="ten" style="min-height:38px">${capOptions()}</select></label>
      ${S.transcript.length ? S.transcript.map((m) => `<p class="tline"><b>${esc(m.name)}</b> <span class="lchip sm" title="Detected language${m.conf != null ? ` · ${Math.round(m.conf * 100)}% sure` : ""}">${esc(langName(m.lang))}</span><br>${esc(capText(m) || m.text)}${capText(m) ? `<br><small class="km-muted">${esc(m.text)}</small>` : ""}</p>`).join("") : `<p class="km-muted">${S.room.captions ? "Waiting for someone to speak…" : isHost() ? "Turn on captions to start Notes.AI. Everyone will see a notice." : "Captions are off. The host can turn them on."}</p>`}
      ${isHost() ? `<button class="kb sm" id="notesdl">${ic("dl")} Download the transcript record</button><p class="km-muted" style="font-size:.8rem;margin:0">Time-stamped (UTC), with speaker, detected language and confidence, and a SHA-256 fingerprint logged by Kayak.</p>` : ""}</div>`;
    const b = $("#tb"); b.scrollTop = b.scrollHeight;
    $("#ten").onchange = (e) => setCapLang(e.target.value);
    $("#notesdl") && ($("#notesdl").onclick = downloadNotes);
  } else if (S.panel === "qa") renderQa(s, head);
  else if (S.panel === "rooms") renderRooms(s, head);
  $("#pclose").onclick = () => panel(S.panel);
}
// Languages a person can read captions and chat in (the shared list in langs.js).
const LANGS = Object.fromEntries(READ_IN.map((k) => [k, LANGUAGES[k]]));
const capOptions = () => `<option value="" ${!S.capLang ? "selected" : ""}>As spoken (no translation)</option>` + Object.entries(LANGS).map(([k, v]) => `<option value="${k}" ${S.capLang === k ? "selected" : ""}>${v}</option>`).join("");
const langName = (l) => LANGUAGES[l] || (l ? l.toUpperCase() : "translated");
const looksEnglish = (t) => /^[\x00-\x7F\u2018-\u201D\u2026\u20B9]*$/.test(t) && !/\b(hai|nahi|kya|aap|merci|bonjour|gracias|danke)\b/i.test(t);
function setCapLang(lang) {
  S.capLang = LANGS[lang] ? lang : "";
  try { localStorage.setItem("km:caplang", S.capLang); } catch {}
  for (const m of S.transcript) m.tr = null;
  for (const m of S.transcript.slice(-30)) translateCaption(m); // recent lines only, to stay within the translation rate limit
  drawCaptions(); renderPanel(); bar();
  toast(S.capLang ? `Captions and chat now show in ${LANGS[S.capLang]}, with what was said underneath.` : "Captions show exactly what was said.");
}
const linkify = (h) => h.replace(/(https:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');

// ---------------------------------------------------------------- captions: my own voice, transcribed on Kayak's servers
// What captions are doing for THIS person, shown in the pill and the Notes.AI panel, so a fault is never silent.
const CAP = { state: "off", msg: "", told: "" };
function capStatus(state, msg = "", code = "") {
  CAP.state = state; CAP.msg = msg;
  const pill = $("#cappill"), txt = $("#captxt");
  if (txt) txt.textContent = state === "error" ? "Captions: not working" : state === "blocked" ? "Captions: tap to start" : state === "nomic" ? "Captions on · your mic is off" : "Captions on";
  if (pill) { pill.classList.toggle("warn", state === "error" || state === "blocked"); pill.title = msg; }
  // Tell the person once per kind of fault, not on every phrase.
  if ((state === "error" || state === "blocked") && CAP.told !== (code || state)) { CAP.told = code || state; toast(msg, "warn", 9000); }
  if (state === "ok") CAP.told = "";
  if (S.panel === "transcript") { const el = $("#capstat"); if (el) el.textContent = capLine(); }
}
const capLine = () => !S.room.captions ? (isHost() ? "Captions are off. Turn them on with the Captions button; everyone is told." : "Captions are off. Only the host can turn them on.")
  : CAP.state === "error" || CAP.state === "blocked" ? CAP.msg
  : CAP.state === "nomic" ? "Captions are on. Your microphone is off or unavailable, so your own speech is not being captioned."
  : CAP.state === "ok" ? "Captions are on and working: your speech is being transcribed." : "Captions are on. Listening for speech…";
async function startCaptions() {
  const mic = rawMic();
  if (S.cap) return;
  if (!mic) return capStatus("nomic");
  if (!window.AudioWorkletNode) return capStatus("error", "This browser cannot capture speech for captions. Use Chrome, Edge or the Meet desktop app.", "nosupport");
  try {
    const ac = new AudioContext();
    // Safari and iPhone keep audio processing paused until the person taps the page.
    if (ac.state === "suspended") await ac.resume().catch(() => {});
    if (ac.state !== "running") {
      capStatus("blocked", "Captions are on, but this browser holds your microphone until you tap the page. Tap anywhere to start captions.");
      const wake = () => ac.resume().then(() => { if (ac.state === "running") { removeEventListener("pointerdown", wake); capStatus("listening"); } }).catch(() => {});
      addEventListener("pointerdown", wake);
    } else capStatus(S.micOn ? "listening" : "nomic");
    await ac.audioWorklet.addModule("/assets/capture-worklet.js");
    const node = new AudioWorkletNode(ac, "kayak-capture");
    ac.createMediaStreamSource(new MediaStream([mic])).connect(node); // your real voice, even with the voice changer on
    // Each piece of speech sent is named: this run of captions (st) and the piece's number in it (seq). The
    // server signs that with the words, so a piece that is sent or handed in twice is written once.
    const cap = { ac, node, buf: [], voiced: 0, silent: 0, paused: !S.micOn, busy: 0, st: crypto.randomUUID().replace(/-/g, "").slice(0, 16), seq: 0 };
    node.port.onmessage = ({ data }) => {
      if (cap.paused) { cap.buf = []; cap.voiced = 0; return; }
      let s = 0; for (const v of data) s += v * v;
      const rms = Math.sqrt(s / data.length);
      const speaking = rms > 0.012;
      if (speaking) { cap.voiced++; cap.silent = 0; } else cap.silent++;
      if (cap.voiced || speaking) cap.buf.push(data);
      const secs = cap.buf.length * 0.1;
      if ((cap.voiced >= 4 && cap.silent >= 6) || secs >= 10) flushCaption(cap);
      else if (!cap.voiced && cap.buf.length > 5) cap.buf = [];
    };
    S.cap = cap;
  } catch (e) { console.warn("captions", e); capStatus("error", `Captions couldn't start on this browser (${e?.message || e}). Run the self-test at ${location.host}/selftest.`, "start"); }
}
async function flushCaption(cap) {
  const chunks = cap.buf; cap.buf = []; cap.voiced = 0; cap.silent = 0;
  if (chunks.length < 6 || cap.busy > 2) return;
  const seq = ++cap.seq, ended = performance.now();
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const pcm = new Int16Array(n); let o = 0;
  for (const c of chunks) for (const v of c) pcm[o++] = Math.max(-1, Math.min(1, v)) * 0x7fff;
  const wav = new ArrayBuffer(44 + pcm.byteLength), d = new DataView(wav);
  const str = (p, s) => [...s].forEach((ch, i) => d.setUint8(p + i, ch.charCodeAt(0)));
  str(0, "RIFF"); d.setUint32(4, 36 + pcm.byteLength, true); str(8, "WAVE"); str(12, "fmt "); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
  d.setUint32(24, 16000, true); d.setUint32(28, 32000, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); str(36, "data"); d.setUint32(40, pcm.byteLength, true);
  new Int16Array(wav, 44).set(pcm);
  cap.busy++;
  try {
    // `age` is how long ago the piece ended, so the server can place it by when it was spoken on its own clock.
    const r = await api(`/api/transcribe/${room}?st=${cap.st}&seq=${seq}&age=${Math.round(performance.now() - ended)}${S.myLang ? `&hint=${S.myLang}` : ""}`, { method: "POST", body: new Blob([wav], { type: "audio/wav" }) });
    if (r.lang && (r.conf == null || r.conf >= 0.7)) S.myLang = r.lang;
    // The receipt (sig) is what lets the room show this line and write it to the transcript. It covers the
    // piece of speech as well (st, seq, at), which goes back to the room exactly as the server gave it.
    if (r.text) send({ t: "caption", text: r.text, en: r.en || null, lang: r.lang || null, conf: r.conf ?? null, exp: r.exp, sig: r.sig, st: r.st, seq: r.seq, at: r.at });
    capStatus("ok");
  }
  catch (e) {
    console.warn("captions", e);
    capStatus("error", e?.status === 429 ? "Captions are being sent too quickly from this device and were paused for a moment." : e?.status === 401 ? "Your invitation has expired, so your speech is no longer captioned. Open the meeting link again." : (e?.message && e.code ? e.message : `Your speech could not be transcribed (${e?.message || "no answer from Kayak's servers"}).`), e?.code || String(e?.status || "net"));
  } finally { cap.busy--; }
}
// The transcript reads in the order things were said, which is not always the order lines arrive in.
function placeLine(m) { let i = S.transcript.length; while (i && S.transcript[i - 1].at > m.at) i--; S.transcript.splice(i, 0, m); }
function stopCaptions() { CAP.state = "off"; CAP.msg = ""; CAP.told = ""; if (!S.cap) return; try { S.cap.node.disconnect(); S.cap.ac.close(); } catch {} S.cap = null; }

// ---------------------------------------------------------------- recording (host): composed in the browser, stored in Kayak's R2
// The recorder hands over what it has made every couple of seconds. Two things then go to Kayak's storage
// side by side. Parts of exactly rec.PART bytes, because storage joins only equal parts (the last part is
// whatever is left). And, ahead of them, checkpoints: the bytes of the part that is still filling. If this
// browser vanishes, the server closes the recording from the parts and the checkpoints it holds, so only
// the last few seconds can be lost. What waits here for upload is limited (rec.maxHeld).
const MiB = 1024 * 1024;
// WebM where the browser can record it (Chrome, Edge, Firefox), MP4 where it can't (Safari).
const REC_TYPES = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4"];
const REC_NONE = "This browser can't record a meeting. Use a current version of Chrome, Edge, Firefox or Safari.";
const REC_TRIES = 12; // more attempts at one upload once the recorder has stopped (about two and a half minutes)
let recKind;
/** The type this browser's recorder will be asked for, or "" when it can record none of them. */
const recType = () => (recKind ??= (() => { try { return window.MediaRecorder ? REC_TYPES.find((m) => MediaRecorder.isTypeSupported(m)) || "" : ""; } catch { return ""; } })());
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const clockOf = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const mb = (n) => `${(Math.max(0, n) / MiB).toFixed(1)} MB`;
const sha256 = async (blob) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].map((b) => b.toString(16).padStart(2, "0")).join("");

async function startRecording() {
  if (S.rec || S.recStarting) return;
  if (closedMeeting()) return void toast(CLOSED_NOTE, "warn", 7000);
  if (!recType()) return void toast(REC_NONE, "warn", 9000);
  S.recStarting = true;
  let rec = null;
  try {
    const W = 1280, H = 720;
    const canvas = Object.assign(document.createElement("canvas"), { width: W, height: H });
    const g = canvas.getContext("2d");
    const ac = new AudioContext(); const dest = ac.createMediaStreamDestination();
    const added = new Set();
    // chunks: what the recorder has handed over and may still have to be sent; chunks[0] starts at byte `base`
    // of the recording. total: bytes recorded. done: whole parts the server has. ck: how far (in bytes from the
    // start) the server holds the recording, parts and checkpoints together. marks: bytes against time.
    rec = { id: "", PART: 5 * MiB, maxHeld: 60 * MiB, chunks: [], base: 0, total: 0, marks: [], done: 0, ck: 0, trouble: 0, tries: 0, tiles: () => [], ac, dest,
      addStream(st) { const t = st?.getAudioTracks()[0]; if (!t || added.has(t.id)) return; added.add(t.id); try { ac.createMediaStreamSource(new MediaStream([t])).connect(dest); } catch {} } };
    rec.addStream(S.local); for (const st of S.screens) rec.addStream(st);
    for (const x of S.peers.values()) { rec.addStream(x.streams.cam); for (const st of Object.values(x.streams.screens)) rec.addStream(st); }
    const logo = new Image(); logo.src = "/_shared/logos/MeetByKayak_Logo_Reversed.svg";
    const draw = () => {
      g.fillStyle = "#06171E"; g.fillRect(0, 0, W, H);
      const ts = rec.tiles(); const spot = $("#grid")?.classList.contains("spot");
      const place = (t, x, y, w, h) => {
        const v = t.querySelector("video");
        if (v && v.style.visibility !== "hidden" && v.videoWidth) { const r2 = Math.min(w / v.videoWidth, h / v.videoHeight); const vw = v.videoWidth * r2, vh = v.videoHeight * r2; g.drawImage(v, x + (w - vw) / 2, y + (h - vh) / 2, vw, vh); }
        else { g.fillStyle = "#0F2E3B"; g.fillRect(x, y, w, h); g.fillStyle = "#17807E"; g.beginPath(); g.arc(x + w / 2, y + h / 2, Math.min(w, h) / 6, 0, 7); g.fill(); g.fillStyle = "#fff"; g.font = `bold ${Math.round(Math.min(w, h) / 8)}px Archivo, Arial`; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(t.querySelector(".av span")?.textContent || "", x + w / 2, y + h / 2); }
        g.fillStyle = "#06171Ecc"; g.fillRect(x + 6, y + h - 28, Math.min(w - 12, 260), 22); g.fillStyle = "#fff"; g.font = "13px Archivo, Arial"; g.textAlign = "left"; g.textBaseline = "middle"; g.fillText((t.querySelector(".name b")?.textContent || "").slice(0, 36), x + 12, y + h - 17);
      };
      if (spot && ts.length) { place(ts[0], 0, 0, W, H - 150); ts.slice(1, 6).forEach((t, i) => place(t, 8 + i * 254, H - 142, 246, 138)); }
      else { const n = Math.max(1, ts.length), cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols), w = W / cols, h = H / rows; ts.forEach((t, i) => place(t, (i % cols) * w + 3, Math.floor(i / cols) * h + 3, w - 6, h - 6)); }
      if (S.captions.length) { const c = S.captions[S.captions.length - 1]; g.font = "22px Archivo, Arial"; const line = `${c.name}: ${capText(c) || c.text}`.slice(0, 110); const tw = g.measureText(line).width; g.fillStyle = "#000000cc"; g.fillRect((W - tw) / 2 - 12, H - 60, tw + 24, 36); g.fillStyle = "#fff"; g.textAlign = "center"; g.fillText(line, W / 2, H - 42); }
      if (logo.complete) g.drawImage(logo, W - 170, 12, 156, 42);
    };
    rec.timer = setInterval(draw, 1000 / 20);
    rec.stream = new MediaStream([...canvas.captureStream(20).getVideoTracks(), ...dest.stream.getAudioTracks()]);
    rec.mr = new MediaRecorder(rec.stream, { mimeType: recType(), videoBitsPerSecond: 1_500_000, audioBitsPerSecond: 96_000 });
    // The server names the file after the type the recorder itself reports, and checks the first bytes against it.
    const r = await api(`/api/rec/${room}/start`, { method: "POST", body: JSON.stringify({ mime: rec.mr.mimeType || recType() }) });
    Object.assign(rec, { id: r.id, PART: r.partSize || rec.PART, maxHeld: r.maxHeld || rec.maxHeld, tail: !!r.checkpoints && !!crypto.subtle });
    rec.mr.ondataavailable = (e) => recData(rec, e.data);
    rec.t0 = performance.now();
    rec.mr.start(r.sliceMs || 4000);
    rec.tick = setInterval(recStatus, 1000);
    try { sessionStorage.setItem("km:rec:" + room, rec.id); } catch {}
    S.rec = rec;
    render();
    send({ t: "room", recording: true, rec: rec.id });
  } catch (e) { if (rec) recTidy(rec); toast(e.message || "Recording couldn't start.", "warn"); }
  S.recStarting = false;
}

/** The recorder handed over more of the recording. */
function recData(rec, blob) {
  if (!blob.size) return;
  rec.chunks.push(blob); rec.total += blob.size;
  rec.marks.push({ end: rec.total, t: performance.now() - rec.t0 });
  // This browser holds a recording only until it is uploaded. When uploads have fallen too far behind,
  // recording stops while everything recorded so far can still be sent.
  if (S.rec === rec && !rec.capped && rec.total - rec.done * rec.PART >= rec.maxHeld) {
    rec.capped = true;
    toast(`Recording has stopped: ${mb(rec.total - Math.max(rec.done * rec.PART, rec.ck))} are waiting to be uploaded, and this browser can't hold more. What is saved is kept, and the rest is still being sent. Check your connection.`, "warn", 0);
    stopRecording();
  }
  recParts(rec); recTail(rec);
}
const recSlice = (rec, from, to) => new Blob(rec.chunks).slice(from - rec.base, to - rec.base);
/** How much of the recording, in time, lies within its first `bytes` bytes. */
const recSavedMs = (rec, bytes) => { for (let i = rec.marks.length - 1; i >= 0; i--) if (rec.marks[i].end <= bytes) return rec.marks[i].t; return 0; };

// Whole parts, one at a time and in order: a recording with a hole in it does not play.
function recParts(rec) { return (rec.sending = (rec.sending || Promise.resolve()).then(() => recPartsRun(rec)).catch(() => {})); }
async function recPartsRun(rec) {
  for (;;) {
    if (rec.dead || rec.gaveUp || rec.sentLast) return;
    const from = rec.done * rec.PART, have = rec.total - from, last = !!rec.stopped && have < rec.PART;
    if (have <= 0 || (have < rec.PART && !last)) return;
    const n = rec.done + 1;
    const out = await recPut(rec, `/api/rec/${room}/${rec.id}/${n}${last ? "?last=1" : ""}`, recSlice(rec, from, from + (last ? have : rec.PART)), (st) => st.next > n);
    if (!out) return;
    rec.done = n; rec.sentLast = last; rec.ck = Math.max(rec.ck, Math.min(rec.total, n * rec.PART));
    // The server has the part, so this browser lets go of it.
    const all = new Blob(rec.chunks), cut = Math.min(rec.total, n * rec.PART) - rec.base;
    rec.chunks = all.size > cut ? [all.slice(cut)] : []; rec.base += cut;
    recStatus();
  }
}
// Checkpoints: whatever of the unfinished part the server does not hold yet, after every handover. They wait
// when whole parts are queuing (those come first on a slow connection), and once the recorder has stopped.
function recTail(rec) {
  if (!rec.tail || rec.tailing) return;
  rec.tailing = true;
  recTailRun(rec).catch(() => {}).finally(() => { rec.tailing = false; recStatus(); });
}
async function recTailRun(rec) {
  for (let turn = 0; turn < 40; turn++) {
    if (rec.dead || rec.stopped || rec.total - rec.done * rec.PART >= 2 * rec.PART) return;
    const from = Math.max(rec.ck, rec.done * rec.PART);
    if (from >= rec.total) return;
    const part = Math.floor(from / rec.PART) + 1, end = Math.min(rec.total, part * rec.PART);
    if (part > rec.done + 2) return; // checkpoints run at most one whole part ahead of the uploaded parts
    const out = await recPut(rec, `/api/rec/${room}/${rec.id}/tail/${part}/${from % rec.PART}`, recSlice(rec, from, end), (st) => st.held >= end, true);
    if (!out) return;
    if (out.sync) {
      // The server's copy ends somewhere else: carry on from there. (The same place means it is waiting for a part.)
      const at = Math.min(rec.total, Math.max(Number(out.sync.held) || 0, rec.done * rec.PART));
      if (at === from) return;
      rec.ck = at; continue;
    }
    rec.ck = Math.max(rec.ck, end);
  }
}
/**
 * Sends one part or one checkpoint until the server has it. After a failure it waits 1, 2, 4, 8 and then
 * 15 seconds between attempts, and first asks the server what it holds (`has`), because it may be the
 * answer that was lost and not the upload. While recording, the limit on what this browser may hold ends
 * the attempts; after that, REC_TRIES more are made. Returns null when the upload will not happen.
 */
async function recPut(rec, path, blob, has, checkpoint = false) {
  const sum = crypto.subtle ? await sha256(blob) : "";
  for (let i = 0; ; i++) {
    if (rec.dead || (checkpoint && rec.stopped)) return null;
    const r = await fetch(path, { method: "PUT", headers: { "X-Meet-Token": token || "", ...(sum ? { "X-Rec-Sha256": sum } : {}) }, body: blob }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (r?.ok) { rec.trouble = 0; return j; }
    if (r?.status === 404 && j.code === "rec_closed") { recClosed(rec); return null; }
    if (r?.status === 409 && j.code === "rec_sync") return { sync: j };
    // A refusal that sending again won't change (a damaged upload, code rec_sum, is sent again).
    if (r && r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429 && j.code !== "rec_sum") { recRefused(rec, j.error || `The server refused part of the recording (${r.status}).`); return null; }
    rec.trouble = i + 1; recStatus();
    if (rec.stopped && ++rec.tries > REC_TRIES) { rec.gaveUp = true; return null; }
    await wait(Math.min(1000 * 2 ** i, 15000));
    const st = await api(`/api/rec/${room}/${rec.id}/state`).catch(() => null);
    if (st && st.status !== "recording") { recClosed(rec, st); return null; }
    if (st && has(st)) { rec.trouble = 0; return {}; }
  }
}
/** The server closed this recording while this page could not reach it (it does, a few minutes after losing the host). */
async function recClosed(rec, st) {
  if (rec.closed) return;
  rec.closed = rec.dead = true;
  st ||= await api(`/api/rec/${room}/${rec.id}/state`).catch(() => null);
  toast(`This recording was closed while you were disconnected. ${st?.status === "ready" ? `It is saved up to ${clockOf(recSavedMs(rec, st.size))}.` : "What was uploaded until then is kept."} Start a new recording to carry on.`, "warn", 0);
  if (S.rec === rec) stopRecording();
}
function recRefused(rec, why) {
  if (rec.dead) return;
  rec.dead = true; rec.refused = why;
  if (S.rec === rec) stopRecording();
}
/** What the host sees beside "Recording": how far the recording is safe on Kayak's side, or what is in the way. */
function recStatus() {
  const el = $("#recstat"), rec = S.rec;
  if (!el) return;
  if (!rec) { el.textContent = ""; return; }
  const held = Math.max(rec.done * rec.PART, rec.ck), waiting = `${mb(rec.total - held)} waiting`;
  const [what, how] = rec.trouble ? ["reconnecting, ", waiting] : rec.total - rec.done * rec.PART >= 2 * rec.PART ? ["uploading, ", waiting] : ["saved to ", clockOf(recSavedMs(rec, held))];
  el.innerHTML = `· <span class="hide-sm">${what}</span>${how}`;
  el.title = `Recording: ${what}${how}`;
}
function recTidy(rec) {
  clearInterval(rec.timer); clearInterval(rec.tick);
  rec.stream?.getTracks().forEach((t) => t.stop());
  try { rec.ac.close(); } catch {}
  rec.chunks = [];
  try { if (sessionStorage.getItem("km:rec:" + room) === rec.id) sessionStorage.removeItem("km:rec:" + room); } catch {}
}
// Stops the recording and saves it. Runs whenever recording must end: the host presses Stop or leaves, the
// meeting is ended for everyone, the connection is lost for good, or uploads fell too far behind. Safe to
// call twice. The host is told what was saved, and exactly what was not.
async function stopRecording() {
  const rec = S.rec; if (!rec) return;
  S.rec = null; S.saving.add(rec); bar(); recStatus();
  send({ t: "room", recording: false });
  const length = performance.now() - rec.t0;
  await new Promise((ok) => { const t = setTimeout(ok, 4000); rec.mr.onstop = () => { clearTimeout(t); ok(); }; try { rec.mr.stop(); } catch { ok(); } });
  clearInterval(rec.timer); clearInterval(rec.tick);
  rec.stopped = true;
  const busy = rec.closed ? null : toast("Saving the recording…", "", 0);
  const tick = setInterval(() => { if (busy) busy.firstChild.textContent = rec.trouble ? `Saving the recording: reconnecting, ${mb(rec.total - Math.max(rec.done * rec.PART, rec.ck))} waiting…` : "Saving the recording…"; }, 1000);
  await recParts(rec); // whatever is left goes up; the remainder is the last part
  let out = null, err = null;
  if (!rec.closed) try { out = await recFinish(rec); } catch (e) { err = e; }
  clearInterval(tick); busy?.remove();
  if (!rec.closed) recSay(rec, out, err, length);
  S.saving.delete(rec);
  recTidy(rec);
}
/** Asks the server to close the recording. Asking again is harmless, so no answer, a busy server or a
 *  storage fault is asked about again (five more times); a plain refusal is the answer. */
async function recFinish(rec) {
  for (let i = 0; ; i++) {
    try { return await api(`/api/rec/${room}/${rec.id}/finish`, { method: "POST", body: JSON.stringify({ bytes: rec.total }) }); }
    catch (e) {
      if (i >= 5 || (e.status && e.status < 500 && e.code !== "rec_busy")) throw e;
      await wait(Math.min(1000 * 2 ** i, 15000));
    }
  }
}
function recSay(rec, out, err, length) {
  const where = "Find it in Kayak Meet on the internal portal.", why = rec.refused ? ` ${rec.refused}` : "";
  const held = Math.max(rec.done * rec.PART, rec.ck);
  if (!out && !err?.status) return void toast(`This browser could not reach Kayak to close the recording. It is saved up to ${clockOf(recSavedMs(rec, held))} of ${clockOf(length)}, and Kayak closes it with that within a few minutes.${why}`, "warn", 0);
  if (!out) return void toast(`The recording was NOT saved. ${err.message}${why}`, "warn", 0);
  if (out.status === "empty") return void toast(`The recording was NOT saved: none of it reached Kayak.${why}`, "warn", 0);
  if (out.complete) return void toast(`Recording saved (${clockOf(length)}, ${mb(out.size)}). ${where}`, "", 8000);
  const got = recSavedMs(rec, out.size);
  toast(`Recording saved up to ${clockOf(got)} of ${clockOf(length)}. The last ${Math.max(1, Math.round((length - got) / 1000))} seconds could not be uploaded.${why} ${where}`, "warn", 0);
}
// A page that was reloaded while recording has lost its recorder, and a new recorder cannot add to the old
// file. So the recording it was making is closed with what Kayak holds, and the host is told. (Bytes still
// arriving mean another tab is making that recording: it is left alone.)
async function recRecover() {
  let id = "";
  try { id = sessionStorage.getItem("km:rec:" + room) || ""; sessionStorage.removeItem("km:rec:" + room); } catch {}
  for (let i = 0; id && i < 12; i++) {
    let st = null;
    try { st = await api(`/api/rec/${room}/${id}/state`); } catch (e) { if (e.status) return; } // not found, or not ours to close
    let out = st && st.status !== "recording" ? st : null;
    if (st && !out && st.idleMs >= 10000) out = await api(`/api/rec/${room}/${id}/finish`, { method: "POST", body: "{}" }).catch(() => null);
    if (out) return void toast(out.status === "ready" ? `The recording you were making stopped when this page was reloaded. It is saved (${mb(out.size)}); the last few seconds may be missing. Press Record to start a new one.`
      : out.status === "empty" ? "The recording you were making stopped when this page was reloaded, before any of it was saved. Press Record to start again."
      : "The recording you were making stopped when this page was reloaded, and it could not be saved. Tell your Kayak administrator.", "warn", 0);
    await wait(3000);
  }
}

// ---------------------------------------------------------------- connection quality
// Data received through Cloudflare's TURN relay and Realtime SFU, reported to the room every 20 seconds
// for Kayak's monthly usage limits. Running totals, so connections that close still count.
S.usage = { turn: 0, sfu: 0, last: new Map(), sent: 0 };
function countUsage(pc, st, kind) {
  const cand = new Map(); st.forEach((r) => { if (r.type === "local-candidate" || r.type === "remote-candidate") cand.set(r.id, r.candidateType); });
  st.forEach((r) => {
    if (r.type !== "candidate-pair" || !r.bytesReceived) return;
    const relayed = cand.get(r.localCandidateId) === "relay" || cand.get(r.remoteCandidateId) === "relay";
    if (kind === "turn" && !relayed) return;
    const key = kind + ":" + r.id, last = S.usage.last.get(key) || 0;
    if (r.bytesReceived > last) { S.usage[kind] += r.bytesReceived - last; S.usage.last.set(key, r.bytesReceived); }
  });
}
function turnStop() {
  // Stop using the relay: reconnect directly (STUN only). People behind strict firewalls may lose video.
  S.ice = [{ urls: ["stun:stun.cloudflare.com:3478"] }]; S.relay = false; S.iceAt = Date.now();
  for (const x of S.peers.values()) { x.relayOnly = false; if (x.pc) { try { x.pc.setConfiguration(pcConfig(x)); x.pc.restartIce(); } catch {} } }
  toast("Kayak's monthly relay allowance has been used, so this call now connects directly. If someone drops out, their network is blocking direct calls.", "warn", 12000);
}
async function pollStats() {
  try { if (S.sfu?.pc) countUsage(S.sfu.pc, await S.sfu.pc.getStats(), "sfu"); } catch {}
  if (Date.now() - S.usage.sent > 20000) { S.usage.sent = Date.now(); send({ t: "usage", turn: Math.round(S.usage.turn), sfu: Math.round(S.usage.sfu) }); }
  for (const x of S.peers.values()) {
    if (!x.pc || x.w.cls !== "up") continue; // nothing to measure on a connection that is not up
    try {
      const pc = x.pc, st = await pc.getStats();
      if (x.pc !== pc) continue;
      if (S.relay) countUsage(pc, st, "turn");
      let rtt = null, lost = 0, recv = 0, room = null;
      st.forEach((r) => {
        if (r.type === "candidate-pair" && r.nominated && r.currentRoundTripTime != null) { rtt = r.currentRoundTripTime * 1000; if (r.availableOutgoingBitrate != null) room = r.availableOutgoingBitrate / 1000; }
        if (r.type === "inbound-rtp" && r.kind === "video") { lost += r.packetsLost || 0; recv += r.packetsReceived || 0; }
      });
      x.kbps = room; // room to send to this person: the watchdog pauses camera video when there is next to none
      const loss = recv ? lost / (lost + recv) : 0;
      const q = (rtt != null && rtt > 400) || loss > 0.08 ? "poor" : (rtt != null && rtt > 200) || loss > 0.03 ? "fair" : "good";
      if (q !== x.quality) { x.quality = q; render(); }
      if (rtt != null) S.stats.rtt.push(rtt);
      S.stats.loss.push(loss);
    } catch {}
  }
  S.stats.rtt = S.stats.rtt.slice(-200); S.stats.loss = S.stats.loss.slice(-200);
}
function showStats() {
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  toast(`Connected to ${S.peers.size} ${S.peers.size === 1 ? "person" : "people"} directly${S.relay ? " (relay available for strict networks)" : ""}. Average delay ${Math.round(avg(S.stats.rtt))} ms, video loss ${(avg(S.stats.loss) * 100).toFixed(1)}%. All media is encrypted.`, "", 9000);
}

// ---------------------------------------------------------------- leaving and feedback
async function leave() {
  S.leaving = true;
  await pollStats().catch(() => {}); send({ t: "usage", turn: Math.round(S.usage.turn), sfu: Math.round(S.usage.sfu) });
  if (S.rec) await stopRecording();
  S.ws?.close(1000);
  cleanup();
  endScreen("You left the meeting.");
}
function cleanup() {
  // The watchdog stops with the meeting: its timer, a reconnection waiting its turn, and its listeners.
  clearInterval(S.tick); clearTimeout(S.retryTimer); S.retryTimer = null;
  window.removeEventListener("offline", netOffline); window.removeEventListener("online", netOnline); document.removeEventListener("click", retryClick);
  S.offToast?.remove(); S.offToast = null;
  try { stopCamTracks(); } catch {}
  try { stopVoice(); } catch {}
  try { S.sfu?.pc.close(); } catch {}
  S.ended = S.ended || S.leaving; deskState();
  stopCaptions();
  for (const id of [...S.peers.keys()]) dropPeer(id);
  S.local?.getTracks().forEach((t) => t.stop());
  S.screens.forEach((st) => st.getTracks().forEach((t) => t.stop()));
  $(".menu")?.remove();
}

function endScreen(msg) {
  const fb = { overall: 0, audio: 0, video: 0, ease: 0, issues: [] };
  const stars = (k, label) => `<div class="field"><label>${label}</label><div class="stars" data-k="${k}">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}" aria-label="${n} of 5">★</button>`).join("")}</div></div>`;
  const ISSUES = ["Audio cut out", "Echo or noise", "Video froze", "Couldn't share screen", "Hard to join", "Captions were wrong", "Other"];
  app.innerHTML = `<div class="end"><div class="km-center" style="max-width:620px">
    <img src="/_shared/logos/MeetByKayak_Logo_Reversed.svg" alt="Meet by Kayak" style="width:220px">
    <h1 style="font:800 1.6rem var(--display);margin:0">${esc(msg)}</h1>
    <form id="fb" class="pre-side" style="text-align:left;width:100%">
      <p class="km-muted">How was this meeting? Your answers help Meet by Kayak improve. Every change is reviewed by Kayak before it goes live.</p>
      ${stars("overall", "Overall")}${stars("audio", "Sound")}${stars("video", "Video")}${stars("ease", "Ease of use")}
      <div class="field"><label>Anything go wrong?</label><div class="chips">${ISSUES.map((i) => `<button type="button" class="chip" data-i="${esc(i)}">${esc(i)}</button>`).join("")}</div></div>
      <div class="field"><label for="fc">Tell us more (optional)</label><textarea class="input" id="fc" rows="3" maxlength="2000" style="padding:10px"></textarea></div>
      <div style="display:flex;gap:10px;flex-wrap:wrap"><button class="kb primary">Send feedback</button><button class="kb" type="button" id="rejoin">Rejoin</button>${token ? "" : `<a class="kb" href="/app">Back to workspace</a>`}${isHost() && !closedMeeting() ? `<button class="kb" type="button" id="mins">Write the minutes</button><button class="kb" type="button" id="notesdl2">Notes.AI record</button>` : ""}</div>
    </form><div id="minbox">${closedMeeting() ? `<p class="note">${esc(CLOSED_NOTE)}</p>` : ""}</div></div></div>`;
  $$(".stars").forEach((s) => s.addEventListener("click", (e) => { const b = e.target.closest("[data-n]"); if (!b) return; fb[s.dataset.k] = +b.dataset.n; $$("button", s).forEach((x) => x.classList.toggle("on", +x.dataset.n <= fb[s.dataset.k])); }));
  $$(".chip").forEach((c) => (c.onclick = () => { c.classList.toggle("on"); fb.issues = $$(".chip.on").map((x) => x.dataset.i); }));
  $("#rejoin").onclick = () => location.reload();
  $("#notesdl2") && ($("#notesdl2").onclick = downloadNotes);
  $("#mins") && ($("#mins").onclick = async (e) => {
    e.target.disabled = true; e.target.textContent = "Writing…";
    try { const r = await api(`/api/minutes/${room}`, { method: "POST" }); $("#minbox").innerHTML = r.summary ? `<h2 style="font:700 1.1rem var(--sans)">Minutes</h2><div class="minutes">${esc(r.summary)}</div><p class="km-small">Saved with the meeting in your workspace. Check before sharing.</p>` : `<p class="note">${esc(r.error)}</p>`; }
    catch (x) { $("#minbox").innerHTML = `<p class="note">${esc(x.message)}</p>`; }
    e.target.textContent = "Write the minutes"; e.target.disabled = false;
  });
  $("#fb").onsubmit = async (e) => {
    e.preventDefault();
    if (!fb.overall) return toast("Choose an overall rating first.");
    const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
    try {
      await api(`/api/feedback/${room}`, { method: "POST", body: JSON.stringify({ ...fb, comment: $("#fc").value.trim(), name: S.name, stats: { rttMs: avg(S.stats.rtt), lossPct: S.stats.loss.length ? +(avg(S.stats.loss.map((x) => x * 1000)) / 10).toFixed(1) : null, minutes: S.joinedAt ? Math.round((Date.now() - S.joinedAt) / 60000) : 0, browser: navigator.userAgent.slice(0, 120) } }) });
      $("#fb").innerHTML = `<p class="km-muted" style="text-align:center">Thank you. Your feedback has been recorded.</p>`;
    } catch (x) { toast(x.message); }
  };
}

// ---------------------------------------------------------------- breakout rooms
// The host splits the meeting into rooms. People only connect to, see, hear and chat with their own
// room; the server enforces it too. Rooms can close on a timer, always with a 30-second warning.
const roomName = (key) => (key ? S.br?.rooms.find((r) => r.key === key)?.name || "a breakout room" : "the main room");
function movedRoom(before) {
  regroup();
  const now = S.me.br || null;
  if (now) toast(`You're now in ${roomName(now)}.`, "", 6000);
  else if (before) toast("You're back in the main room.", "", 6000);
}
function brNotify(was) {
  const b = S.br;
  if (b?.open && !was?.open && !isHost() && !S.me.br) toast(b.self ? "Breakout rooms are open. Choose a room from More → Choose a breakout room." : "Breakout rooms are open. The host will move you shortly.", "", 9000);
  if (b?.closingAt && !was?.closingAt) toast(`Breakout rooms close in ${Math.round((b.closingAt - Date.now()) / 1000)} seconds. Everyone returns to the main room.`, "warn", 12000);
  if (was?.open && !b?.open && isHost()) toast("Breakout rooms are closed. Everyone is back in the main room.");
}
const mmss = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
function drawBrBanner() {
  const stage = $(".stage"); if (!stage) return;
  let el = $("#brb");
  const b = S.br, mine = S.me?.br || null;
  if (!b?.open || (!mine && !b.closingAt && !isHost())) { el?.remove(); return; }
  if (!el) { el = document.createElement("div"); el.id = "brb"; el.className = "br-banner"; stage.prepend(el); clearInterval(S.brTick); S.brTick = setInterval(drawBrBanner, 1000); }
  const until = b.closingAt || b.endsAt;
  el.innerHTML = `${ic("rooms")}<b>${esc(mine ? roomName(mine) : "Main room")}</b>${until ? `<span>${b.closingAt ? "Closing in" : "Ends in"} ${mmss(until - Date.now())}</span>` : ""}
    ${mine && !isHost() ? `<button class="kb sm" id="brhelp">Ask for help</button>` : ""}${mine && (isHost() || b.self) ? `<button class="kb sm" id="brback">Back to main room</button>` : ""}`;
  $("#brhelp") && ($("#brhelp").onclick = () => send({ t: "brHelp" }));
  $("#brback") && ($("#brback").onclick = () => send({ t: "brMove", key: null }));
}
function renderRooms(s, head) {
  const b = S.br, people = [...S.peers.values()].map((x) => x.info).filter((p) => p.role !== "host");
  if (!isHost()) {
    s.innerHTML = head("Breakout rooms") + `<div class="body">${b?.open && b.self ? b.rooms.map((r) => `<div class="room-c"><b>${esc(r.name)}</b><small>${[...S.peers.values()].filter((x) => x.info.br === r.key).length} people</small><button class="kb sm ${S.me.br === r.key ? "" : "primary"}" data-pick="${r.key}" ${S.me.br === r.key ? "disabled" : ""}>${S.me.br === r.key ? "You're here" : "Join"}</button></div>`).join("") + `<button class="kb sm" data-pick="">Main room</button>` : `<p class="km-muted">The host assigns breakout rooms.</p>`}</div>`;
    $$("[data-pick]", s).forEach((x) => (x.onclick = () => send({ t: "brMove", key: x.dataset.pick || null })));
    $("#pclose").onclick = () => panel(S.panel); return;
  }
  if (!b) {
    s.innerHTML = head("Breakout rooms") + `<div class="body"><p class="km-muted">Split the meeting into smaller rooms for workshops and discussions. People in a room only see, hear and chat with each other. You can visit any room and message all rooms at once.</p>
      <form id="brf" class="brf"><label>Rooms<input class="input" id="brn" type="number" min="1" max="20" value="${Math.max(2, Math.min(20, Math.ceil(people.length / 4) || 2))}"></label>
      <label>Assign<select class="input" id="bra"><option value="auto">Automatically (${people.length} people)</option><option value="manual">Manually</option><option value="self">Let people choose</option></select></label>
      <label>Close after<select class="input" id="brt"><option value="0">No time limit</option>${[5, 10, 15, 20, 30, 45, 60].map((m) => `<option value="${m}" ${m === 15 ? "selected" : ""}>${m} minutes</option>`).join("")}</select></label>
      <button class="kb primary">Create rooms</button></form></div>`;
    $("#brf").onsubmit = (e) => {
      e.preventDefault();
      const n = Math.max(1, Math.min(20, Number($("#brn").value) || 2)), mode = $("#bra").value;
      const rooms = Array.from({ length: n }, (_, i) => `Room ${i + 1}`), assign = {};
      if (mode === "auto") [...people].sort(() => Math.random() - 0.5).forEach((p, i) => (assign[p.id] = "b" + ((i % n) + 1)));
      S.brMinutes = Number($("#brt").value) || 0;
      send({ t: "brSet", rooms, assign, self: mode === "self" });
    };
  } else {
    const roomsHtml = b.rooms.map((r, i) => {
      const inRoom = people.filter((p) => (b.open ? p.br : b.assign[p.id]) === r.key);
      return `<div class="room-c"><input class="input sm" data-rn="${i}" value="${esc(r.name)}" aria-label="Room name" ${b.open ? "disabled" : ""}><small>${inRoom.length ? inRoom.map((p) => esc(p.name)).join(", ") : "Nobody yet"}</small>${b.open ? `<button class="kb sm" data-visit="${r.key}">${S.me.br === r.key ? "You're here" : "Join"}</button>` : ""}</div>`;
    }).join("");
    const unassigned = people.filter((p) => !(b.open ? p.br : b.assign[p.id]));
    s.innerHTML = head("Breakout rooms") + `<div class="body">
      ${b.open ? `<p class="km-muted" style="margin:0">${b.closingAt ? `Closing in ${mmss(b.closingAt - Date.now())}` : b.endsAt ? `Rooms close in ${mmss(b.endsAt - Date.now())}` : "Rooms are open."}</p>` : ""}
      ${roomsHtml}
      <div class="room-c"><b>Main room</b><small>${unassigned.length ? unassigned.map((p) => esc(p.name)).join(", ") : "Nobody else"}</small>${b.open && S.me.br ? `<button class="kb sm" data-visit="">Return</button>` : ""}</div>
      <h3 class="ph">Move people</h3>${people.map((p) => `<label class="mv"><span>${esc(p.name)}</span><select class="input sm" data-mv="${p.id}"><option value="">Main room</option>${b.rooms.map((r) => `<option value="${r.key}" ${(b.open ? p.br : b.assign[p.id]) === r.key ? "selected" : ""}>${esc(r.name)}</option>`).join("")}</select></label>`).join("") || `<p class="km-muted">No one else is here yet.</p>`}
      ${b.open ? `<form id="brmf" class="brf"><label>Message every room<input class="input" id="brm" maxlength="500" placeholder="e.g. 5 minutes left - please wrap up"></label><button class="kb sm">Send to all rooms</button></form>
        <div class="row2"><button class="kb sm primary" id="brclose" ${b.closingAt ? "disabled" : ""}>Close rooms (30-second warning)</button><button class="kb sm" id="brnow">Close now</button></div>`
      : `<label class="mv"><span>Close after</span><select class="input sm" id="brt2"><option value="0">No time limit</option>${[5, 10, 15, 20, 30, 45, 60].map((m) => `<option value="${m}" ${m === (S.brMinutes ?? 15) ? "selected" : ""}>${m} minutes</option>`).join("")}</select></label>
        <div class="row2"><button class="kb sm primary" id="bropen">Open rooms</button><button class="kb sm" id="brdel">Delete rooms</button></div>`}</div>`;
    const assign = () => { const a = { ...b.assign }; $$("[data-mv]", s).forEach((x) => { if (x.value) a[x.dataset.mv] = x.value; else delete a[x.dataset.mv]; }); return a; };
    const names = () => b.rooms.map((r, i) => $(`[data-rn="${i}"]`, s)?.value.trim() || r.name);
    $$("[data-rn]", s).forEach((x) => (x.onchange = () => send({ t: "brSet", rooms: names(), assign: assign(), self: b.self })));
    $$("[data-mv]", s).forEach((x) => (x.onchange = () => (b.open ? send({ t: "brMove", id: x.dataset.mv, key: x.value || null }) : send({ t: "brSet", rooms: names(), assign: assign(), self: b.self }))));
    $$("[data-visit]", s).forEach((x) => (x.onclick = () => send({ t: "brMove", key: x.dataset.visit || null })));
    $("#bropen") && ($("#bropen").onclick = () => { S.brMinutes = Number($("#brt2").value) || 0; send({ t: "brOpen", minutes: S.brMinutes }); });
    $("#brdel") && ($("#brdel").onclick = () => send({ t: "brSet", rooms: [] }));
    $("#brclose") && ($("#brclose").onclick = () => send({ t: "brClose" }));
    $("#brnow") && ($("#brnow").onclick = () => send({ t: "brClose", now: true }));
    $("#brmf") && ($("#brmf").onsubmit = (e) => { e.preventDefault(); const v = $("#brm").value.trim(); if (v) { send({ t: "brMsg", text: v }); $("#brm").value = ""; toast("Sent to every room."); } });
  }
  $("#pclose").onclick = () => panel(S.panel);
}

// ---------------------------------------------------------------- Q&A
// Anyone can ask (with their name, or anonymously), everyone can upvote, and the host answers live
// or in writing. In webinars and town halls it sits on the bar; in other meetings, under More.
const qaInBar = () => ["webinar", "townhall"].includes(S.room.kind || S.info?.kind) || S.qa.length > 0;
const qaOpen = () => S.qa.filter((q) => q.status === "open" || q.status === "live").length;
function qaNotify(before) {
  const old = new Set(before.map((q) => q.id));
  for (const q of S.qa) if (!old.has(q.id) && !q.mine && isHost()) toast(`New question${q.name ? ` from ${q.name}` : ""}: ${q.text.slice(0, 90)}`, "", 6000);
  const live = S.qa.find((q) => q.status === "live");
  const wasLive = before.find((q) => q.status === "live");
  if (live && live.id !== wasLive?.id && !isHost()) toast(`Now answering: ${live.text.slice(0, 100)}`, "", 8000);
  for (const q of S.qa) { const b = before.find((x) => x.id === q.id); if (q.mine && b && b.status !== q.status && q.status === "answered") toast("Your question was answered."); }
}
function drawLiveQ() {
  const stage = $(".stage"); if (!stage) return;
  const live = S.qa.find((q) => q.status === "live");
  let el = $("#liveq");
  if (!live) { el?.remove(); return; }
  if (!el) { el = document.createElement("div"); el.id = "liveq"; el.className = "liveq"; stage.append(el); }
  el.innerHTML = `<small>${ic("qa")} Now answering${live.name ? ` · asked by ${esc(live.name)}` : ""}</small><b>${esc(live.text)}</b>`;
}
function renderQa(s, head) {
  const order = { live: 0, open: 1, answered: 2, dismissed: 3 };
  const list = [...S.qa].filter((q) => isHost() || q.status !== "dismissed").sort((a, b) => order[a.status] - order[b.status] || b.votes - a.votes || a.at - b.at);
  s.innerHTML = head(`Q&amp;A (${qaOpen()} open)`) + `<div class="body" id="qab">
    ${list.length ? list.map((q) => `<div class="q ${q.status}"><div class="qh"><b>${esc(q.name || "Anonymous")}</b><time>${new Date(q.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>${q.status !== "open" ? `<span class="qs">${q.status === "live" ? "Answering now" : q.status === "answered" ? "Answered" : "Dismissed"}</span>` : ""}</div>
      <p>${linkify(esc(q.text))}</p>${q.answer ? `<p class="qa-ans"><b>Answer</b> ${linkify(esc(q.answer))}</p>` : ""}
      <div class="qa-acts"><button class="kb sm ${q.voted ? "on" : ""}" data-up="${q.id}" ${q.mine ? "disabled" : ""} aria-label="Upvote" aria-pressed="${!!q.voted}">${ic("up")} ${q.votes}</button>
      ${isHost() ? `${q.status !== "live" ? `<button class="kb sm" data-qs="live" data-q="${q.id}">Answer live</button>` : ""}<button class="kb sm" data-qw="${q.id}">Type answer</button>${q.status !== "answered" ? `<button class="kb sm" data-qs="answered" data-q="${q.id}">Done</button>` : ""}${q.status !== "dismissed" ? `<button class="kb sm" data-qs="dismissed" data-q="${q.id}">Dismiss</button>` : `<button class="kb sm" data-qs="open" data-q="${q.id}">Reopen</button>`}` : q.mine && q.status === "open" ? `<button class="kb sm" data-qs="deleted" data-q="${q.id}">Delete</button>` : ""}</div></div>`).join("")
      : `<p class="km-muted">No questions yet. ${isHost() ? "Questions from attendees appear here; the most upvoted rise to the top." : "Ask the first one."}</p>`}</div>
    <form id="qaf" class="qaf"><textarea class="input" id="qai" maxlength="500" rows="2" placeholder="Ask a question" aria-label="Your question"></textarea><div><label class="tg"><input type="checkbox" id="qaanon"> Ask anonymously</label><button class="kb primary sm">Ask</button></div></form>`;
  $$("[data-up]", s).forEach((b) => (b.onclick = () => send({ t: "qaVote", id: b.dataset.up })));
  $$("[data-qs]", s).forEach((b) => (b.onclick = () => send({ t: "qaMark", id: b.dataset.q, status: b.dataset.qs })));
  $$("[data-qw]", s).forEach((b) => (b.onclick = () => {
    const q = S.qa.find((x) => x.id === b.dataset.qw); const box = b.closest(".q");
    if ($(".qa-wr", box)) return;
    const f = document.createElement("form"); f.className = "qa-wr"; f.innerHTML = `<textarea class="input" maxlength="1000" rows="2" placeholder="Write the answer everyone will see">${esc(q?.answer || "")}</textarea><button class="kb sm primary">Publish answer</button>`;
    box.append(f); $("textarea", f).focus();
    f.onsubmit = (e) => { e.preventDefault(); send({ t: "qaMark", id: q.id, status: "answered", answer: $("textarea", f).value }); };
  }));
  $("#qaf").onsubmit = (e) => { e.preventDefault(); const v = $("#qai").value.trim(); if (!v) return; send({ t: "qaAsk", text: v, anon: $("#qaanon").checked }); $("#qai").value = ""; toast($("#qaanon").checked ? "Question sent anonymously." : "Question sent."); };
  $("#pclose").onclick = () => panel(S.panel);
}

// ---------------------------------------------------------------- Notes.AI evidence record
async function downloadNotes() {
  try {
    const r = await fetch(`/api/notes/${room}`, { headers: { "X-Meet-Token": token || "" } });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "The record couldn't be exported.");
    const blob = await r.blob(), url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), { href: url, download: `Notes.AI-${room}.txt` }); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast(`Notes.AI record downloaded. SHA-256 ${String(r.headers.get("X-Content-SHA256") || "").slice(0, 16)}… is logged by Kayak.`, "", 9000);
  } catch (e) { toast(e.message, "warn"); }
}

// ---------------------------------------------------------------- voice changer
// Runs on your device, between your microphone and the call. Everyone sees a "Voice changed" badge
// next to your name, so no one is misled. Captions and Notes.AI always use your real voice.
const VOICES = { natural: ["Natural", 1, 0], deeper: ["Deeper", 0.8, 0], higher: ["Higher", 1.25, 0], robot: ["Robot", 1, 55], radio: ["Radio", 1, 0], anonymous: ["Anonymous", 0.86, 28] };
S.voice = (() => { try { const v = localStorage.getItem("km:voice"); return VOICES[v] ? v : "natural"; } catch { return "natural"; } })();
let VOICE = null;
const voiceOn = () => S.voice !== "natural" && !!VOICE;
const rawMic = () => VOICE?.raw || S.local?.getAudioTracks()[0];
function voiceMenu() {
  menu($("#bmore") || $("#bar"), Object.entries(VOICES).map(([k, [label]]) => [`${S.voice === k ? "✓ " : ""}${label}`, () => setVoice(k)]));
}
async function setVoice(k) {
  S.voice = k; try { localStorage.setItem("km:voice", k); } catch {}
  await applyVoice();
  send({ t: "state", vc: voiceOn() }); bar(); render();
  if (k !== "natural" && !voiceOn()) return;
  toast(k === "natural" ? "Voice changer off." : `Voice changer: ${VOICES[k][0]}. Others see a "Voice changed" badge next to your name.`);
}
function swapAudio(oldT, newT) {
  if (oldT) S.local.removeTrack(oldT);
  if (newT) { newT.enabled = S.micOn; S.local.addTrack(newT); }
  for (const pc of pcs()) for (const sd of pc.getSenders()) if (oldT && sd.track === oldT) sd.replaceTrack(newT);
  S.rec?.addStream(S.local);
}
async function applyVoice() {
  if (S.voice === "natural") return stopVoice();
  const raw = rawMic(); if (!raw) return toast("There's no microphone to change.");
  if (!VOICE) {
    try {
      const ac = new AudioContext();
      await ac.audioWorklet.addModule("/assets/voice-worklet.js");
      const node = new AudioWorkletNode(ac, "kayak-voice");
      const src = ac.createMediaStreamSource(new MediaStream([raw]));
      const band = ac.createBiquadFilter(); band.type = "allpass";
      const dst = ac.createMediaStreamDestination();
      src.connect(node).connect(band).connect(dst);
      raw.enabled = true;
      VOICE = { ac, node, band, raw, out: dst.stream.getAudioTracks()[0] };
      swapAudio(raw, VOICE.out);
    } catch (e) { console.warn(e); S.voice = "natural"; return toast("The voice changer isn't available in this browser.", "warn"); }
  }
  const [, ratio, ring] = VOICES[S.voice];
  VOICE.node.parameters.get("ratio").value = ratio;
  VOICE.node.parameters.get("ring").value = ring;
  if (S.voice === "radio") { VOICE.band.type = "bandpass"; VOICE.band.frequency.value = 1700; VOICE.band.Q.value = 0.9; } else VOICE.band.type = "allpass";
}
function stopVoice() {
  if (!VOICE) return;
  const v = VOICE; VOICE = null;
  swapAudio(v.out, v.raw);
  try { v.out.stop(); v.ac.close(); } catch {}
}

// ---------------------------------------------------------------- Kayak Avatar
// Appear as an illustrated Kayak Avatar instead of your camera picture. Your camera stays on your
// device: it is only used, locally, to follow your head, eyes and mouth (Google's open-source
// MediaPipe Face Mesh, served by Kayak). If face tracking can't load, the avatar follows your voice.
// Everyone sees an "Avatar" badge next to your name.
const AV0 = { on: false, skin: 2, hair: 0, hairColor: 0, outfit: 0, glasses: false };
S.avatar = (() => { try { return { ...AV0, ...JSON.parse(localStorage.getItem("km:avatar") || "{}"), on: false }; } catch { return { ...AV0 }; } })();
const AV_SKIN = ["#F6D7C3", "#EBC0A0", "#D9A27C", "#BC7F57", "#8D5A3B", "#5E3B27"];
const AV_HAIR = ["Short", "Long", "Bun", "Curly", "Close crop"];
const AV_HAIRC = ["#1E1A18", "#4B2E1E", "#8A5A33", "#C9A26B", "#9A9A9A"];
const AV_OUT = [["Navy", "#0E2F3C"], ["Teal", "#17807E"], ["Charcoal", "#33393D"], ["Saffron", "#C77D10"]];
const AVS = { mouth: 0, blink: 0, yaw: 0, pitch: 0, roll: 0, lvl: 0, t: 0, face: null };
function saveAvatar() { try { const { on, ...rest } = S.avatar; localStorage.setItem("km:avatar", JSON.stringify(rest)); } catch {} }
async function loadFace() {
  if (S.face) return S.face;
  if (S.faceLoading) return S.faceLoading;
  S.faceLoading = (async () => {
    await loadScript("/face/face_mesh.js");
    const fm = new window.FaceMesh({ locateFile: (f) => `/face/${f}` });
    fm.setOptions({ maxNumFaces: 1, refineLandmarks: false, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
    fm.onResults((r) => { AVS.face = r.multiFaceLandmarks?.[0] || null; });
    await fm.initialize();
    S.face = fm; return fm;
  })();
  try { return await S.faceLoading; } catch (e) { S.faceLoading = null; throw e; }
}
function trackAvatar(video) {
  // voice level, for the mouth when there is no face tracking (and to liven it up when there is)
  if (!AVS.an && rawMic()) { try { const ac = new AudioContext(); const a = ac.createAnalyser(); a.fftSize = 512; ac.createMediaStreamSource(new MediaStream([rawMic()])).connect(a); AVS.an = { ac, a, d: new Uint8Array(512) }; } catch {} }
  if (AVS.an) { AVS.an.a.getByteTimeDomainData(AVS.an.d); let s = 0; for (const v of AVS.an.d) s += ((v - 128) / 128) ** 2; AVS.lvl = AVS.lvl * 0.5 + Math.sqrt(s / AVS.an.d.length) * 0.5; }
  const f = AVS.face, k = 0.45, mix = (a, b) => a + (b - a) * k;
  AVS.t += 1 / 24;
  if (f) {
    const d = (a, b) => Math.hypot(f[a].x - f[b].x, f[a].y - f[b].y);
    const faceH = d(10, 152) || 1;
    AVS.mouth = mix(AVS.mouth, Math.max(0, Math.min(1, (d(13, 14) / faceH - 0.01) * 7)));
    const eye = (d(159, 145) + d(386, 374)) / 2 / faceH;
    AVS.blink = mix(AVS.blink, eye < 0.022 ? 1 : 0);
    AVS.yaw = mix(AVS.yaw, ((f[1].x - (f[234].x + f[454].x) / 2) / (Math.abs(f[454].x - f[234].x) || 1)) * -2);
    AVS.pitch = mix(AVS.pitch, ((f[1].y - (f[33].y + f[263].y) / 2) / faceH - 0.18) * 3);
    AVS.roll = mix(AVS.roll, Math.atan2(f[263].y - f[33].y, f[263].x - f[33].x));
  } else {
    AVS.mouth = mix(AVS.mouth, S.micOn ? Math.min(1, AVS.lvl * 9) : 0);
    AVS.blink = (AVS.t % 4.2) < 0.13 ? 1 : 0;
    AVS.yaw = Math.sin(AVS.t * 0.6) * 0.12; AVS.pitch = Math.sin(AVS.t * 0.45) * 0.05; AVS.roll = Math.sin(AVS.t * 0.5) * 0.04;
  }
  if (video && S.face && !AVS.busy && video.readyState >= 2) { AVS.busy = true; S.face.send({ image: video }).catch(() => {}).finally(() => (AVS.busy = false)); }
}
function drawAvatar(ctx, W, H, a = S.avatar, st = AVS) {
  const bgKey = S.studio.bg;
  if (bgKey.startsWith("kayak-") && bgImg) { const r = Math.max(W / bgImg.width, H / bgImg.height); ctx.filter = "blur(2px)"; ctx.drawImage(bgImg, (W - bgImg.width * r) / 2, (H - bgImg.height * r) / 2, bgImg.width * r, bgImg.height * r); ctx.filter = "none"; }
  else { const g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, "#14707A"); g.addColorStop(1, "#0B2833"); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 0.08; ctx.fillStyle = "#fff"; for (let i = 0; i < 6; i++) { ctx.beginPath(); ctx.arc(W * (0.1 + i * 0.17), H * 0.2 + (i % 2) * H * 0.5, H * 0.18, 0, 7); ctx.fill(); } ctx.globalAlpha = 1; }
  const s = H / 720, cx = W / 2 + st.yaw * 60 * s, cy = H * 0.47 + st.pitch * 50 * s;
  const skin = AV_SKIN[a.skin] || AV_SKIN[2], hairC = AV_HAIRC[a.hairColor] || AV_HAIRC[0], out = (AV_OUT[a.outfit] || AV_OUT[0])[1];
  // body
  ctx.fillStyle = out; ctx.beginPath(); ctx.moveTo(W / 2 - 300 * s, H); ctx.bezierCurveTo(W / 2 - 290 * s, H * 0.78, W / 2 - 170 * s, H * 0.73, W / 2, H * 0.73); ctx.bezierCurveTo(W / 2 + 170 * s, H * 0.73, W / 2 + 290 * s, H * 0.78, W / 2 + 300 * s, H); ctx.fill();
  ctx.fillStyle = "#F4F7F8"; ctx.beginPath(); ctx.moveTo(W / 2 - 60 * s, H * 0.73); ctx.lineTo(W / 2, H * 0.86); ctx.lineTo(W / 2 + 60 * s, H * 0.73); ctx.fill();
  ctx.fillStyle = "#EE9B1E"; ctx.beginPath(); ctx.arc(W / 2 - 150 * s, H * 0.84, 9 * s, 0, 7); ctx.fill(); // Kayak pin
  ctx.fillStyle = skin; ctx.fillRect(W / 2 - 38 * s, H * 0.6, 76 * s, H * 0.14);
  ctx.save(); ctx.translate(cx, cy); ctx.rotate(st.roll);
  const hw = 112 * s, hh = 142 * s;
  // hair behind
  ctx.fillStyle = hairC;
  if (a.hair === 1) { ctx.beginPath(); ctx.ellipse(0, 10 * s, hw * 1.18, hh * 1.25, 0, Math.PI, 0); ctx.lineTo(hw * 1.18, 150 * s); ctx.quadraticCurveTo(0, 175 * s, -hw * 1.18, 150 * s); ctx.fill(); }
  if (a.hair === 2) { ctx.beginPath(); ctx.arc(0, -hh - 18 * s, 48 * s, 0, 7); ctx.fill(); }
  // ears + head
  ctx.fillStyle = skin; for (const sx of [-1, 1]) { ctx.beginPath(); ctx.ellipse(sx * hw * 0.98, 6 * s, 20 * s, 30 * s, 0, 0, 7); ctx.fill(); }
  ctx.beginPath(); ctx.ellipse(0, 0, hw, hh, 0, 0, 7); ctx.fill();
  ctx.fillStyle = "#00000014"; ctx.beginPath(); ctx.ellipse(0, hh * 0.55, hw * 0.75, hh * 0.35, 0, 0, Math.PI); ctx.fill();
  // hair on top
  ctx.fillStyle = hairC;
  if (a.hair === 0 || a.hair === 1 || a.hair === 2) { ctx.beginPath(); ctx.ellipse(0, -hh * 0.55, hw * 1.04, hh * 0.58, 0, Math.PI, 0); ctx.quadraticCurveTo(hw * 0.4, -hh * 0.5, -hw * 0.2, -hh * 0.62); ctx.quadraticCurveTo(-hw * 0.7, -hh * 0.45, -hw * 1.04, -hh * 0.4); ctx.fill(); }
  if (a.hair === 3) for (let i = 0; i < 14; i++) { const ang = Math.PI + (i / 13) * Math.PI; ctx.beginPath(); ctx.arc(Math.cos(ang) * hw * 0.92, -hh * 0.35 + Math.sin(ang) * hh * 0.72, 30 * s, 0, 7); ctx.fill(); }
  if (a.hair === 4) { ctx.globalAlpha = 0.55; ctx.beginPath(); ctx.ellipse(0, -hh * 0.5, hw * 1.0, hh * 0.56, 0, Math.PI, 0); ctx.fill(); ctx.globalAlpha = 1; }
  // eyes
  const ey = -14 * s, ex = 42 * s, open = 1 - Math.min(1, st.blink);
  for (const sx of [-1, 1]) {
    ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.ellipse(sx * ex + st.yaw * 6 * s, ey, 19 * s, Math.max(1.5, 13 * s * open), 0, 0, 7); ctx.fill();
    if (open > 0.25) { ctx.fillStyle = "#123B47"; ctx.beginPath(); ctx.arc(sx * ex + st.yaw * 10 * s, ey + 1 * s, 8.5 * s, 0, 7); ctx.fill(); ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(sx * ex + st.yaw * 10 * s + 3 * s, ey - 2 * s, 2.4 * s, 0, 7); ctx.fill(); }
    ctx.strokeStyle = hairC; ctx.lineWidth = 7 * s; ctx.lineCap = "round"; ctx.beginPath(); ctx.moveTo(sx * ex - 20 * s, ey - 30 * s - st.mouth * 6 * s); ctx.quadraticCurveTo(sx * ex, ey - 38 * s - st.mouth * 8 * s, sx * ex + 20 * s, ey - 30 * s - st.mouth * 6 * s); ctx.stroke();
  }
  if (a.glasses) { ctx.strokeStyle = "#1B1B1B"; ctx.lineWidth = 5 * s; for (const sx of [-1, 1]) { ctx.beginPath(); ctx.roundRect(sx * ex - 30 * s, ey - 22 * s, 60 * s, 44 * s, 12 * s); ctx.stroke(); } ctx.beginPath(); ctx.moveTo(-12 * s, ey - 4 * s); ctx.lineTo(12 * s, ey - 4 * s); ctx.stroke(); }
  // nose
  ctx.strokeStyle = "#00000030"; ctx.lineWidth = 5 * s; ctx.beginPath(); ctx.moveTo(st.yaw * 8 * s, 8 * s); ctx.quadraticCurveTo(12 * s + st.yaw * 8 * s, 40 * s, st.yaw * 8 * s - 4 * s, 44 * s); ctx.stroke();
  // mouth
  const m = Math.min(1, st.mouth), my = 78 * s;
  ctx.fillStyle = "#6E2C2C"; ctx.beginPath(); ctx.ellipse(st.yaw * 6 * s, my, 30 * s + m * 4 * s, 4 * s + m * 24 * s, 0, 0, Math.PI * 2); ctx.fill();
  if (m < 0.15) { ctx.strokeStyle = "#7A3434"; ctx.lineWidth = 5 * s; ctx.beginPath(); ctx.moveTo(-30 * s + st.yaw * 6 * s, my - 2 * s); ctx.quadraticCurveTo(st.yaw * 6 * s, my + 16 * s, 30 * s + st.yaw * 6 * s, my - 2 * s); ctx.stroke(); }
  else { ctx.fillStyle = "#fff"; ctx.fillRect(-18 * s + st.yaw * 6 * s, my - 4 * s - m * 18 * s, 36 * s, 8 * s); }
  ctx.fillStyle = "#E88A7A33"; for (const sx of [-1, 1]) { ctx.beginPath(); ctx.ellipse(sx * 70 * s, 42 * s, 20 * s, 12 * s, 0, 0, 7); ctx.fill(); }
  ctx.restore();
  ctx.fillStyle = "#ffffffb3"; ctx.font = `600 ${Math.round(18 * s)}px Archivo, Arial`; ctx.textAlign = "right"; ctx.fillText("Kayak Avatar", W - 20 * s, H - 20 * s);
}
function openAvatar() {
  const d = document.createElement("dialog"); d.className = "studio";
  const a = S.avatar;
  const sw = (key, list, label) => `<div class="st-group"><h3>${label}</h3><div class="sws">${list.map((c, i) => `<button type="button" data-${key}="${i}" class="${a[key] === i ? "on" : ""}" style="background:${Array.isArray(c) ? c[1] : c}" title="${Array.isArray(c) ? c[0] : ""}" aria-label="${label} ${i + 1}"></button>`).join("")}</div></div>`;
  d.innerHTML = `<div class="st-wrap"><div class="st-prev"><canvas id="avc" width="1280" height="720"></canvas><span class="st-tag">${ic("lock")} Your camera stays on this device</span></div>
    <div class="st-side"><header><h2>Kayak Avatar</h2><button class="kb sm" id="avx" aria-label="Close">${ic("x")}</button></header>
    <p class="km-muted st-note">Appear as your Kayak Avatar instead of your camera picture. It follows your head, eyes and mouth; your camera video never leaves this device. Everyone sees an "Avatar" badge by your name.</p>
    <label class="tg big"><input type="checkbox" id="avon" ${a.on ? "checked" : ""}> Use my Kayak Avatar in this meeting</label>
    ${sw("skin", AV_SKIN, "Skin tone")}
    <div class="st-group"><h3>Hair</h3><div class="chips">${AV_HAIR.map((h, i) => `<button type="button" class="chip ${a.hair === i ? "on" : ""}" data-hair="${i}">${h}</button>`).join("")}</div></div>
    ${sw("hairColor", AV_HAIRC, "Hair colour")}${sw("outfit", AV_OUT, "Outfit")}
    <label class="tg"><input type="checkbox" id="avgl" ${a.glasses ? "checked" : ""}> Glasses</label>
    <div class="st-foot"><button class="kb primary" id="avdone">Done</button></div></div></div>`;
  document.body.append(d); d.showModal();
  const cv = $("#avc", d), cx = cv.getContext("2d");
  let run = true; const tick = () => { if (!run) return; if (!PROC) trackAvatar(null); drawAvatar(cx, cv.width, cv.height); requestAnimationFrame(tick); }; tick();
  const close = () => { run = false; d.close(); d.remove(); };
  $("#avx", d).onclick = close; $("#avdone", d).onclick = close; d.addEventListener("cancel", close);
  const pick = (key) => $$(`[data-${key.toLowerCase()}]`, d).forEach((b) => (b.onclick = () => { a[key] = Number(b.getAttribute(`data-${key.toLowerCase()}`)); $$(`[data-${key.toLowerCase()}]`, d).forEach((x) => x.classList.toggle("on", x === b)); saveAvatar(); }));
  ["skin", "hair", "hairColor", "outfit"].forEach(pick);
  $("#avgl", d).onchange = (e) => { a.glasses = e.target.checked; saveAvatar(); };
  $("#avon", d).onchange = (e) => setAvatar(e.target.checked);
}
async function setAvatar(on) {
  if (on && !canStudio) return toast("Kayak Avatar needs Chrome, Edge or Firefox, or the desktop app.", "warn");
  if (on && !S.camOn) await setCam(true);
  if (on && !S.local.getVideoTracks().length) { $("#avon") && ($("#avon").checked = false); return toast("Kayak Avatar needs a camera to follow your expressions.", "warn"); }
  S.avatar.on = on;
  await applyStudio();
  if (on) loadFace().catch(() => toast("Face tracking isn't available on this device, so your avatar follows your voice instead.", "", 7000));
  send({ t: "state", av: on }); bar(); render();
  toast(on ? "You now appear as your Kayak Avatar. Others see an \"Avatar\" badge." : "Your camera picture is back.");
}

// ---------------------------------------------------------------- town halls: Cloudflare Realtime
// Instead of a direct connection to every person, each browser sends its audio and video once to
// Cloudflare's network and receives everyone else's from there, so a town hall can hold hundreds.
// To keep it smooth, you receive the voice of people with their mic on, and video from up to 24 people.
const SFU_VIDEO = 24;
const sfuApi = (path, body = {}) => api(`/api/sfu/${room}/${path}`, { method: "POST", body: JSON.stringify({ session: S.sfu.session, ticket: S.sfu.ticket, ...body }) });
// One thing at a time on the town hall connection. (A step queued for a connection the watchdog has since
// replaced is dropped: it must not run against the new one.)
function sfuQ(fn) { const f = S.sfu; f.q = f.q.then(() => (S.sfu === f ? fn() : null)).catch((e) => console.warn("town hall", e)); return f.q; }
async function sfuStart(quiet = false) {
  if (S.sfu) return;
  const f = (S.sfu = { q: Promise.resolve(), mids: new Map(), pending: new Map(), pub: new Map(), camSender: null, aSender: null, n: 0 });
  const pc = new RTCPeerConnection({ iceServers: S.ice, bundlePolicy: "max-bundle" });
  f.pc = pc;
  pc.ontrack = (e) => { if (S.sfu !== f) return; const mid = e.transceiver?.mid; const m = f.mids.get(mid); if (m) sfuAttach(m, e.track); else f.pending.set(mid, e.track); };
  await sfuQ(async () => { const r = await api(`/api/sfu/${room}/session`, { method: "POST", body: "{}" }); f.session = r.session; f.ticket = r.ticket; });
  if (S.sfu !== f) return;
  if (!f.session) return quiet ? undefined : toast("Couldn't connect to the town hall. Rejoin to try again.", "warn", 0);
  sfuPublish();
  for (const x of S.peers.values()) sfuSubscribe(x);
}
// The watchdog for the one town hall connection: the same ladder as a direct connection, with two steps.
// First a new network path on the same session; then a clean new session, publishing and subscribing again
// (everyone else is told the new session, so they pull from it). It watches a town hall that has carried
// media; one that could not start at all keeps the message above.
// NOT TESTED against Cloudflare Realtime: there is no account in the test environment. In particular,
// whether the service answers an ICE-restart offer sent to "renegotiate" is not documented; if it does not,
// the offer is taken back and the next step (a new session) follows.
S.sfuW = WD.watch(Date.now());
function watchSfu(now) {
  const f = S.sfu;
  if (!f || S.ended || S.leaving || !S.me) return false;
  if (S.sfuW.phase === "ok" && !(f.session && f.pc.currentRemoteDescription)) { S.sfuW = WD.watch(now); return false; }
  const was = S.sfuW.phase;
  const { w, action: a } = WD.step(S.sfuW, { now, state: f.session ? (f.pc.signalingState === "closed" ? "closed" : f.pc.connectionState) : "none", lead: true, relay: false, online: navigator.onLine !== false, signalling: signalling(), rand: Math.random() });
  S.sfuW = w;
  if (a?.do === "restart") sfuRestart();
  else if (a?.do === "rebuild") sfuRebuild();
  else if (a?.do === "giveUp") toast("The town hall connection dropped and couldn't be restored. Check your internet connection, then choose Try again. If that doesn't help, leave and rejoin.", "warn", 0, `<button class="kb sm" data-retry="townhall">Try again</button>`);
  else if (a?.do === "recovered") toast("You're back in the town hall.", "", 3000);
  if (w.phase === "repairing" && was === "ok") toast("The town hall connection dropped. Reconnecting…", "warn", 5000);
  return w.phase === "repairing";
}
function sfuRestart() {
  return sfuQ(async () => {
    const pc = S.sfu.pc;
    try {
      await pc.setLocalDescription(await pc.createOffer({ iceRestart: true }));
      const r = await sfuApi("renegotiate", { sessionDescription: pc.localDescription });
      if (r.sessionDescription?.type !== "answer") throw new Error("no answer to the restart");
      await pc.setRemoteDescription(r.sessionDescription);
    } catch (e) { try { if (pc.signalingState === "have-local-offer") await pc.setLocalDescription({ type: "rollback" }); } catch {} throw e; }
  });
}
async function sfuRebuild() {
  const old = S.sfu;
  if (!old) return;
  try { old.pc.close(); } catch {}
  S.sfu = null;
  for (const x of S.peers.values()) { x.streams = { screens: {} }; x.pulled = new Map(); x.sess = null; }
  render();
  await sfuStart(true);
}
function sfuAnnounce() {
  const name = (t) => S.sfu.pub.get(t?.id)?.name;
  const a = [...S.sfu.pub.values()].find((p) => p.kind === "a")?.name, v = [...S.sfu.pub.values()].find((p) => p.kind === "v")?.name;
  send({ t: "state", sfu: { s: S.sfu.session, a, v, sc: S.screens.map((st) => name(st.getVideoTracks()[0])).filter(Boolean) } });
}
function sfuPublish() {
  if (!S.sfu) return;
  return sfuQ(async () => {
    if (!S.sfu.session) return;
    const pc = S.sfu.pc, want = [];
    const a = S.local.getAudioTracks()[0]; if (a && !S.sfu.aSender) want.push([a, "a"]);
    const v = S.local.getVideoTracks()[0]; if (v && !S.sfu.camSender) want.push([v, "v"]);
    for (const st of S.screens) { const t = st.getVideoTracks()[0]; if (t && !S.sfu.pub.has(t.id)) want.push([t, "s"]); }
    if (!want.length) return;
    const trs = want.map(([t]) => pc.addTransceiver(t, { direction: "sendonly" }));
    await pc.setLocalDescription(await pc.createOffer());
    const names = want.map(([, k]) => `${S.me.id}-${k}${++S.sfu.n}`);
    const r = await sfuApi("tracks", { sessionDescription: pc.localDescription, tracks: trs.map((tr, i) => ({ location: "local", mid: tr.mid, trackName: names[i] })) });
    await pc.setRemoteDescription(r.sessionDescription);
    trs.forEach((tr, i) => { const [t, k] = want[i]; S.sfu.pub.set(t.id, { mid: tr.mid, name: names[i], tr, kind: k }); if (k === "a") S.sfu.aSender = tr.sender; if (k === "v") S.sfu.camSender = tr.sender; });
    tuneBitrate();
    sfuAnnounce();
  });
}
function sfuUnpublish(tracks) {
  if (!S.sfu) return;
  const mids = []; for (const t of tracks) { const p = S.sfu.pub.get(t.id); if (p) { mids.push(p.mid); try { p.tr.stop(); } catch {} S.sfu.pub.delete(t.id); } }
  if (mids.length) sfuCloseMids(mids, true);
}
function sfuCloseMids(mids, announce = false) {
  return sfuQ(async () => {
    const pc = S.sfu.pc;
    for (const tr of pc.getTransceivers()) if (mids.includes(tr.mid) && tr.currentDirection !== "stopped") try { tr.stop(); } catch {}
    await pc.setLocalDescription(await pc.createOffer());
    const r = await sfuApi("close", { mids, sessionDescription: pc.localDescription });
    if (r.sessionDescription) await pc.setRemoteDescription(r.sessionDescription);
    for (const m of mids) S.sfu.mids.delete(m);
    if (announce) sfuAnnounce();
  });
}
function sfuClose(mids) { if (S.sfu && mids.length) sfuCloseMids(mids); }
function sfuSubscribe(x) {
  if (!S.sfu) return;
  sfuQ(async () => {
    if (!S.sfu.session || !S.peers.has(x.info.id)) return;
    const f = x.info.sfu || {};
    const videos = [...S.peers.values()].reduce((n, y) => n + (y !== x && y.info.sfu?.v && y.pulled.has(y.info.sfu.v) ? 1 : 0), 0);
    const want = [(x.info.mic || x.pulled.has(f.a)) && f.a, x.info.cam && f.v && (videos < SFU_VIDEO || x.info.role === "host" || x.pulled.has(f.v)) ? f.v : null, ...(f.sc || [])].filter(Boolean);
    const gone = [...x.pulled.keys()].filter((n) => !want.includes(n) || x.sess !== f.s);
    if (gone.length) {
      const mids = gone.map((n) => x.pulled.get(n));
      const ids = new Set(mids.map((m) => S.sfu.mids.get(m)?.trackId).filter(Boolean));
      if (x.streams.cam) for (const t of x.streams.cam.getTracks()) if (ids.has(t.id)) x.streams.cam.removeTrack(t);
      for (const n of gone) { x.pulled.delete(n); delete x.streams.screens[n]; }
      await sfuCloseMidsNow(mids);
    }
    x.sess = f.s;
    const add = want.filter((n) => !x.pulled.has(n));
    if (!add.length || !f.s) return;
    const r = await sfuApi("tracks", { tracks: add.map((n) => ({ location: "remote", sessionId: f.s, trackName: n })) });
    (r.tracks || []).forEach((t, i) => { const n = t.trackName || add[i]; if (t.mid && !t.errorCode) { x.pulled.set(n, t.mid); S.sfu.mids.set(t.mid, { id: x.info.id, name: n, kind: n === f.a ? "a" : n === f.v ? "v" : "s" }); } });
    if (r.requiresImmediateRenegotiation && r.sessionDescription) {
      const pc = S.sfu.pc;
      await pc.setRemoteDescription(r.sessionDescription);
      await pc.setLocalDescription(await pc.createAnswer());
      await sfuApi("renegotiate", { sessionDescription: pc.localDescription });
    }
    for (const [mid, track] of S.sfu.pending) { const m = S.sfu.mids.get(mid); if (m) { sfuAttach(m, track); S.sfu.pending.delete(mid); } }
  });
}
async function sfuCloseMidsNow(mids) {
  const pc = S.sfu.pc;
  for (const tr of pc.getTransceivers()) if (mids.includes(tr.mid)) try { tr.stop(); } catch {}
  await pc.setLocalDescription(await pc.createOffer());
  const r = await sfuApi("close", { mids, sessionDescription: pc.localDescription });
  if (r.sessionDescription) await pc.setRemoteDescription(r.sessionDescription);
  for (const m of mids) S.sfu.mids.delete(m);
}
function sfuAttach(m, track) {
  const x = S.peers.get(m.id); if (!x) return;
  m.trackId = track.id;
  if (m.kind === "s") { x.streams.screens[m.name] = new MediaStream([track]); }
  else {
    if (!x.streams.cam) x.streams.cam = new MediaStream();
    for (const t of x.streams.cam.getTracks()) if (t.kind === track.kind && t !== track) x.streams.cam.removeTrack(t);
    if (!x.streams.cam.getTracks().includes(track)) x.streams.cam.addTrack(track);
    if (track.kind === "audio") playAudio(x.info.id, x.streams.cam);
  }
  track.onunmute = track.onmute = () => render();
  render();
}
