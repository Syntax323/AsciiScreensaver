// A "black" monitor (static=1): nothing rendered, but the now-playing widget still appears.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path'), fs = require('fs');
const art = fs.readFileSync(process.env.FAKE_ART).toString('base64');
const cur = { mode: 'video', colorMode: 'color', charset: 'classic', fontSize: 14, contrast: 1.2, videoFit: 'cover', fps: 30, renderScale: +(process.env.SCALE || 1), videos: [] };
ipcMain.handle('get-settings', () => cur);
ipcMain.on('exit-saver', () => {});
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const shoot = async (query, name, media) => {
    const w = new BrowserWindow({ width: 1280, height: 720, show: true, webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), backgroundThrottling: false } });
    const errs = []; w.webContents.on('console-message', (_e, l, m) => errs.push(m));
    await w.loadFile(path.join(__dirname, '..', 'src', 'saver.html'), query ? { query } : undefined);
    await new Promise(r => setTimeout(r, 2500));
    if (media) w.webContents.send('media', { playing: true, kind: 'music', title: 'Midnight Static Over The Harbor Lights', artist: 'The Phosphor Ensemble', album: 'Signals From Afar', key: 'k', art });
    await new Promise(r => setTimeout(r, 2000));
    fs.writeFileSync(path.join(process.env.SHOT_DIR, name), (await w.webContents.capturePage()).toPNG());
    const hasCanvasLoop = await w.webContents.executeJavaScript(`getComputedStyle(document.getElementById('c')).display !== 'none'`);
    console.log(`RESULT ${name} engineCanvasShown=${hasCanvasLoop} errors=${JSON.stringify(errs)}`);
    w.destroy();
  };
  await shoot({ static: '1' }, 'static_widget.png', true);
  await shoot(null, 'chunky.png', false);
  app.exit(0);
});
