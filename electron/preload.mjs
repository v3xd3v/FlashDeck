import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("flashdeck", {
  getBackendInfo: () => ipcRenderer.invoke("flashdeck:get-backend-info"),
  pickFile: (opts) => ipcRenderer.invoke("flashdeck:pick-file", opts),
  pickDirectory: (opts) => ipcRenderer.invoke("flashdeck:pick-directory", opts),
  saveLog: (content) => ipcRenderer.invoke("flashdeck:save-log", content),
  saveFile: (opts) => ipcRenderer.invoke("flashdeck:save-file", opts),
  openPath: (targetPath) => ipcRenderer.invoke("flashdeck:open-path", targetPath),
  openExternal: (url) => ipcRenderer.invoke("flashdeck:open-external", url),
  windowControl: (action) => ipcRenderer.invoke("flashdeck:window-control", action),
  isMaximized: () => ipcRenderer.invoke("flashdeck:window-is-maximized"),
  onWindowState: (cb) => {
    const listener = (_evt, state) => cb(state);
    ipcRenderer.on("flashdeck:window-state", listener);
    return () => ipcRenderer.removeListener("flashdeck:window-state", listener);
  },
});
