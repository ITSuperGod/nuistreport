const { contextBridge, ipcRenderer } = require('electron');
let browserListener = null;
let updateListener = null;
contextBridge.exposeInMainWorld('reportApi', {
  invoke: (action, payload) => ipcRenderer.invoke('backend_call', action, payload),
  selectFiles: () => ipcRenderer.invoke('select_files'),
  onBrowserState: (callback) => {
    if (browserListener) ipcRenderer.removeListener('browser_state', browserListener);
    browserListener = (_event, state) => callback(state);
    ipcRenderer.on('browser_state', browserListener);
  },
  offBrowserState: () => {
    if (browserListener) { ipcRenderer.removeListener('browser_state', browserListener); browserListener = null; }
  },
  onUpdateState: (callback) => {
    if (updateListener) ipcRenderer.removeListener('update_state', updateListener);
    updateListener = (_event, state) => callback(state);
    ipcRenderer.on('update_state', updateListener);
  },
  offUpdateState: () => {
    if (updateListener) { ipcRenderer.removeListener('update_state', updateListener); updateListener = null; }
  }
});
