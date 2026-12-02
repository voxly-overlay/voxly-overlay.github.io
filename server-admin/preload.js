'use strict';

// Безопасный мост между renderer и main: contextIsolation включён,
// nodeIntegration выключен. Renderer видит только этот узкий API.
const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (handler) => {
  const wrapped = (_event, payload) => handler(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
};

contextBridge.exposeInMainWorld('voxlyAdmin', {
  serverAction: (action) => ipcRenderer.invoke('server:action', action),
  getState: () => ipcRenderer.invoke('server:state'),
  getLogs: () => ipcRenderer.invoke('server:logs'),
  clearLogs: () => ipcRenderer.invoke('server:clear-logs'),
  openAdminInBrowser: () => ipcRenderer.invoke('app:open-admin'),
  openAdminWindow: () => ipcRenderer.invoke('app:open-admin-window'),
  quit: () => ipcRenderer.invoke('app:quit'),
  minimizeToTray: () => ipcRenderer.invoke('app:minimize-to-tray'),
  onStatus: listen('server:status'),
  onLog: listen('server:log'),
  onNav: listen('app:nav')
});
