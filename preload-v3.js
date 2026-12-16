'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('petBridge', {
  boot: () => ipcRenderer.invoke('pet:boot'),
  geom: (g) => ipcRenderer.send('pet:geom', g),
  onCursor: (cb) => ipcRenderer.on('pet:cursor', (_e, p) => cb(p)),
  saveConfig: (patch) => ipcRenderer.send('pet:config', patch),
  menuOpen: (open) => ipcRenderer.send('pet:menu', open),
  log: (...args) => ipcRenderer.send('pet:log', ...args),
  quit: () => ipcRenderer.send('pet:quit'),
  onConfig: (cb) => ipcRenderer.on('pet:config', (_e, cfg) => cb(cfg)),
  onGeometry: (cb) => ipcRenderer.on('pet:geometry', (_e, geo) => cb(geo))
});
