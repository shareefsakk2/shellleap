import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electron', {
    invoke: (channel: string, ...args: any[]) => ipcRenderer.invoke(channel, ...args),
    send: (channel: string, ...args: any[]) => ipcRenderer.send(channel, ...args),
    // Returns an unsubscribe function. Use it instead of off(): functions crossing the
    // context bridge are re-proxied on every call, so off() never finds the same listener.
    on: (channel: string, listener: (event: any, ...args: any[]) => void) => {
        const wrapped = (event: any, ...args: any[]) => listener(event, ...args);
        ipcRenderer.on(channel, wrapped);
        return () => { ipcRenderer.removeListener(channel, wrapped); };
    },
    off: (channel: string, listener: (...args: any[]) => void) =>
        ipcRenderer.removeListener(channel, listener),
    storageRead: (key: string) => ipcRenderer.invoke('storage-read', key),
    storageWrite: (key: string, value: any) => ipcRenderer.invoke('storage-write', key, value),
    pathSep: process.platform === 'win32' ? '\\' : '/',
});
