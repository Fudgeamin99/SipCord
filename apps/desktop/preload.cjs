// Exposes only a tiny, fixed API to the web app. No Node access leaks through.
const { contextBridge, ipcRenderer } = require('electron');

const apiArg = process.argv.find((a) => a.startsWith('--sipcord-api='));

contextBridge.exposeInMainWorld('sipcord', {
  apiUrl: apiArg ? apiArg.slice('--sipcord-api='.length) : undefined,
  updates: {
    check: () => ipcRenderer.invoke('update:check'),
    install: () => ipcRenderer.send('update:install'),
    onStatus: (fn) => {
      const handler = (_e, status) => fn(status);
      ipcRenderer.on('update:status', handler);
      return () => ipcRenderer.removeListener('update:status', handler);
    },
  },
  vault: {
    encrypt: (plain) => ipcRenderer.invoke('vault:encrypt', String(plain)),
    decrypt: (cipher) => ipcRenderer.invoke('vault:decrypt', String(cipher)),
  },
});
