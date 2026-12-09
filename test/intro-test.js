const { app, BrowserWindow } = require('electron');
const path = require('path'), fs = require('fs'); const { pathToFileURL } = require('url');
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1280, height: 720, show: true, webPreferences: { backgroundThrottling: false } });
  const errs = []; w.webContents.on('console-message', (_e, l, m) => { if (l >= 2) errs.push(m); });
  await w.loadFile(path.join(__dirname, 'intro.html'));
  await w.webContents.executeJavaScript(`window.START_TR = ${JSON.stringify(process.env.START_TR || 'cut')}`);
  await w.webContents.executeJavaScript(`startIntro(${JSON.stringify(pathToFileURL(process.env.TEST_VIDEO).href)}, ${JSON.stringify(process.env.COLOR || 'color')}, ${JSON.stringify(process.env.START_VIDEO ? pathToFileURL(process.env.START_VIDEO).href : null)}, ${+(process.env.SPEED || 1)})`);
  const t0 = Date.now();
  for (const at of (process.env.AT || '0.6,1.6,2.6,3.3,4.1,5.0,6.2,7.4,8.6').split(',').map(Number)) {
    while ((Date.now() - t0) / 1000 < at) await new Promise(r => setTimeout(r, 20));
    const st = await w.webContents.executeJavaScript('introState()');
    fs.writeFileSync(path.join(process.env.SHOT_DIR, `intro_${at.toFixed(1)}.png`), (await w.webContents.capturePage()).toPNG());
    console.log('STATE ' + at + ' ' + JSON.stringify(st));
  }
  console.log('ERRORS ' + JSON.stringify(errs));
  app.exit(0);
});
