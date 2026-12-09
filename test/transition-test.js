const { app, BrowserWindow } = require('electron');
const path = require('path'), fs = require('fs'); const { pathToFileURL } = require('url');
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1280, height: 720, show: true, webPreferences: { backgroundThrottling: false } });
  const errs = []; w.webContents.on('console-message', (_e, l, m) => { if (l >= 2) errs.push(m); });
  await w.loadFile(path.join(__dirname, process.env.PAGE || 'transition.html'));
  if (process.env.PAGE) await w.webContents.executeJavaScript('window.noTransition = true');
  await w.webContents.executeJavaScript(`window.SPEED = ${+(process.env.SPEED || 1)}`);
  const img = 'data:image/jpeg;base64,' + fs.readFileSync(process.env.DESK).toString('base64');
  const dur = await w.webContents.executeJavaScript(`run(${JSON.stringify(img)}, ${JSON.stringify(process.env.MODE || 'plasma')}, ${JSON.stringify(process.env.TEST_VIDEO ? pathToFileURL(process.env.TEST_VIDEO).href : null)})`);
  console.log('DURATION ' + dur.toFixed(2));
  // follow the transition's own clock so the shots land on the phases despite a slow machine
  for (const at of (process.env.AT || '0.2,0.45,0.6,0.75,0.9,1.0,1.08,1.18,1.3,1.42,1.55,1.75,2.2,3.5').split(',').map(Number)) {
    for (;;) { const t = await w.webContents.executeJavaScript('bt.done ? 99 : bt.t'); if (t >= at) break; await new Promise(r => setTimeout(r, 5)); }
    fs.writeFileSync(path.join(process.env.SHOT_DIR, `t_${at.toFixed(2)}.png`), (await w.webContents.capturePage()).toPNG());
    console.log('STATE ' + at + ' ' + JSON.stringify(await w.webContents.executeJavaScript('state()')));
  }
  console.log('ERRORS ' + JSON.stringify(errs));
  app.exit(0);
});
