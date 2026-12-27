const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  onMenuNew: (callback) => ipcRenderer.on('menu-new', callback),
  getVersion: () => '2.0.0',
  getPrinters: () => ipcRenderer.invoke('printers:list'),
  printReport: (job) => ipcRenderer.invoke('printers:print', job),
});
