// Exposes only a tiny, fixed API to the web app. No Node access leaks through.
const { contextBridge, ipcRenderer } = require('electron');

const apiArg = process.argv.find((a) => a.startsWith('--sipcord-api='));

contextBridge.exposeInMainWorld('sipcord', {
  apiUrl: apiArg ? apiArg.slice('--sipcord-api='.length) : undefined,
  vault: {
    encrypt: (plain) => ipcRenderer.invoke('vault:encrypt', String(plain)),
    decrypt: (cipher) => ipcRenderer.invoke('vault:decrypt', String(cipher)),
  },
});
