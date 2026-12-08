const { app, BrowserWindow } = require('electron');
const path = require('path'); const { pathToFileURL } = require('url');
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 800, height: 450, show: true, webPreferences: { backgroundThrottling: false } });
  await w.loadFile(path.join(__dirname, 'loop.html'));
  const r = await w.webContents.executeJavaScript(`runLoopTest(${JSON.stringify(pathToFileURL(process.env.TEST_VIDEO).href)}, 8000)`);
  console.log('LOOPTEST ' + JSON.stringify(r));
  app.exit(0);
});
