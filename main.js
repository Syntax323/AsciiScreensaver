// ASCII Saver - main process: tray icon, settings, idle timer, fullscreen windows.
const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, screen, powerMonitor, nativeImage, shell, desktopCapturer, net, systemPreferences } = require('electron');
const MAC = process.platform === 'darwin';
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { spawn } = require('child_process');
const crypto = require('crypto');

// Bundled ffmpeg (inside the packaged app it lives in app.asar.unpacked).
function ffmpegPath() {
  if (process.env.ASCII_SAVER_FFMPEG) return process.env.ASCII_SAVER_FFMPEG;
  try { return require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked'); } catch { return 'ffmpeg'; }
}

const DEFAULTS = {
  enabled: true,
  timeoutMinutes: 5,
  mode: 'mystify',
  colorMode: 'color',
  charset: 'classic',
  fontSize: 14,
  contrast: 1.2,
  videoFit: 'cover',
  videos: [],          // [{ name, file, status: 'ready'|'converting'|'error', progress, source }]
  activeVideo: null,   // file path
  shuffleMinutes: 2,
  fps: 30,
  intro: 'ripple',       // videos: start paused and coarse, ripple up to full resolution, then play
  rippleSpeed: 1,        // ripple intro speed: 0.5 slow, 1 normal, 1.5 fast, 2 very fast
  introVideo: null,      // a video (file) to play once before the main video/mode
  lastVideoFolder: null, // where the Add videos dialog opens next time
  hideWindows: true,     // minimize all windows (like Show Desktop) while the saver runs
  loadIn: 'fade',        // 'none' | 'fade' | 'boxes' (desktop snapshot breaks into boxes, glitches, reveals the saver)
  loadInSpeed: 1,        // speed of every load-in animation: 0.5 slow ... 2 very fast (fade is 1.5 s at 1)
  exitAnim: true,        // play the load-in animation (fade / boxes) when the screensaver ends too
  exitSpeed: 1,          // its speed, separate from the load-in: 0.5 slow ... 2 very fast
  liveBoxes: true,       // box load-in over the live desktop (false: over a screenshot)
  hdrGamma: 1,           // box load-in on HDR monitors: snapshot contrast (gamma) ...
  hdrGain: 1,            // ... and brightness, to match what the HDR desktop looked like
  startTransition: 'cut', // after a start animation: 'cut' | 'fade' | 'boxes'
  videoSpeed: 1,         // playback speed of the video ...
  startSpeed: 1,         // ... and of the start animation (0.25 - 3)
  skipFullscreen: true,  // don't start while a fullscreen app/video/game is up
  showNowPlaying: true,  // album art + title widget while music plays
  animateMonitors: 'all', // 'all' | 'primary' (other monitors stay black)
  renderScale: 1,          // 1 = full resolution, 0.5 = half (chunky pixels)
  lowLatencyCanvas: true,  // Chromium low-latency canvas path (skips a compositor copy)
  previewHidden: false,
  collapsed: [],           // settings sections the user has folded away  // settings window: preview pane hidden (and not rendering)
  profiles: {},          // per-video / per-mode look: { 'video:<file>' | 'mode:<name>': { colorMode, charset, ... } }
  openAtLogin: false,
  autoUpdate: true,      // install new GitHub releases automatically
  pluginOptions: {},     // each plugin mode's own settings: { '<mode id>': { '<option>': value } }
};

if (!app.requestSingleInstanceLock()) { app.quit(); }

// Look settings are kept per video and per mode (see profiles above).
const LOOK_KEYS = ['colorMode', 'charset', 'fontSize', 'contrast', 'videoFit', 'fps', 'intro', 'introVideo', 'rippleSpeed', 'startTransition', 'videoSpeed', 'startSpeed'];
function profileKey(s) {
  return s.mode === 'video' ? (s.activeVideo ? 'video:' + s.activeVideo : 'mode:mystify') : 'mode:' + s.mode;
}
function effectiveLook(key) {
  const p = settings.profiles[key] || {}, out = {};
  for (const k of LOOK_KEYS) out[k] = p[k] !== undefined ? p[k] : settings[k];
  return out;
}

let settings = { ...DEFAULTS };
let tray = null;
let settingsWin = null;
let saverWins = [];
let overlayWins = [];     // live box load-in: transparent windows over the running desktop
let overlayLog = [];
let overlayShape = null;  // box proportions shared by every monitor
let overlaysStarted = false, handOverTimer = null;

// Start every monitor's boxes together, once all are ready (or after a time limit).
function overlaysGo(force) {
  const live = overlayWins.filter(o => !o.isDestroyed());
  if (overlaysStarted || !live.length || (!force && !live.every(o => o.ready))) return;
  overlaysStarted = true;
  for (const o of live) { showOverlay(o); o.webContents.send('overlay-go'); }
}
// Hand every monitor over to the screensaver together, once all have reached the glitch.
function overlaysHandOver(force) {
  const live = overlayWins.filter(o => !o.isDestroyed());
  if (!force && !live.every(o => o.outLayout !== undefined)) return;
  clearTimeout(handOverTimer);
  for (const o of live) overlayHandOver(o, o.outLayout || null);
}
let saverShownAt = 0;
let activityStreak = 0;
let lastIdle = 0;
let starting = false;       // between the idle trigger and the windows appearing
let cancelStart = false;
let minimizedByUs = false;  // we ran MinimizeAll and owe an UndoMinimizeALL

const userDir = () => app.getPath('userData');
const settingsFile = () => path.join(userDir(), 'settings.json');
const videoDir = () => path.join(userDir(), 'videos');

function loadSettings() {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch {}
  settings = { ...DEFAULTS, ...raw };
  const noTint = (o) => { if (o && (o.colorMode === 'green' || o.colorMode === 'amber')) o.colorMode = 'color'; };
  noTint(settings);
  for (const p of Object.values(settings.profiles || {})) noTint(p);
  if (!settings.enabled && settings.timeoutMinutes > 0) { settings.lastTimeout = settings.timeoutMinutes; settings.timeoutMinutes = 0; }   // "off" is now just 0 minutes
  // the old "Fade in" timer becomes Load-in None / speed
  if ('fadeSeconds' in raw) {
    if (Number(raw.fadeSeconds) === 0 && settings.loadIn === 'fade') settings.loadIn = 'none';
    if (!('loadInSpeed' in raw)) settings.loadInSpeed = Number(raw.fadeSeconds) >= 3 ? 0.5 : 1;
    delete settings.fadeSeconds;
  }
  // Ready clips must exist; unfinished conversions are retried; clips from v1
  // (full-size copies without a status) get converted once.
  settings.videos = (settings.videos || []).filter(v => {
    if (v.status === 'ready') return fs.existsSync(v.file);
    if (!v.status && fs.existsSync(v.file)) {
      v.source = v.file; v.legacyCopy = true;
      v.file = path.join(path.dirname(v.file), path.basename(v.file, path.extname(v.file)) + '.ascii.mp4');
      if (settings.activeVideo === v.source) settings.activeVideo = v.file;
    }
    if (v.source && fs.existsSync(v.source)) { v.status = 'converting'; v.progress = 0; return true; }
    return false;
  });
  if (settings.activeVideo && !settings.videos.some(v => v.file === settings.activeVideo))
    settings.activeVideo = settings.videos[0] ? settings.videos[0].file : null;
}
function saveSettings() {
  fs.mkdirSync(userDir(), { recursive: true });
  const tmp = settingsFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
  fs.renameSync(tmp, settingsFile());
}

// What the renderer needs: settings plus a file:// URL for the active video.
function rendererSettings() {
  const active = settings.videos.find(v => v.file === settings.activeVideo && v.status === 'ready');
  return {
    ...settings,
    platform: process.platform,                         // the settings page hides Windows-only options elsewhere
    look: effectiveLook(profileKey(settings)),
    lookKey: profileKey(settings),
    videoUrl: active ? pathToFileURL(active.file).href : null,
    videos: settings.videos.map(v => ({ ...v, url: pathToFileURL(v.file).href })),
  };
}
function broadcast() {
  const s = rendererSettings();
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('settings', s);
  buildTrayMenu();
}

// ------------------------------------------------------------------ screensaver windows
// Windows' own Show Desktop machinery: Shell.Application.MinimizeAll / UndoMinimizeALL.
// UndoMinimizeALL only restores what MinimizeAll minimized.
function shellWindows(action) {
  if (process.platform !== 'win32') return Promise.resolve();
  return new Promise((resolve) => {
    let p;
    try {
      p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
        `(New-Object -ComObject Shell.Application).${action}()`], { windowsHide: true });
    } catch { return resolve(); }
    const t = setTimeout(() => { try { p.kill(); } catch {} resolve(); }, 4000);
    p.on('exit', () => { clearTimeout(t); resolve(); });
    p.on('error', () => { clearTimeout(t); resolve(); });
  });
}

