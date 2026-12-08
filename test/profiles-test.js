// Drives the real app: per-video / per-mode looks. Usage: electron test/profiles-test.js --user-data-dir=...
process.argv.push('--hidden');
const { app, BrowserWindow } = require('electron');
require('../main.js');
const fs = require('fs'), path = require('path');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  await sleep(1500);
  require('electron').ipcMain.emit('open-settings-test');
  let win = BrowserWindow.getAllWindows().find(w => /settings/.test(w.webContents.getURL()));
  if (!win) { app.emit('second-instance'); await sleep(2500); win = BrowserWindow.getAllWindows().find(w => /settings/.test(w.webContents.getURL())); }
  const js = (code) => win.webContents.executeJavaScript(code);
  const click = (sel) => js(`document.querySelector(${JSON.stringify(sel)}).click()`);
  const state = () => js(`({ title: document.getElementById('lookTitle').textContent,
      on: [...document.querySelectorAll('#lookBox .seg button.on, #videoBox .seg button.on')].map(b => b.closest('.seg').dataset.key + '=' + b.dataset.val).join(' '),
      font: document.getElementById('fontSize').value, locked: document.getElementById('lookBox').classList.contains('locked') })`);
  const pickVideo = (i) => js(`document.querySelectorAll('#videos li')[${i}].click()`);
  const shot = async (name) => fs.writeFileSync(path.join(process.env.SHOT_DIR, name), (await win.webContents.capturePage()).toPNG());
  const log = [];
  await sleep(2000);
  log.push(['start (video A)', await state()]);
  await click('[data-key=colorMode] [data-val=green]'); await sleep(300);
  await click('[data-key=charset] [data-val=blocks]'); await sleep(600);
  log.push(['A styled green/blocks', await state()]); await shot('prof_A.png');
  await pickVideo(1); await sleep(900);
  log.push(['switch to B (new: inherits)', await state()]);
  await click('[data-key=colorMode] [data-val=amber]'); await sleep(300);
  await click('[data-key=charset] [data-val=detailed]'); await sleep(300);
  await js(`(() => { const r = document.getElementById('fontSize'); r.value = 10; r.dispatchEvent(new Event('input')); })()`); await sleep(800);
  log.push(['B styled amber/detailed/10', await state()]); await shot('prof_B.png');
  await pickVideo(0); await sleep(900);
  log.push(['back to A', await state()]);
  await click('[data-val=plasma]'); await sleep(600);
  await click('[data-key=colorMode] [data-val=bw]'); await sleep(600);
  log.push(['plasma styled bw', await state()]);
  await click('[data-val=shuffle]'); await sleep(600);
  log.push(['shuffle', await state()]);
  await click('[data-val=video]'); await sleep(900);
  log.push(['video again (A)', await state()]);
  await sleep(500);
  for (const [k, v] of log) console.log('STEP ' + k.padEnd(28) + JSON.stringify(v));
  const saved = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf8'));
  console.log('PROFILES ' + JSON.stringify(Object.fromEntries(Object.entries(saved.profiles).map(([k, v]) => [k.replace(/^video:.*[\\/]/, 'video:'), [v.colorMode, v.charset, v.fontSize]]))));
  app.exit(0);
});
