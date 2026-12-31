const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('talk', { ask: (what, arg) => ipcRenderer.invoke('talk', what, arg), changed: (tell) => ipcRenderer.on('talk', () => tell()) });
