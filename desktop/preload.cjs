const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('davidDesktop', { setServer: (server) => ipcRenderer.invoke('david:set-server', server) });
