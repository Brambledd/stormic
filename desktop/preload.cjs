const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('desktopAppearance', {
    language: process.argv.includes('--stormic-lang=en') ? 'en' : 'zh-CN',
    theme: process.argv.includes('--stormic-theme=dark') ? 'dark' : 'light',
    save: (language, theme) => ipcRenderer.send('save-appearance', language, theme),
  });
  const distro = process.argv.find(arg => arg.startsWith('--brainstormic-wsl='))?.split('=')[1];
  contextBridge.exposeInMainWorld('desktopEnvironment', distro
    ? { distro, returnToWindows: () => ipcRenderer.send('return-to-windows') }
    : {
        list: () => ipcRenderer.invoke('list-wsl'),
        connect: name => ipcRenderer.invoke('connect-wsl', name),
      });
}