// ------------------------------------------------------------------ Windows helper
/* helpers/winhelper.ps1 runs while needed and answers "is something fullscreen?"
 * and "what is playing?" (Windows media controls). It is copied out of the app
 * archive because PowerShell can't read inside app.asar. */
let helper = null, helperBuf = '', helperSeq = 0, helperLastUse = 0;
const helperWaiters = new Map();
const helperSupported = () => process.platform === 'win32' || !!process.env.ASCII_SAVER_FAKE_HELPER;

function ensureHelper() {
  if (helper || !helperSupported()) return helper;
  try {
    if (process.env.ASCII_SAVER_FAKE_HELPER) {           // tests on non-Windows machines
      helper = spawn(process.execPath, [process.env.ASCII_SAVER_FAKE_HELPER], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    } else {
      const script = fs.readFileSync(path.join(__dirname, 'helpers', 'winhelper.ps1'), 'utf8');
      const dest = path.join(userDir(), 'winhelper.ps1');
      fs.mkdirSync(userDir(), { recursive: true });
      if (!fs.existsSync(dest) || fs.readFileSync(dest, 'utf8') !== '﻿' + script) fs.writeFileSync(dest, '﻿' + script, 'utf8');
      helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', dest],
        { windowsHide: true, env: { ...process.env, ASCII_SAVER_PID: String(process.pid) } });   // our own windows never count as fullscreen
    }
  } catch { helper = null; return null; }
  helperBuf = '';
  helperLastUse = Date.now();
  const me = helper;
  helper.stdout.setEncoding('utf8');
  helper.stdout.on('data', (d) => {
    helperBuf += d;
    let i;
    while ((i = helperBuf.indexOf('\n')) >= 0) {
      const line = helperBuf.slice(0, i).trim();
      helperBuf = helperBuf.slice(i + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      const w = helperWaiters.get(msg.id);
      if (w) { helperWaiters.delete(msg.id); clearTimeout(w.timer); w.resolve(msg); }
    }
  });
  helper.stderr.on('data', () => {});
  const gone = () => {
    if (helper === me) helper = null;
    for (const [, w] of helperWaiters) { clearTimeout(w.timer); w.resolve(null); }
    helperWaiters.clear();
  };
  helper.on('exit', gone);
  helper.on('error', gone);
  return helper;
}

function askHelper(cmd, timeoutMs = 8000, arg) {
  return new Promise((resolve) => {
    const h = ensureHelper();
    if (!h) return resolve(null);
    helperLastUse = Date.now();
    const id = ++helperSeq;
    const timer = setTimeout(() => { helperWaiters.delete(id); resolve(null); }, timeoutMs);
    helperWaiters.set(id, { resolve, timer });
    try { h.stdin.write(`${cmd} ${id}${arg !== undefined ? ' ' + arg : ''}\n`); } catch { clearTimeout(timer); helperWaiters.delete(id); resolve(null); }
  });
}

function stopHelper() {
  const h = helper;
  helper = null;
  if (h) { try { h.stdin.write('quit 0\n'); } catch {} setTimeout(() => { try { h.kill(); } catch {} }, 1500); }
}

// SHQueryUserNotificationState: 2 = fullscreen app/video, 3 = Direct3D fullscreen game, 4 = presentation mode
let lastHoldNote = '', holdNotes = [];
async function fullscreenActive() {
  const r = await askHelper('state');
  if (!r) return false;
  const full = Array.isArray(r.fullscreen) ? r.fullscreen : r.fullscreen ? [r.fullscreen] : [];
  const busy = [2, 3, 4].includes(r.quns) || full.length > 0;
  if (busy) {   // say why in the log (once per thing holding it off)
    const why = full.length ? full.map(f => `${f.process || '?'} "${f.title || f.class || ''}"`).join(', ') : `Windows reports a fullscreen/presentation app (state ${r.quns})`;
    if (why !== lastHoldNote) {
      lastHoldNote = why;
      const note = `${new Date().toISOString()} held off: ${why}`;
      holdNotes.push(note);
      try { appendLog(note); } catch {}
    }
  } else lastHoldNote = '';
  return busy;
}
function appendLog(line) { fs.appendFileSync(path.join(userDir(), 'display-log.txt'), line + '\n'); }

// ------------------------------------------------------------------ now playing
let mediaTimer = null, mediaArt = { key: null, art: null };
function startMediaPolling() {
  stopMediaPolling();
  if (!settings.showNowPlaying || !helperSupported()) return;
  askHelper('resetart');                 // make sure the first answer carries the cover
  const poll = async () => {
    const r = await askHelper('media');
    if (!r || !saverWins.length) return;
    if (r.art) mediaArt = { key: r.key, art: r.art };
    const msg = { playing: !!r.playing, kind: r.kind, title: r.title, artist: r.artist, album: r.album, key: r.key,
                  art: mediaArt.key === r.key ? mediaArt.art : null };
    const w = saverWins.find(x => x.isLeftmost && !x.isDestroyed());
    if (w) w.webContents.send('media', msg);
  };
  poll();
  mediaTimer = setInterval(poll, 2000);
}
function stopMediaPolling() { clearInterval(mediaTimer); mediaTimer = null; }

function fadeIn(w, ms) {
  const t0 = Date.now();
  const iv = setInterval(() => {
    if (w.isDestroyed()) return clearInterval(iv);
    const k = Math.min(1, (Date.now() - t0) / ms);
    w.setOpacity(k * k * (3 - 2 * k));   // smoothstep
    if (k >= 1) { clearInterval(iv); unlayer(w); }
  }, 16);
}

/* A window that has ever had its opacity set is a "layered" window on Windows, and
 * DWM must blend it every frame. After the fade, the helper clears WS_EX_LAYERED so
 * the window can be presented directly. Result goes to display-log.txt. */
async function unlayer(w) {
  if (!helperSupported() || w.isDestroyed()) return;
  const buf = w.getNativeWindowHandle();
  const hwnd = buf.length >= 8 ? buf.readBigUInt64LE(0).toString() : String(buf.readUInt32LE(0));
  const r = await askHelper('unlayer', 5000, hwnd);
  const info = w.displayInfo || {};
  const line = r && r.type === 'unlayer'
    ? `unlayer display ${info.id}: was layered ${r.wasLayered}, now layered ${r.layered}`
    : `unlayer display ${info.id}: failed ${r ? (r.message || r.type) : '(no helper answer)'}`;
  try { fs.appendFileSync(path.join(userDir(), 'display-log.txt'), line + '\n'); } catch {}
}

function notifySaverActive(on) {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('saver-active', on);
}
// Windows reports HDR monitors with a linear / scRGB / PQ colour space.
// (wide-colour 10-bit monitors count too: an HDR monitor can report P3 at 10 bits)
function isHdr(d) {
  const cs = String(d.colorSpace || '');
  return /HDR|PQ|LINEAR|SCRGB|HLG/i.test(cs) || (/P3|BT2020/i.test(cs) && (d.depthPerComponent || 8) >= 10);
}

// Capture source id of every monitor (live box load-in), keyed by display id.
async function screenSources() {
  const out = {};
  try {
    const ds = screen.getAllDisplays();
    const s = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    s.forEach((x, i) => { const id = x.display_id || (s.length === ds.length ? String(ds[i].id) : ''); if (id) out[id] = x.id; });
  } catch {}
  return out;
}

/* Live box load-in: a transparent, click-through window over one monitor that draws the
 * boxes over the running desktop. Kept out of screen captures so the live capture inside
 * the boxes doesn't see the boxes themselves. */
function createOverlay(d, sourceId, saverWin) {
  const b = d.bounds;
  const o = new BrowserWindow({
    x: Math.round(b.x + b.width / 2 - 50), y: Math.round(b.y + b.height / 2 - 50), width: 100, height: 100,
    frame: false, show: false, transparent: true, hasShadow: false, thickFrame: false,
    skipTaskbar: true, resizable: false, movable: false, focusable: false, minimizable: false,
    alwaysOnTop: true, fullscreenable: false, ...(MAC ? { enableLargerThanScreen: true } : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
  });
  o.setAlwaysOnTop(true, 'screen-saver');
  o.setIgnoreMouseEvents(true);
  o.setContentProtection(true);      // excluded from capture (Windows 10 2004+)
  o.displayBounds = b;
  o.displayId = d.id;
  // live capture only where it's needed: HDR monitors (a screenshot can't match them);
  // SDR monitors fill the boxes from a quick screenshot, which matches them exactly
  o.overlayInfo = { sourceId: isHdr(d) ? sourceId : null, useSnapshot: !isHdr(d), shape: overlayShape, width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor),
    speed: Number(settings.loadInSpeed) || 1, correction: isHdr(d) ? [Number(settings.hdrGamma) || 1, Number(settings.hdrGain) || 1] : [1, 1] };
  o.saverWin = saverWin;
  saverWin.overlay = o;
  o.loadFile(path.join(__dirname, 'src', 'overlay.html'));
  o.once('ready-to-show', () => placeOn(o, b));
  setTimeout(() => overlaysGo(true), 5000);      // a capture slow to start: start everyone anyway
  o.on('closed', () => { overlayWins = overlayWins.filter(x => x !== o); });
  overlayWins.push(o);
}
function showOverlay(o) {
  if (o.isDestroyed() || o.shownOnce) return;
  o.shownOnce = true;
  setTimeout(() => overlayHandOver(o, null), 12000);   // never stall: hand over even if the overlay never finishes
  placeOn(o, o.displayBounds);
  o.showInactive();                  // don't take focus from what you were doing
  placeOn(o, o.displayBounds);
}
function overlayHandOver(o, layout) {
  const w = o.saverWin;
  if (!w || w.isDestroyed() || w.startOutLayout !== undefined) return;
  w.startOutLayout = layout || null;
  if (w.startOutResolve) w.startOutResolve(w.startOutLayout);
}

// Quick screenshot of one monitor (live load-in fallback): JPEG at its own size.
async function captureOne(displayId) {
  try {
    const d = screen.getAllDisplays().find(x => x.id === displayId);
    if (!d) return null;
    const size = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
    const s = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const src = s.find(x => x.display_id === String(displayId)) || (s.length === 1 ? s[0] : null);
    return src && !src.thumbnail.isEmpty() ? 'data:image/jpeg;base64,' + src.thumbnail.toJPEG(92).toString('base64') : null;
  } catch { return null; }
}

// Snapshot every monitor (for the box load-in), keyed by display id. Taken before any
// windows are hidden, so it shows the desktop exactly as it was.
async function captureScreens() {
  const out = {};
  try {
    const ds = screen.getAllDisplays();
    const size = { width: Math.max(...ds.map(d => Math.round(d.size.width * d.scaleFactor))),
                   height: Math.max(...ds.map(d => Math.round(d.size.height * d.scaleFactor))) };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    sources.forEach((s, i) => {
      const id = s.display_id || (sources.length === ds.length ? String(ds[i].id) : '');
      if (!id || s.thumbnail.isEmpty()) return;
      const d = ds.find(x => String(x.id) === id);
      let img = s.thumbnail;
      if (d) {   // exact physical resolution of that monitor, lossless
        const W = Math.round(d.size.width * d.scaleFactor), H = Math.round(d.size.height * d.scaleFactor);
        const sz = img.getSize();
        if (sz.width !== W || sz.height !== H) img = img.resize({ width: W, height: H, quality: 'best' });
      }
      out[id] = img.toDataURL();   // PNG
    });
  } catch {}
  return out;
}

// The box load-in's desktop pictures. On macOS this needs the Screen Recording permission:
// without it the boxes start from black instead of asking for it every time.
function canCapture() {
  if (!MAC) return true;
  try { return systemPreferences.getMediaAccessStatus('screen') === 'granted'; } catch { return false; }
}

async function showSaver() {
  if (saverWins.length || starting || exiting) return;
  starting = true;
  cancelStart = false;
  notifySaverActive(true);
  const boxes = settings.loadIn === 'boxes';
  const live = boxes && settings.liveBoxes !== false && canCapture();
  overlayLog = [];
  overlaysStarted = false;
  clearTimeout(handOverTimer);
  overlayShape = { weights: Array.from({ length: 16 }, () => 0.55 + Math.random() * 1.05),
    chunk: Array.from({ length: 24 }, (_, i) => (i % 2 ? 2 + Math.floor(Math.random() * 4) : 3 + Math.floor(Math.random() * 6))),
    seed: Math.random() * 100 };
  const shots = boxes && !live && canCapture() ? await captureScreens() : {};
  const sources = live ? await screenSources() : {};
  // With the box load-in the windows are minimized afterwards, hidden behind the snapshot.
  if (!boxes && settings.hideWindows && process.platform === 'win32') {
    await shellWindows('MinimizeAll');
    minimizedByUs = true;
    await new Promise(r => setTimeout(r, 350));   // let the minimize animations settle
  }
  starting = false;
  if (cancelStart) { cancelStart = false; restoreWindows(); notifySaverActive(false); return; }
  const speed = Number(settings.loadInSpeed) || 1;
  saverShownAt = Date.now();
  placementLogged = false;
  activityStreak = 0;
  const displays = screen.getAllDisplays();
  const leftmost = displays.reduce((a, d) => (d.bounds.x < a.bounds.x || (d.bounds.x === a.bounds.x && d.bounds.y > a.bounds.y)) ? d : a, displays[0]);
  for (const d of displays) {
    const b = d.bounds;
    const hdr = isHdr(d);
    // window fade: the Fade load-in; with boxes only a quick blend on HDR monitors, where
    // the snapshot can't match the live HDR desktop exactly
    const fadeMs = boxes ? (hdr && !live ? Math.round(200 / speed) : 0) : settings.loadIn === 'fade' ? Math.round(1500 / speed) : 0;
    // Start small in the middle of the target monitor so Windows gives the window
    // that monitor's scaling (DPI) from the start; it is sized to cover it below.
    const w = new BrowserWindow({
      x: Math.round(b.x + b.width / 2 - 50), y: Math.round(b.y + b.height / 2 - 50), width: 100, height: 100,
      frame: false, show: false, backgroundColor: '#000000', hasShadow: false, thickFrame: false,
      skipTaskbar: true, resizable: false, movable: false, focusable: true, minimizable: false,
      alwaysOnTop: true, fullscreenable: false, ...(MAC ? { enableLargerThanScreen: true } : {}),
      ...(fadeMs ? { opacity: 0 } : {}),   // no opacity at all without a fade: keeps the window non-layered
      webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
    });
    w.setAlwaysOnTop(true, 'screen-saver');
    w.setMenuBarVisibility(false);
    const black = settings.animateMonitors === 'primary' && d.id !== screen.getPrimaryDisplay().id;
    w.loadFile(path.join(__dirname, 'src', 'saver.html'), black ? { query: { static: '1' } } : undefined);
    const reveal = () => {
      if (w.isDestroyed() || w.revealed) return;
      w.revealed = true;
      w.show();
      placeOn(w, b);                                   // again once shown: Windows may rescale on the move
      if (d.id === screen.getPrimaryDisplay().id) w.focus();
      if (fadeMs) fadeIn(w, fadeMs);
      setTimeout(() => { placeOn(w, b); logPlacement(); if (!fadeMs) unlayer(w); }, 400);
      if (boxes && saverWins.every(x => x.isDestroyed() || x.revealed)) minimizeBehind();
      if (w.overlay) {                                 // live load-in: the overlay has been taken over
        const o = w.overlay;
        setTimeout(() => { if (!o.isDestroyed()) o.destroy(); }, 60);
      }
    };
    w.once('ready-to-show', () => {
      placeOn(w, b);
      // box load-in: stay hidden until the snapshot is on screen (no black flash), max 3 s
      if (!boxes || w.transitionShown) reveal();
      else { w.revealWhenReady = reveal; setTimeout(reveal, live ? 20000 : 3000); }
    });
    w.displayInfo = { id: d.id, bounds: b, scaleFactor: d.scaleFactor, hdr, colorSpace: d.colorSpace, depth: d.depthPerComponent };
    w.isLeftmost = d.id === leftmost.id;
    w.transitionImage = boxes && !live ? (shots[String(d.id)] || null) : undefined;
    w.liveOut = live;
    if (live) createOverlay(d, sources[String(d.id)] || null, w);
    w.on('closed', () => { saverWins = saverWins.filter(x => x !== w); });
    saverWins.push(w);
  }
  startMediaPolling();
}
// Cover exactly one monitor. Mixed-DPI setups can make Windows scale the size on the
// first move, so check the result and correct it (a couple of tries at most).
function placeOn(w, b) {
  if (w.isDestroyed()) return;
  for (let i = 0; i < 3; i++) {
    w.setBounds(b);
    const g = w.getBounds();
    if (g.x === b.x && g.y === b.y && g.width === b.width && g.height === b.height) return;
  }
}

// Record monitor layout and where each screensaver window ended up, for troubleshooting.
let placementLogged = false;
function logPlacement() {
  if (placementLogged) return;
  if (saverWins.some(w => !w.isDestroyed() && !w.isVisible())) return;   // wait for all
  placementLogged = true;
  try {
    const lines = [`ASCII Saver ${APP_VERSION} - ${new Date().toISOString()}`];
    if (holdNotes.length) { lines.push('before starting:', ...holdNotes.slice(-5).map(n => '  ' + n)); holdNotes = []; }
    for (const w of saverWins) {
      if (w.isDestroyed()) continue;
      const i = w.displayInfo, g = w.getBounds();
      const ok = g.x === i.bounds.x && g.y === i.bounds.y && g.width === i.bounds.width && g.height === i.bounds.height;
      lines.push(`display ${i.id} scale ${i.scaleFactor} bounds ${JSON.stringify(i.bounds)} -> window ${JSON.stringify(g)} ${ok ? 'OK' : 'MISMATCH'}${w.isLeftmost ? ' (leftmost)' : ''}`);
      lines.push(`  colour space ${i.colorSpace || '?'}, ${i.depth || '?'} bits per channel -> ${i.hdr ? 'HDR' : 'SDR'}`);
      if (w.liveOut) lines.push(`  load-in boxes: live desktop${w.startOutLayout ? '' : ' (hand-over timed out)'}`);
      for (const m of overlayLog.filter(m => m.startsWith(String(i.id) + ':'))) lines.push('  ' + m.slice(m.indexOf(':') + 2));
      if (w.transitionImage !== undefined) lines.push(`  load-in boxes: snapshot ${w.transitionImage ? Math.round(w.transitionImage.length / 1024) + ' KB' : 'missing (shows black)'}`);
    }
    fs.writeFileSync(path.join(userDir(), 'display-log.txt'), lines.join('\n') + '\n');
  } catch {}
}

// Box load-in: minimize everything once the saver covers every monitor.
async function minimizeBehind() {
  if (!(settings.hideWindows && process.platform === 'win32') || minimizedByUs) return;
  minimizedByUs = true;
  await shellWindows('MinimizeAll');
  if (!saverWins.length) { minimizedByUs = true; restoreWindows(); return; }   // exited meanwhile
  const p = saverWins.find(x => !x.isDestroyed() && x.displayInfo && x.displayInfo.id === screen.getPrimaryDisplay().id);
  if (p && p.isVisible()) p.focus();
}

function restoreWindows() {
  if (!minimizedByUs) return;
  minimizedByUs = false;
  shellWindows('UndoMinimizeALL');
}
function hideSaver() {
  if (starting) { cancelStart = true; return; }
  if (exiting) return;                                // the exit animation is already playing
  const anim = settings.exitAnim !== false ? settings.loadIn : 'none';
  const live = saverWins.filter(w => !w.isDestroyed());
  // still loading in (load-in overlays up, a window not shown yet): just close
  const loading = overlayWins.some(o => !o.isDestroyed()) || live.some(w => !w.revealed) || Date.now() - saverShownAt < 1200;
  if (!live.length || loading || (anim !== 'fade' && anim !== 'boxes')) return closeSaverNow();
  exiting = true;
  stopMediaPolling();
  for (const w of live) { w.setIgnoreMouseEvents(true); w.webContents.send('saver-exiting'); }
  clearTimeout(exitTimer);
  exitTimer = setTimeout(closeSaverNow, 8000);          // never get stuck on the way out
  if (anim === 'fade') exitFade(live); else exitBoxes(live).catch(() => closeSaverNow());
}
function closeSaverNow() {
  clearTimeout(exitTimer);
  exiting = false;
  if (saverWins.length) notifySaverActive(false);
  stopMediaPolling();
  const wins = saverWins.concat(overlayWins, exitWins);
  saverWins = []; overlayWins = []; exitWins = [];
  for (const w of wins) if (!w.isDestroyed()) w.destroy();
  restoreWindows();
}

// ------------------------------------------------------------------ exit animation
// Plays the selected load-in (Fade or Boxes) on the way out, at its own speed.
let exiting = false, exitTimer = null, exitWins = [], exitStarted = false;
const exitSpeed = () => Math.max(0.25, Number(settings.exitSpeed) || 1);

// Fade: the windows come back underneath while the running screensaver fades away.
async function exitFade(wins) {
  restoreWindows();
  const ms = Math.round(1500 / exitSpeed());
  // a window whose layered style was cleared after its fade-in has to get it back,
  // or the opacity change does nothing
  await Promise.all(wins.map(w => relayer(w)));
  for (const w of wins) fadeOut(w, ms);
  clearTimeout(exitTimer);
  exitTimer = setTimeout(closeSaverNow, ms + 150);
}
function fadeOut(w, ms) {
  const t0 = Date.now();
  const iv = setInterval(() => {
    if (w.isDestroyed()) return clearInterval(iv);
    const k = Math.min(1, (Date.now() - t0) / ms);
    w.setOpacity(1 - k * k * (3 - 2 * k));   // smoothstep
    if (k >= 1) clearInterval(iv);
  }, 16);
}
async function relayer(w) {
  if (!helperSupported() || w.isDestroyed()) return;
  const buf = w.getNativeWindowHandle();
  const hwnd = buf.length >= 8 ? buf.readBigUInt64LE(0).toString() : String(buf.readUInt32LE(0));
  await askHelper('layer', 600, hwnd);
}

// Boxes: a copy of the screensaver breaks into the same 12 boxes over it, glitches,
// the screensaver closes behind them and the boxes drop away to reveal the desktop.
// The boxes live in transparent windows above the screensaver, one per monitor.
async function exitBoxes(wins) {
  exitStarted = false;
  const snap = (w) => Promise.race([
    w.webContents.executeJavaScript('window.__exitSnapshot ? window.__exitSnapshot() : null', true),
    new Promise(r => setTimeout(() => r(null), 900)),
  ]).catch(() => null);
  const shots = await Promise.all(wins.map(snap));
  if (!exiting) return;
  const shape = { weights: Array.from({ length: 16 }, () => 0.55 + Math.random() * 1.05),
    chunk: Array.from({ length: 24 }, (_, i) => (i % 2 ? 2 + Math.floor(Math.random() * 4) : 3 + Math.floor(Math.random() * 6))),
    seed: Math.random() * 100 };
  wins.forEach((w, i) => {
    if (w.isDestroyed()) return;
    const b = w.displayInfo.bounds;
    const o = new BrowserWindow({
      x: Math.round(b.x + b.width / 2 - 50), y: Math.round(b.y + b.height / 2 - 50), width: 100, height: 100,
      frame: false, show: false, transparent: true, hasShadow: false, thickFrame: false,
      skipTaskbar: true, resizable: false, movable: false, focusable: false, minimizable: false,
      alwaysOnTop: true, fullscreenable: false, ...(MAC ? { enableLargerThanScreen: true } : {}),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
    });
    o.setAlwaysOnTop(true, 'screen-saver');
    o.setIgnoreMouseEvents(true);
    o.displayBounds = b;
    o.saverOf = w;
    o.exitInfo = { image: shots[i] || null, shape, speed: exitSpeed(), width: b.width, height: b.height };
    o.loadFile(path.join(__dirname, 'src', 'exit.html'));
    o.once('ready-to-show', () => placeOn(o, b));       // full size before the page lays out its boxes
    o.on('closed', () => { exitWins = exitWins.filter(x => x !== o); });
    exitWins.push(o);
  });
  clearTimeout(exitTimer);
  exitTimer = setTimeout(() => exitGo(true), 2500);     // a slow window: start the others anyway
}
function exitGo(force) {
  const live = exitWins.filter(o => !o.isDestroyed());
  if (exitStarted) return;
  if (!live.length) return closeSaverNow();
  if (!force && !live.every(o => o.ready)) return;
  exitStarted = true;
  for (const o of live) {
    if (!o.ready) { o.destroy(); continue; }            // never got going: its screensaver just closes with the rest
    placeOn(o, o.displayBounds);
    o.showInactive();
    placeOn(o, o.displayBounds);
    o.webContents.send('exit-go');
  }
  clearTimeout(exitTimer);
  exitTimer = setTimeout(closeSaverNow, Math.round(BOX_SECONDS * 1000 / exitSpeed()) + 2500);
}
// Every monitor is covered by its boxes: close the screensaver behind them, bring the windows back.
function exitCovered() {
  if (!exitWins.every(o => o.isDestroyed() || o.covered)) return;
  const wins = saverWins; saverWins = [];
  for (const w of wins) if (!w.isDestroyed()) w.destroy();
  notifySaverActive(false);
  restoreWindows();
}
const BOX_SECONDS = 2;                                   // the whole box animation at speed 1 (about 1.8 s)

// Poll system idle time (seconds since last keyboard/mouse input, system-wide).
let nextTryAt = 0, checking = false;
function idleTick() {
  const idle = powerMonitor.getSystemIdleTime();
  const T = settings.timeoutMinutes * 60;
  if (!saverWins.length && !starting) {
    // warm the helper up shortly before it's needed; let it go when it's been idle a while
    if (settings.enabled && settings.skipFullscreen && idle >= T - 15) ensureHelper();
    else if (helper && Date.now() - helperLastUse > 60000) stopHelper();
  }
  // live load-in: the overlays don't take input, so any keyboard/mouse use exits right away
  if (overlayWins.some(o => !o.isDestroyed() && o.shownOnce) && Date.now() - saverShownAt > 500 && idle < 0.5) { hideSaver(); lastIdle = idle; return; }
  if (saverWins.length) {
    // Backup exit path (the saver pages also exit on mouse/keys themselves):
    // input that keeps coming for ~1.5s closes the saver; a single bump of the desk doesn't.
    if (Date.now() - saverShownAt > 2500 && idle < 1) activityStreak++;
    else activityStreak = 0;
    if (activityStreak >= 3) hideSaver();
  } else if (!starting && !checking && settings.enabled && idle >= T && Date.now() >= nextTryAt) {
    nextTryAt = Date.now() + 5000;      // re-check every 5 s while something is fullscreen
    if (!settings.skipFullscreen || !helperSupported()) { showSaver(); }
    else {
      checking = true;
      fullscreenActive().then((busy) => {
        checking = false;
        if (!busy && !saverWins.length && powerMonitor.getSystemIdleTime() >= T) showSaver();
      });
    }
  }
  lastIdle = idle;
}

// ------------------------------------------------------------------ settings window
// The settings window narrows to just the controls when the preview is hidden.
const NARROW_W = 600;
let wideWidth = 1060;
function fitSettingsWindow() {
  if (!settingsWin || settingsWin.isDestroyed() || settingsWin.isMaximized()) return;
  const [w, h] = settingsWin.getSize();
  if (settings.previewHidden) {
    if (w > NARROW_W) wideWidth = w;
    settingsWin.setMinimumSize(520, 600);
    settingsWin.setSize(NARROW_W, h);
  } else {
    settingsWin.setMinimumSize(820, 600);
    settingsWin.setSize(Math.max(wideWidth, 1060), h);
  }
}
function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: settings.previewHidden ? NARROW_W : 1060, height: 720,
    minWidth: settings.previewHidden ? 520 : 820, minHeight: 600,
    backgroundColor: '#0a0a0a', title: 'ASCII Saver', autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  settingsWin.loadFile(path.join(__dirname, 'src', 'settings.html'));
  settingsWin.on('closed', () => { settingsWin = null; });
}

