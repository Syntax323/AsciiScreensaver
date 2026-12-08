// ASCII Saver - main process: tray icon, settings, idle timer, fullscreen windows.
const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, screen, powerMonitor, nativeImage, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { spawn } = require('child_process');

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
  lastVideoFolder: null, // where the Add videos dialog opens next time
  hideWindows: true,     // minimize all windows (like Show Desktop) while the saver runs
  fadeSeconds: 1.5,      // fade-in time, 0 = off
  skipFullscreen: true,  // don't start while a fullscreen app/video/game is up
  showNowPlaying: true,  // album art + title widget while music plays
  animateMonitors: 'all', // 'all' | 'primary' (other monitors stay black)
  renderScale: 1,          // 1 = full resolution, 0.5 = half (chunky pixels)
  lowLatencyCanvas: true,  // Chromium low-latency canvas path (skips a compositor copy)
  previewHidden: false,  // settings window: preview pane hidden (and not rendering)
  profiles: {},          // per-video / per-mode look: { 'video:<file>' | 'mode:<name>': { colorMode, charset, ... } }
  openAtLogin: false,
};

if (!app.requestSingleInstanceLock()) { app.quit(); }

// Look settings are kept per video and per mode (see profiles above).
const LOOK_KEYS = ['colorMode', 'charset', 'fontSize', 'contrast', 'videoFit', 'fps'];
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
  try { settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; }
  catch { settings = { ...DEFAULTS }; }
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
      helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', dest], { windowsHide: true });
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
async function fullscreenActive() {
  const r = await askHelper('state');
  return !!(r && [2, 3, 4].includes(r.quns));
}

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
async function showSaver() {
  if (saverWins.length || starting) return;
  starting = true;
  cancelStart = false;
  notifySaverActive(true);
  if (settings.hideWindows && process.platform === 'win32') {
    await shellWindows('MinimizeAll');
    minimizedByUs = true;
    await new Promise(r => setTimeout(r, 350));   // let the minimize animations settle
  }
  starting = false;
  if (cancelStart) { cancelStart = false; restoreWindows(); notifySaverActive(false); return; }
  const fadeMs = Math.max(0, Number(settings.fadeSeconds) || 0) * 1000;
  saverShownAt = Date.now();
  placementLogged = false;
  activityStreak = 0;
  const displays = screen.getAllDisplays();
  const leftmost = displays.reduce((a, d) => (d.bounds.x < a.bounds.x || (d.bounds.x === a.bounds.x && d.bounds.y > a.bounds.y)) ? d : a, displays[0]);
  for (const d of displays) {
    const b = d.bounds;
    // Start small in the middle of the target monitor so Windows gives the window
    // that monitor's scaling (DPI) from the start; it is sized to cover it below.
    const w = new BrowserWindow({
      x: Math.round(b.x + b.width / 2 - 50), y: Math.round(b.y + b.height / 2 - 50), width: 100, height: 100,
      frame: false, show: false, backgroundColor: '#000000', hasShadow: false, thickFrame: false,
      skipTaskbar: true, resizable: false, movable: false, focusable: true,
      alwaysOnTop: true, fullscreenable: false,
      ...(fadeMs ? { opacity: 0 } : {}),   // no opacity at all without a fade: keeps the window non-layered
      webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
    });
    w.setAlwaysOnTop(true, 'screen-saver');
    w.setMenuBarVisibility(false);
    const black = settings.animateMonitors === 'primary' && d.id !== screen.getPrimaryDisplay().id;
    w.loadFile(path.join(__dirname, 'src', 'saver.html'), black ? { query: { static: '1' } } : undefined);
    w.once('ready-to-show', () => {
      placeOn(w, b);
      w.show();
      placeOn(w, b);                                   // again once shown: Windows may rescale on the move
      if (d.id === screen.getPrimaryDisplay().id) w.focus();
      if (fadeMs) fadeIn(w, fadeMs);
      setTimeout(() => { placeOn(w, b); logPlacement(); if (!fadeMs) unlayer(w); }, 400);
    });
    w.displayInfo = { id: d.id, bounds: b, scaleFactor: d.scaleFactor };
    w.isLeftmost = d.id === leftmost.id;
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
    const lines = [`ASCII Saver ${app.getVersion()} - ${new Date().toISOString()}`];
    for (const w of saverWins) {
      if (w.isDestroyed()) continue;
      const i = w.displayInfo, g = w.getBounds();
      const ok = g.x === i.bounds.x && g.y === i.bounds.y && g.width === i.bounds.width && g.height === i.bounds.height;
      lines.push(`display ${i.id} scale ${i.scaleFactor} bounds ${JSON.stringify(i.bounds)} -> window ${JSON.stringify(g)} ${ok ? 'OK' : 'MISMATCH'}${w.isLeftmost ? ' (leftmost)' : ''}`);
    }
    fs.writeFileSync(path.join(userDir(), 'display-log.txt'), lines.join('\n') + '\n');
  } catch {}
}

