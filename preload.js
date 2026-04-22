// 预加载脚本
const { contextBridge, ipcRenderer } = require('electron');

// 向渲染进程暴露IPC通信功能
contextBridge.exposeInMainWorld('electron', {
  ipcRenderer: {
    send: (channel, data) => ipcRenderer.send(channel, data),
    on: (channel, listener) => ipcRenderer.on(channel, listener)
  }
});

window.addEventListener('DOMContentLoaded', () => {
  // 这里可以添加一些预加载逻辑
});