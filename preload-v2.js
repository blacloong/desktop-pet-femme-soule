'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('petBridge', {
  boot: () => ipcRenderer.invoke('pet:boot'),
  geom: (g) => ipcRenderer.send('pet:geom', g),
  mask: (m) => ipcRenderer.send('pet:mask', m),
  onCursor: (cb) => ipcRenderer.on('pet:cursor', (_e, p) => cb(p)),
  menu: () => ipcRenderer.send('pet:menu'),
  saveConfig: (patch) => ipcRenderer.send('pet:config', patch),
  quit: () => ipcRenderer.send('pet:quit'),
  onConfig: (cb) => ipcRenderer.on('pet:config', (_e, cfg) => cb(cfg)),
  onGeometry: (cb) => ipcRenderer.on('pet:geometry', (_e, geo) => cb(geo)),
  onCommand: (cb) => ipcRenderer.on('pet:cmd', (_e, cmd) => cb(cmd))
});
