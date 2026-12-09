"use strict";
/**
 * J.A.R.V.I.S admin screenshots - Electron capturePage().
 * Expects an already running server on PORT (default 3199).
 * Logs in via http.request, injects the token into sessionStorage,
 * then captures the 3 tabs + the open Ctrl+K palette.
 */
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");
const http = require("http");

const ROOT = path.join(__dirname, "..");
const SHOTS = path.join(ROOT, ".shots");
const PORT = Number(process.env.JARVIS_PORT || 3199);
const BASE = "http://127.0.0.1:" + PORT;

let win = null;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function request(method, pathName, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      host: "127.0.0.1",
      port: PORT,
      path: pathName,
      method: method,
      headers: data
        ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) }
        : {}
    }, (res) => {
      let raw = "";
      res.on("data", (chunk) => { raw += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body: raw }));
    });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

async function waitForServer(maxMs) {
  const deadline = Date.now() + (maxMs || 25000);
  while (Date.now() < deadline) {
    try {
      const res = await request("GET", "/health");
      if (res.status === 200) return true;
    } catch (_) { /* not ready */ }
    await sleep(300);
  }
  return false;
}

async function getToken() {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, "server", "admin.config.json"), "utf8"));
  const res = await request("POST", "/api/admin/login", { password: cfg.adminPassword });
  let payload = null;
  try { payload = JSON.parse(res.body); } catch (_) { payload = null; }
  if (!payload || !payload.ok) throw new Error("login failed: " + res.body);
  return payload.token;
}

async function shot(fileName, token, setupScript) {
  if (!win) {
    win = new BrowserWindow({
      show: false,
      width: 1440,
      height: 980,
      webPreferences: { nodeIntegration: false, contextIsolation: true }
    });
  }
  await win.loadURL(BASE + "/admin/?noboot=1");
  await win.webContents.executeJavaScript(
    "sessionStorage.setItem('voxly:admin-token', " + JSON.stringify(token) + "); true;"
  );
  await win.loadURL(BASE + "/admin/?noboot=1");
  await sleep(2800);
  if (setupScript) {
    await win.webContents.executeJavaScript(setupScript + " true;");
    await sleep(1300);
  }
  const img = await win.webContents.capturePage();
  fs.mkdirSync(SHOTS, { recursive: true });
  const out = path.join(SHOTS, fileName);
  fs.writeFileSync(out, img.toPNG());
  console.log("[jarvis-shot] " + out);
}

(async () => {
  await app.whenReady();
  try {
    const ready = await waitForServer();
    if (!ready) throw new Error("server is not running on port " + PORT);
    const token = await getToken();
    console.log("[jarvis-shot] token acquired");

    await shot("jarvis-tab1.png", token, "activateTab('players');");
    await shot("jarvis-tab2.png", token, "activateTab('keys');");
    await shot("jarvis-tab3.png", token, "activateTab('system');");
    await shot("jarvis-cmdk.png", token, "activateTab('players'); openPalette();");
    console.log("[jarvis-shot] done");
  } catch (err) {
    console.error("[jarvis-shot] error: " + err.message);
    process.exitCode = 1;
  } finally {
    if (win) win.destroy();
    app.quit();
  }
})();
