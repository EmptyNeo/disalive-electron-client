const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('disaliveOverlay', {
  onState(callback) {
    ipcRenderer.on('overlay:state', (_event, data) => callback(data));
  },
  onTheme(callback) {
    ipcRenderer.on('overlay:theme', (_event, theme) => callback(theme));
  },
  sendAction(action) {
    ipcRenderer.send('desktop:overlay-action', action);
  }
});
