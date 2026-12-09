import { StateStorage } from 'zustand/middleware';

/** Fired on window with the store name when a write to disk was refused or failed. */
export const STORAGE_FAILED_EVENT = 'shellleap-storage-failed';

const electronStorage: StateStorage = {
    getItem: async (name: string): Promise<string | null> => {
        if (typeof window !== 'undefined' && window.electron) {
            try {
                const data = await window.electron.storageRead(name);
                return data ? JSON.stringify(data) : null;
            } catch (e) {
                console.error('Failed to read from electron storage:', e);
                return null;
            }
        }
        return localStorage.getItem(name);
    },
    setItem: async (name: string, value: string): Promise<void> => {
        if (typeof window !== 'undefined' && window.electron) {
            let saved = false;
            try {
                saved = (await window.electron.storageWrite(name, JSON.parse(value))) !== false;
            } catch (e) {
                console.error('Failed to write to electron storage:', e);
            }
            // ShellLayout shows a notice; the change stays in memory until the app closes
            if (!saved) window.dispatchEvent(new CustomEvent(STORAGE_FAILED_EVENT, { detail: name }));
            return;
        }
        localStorage.setItem(name, value);
    },
    removeItem: async (name: string): Promise<void> => {
        if (typeof window !== 'undefined' && window.electron) {
            await window.electron.storageWrite(name, null); // Or implement delete if strictly needed
            return;
        }
        localStorage.removeItem(name);
    },
};

export default electronStorage;
