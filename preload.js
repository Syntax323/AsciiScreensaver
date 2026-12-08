const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('saverApi', {
  getSettings: () => ipcRenderer.invoke('get-settings'),
  setSettings: (patch) => ipcRenderer.invoke('set-settings', patch),
  addVideos: () => ipcRenderer.invoke('add-videos'),
  importFiles: (files) => ipcRenderer.invoke('import-paths', Array.from(files).map(f => webUtils.getPathForFile(f))),
  removeVideo: (file) => ipcRenderer.invoke('remove-video', file),
  testSaver: () => ipcRenderer.send('test-saver'),
  exitSaver: () => ipcRenderer.send('exit-saver'),
  openVideosFolder: () => ipcRenderer.send('open-videos-folder'),
  onSettings: (cb) => ipcRenderer.on('settings', (_e, s) => cb(s)),
  onMedia: (cb) => ipcRenderer.on('media', (_e, m) => cb(m)),
  onSaverActive: (cb) => ipcRenderer.on('saver-active', (_e, on) => cb(on)),
});