function restoreWindows() {
  if (!minimizedByUs) return;
  minimizedByUs = false;
  shellWindows('UndoMinimizeALL');
}
function hideSaver() {
  if (starting) { cancelStart = true; return; }
  if (saverWins.length) notifySaverActive(false);
  stopMediaPolling();
  const wins = saverWins;
  saverWins = [];
  for (const w of wins) if (!w.isDestroyed()) w.destroy();
  restoreWindows();
}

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
    { label: `Start after ${settings.timeoutMinutes} min idle`, type: 'checkbox', checked: settings.enabled,
      click: (m) => { settings.enabled = m.checked; saveSettings(); broadcast(); } },
    { type: 'separator' },
    { label: 'Quit ASCII Saver', click: () => { app.isQuitting = true; app.quit(); } },
  ]));
  tray.setToolTip(settings.enabled ? `ASCII Saver: on (${settings.timeoutMinutes} min)` : 'ASCII Saver: paused');
}

// ------------------------------------------------------------------ IPC
ipcMain.handle('get-settings', () => rendererSettings());
ipcMain.handle('set-settings', (_e, patch) => {
  const allowed = ['enabled', 'timeoutMinutes', 'mode', 'activeVideo', 'shuffleMinutes', 'openAtLogin', 'hideWindows', 'fadeSeconds', 'skipFullscreen', 'showNowPlaying', 'previewHidden', 'animateMonitors', 'renderScale', 'lowLatencyCanvas'];
  const prevKey = profileKey(settings);
  const prevLook = effectiveLook(prevKey);
  for (const k of allowed) if (k in patch) settings[k] = patch[k];
  if (!settings.profiles || typeof settings.profiles !== 'object') settings.profiles = {};
  const key = profileKey(settings);
  // a video/mode you haven't styled yet starts from the look you were just using
  if (key !== prevKey && !settings.profiles[key] && key !== 'mode:shuffle') settings.profiles[key] = { ...prevLook };
  const lookPatch = {};
  for (const k of LOOK_KEYS) if (k in patch) lookPatch[k] = patch[k];
  if (Object.keys(lookPatch).length && key !== 'mode:shuffle') {
    if ('fontSize' in lookPatch) lookPatch.fontSize = Math.max(6, Math.min(40, Number(lookPatch.fontSize) || DEFAULTS.fontSize));
    settings.profiles[key] = { ...effectiveLook(key), ...lookPatch };
  }
  settings.timeoutMinutes = Math.max(1, Math.min(240, Number(settings.timeoutMinutes) || DEFAULTS.timeoutMinutes));
  if ('openAtLogin' in patch && process.platform === 'win32') {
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
  const v = settings.videos.find(x => x.file === file);
  if (v && v.status === 'converting') v.status = 'cancelled';   // a running job finishes, then is discarded
  settings.videos = settings.videos.filter(v => v.file !== file);
  if (settings.activeVideo === file) settings.activeVideo = settings.videos[0] ? settings.videos[0].file : null;
  try { if (file.startsWith(videoDir())) await fs.promises.unlink(file); } catch {}
  saveSettings();
  broadcast();
  return rendererSettings();
});
ipcMain.on('test-saver', () => setTimeout(showSaver, 300));
ipcMain.on('exit-saver', hideSaver);
ipcMain.on('open-videos-folder', () => { fs.mkdirSync(videoDir(), { recursive: true }); shell.openPath(videoDir()); });

// ------------------------------------------------------------------ app lifecycle
app.on('second-instance', openSettings);
app.on('window-all-closed', (e) => { /* keep running in the tray */ });

app.whenReady().then(() => {
  if (process.platform === 'win32') app.setAppUserModelId('ASCII Saver');
  const firstRun = !fs.existsSync(settingsFile());
  loadSettings();
  saveSettings();

  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png')));
  tray.on('click', openSettings);
  buildTrayMenu();

  setInterval(idleTick, 500);
  pumpQueue();
  screen.on('display-added', hideSaver);
  screen.on('display-removed', hideSaver);

  if (process.argv.includes('--saver-now')) setTimeout(showSaver, 500);
  else if (firstRun || !process.argv.includes('--hidden')) openSettings();
});