// ------------------------------------------------------------------ pre-conversion
/* Each video is converted once, on import, into a small clip near character-cell
 * resolution (max 480 px wide, max 30 fps, no audio). Playing that back costs
 * almost nothing, and the GPU picks glyphs and colors per frame, so color mode,
 * character set and size can still change without converting again. */
let converting = false;
let lastBroadcast = 0;

function importVideos(paths) {
  fs.mkdirSync(videoDir(), { recursive: true });
  const first = paths.find(p => p && fs.existsSync(p));
  if (first) settings.lastVideoFolder = path.dirname(first);
  for (const src of paths) {
    if (!src || !fs.existsSync(src)) continue;
    const base = path.basename(src);
    const stem = path.basename(base, path.extname(base)).replace(/[^\w .-]+/g, '_');
    let dest = path.join(videoDir(), stem + '.ascii.mp4');
    for (let i = 1; fs.existsSync(dest) || settings.videos.some(v => v.file === dest); i++)
      dest = path.join(videoDir(), `${stem} ${i}.ascii.mp4`);
    settings.videos.push({ name: base, file: dest, source: src, status: 'converting', progress: 0 });
    settings.activeVideo = dest;
    settings.mode = 'video';
  }
  saveSettings();
  broadcast();
  pumpQueue();
}

