// Test harness: renders each mode with the real preload/saver page and saves screenshots.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path'), fs = require('fs');
const { pathToFileURL } = require('url');
const out = process.env.SHOT_DIR;
const video = pathToFileURL(process.env.TEST_VIDEO).href;
let cur;
ipcMain.handle('get-settings', () => cur);
ipcMain.on('exit-saver', () => {});
const base = { mode:'mystify', colorMode:'color', charset:'classic', fontSize:14, contrast:1.2, videoFit:'cover',
  videoUrl: video, activeVideo: process.env.TEST_VIDEO, videos:[{name:'test.mp4', file:process.env.TEST_VIDEO, url:video}],
  timeoutMinutes:5, enabled:true, shuffleMinutes:2, openAtLogin:false };
const cases = [
  ['mystify', {}], ['mystify-bw', {colorMode:'bw'}], ['rain', {mode:'rain'}], ['plasma', {mode:'plasma'}],
  ['starfield', {mode:'starfield'}], ['fire', {mode:'fire'}], ['video-color', {mode:'video'}],
  ['video-bw-blocks', {mode:'video', colorMode:'bw', charset:'blocks'}], ['video-detailed-amber', {mode:'video', charset:'detailed', colorMode:'amber', fontSize:10}],
];
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const logs = [];
  for (const [name, patch] of cases) {
    cur = { ...base, ...patch };
    const w = new BrowserWindow({ width: 1280, height: 720, show: true, webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), backgroundThrottling:false } });
    w.webContents.on('console-message', (_e, lvl, msg) => logs.push(`${name}: ${msg}`));
    await w.loadFile(path.join(__dirname, '..', 'src', 'saver.html')).catch(e => logs.push(name + ' load: ' + e.message));
    await new Promise(r => setTimeout(r, name === 'fire' ? 6000 : 3500));
    fs.writeFileSync(path.join(out, name + '.png'), (await w.webContents.capturePage()).toPNG());
    w.destroy();
  }
  // settings window
  cur = { ...base, mode:'video' };
  ipcMain.handle('set-settings', (_e, p) => (cur = { ...cur, ...p }));
  const s = new BrowserWindow({ width: 1060, height: 720, show:true, webPreferences: { preload: path.join(__dirname, '..', 'preload.js') } });
  s.webContents.on('console-message', (_e, lvl, msg) => logs.push(`settings: ${msg}`));
  await s.loadFile(path.join(__dirname, '..', 'src', 'settings.html'));
  await new Promise(r => setTimeout(r, 3500));
  fs.writeFileSync(path.join(out, 'settings.png'), (await s.webContents.capturePage()).toPNG());
  fs.writeFileSync(path.join(out, 'console.log'), logs.join('\n'));
  app.exit(0);
});
