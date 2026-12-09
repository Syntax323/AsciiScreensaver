// Exit animation: starts the real app's screensaver, then exits it and records which windows
// exist / their opacity over time, plus screenshots of the X display.
// Env: UD (userData dir, settings.json pre-written), SHOT_DIR, WAIT_IN (ms before exiting)
const { app, ipcMain, BrowserWindow } = require('electron');
const path = require('path'), fs = require('fs'), { execFileSync } = require('child_process');
app.setPath('userData', process.env.UD);
require('../main.js');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const shot = (name) => { try { execFileSync('import', ['-window', 'root', path.join(process.env.SHOT_DIR, name)]); } catch (e) { console.log('shot failed', e.message); } };
const state = () => BrowserWindow.getAllWindows().filter(w => !w.isDestroyed()).map(w => {
  const u = w.webContents.getURL().split('/').pop();
  return `${u}${w.isVisible() ? '' : '(hidden)'}@${w.getOpacity().toFixed(2)}`;
}).join(' ');
app.whenReady().then(async () => {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.on('console-message', (_e, l, m) => console.log('console:', m));
  app.on('browser-window-created', (_e, w) => w.webContents.on('console-message', (_e2, l, m) => console.log('console:', m)));
  await sleep(1500);
  ipcMain.emit('test-saver');
  await sleep(+process.env.WAIT_IN || 8000);
  console.log('T+0 before exit:', state());
  shot('0-before.png');
  const t0 = Date.now();
  ipcMain.emit('exit-saver');
  ipcMain.emit('exit-saver');            // a second input during the exit must not restart it
  let n = 1, last = '';
  while (Date.now() - t0 < 30000) {
    await sleep(250);
    const s = state();
    if (s !== last) { console.log(`T+${Date.now() - t0}ms:`, s || '(no windows)'); last = s; }
    if (n < 12 && (Date.now() - t0) > n * 900) { shot(`${n}-exit.png`); n++; }
    if (!s.includes('saver.html') && !s.includes('exit.html')) break;
  }
  console.log('RESULT done after', Date.now() - t0, 'ms; windows left:', state() || 'none');
  app.exit(0);
});