function pumpQueue() {
  if (converting) return;
  const job = settings.videos.find(v => v.status === 'converting');
  if (!job) return;
  converting = true;
  convert(job).then(async () => {
    const st = await fs.promises.stat(job.file);          // confirm the clip landed
    if (!st.size) throw new Error('empty output');
    if (job.status === 'cancelled') { await fs.promises.unlink(job.file).catch(() => {}); return; }
    job.status = 'ready';
    if (job.legacyCopy) fs.promises.unlink(job.source).catch(() => {});
    delete job.source; delete job.progress; delete job.legacyCopy; delete job.error;
  }).catch((e) => {
    job.status = 'error';
    job.error = String(e.message || e).trim().split('\n').slice(-1)[0].slice(0, 160);
    fs.promises.unlink(job.file).catch(() => {});
  }).finally(() => {
    converting = false;
    saveSettings();
    broadcast();
    pumpQueue();
  });
}

function convert(job) {
  return new Promise((resolve, reject) => {
    const tmp = job.file + '.part.mp4';
    const args = ['-hide_banner', '-nostats', '-y', '-i', job.source, '-an', '-sn', '-dn',
      '-vf', "scale='min(480,iw)':-2:flags=area,format=yuv420p", '-fpsmax', '30',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-movflags', '+faststart',
      '-progress', 'pipe:1', tmp];
    const p = spawn(ffmpegPath(), args, { windowsHide: true });
    let duration = 0, errTail = '';
    p.stderr.on('data', (d) => {
      const t = d.toString();
      errTail = (errTail + t).slice(-2000);
      const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(errTail);
      if (m && !duration) duration = (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]);
    });
    p.stdout.on('data', (d) => {
      const m = /out_time_us=(\d+)/.exec(d.toString());
      if (m && duration) {
        job.progress = Math.min(99, Math.round((+m[1] / 1e6) / duration * 100));
        if (Date.now() - lastBroadcast > 300) { lastBroadcast = Date.now(); broadcast(); }
      }
    });
    p.on('error', reject);
    p.on('close', (code) => {
      if (code !== 0) { fs.promises.unlink(tmp).catch(() => {}); return reject(new Error(errTail.trim() || `ffmpeg exited ${code}`)); }
      fs.promises.rename(tmp, job.file).then(resolve, reject);
    });
  });
}

