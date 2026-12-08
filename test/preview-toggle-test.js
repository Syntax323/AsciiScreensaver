// Hide/show preview: layout, persistence and whether the preview is still animating.
process.argv.push('--hidden');
const { app, BrowserWindow } = require('electron');
require('../main.js');
const fs = require('fs'), path = require('path');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  await sleep(1500);
  app.emit('second-instance'); await sleep(2500);
  const win = BrowserWindow.getAllWindows().find(w => /settings/.test(w.webContents.getURL()));
  const js = (c) => win.webContents.executeJavaScript(c);
  const crypto = require('crypto');
  const frameHash = async () => crypto.createHash('md5').update((await win.webContents.capturePage({ x: 600, y: 150, width: 300, height: 300 })).toBitmap()).digest('hex');
  const animating = async () => { const a = await frameHash(); await sleep(700); return a !== await frameHash(); };
  const st = async () => ({ width: win.getSize()[0], hidden: await js(`document.body.classList.contains('noPreview')`), btn: await js(`document.getElementById('togglePreview').textContent`),
    paneVisible: await js(`getComputedStyle(document.querySelector('.preview')).display !== 'none'`) });
  const out = [];
  out.push(['initial', { ...(await st()), animating: await animating() }]);
  await js(`document.getElementById('togglePreview').click()`); await sleep(1200);
  out.push(['after hide', await st()]);
  fs.writeFileSync(path.join(process.env.SHOT_DIR, 'preview_hidden.png'), (await win.webContents.capturePage()).toPNG());
  const saved = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf8'));
  out.push(['saved previewHidden', saved.previewHidden]);
  await js(`document.getElementById('togglePreview').click()`); await sleep(1500);
  out.push(['after show', { ...(await st()), animating: await animating() }]);
  for (const [k, v] of out) console.log('STEP ' + k.padEnd(22) + JSON.stringify(v));
  app.exit(0);
});
