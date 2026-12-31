const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('stage', { on: (heard) => ipcRenderer.on('mark', (_e, m) => heard(m)), say: (m) => ipcRenderer.send('mark', m) });