// ------------------------------------------------------------------ tray
function buildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Start screensaver now', click: () => setTimeout(showSaver, 400) },
    { label: 'Settings…', click: openSettings },
    { type: 'separator' },
    { label: settings.enabled ? `Start after ${settings.timeoutMinutes} min idle` : 'Start when idle (off)', type: 'checkbox', checked: settings.enabled,
      click: (m) => {
        settings.enabled = m.checked;
        settings.timeoutMinutes = m.checked ? (settings.lastTimeout || DEFAULTS.timeoutMinutes) : 0;
        saveSettings(); broadcast();
      } },
    { type: 'separator' },
    { label: updateMenuLabel(), click: () => checkForUpdates(true), enabled: !['checking', 'downloading', 'installing'].includes(update.state) },
    { label: 'Quit ASCII Saver', click: () => { app.isQuitting = true; app.quit(); } },
  ]));
  tray.setToolTip(settings.enabled ? `ASCII Saver: on (${settings.timeoutMinutes} min)` : 'ASCII Saver: paused');
}

// ------------------------------------------------------------------ IPC
ipcMain.handle('get-settings', () => rendererSettings());
ipcMain.handle('set-settings', (_e, patch) => {
  const allowed = ['enabled', 'timeoutMinutes', 'mode', 'activeVideo', 'shuffleMinutes', 'openAtLogin', 'hideWindows', 'loadInSpeed', 'exitAnim', 'exitSpeed', 'liveBoxes', 'hdrGamma', 'hdrGain', 'skipFullscreen', 'showNowPlaying', 'previewHidden', 'collapsed', 'loadIn', 'animateMonitors', 'renderScale', 'lowLatencyCanvas', 'autoUpdate'];
  const prevKey = profileKey(settings);
  const prevLook = effectiveLook(prevKey);
  for (const k of allowed) if (k in patch) settings[k] = patch[k];
  if ('pluginOptions' in patch) settings.pluginOptions = cleanPluginOptions(patch.pluginOptions);
  if (!settings.profiles || typeof settings.profiles !== 'object') settings.profiles = {};
  const key = profileKey(settings);
  // a video/mode you haven't styled yet starts from the look you were just using
  if (key !== prevKey && !settings.profiles[key] && key !== 'mode:shuffle') settings.profiles[key] = { ...prevLook };
  const lookPatch = {};
  for (const k of LOOK_KEYS) if (k in patch) lookPatch[k] = patch[k];
  if ('fps' in lookPatch) lookPatch.fps = Math.max(10, Math.min(60, Math.round(Number(lookPatch.fps) || 30)));
  if (Object.keys(lookPatch).length && key !== 'mode:shuffle') {
    if ('fontSize' in lookPatch) lookPatch.fontSize = Math.max(6, Math.min(40, Number(lookPatch.fontSize) || DEFAULTS.fontSize));
    settings.profiles[key] = { ...effectiveLook(key), ...lookPatch };
  }
  settings.timeoutMinutes = Math.max(0, Math.min(240, Math.round(Number(settings.timeoutMinutes) || 0)));
  if ('timeoutMinutes' in patch) {
    settings.enabled = settings.timeoutMinutes > 0;
    if (settings.timeoutMinutes > 0) settings.lastTimeout = settings.timeoutMinutes;
  }
  if ('openAtLogin' in patch && (process.platform === 'win32' || MAC)) {
    app.setLoginItemSettings({ openAtLogin: !!settings.openAtLogin, args: ['--hidden'] });
  }
  saveSettings();
  broadcast();
  if ('previewHidden' in patch) fitSettingsWindow();
  return rendererSettings();
});
ipcMain.handle('add-videos', async () => {
  const r = await dialog.showOpenDialog(settingsWin, {
    title: 'Add videos', properties: ['openFile', 'multiSelections'],
    defaultPath: settings.lastVideoFolder && fs.existsSync(settings.lastVideoFolder) ? settings.lastVideoFolder : app.getPath('videos'),
    filters: [{ name: 'Videos', extensions: ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'ogv'] }],
  });
  if (!r.canceled) importVideos(r.filePaths);
  return rendererSettings();
});
ipcMain.handle('import-paths', (_e, paths) => { importVideos(paths); return rendererSettings(); });
ipcMain.handle('remove-video', async (_e, file) => {
  delete settings.profiles['video:' + file];
  for (const p of Object.values(settings.profiles)) if (p.introVideo === file) p.introVideo = null;
  if (settings.introVideo === file) settings.introVideo = null;
  const v = settings.videos.find(x => x.file === file);
  if (v && v.status === 'converting') v.status = 'cancelled';   // a running job finishes, then is discarded
  settings.videos = settings.videos.filter(v => v.file !== file);
  if (settings.activeVideo === file) settings.activeVideo = settings.videos[0] ? settings.videos[0].file : null;
  try { if (file.startsWith(videoDir())) await fs.promises.unlink(file); } catch {}
  saveSettings();
  broadcast();
  return rendererSettings();
});
ipcMain.handle('get-transition', (e) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (w && w.liveOut) return { liveOut: true, speed: Number(settings.loadInSpeed) || 1 };
  if (!w || w.transitionImage === undefined) return null;
  const hdr = !!(w.displayInfo && w.displayInfo.hdr);
  return { image: w.transitionImage, speed: Number(settings.loadInSpeed) || 1,
           correction: hdr ? [Number(settings.hdrGamma) || 1, Number(settings.hdrGain) || 1] : [1, 1] };
});
// live load-in: overlay window <-> screensaver window hand-over
const overlayOf = (e) => { const o = BrowserWindow.fromWebContents(e.sender); return o && o.saverWin ? o : null; };
ipcMain.handle('get-overlay-info', (e) => { const o = overlayOf(e); return o ? o.overlayInfo : null; });
ipcMain.on('overlay-ready', (e) => {
  const o = overlayOf(e);
  if (!o) return;
  o.ready = true;
  if (overlaysStarted) { showOverlay(o); o.webContents.send('overlay-go'); }   // late: join in now
  else overlaysGo(false);
});
ipcMain.on('overlay-covered', (e) => {
  const o = overlayOf(e);
  if (!o) return;
  o.covered = true;
  if (overlayWins.every(x => x.isDestroyed() || x.covered)) minimizeBehind();   // hidden behind the boxes
});
ipcMain.on('overlay-out', (e, layout) => {
  const o = overlayOf(e);
  if (!o) return;
  o.outLayout = layout;
  if (!handOverTimer) handOverTimer = setTimeout(() => overlaysHandOver(true), 2500);   // don't wait forever on a slow monitor
  overlaysHandOver(false);
});
ipcMain.handle('overlay-snapshot', async (e) => {      // live capture failed: use a screenshot instead
  const o = overlayOf(e);
  if (!o || !canCapture()) return null;
  return captureOne(o.displayId);
});
ipcMain.on('open-log', () => {
  const f = path.join(userDir(), 'display-log.txt');
  if (!fs.existsSync(f)) fs.writeFileSync(f, 'No screensaver start logged yet. Use "Test fullscreen now", then open this again.\n');
  shell.openPath(f);
});
ipcMain.on('overlay-log', (e, msg) => { const o = overlayOf(e); if (o) overlayLog.push(`${o.displayId}: ${String(msg).slice(0, 200)}`); });
ipcMain.handle('wait-start-out', (e) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w) return null;
  if (w.startOutLayout !== undefined) return w.startOutLayout;
  return new Promise((resolve) => { w.startOutResolve = resolve; });
});
ipcMain.on('transition-ready', (e) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w) return;
  w.transitionShown = true;
  if (w.revealWhenReady) w.revealWhenReady();
});
ipcMain.on('test-saver', () => setTimeout(showSaver, 300));
ipcMain.on('exit-saver', hideSaver);
const exitWinOf = (e) => { const o = BrowserWindow.fromWebContents(e.sender); return o && o.exitInfo ? o : null; };
ipcMain.handle('get-exit-info', (e) => { const o = exitWinOf(e); return o ? o.exitInfo : null; });
ipcMain.on('exit-ready', (e) => { const o = exitWinOf(e); if (!o) return; o.ready = true; exitGo(false); });
ipcMain.on('exit-covered', (e) => { const o = exitWinOf(e); if (!o) return; o.covered = true; exitCovered(); });
ipcMain.on('exit-done', (e) => {
  const o = exitWinOf(e); if (!o) return;
  o.finished = true;
  if (exitWins.every(x => x.isDestroyed() || x.finished)) closeSaverNow();
});
ipcMain.on('open-videos-folder', () => { fs.mkdirSync(videoDir(), { recursive: true }); shell.openPath(videoDir()); });

