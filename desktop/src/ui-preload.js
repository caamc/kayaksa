// Bridge for the app's own windows: Settings and the screen-share picker. Each screen gets only what
// it uses, and only when it really is that screen (served by the app from kayak-app://ui). main.js
// checks the sender of every message again, so this is the second lock, not the only one.
const { contextBridge, ipcRenderer } = require("electron");
const page = location.protocol === "kayak-app:" && location.host === "ui" ? location.pathname : "";
if (page === "/settings.html") {
  contextBridge.exposeInMainWorld("kayakUi", {
    platform: process.platform,
    settings: { get: () => ipcRenderer.invoke("km:settings:get"), set: (p) => ipcRenderer.invoke("km:settings:set", p), reset: () => ipcRenderer.invoke("km:settings:reset"), clearCache: () => ipcRenderer.invoke("km:settings:clear"), signOut: () => ipcRenderer.invoke("km:settings:signout") },
    checkUpdates: () => ipcRenderer.invoke("km:update:check"),
    open: (url) => ipcRenderer.invoke("km:openExternal", String(url)),
  });
}
if (page === "/picker.html") {
  contextBridge.exposeInMainWorld("kayakUi", {
    platform: process.platform,
    sources: () => ipcRenderer.invoke("km:sources"),
    pick: (choice) => ipcRenderer.invoke("km:pick", choice ? { id: String(choice.id), audio: !!choice.audio } : null),
  });
}
