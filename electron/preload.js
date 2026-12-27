const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  onMenuNew: (callback) => ipcRenderer.on('menu-new', callback),
  getVersion: () => '2.0.0',
  getPrinters: () => ipcRenderer.invoke('printers:list'),
  systemInfo: () => ipcRenderer.invoke('system:info'),
  startProcess: (job) => ipcRenderer.invoke('process:start', job),
  writeProcess: (id, text) => ipcRenderer.send('process:write', id, text),
  closeProcessInput: (id) => ipcRenderer.send('process:closeInput', id),
  killProcess: (id) => ipcRenderer.send('process:kill', id),
  onProcessEvent: (callback) => {
    const on = (_e, message) => callback(message);
    ipcRenderer.on('process:event', on);
    return () => ipcRenderer.off('process:event', on);
  },
  printReport: (job) => ipcRenderer.invoke('printers:print', job),
});