// ------------------------------------------------------------------ plugins
// Extra modes: .js files in the plugins folder (or <folder>/plugin.js), loaded by the saver
// and settings pages. The folder starts with the template and a short how-to.
const pluginDir = () => path.join(userDir(), 'plugins');
function ensurePluginDir() {
  const dir = pluginDir();
  fs.mkdirSync(dir, { recursive: true });
  const tpl = path.join(__dirname, 'plugin-template');
  const copy = (from, to) => { try { if (!fs.existsSync(path.join(dir, to))) fs.copyFileSync(path.join(tpl, from), path.join(dir, to)); } catch {} };
  copy('example-plugin.js', '_template.js.txt');    // .txt: not loaded until it's copied and renamed
  copy('README.md', 'README.txt');
  return dir;
}
function listPlugins() {
  const dir = ensurePluginDir(), out = [];
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  names.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of names) {
    if (e.name.startsWith('_') || e.name.startsWith('.')) continue;          // _name: switched off
    let file = null;
    if (e.isFile() && e.name.toLowerCase().endsWith('.js')) file = path.join(dir, e.name);
    else if (e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'plugin.js'))) file = path.join(dir, e.name, 'plugin.js');
    if (!file) continue;
    // the file's change time in the URL: an edited plugin is never served from cache
    let v = 0; try { v = Math.round(fs.statSync(file).mtimeMs); } catch {}
    out.push({ name: e.name, url: pathToFileURL(file).href + '?v=' + v });
  }
  return out;
}
ipcMain.handle('get-plugins', () => listPlugins());
// plugin mode settings: plain values only (the plugin itself checks ranges)
function cleanPluginOptions(v) {
  const out = {};
  if (!v || typeof v !== 'object') return out;
  for (const [id, opts] of Object.entries(v).slice(0, 100)) {
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(id) || !opts || typeof opts !== 'object') continue;
    const o = {};
    for (const [k, x] of Object.entries(opts).slice(0, 24)) {
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,30}$/.test(k)) continue;
      if (typeof x === 'boolean' || (typeof x === 'number' && isFinite(x))) o[k] = x;
      else if (typeof x === 'string' && x.length <= 40) o[k] = x;
    }
    out[id] = o;
  }
  return out;
}

