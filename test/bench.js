// Measures average CPU (all Electron processes) for one saver window in a given mode.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const vid = process.env.TEST_VIDEO;
const cur = { mode: process.env.MODE || 'video', colorMode:'color', charset:'classic', fontSize:14, contrast:1.2, videoFit:'cover',
  fps: +(process.env.FPS || 30), renderScale: +(process.env.SCALE || 1), lowLatencyCanvas: process.env.LOWLAT === '1', videoUrl: pathToFileURL(vid).href, activeVideo: vid, videos:[{name:'v', file:vid, url:pathToFileURL(vid).href, status:'ready'}] };
ipcMain.handle('get-settings', () => cur);
ipcMain.on('exit-saver', () => {});
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: +(process.env.W||1600), height: +(process.env.H||900), show: true, webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), backgroundThrottling:false } });
  await w.loadFile(path.join(__dirname, '..', 'src', 'saver.html'));
  await new Promise(r => setTimeout(r, 6000));
  app.getAppMetrics();                     // prime
  const samples = [];
  for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r, 1000));
    samples.push(app.getAppMetrics().reduce((a, m) => a + m.cpu.percentCPUUsage, 0)); }
  const fps = await w.webContents.executeJavaScript(`new Promise(r=>{let n=0;const t=performance.now();(function f(){n++; if(performance.now()-t<2000) requestAnimationFrame(f); else r(n/2);})();})`);
  console.log("PROCS " + app.getAppMetrics().map(m => m.type + "=" + m.cpu.percentCPUUsage.toFixed(0)).join(" "));
  const draws = await w.webContents.executeJavaScript(`new Promise(r=>{const g=document.querySelector("canvas").getContext("webgl");const o=g.drawArrays.bind(g);let n=0;g.drawArrays=(...a)=>{if(g.getParameter(g.FRAMEBUFFER_BINDING)===null)n++;return o(...a)};setTimeout(()=>r(n/3),3000);})`);
  console.log("DRAWS/s " + draws);
  console.log(`RESULT mode=${cur.mode} cpu=${(samples.reduce((a,b)=>a+b,0)/samples.length).toFixed(0)}%`);
  app.exit(0);
});