// ------------------------------------------------------------------ updates
// New versions come from the GitHub Releases of the repo (the workflow publishes one per
// version). A newer release is downloaded, checked, and installed while the screensaver
// isn't running: a small PowerShell script waits for the app to close, copies the new files
// over this install and starts it again.
const UPDATE_REPO = 'Syntax323/AsciiScreensaver';
const RELEASES_PAGE = `https://github.com/${UPDATE_REPO}/releases/latest`;
const UPDATE_API = process.env.ASCII_SAVER_UPDATE_API || `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
const UPDATE_TEST = !!process.env.ASCII_SAVER_UPDATE_TEST;    // tests: allow unpackaged, don't really install
const APP_VERSION = (() => { try { return require('./package.json').version; } catch { return app.getVersion(); } })();
let update = { state: 'idle', current: APP_VERSION, latest: null, progress: 0, message: '', checkedAt: 0 };
let updateTimer = null, updateZip = null;

function cmpVersion(a, b) {
  const pa = String(a).replace(/^v/i, '').split(/[.-]/).map(n => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split(/[.-]/).map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return Math.sign(d); }
  return 0;
}
function setUpdate(patch) {
  update = { ...update, ...patch };
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('update-status', update);
  if (patch.state && tray) buildTrayMenu();
  if (patch.state && ['up-to-date', 'ready', 'error', 'installing', 'available'].includes(patch.state)) {
    try { appendLog(`${new Date().toISOString()} update: ${patch.state}${update.latest ? ' (latest ' + update.latest + ')' : ''}${update.message ? ': ' + update.message : ''}`); } catch {}
  }
}
function updateMenuLabel() {
  switch (update.state) {
    case 'checking': return 'Checking for updates…';
    case 'downloading': return `Downloading v${update.latest}… ${Math.round(update.progress * 100)}%`;
    case 'ready': return `Update v${update.latest} ready (installs when the screensaver isn't running)`;
    case 'available': return `Download v${update.latest} from GitHub…`;
    case 'installing': return 'Installing update…';
    default: return 'Check for updates';
  }
}
async function checkForUpdates(manual) {
  if (['checking', 'downloading', 'installing'].includes(update.state)) return update;
  if (update.state === 'ready') { installWhenIdle(); return update; }
  if (update.state === 'available' && manual) { shell.openExternal(RELEASES_PAGE); return update; }
  if (!app.isPackaged && !UPDATE_TEST) { setUpdate({ state: 'dev', message: 'running from source: updates only apply to the built app' }); return update; }
  setUpdate({ state: 'checking', message: '' });
  try {
    const res = await net.fetch(UPDATE_API, { headers: { 'User-Agent': 'ASCII-Saver-updater', Accept: 'application/vnd.github+json' } });
    if (res.status === 404) throw new Error('no releases found on GitHub yet');
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const rel = await res.json();
    const latest = String(rel.tag_name || '').replace(/^v/i, '');
    if (!latest) throw new Error('the latest release has no version tag');
    if (cmpVersion(latest, update.current) <= 0) { setUpdate({ state: 'up-to-date', latest, checkedAt: Date.now() }); return update; }
    if (process.platform !== 'win32' && !UPDATE_TEST) {   // macOS: no self-install, point to the download
      setUpdate({ state: 'available', latest, checkedAt: Date.now() });
      return update;
    }
    const asset = (rel.assets || []).find(a => /^ASCII-Saver-win64-v.*\.zip$/i.test(a.name));
    if (!asset) throw new Error(`release v${latest} has no zip to download`);
    setUpdate({ state: 'downloading', latest, progress: 0, checkedAt: Date.now() });
    updateZip = await downloadUpdate(asset, latest);
    setUpdate({ state: 'ready', progress: 1 });
    installWhenIdle();
  } catch (e) {
    setUpdate({ state: 'error', message: (e && e.message) || String(e), checkedAt: Date.now() });
  }
  return update;
}
async function downloadUpdate(asset, version) {
  const dir = path.join(app.getPath('temp'), `ascii-saver-update-${version}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, asset.name);
  const res = await net.fetch(asset.browser_download_url, { headers: { 'User-Agent': 'ASCII-Saver-updater', Accept: 'application/octet-stream' } });
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
  const total = Number(asset.size) || Number(res.headers.get('content-length')) || 0;
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(file);
  const reader = res.body.getReader();
  let got = 0, lastSent = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      hash.update(buf);
      got += buf.length;
      if (!out.write(buf)) await new Promise(r => out.once('drain', r));
      if (total && Date.now() - lastSent > 400) { lastSent = Date.now(); setUpdate({ progress: Math.min(1, got / total) }); }
    }
  } finally { await new Promise(r => out.end(r)); }
  if (total && got !== total) throw new Error(`download incomplete (${got} of ${total} bytes)`);
  // GitHub publishes a SHA-256 for release files: when it's there, the download has to match it
  const want = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest || '');
  if (want && want[1].toLowerCase() !== hash.digest('hex')) throw new Error('the download is damaged (checksum mismatch)');
  return { file, version, dir };
}
async function installWhenIdle() {
  if (!updateZip || update.state === 'installing') return;
  clearTimeout(updateTimer);
  // not while the screensaver is up or about to start: try again shortly
  if (saverWins.length || starting || exiting) { updateTimer = setTimeout(installWhenIdle, 30000); return; }
  setUpdate({ state: 'installing' });
  if (UPDATE_TEST && !process.env.ASCII_SAVER_FAKE_UPDATER) { appendLog(`${new Date().toISOString()} update: (test) would install ${updateZip.file}`); return; }
  // the installer leaves this file as the first thing it does: proof that it's running
  const marker = path.join(updateZip.dir, 'started.txt');
  try { fs.rmSync(marker, { force: true }); } catch {}
  const log = (m) => { try { appendLog(`${new Date().toISOString()} update: ${m}`); } catch {} };
  let how = null;
  try {
    const ps1 = path.join(updateZip.dir, 'update.ps1');           // run from temp: the install folder gets replaced
    const scriptArgs = ['-Zip', updateZip.file, '-Dest', path.dirname(process.execPath), '-WaitPid', String(process.pid),
      '-Exe', process.execPath, '-Log', path.join(userDir(), 'display-log.txt'), '-Version', 'v' + updateZip.version, '-Marker', marker];
    if (UPDATE_TEST) {                                            // tests: a stand-in installer (node script)
      const p = spawn(process.execPath, [process.env.ASCII_SAVER_FAKE_UPDATER, ...scriptArgs],
        { detached: true, stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
      p.unref(); how = 'test';
    } else {
      fs.writeFileSync(ps1, '\ufeff' + fs.readFileSync(path.join(__dirname, 'helpers', 'update.ps1'), 'utf8'), 'utf8');
      const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const q = (a) => /[\s"]/.test(a) ? `"${a}"` : a;
      const cmd = [ps, '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ps1, ...scriptArgs].map(q).join(' ');
      // Started through Windows (WMI) rather than as our child, so it isn't closed along with
      // this app when it quits (which happens when the app runs inside a Windows job).
      how = await launchViaWmi(ps, cmd).catch((e) => { log(`starting through WMI failed (${e.message}), starting it directly`); return null; });
      if (!how) {
        const p = spawn(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ps1, ...scriptArgs],
          { detached: true, stdio: 'ignore', windowsHide: true });
        p.unref(); how = 'direct';
      }
    }
  } catch (e) {
    setUpdate({ state: 'error', message: `couldn't start the installer: ${e.message}` });
    return;
  }
  log(`installer launched (${how}), waiting for it to start`);
  // only close once the installer is confirmed running; otherwise stay open and say so
  const t0 = Date.now();
  while (Date.now() - t0 < 15000) {
    if (fs.existsSync(marker)) { log('installer running, closing so it can replace the files'); app.isQuitting = true; app.quit(); return; }
    await new Promise(r => setTimeout(r, 250));
  }
  log('the installer never started (no sign of it after 15 s); staying open');
  setUpdate({ state: 'error', message: "the installer didn't start, see Show log" });
}
/* Ask Windows (Win32_Process.Create) to start `cmd`, detached from this app. Resolves once it's created. */
function launchViaWmi(ps, cmd) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    '  $si = New-CimInstance -Namespace root/cimv2 -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }',
    '  $r = Invoke-CimMethod -Namespace root/cimv2 -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:ASCII_SAVER_UPDATE_CMD; ProcessStartupInformation = $si }',
    "  Write-Output ('RESULT ' + $r.ReturnValue + ' ' + $r.ProcessId)",
    "} catch { Write-Output ('ERROR ' + $_.Exception.Message) }",
  ].join('\n');
  return new Promise((resolve, reject) => {
    let out = '';
    const p = spawn(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, env: { ...process.env, ASCII_SAVER_UPDATE_CMD: cmd } });
    const timer = setTimeout(() => { try { p.kill(); } catch {} reject(new Error('timed out')); }, 20000);
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', () => {
      clearTimeout(timer);
      const m = /RESULT (\d+) (\d+)/.exec(out);
      if (m && m[1] === '0') resolve(`WMI, process ${m[2]}`);
      else reject(new Error(m ? `Windows returned ${m[1]}` : (out.match(/ERROR (.*)/) || [, 'no answer'])[1].trim()));
    });
  });
}
function scheduleUpdateChecks() {
  // first check shortly after start, then every 6 hours (only while automatic updates are on)
  // the last install failed (see the log): don't keep retrying by itself; "Check for updates" still works
  if (process.argv.includes('--update-failed')) {
    setUpdate({ state: 'error', message: "the last update couldn't be installed, see Show log" });
    return;
  }
  setTimeout(() => { if (settings.autoUpdate !== false) checkForUpdates(false); }, 20000);
  setInterval(() => { if (settings.autoUpdate !== false && update.state !== 'ready') checkForUpdates(false); }, 6 * 3600 * 1000);
  // leftovers from an earlier update
  try {
    for (const n of fs.readdirSync(app.getPath('temp'))) {
      if (n.startsWith('ascii-saver-update-') && !n.endsWith(APP_VERSION)) fs.rmSync(path.join(app.getPath('temp'), n), { recursive: true, force: true });
    }
  } catch {}
}
ipcMain.handle('get-update-status', () => update);
ipcMain.handle('check-for-updates', () => checkForUpdates(true));
ipcMain.on('open-plugins-folder', () => shell.openPath(ensurePluginDir()));

// ------------------------------------------------------------------ app lifecycle
app.on('second-instance', openSettings);
app.on('window-all-closed', (e) => { /* keep running in the tray */ });

app.whenReady().then(() => {
  if (process.platform === 'win32') app.setAppUserModelId('ASCII Saver');
  const firstRun = !fs.existsSync(settingsFile());
  loadSettings();
  saveSettings();

  if (MAC && app.dock) app.dock.hide();               // a menu-bar app: no Dock icon
  let trayImg = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
  if (MAC) trayImg = trayImg.resize({ height: 18 });   // menu bar size
  tray = new Tray(trayImg);
  tray.on('click', openSettings);
  buildTrayMenu();

  setInterval(idleTick, 500);
  pumpQueue();
  screen.on('display-added', hideSaver);
  screen.on('display-removed', hideSaver);

  if (process.argv.includes('--saver-now')) setTimeout(showSaver, 500);
  else if (firstRun || !process.argv.includes('--hidden')) openSettings();

  ensurePluginDir();
  scheduleUpdateChecks();
  if (process.argv.includes('--updated') && tray.displayBalloon) {
    try { tray.displayBalloon({ title: 'ASCII Saver updated', content: `Now on version ${APP_VERSION}.`, iconType: 'info' }); } catch {}
  }
});
