import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface AppSettings {
    // Terminal Settings
    terminal: {
        fontSize: number;
        fontFamily: string;
        cursorStyle: 'block' | 'underline' | 'bar';
        cursorBlink: boolean;
        /** Colour words like error/warning and IP addresses in output that has no colour of its own. */
        highlightKeywords: boolean;
    };

    // SFTP Settings
    sftp: {
        showHiddenFiles: boolean;
        defaultLocalPath: string;
        confirmBeforeDelete: boolean;
    };

    // Connection Settings
    connection: {
        timeout: number;
        keepAliveInterval: number;
        autoReconnect: boolean;
        /** Save each terminal session's output to a text file. */
        sessionLogging: boolean;
        /** Folder for session logs; empty = Documents/ShellLeap logs. */
        sessionLogDir: string;
    };

    // Appearance Settings
    appearance: {
        theme: 'dark' | 'light' | 'system';
        sidebarPosition: 'left' | 'right';
        sidebarWidth: number;
        sidebarCollapsed: boolean;
    };

    // Behavior Settings
    behavior: {
        defaultConnectionType: 'ssh' | 'sftp';
        closeConfirmation: boolean;
    };

    // Security Settings
    security: {
        /** Lock after this many minutes with no keyboard or mouse use; 0 = never. */
        autoLockMinutes: number;
        /** Lock when the computer locks its screen or goes to sleep. */
        lockWithComputer: boolean;
    };
}

interface SettingsStore {
    settings: AppSettings;
    updateTerminalSettings: (settings: Partial<AppSettings['terminal']>) => void;
    updateSftpSettings: (settings: Partial<AppSettings['sftp']>) => void;
    updateConnectionSettings: (settings: Partial<AppSettings['connection']>) => void;
    updateAppearanceSettings: (settings: Partial<AppSettings['appearance']>) => void;
    updateBehaviorSettings: (settings: Partial<AppSettings['behavior']>) => void;
    updateSecuritySettings: (settings: Partial<AppSettings['security']>) => void;
    resetToDefaults: () => void;
}

/** Mac, Windows and common Linux monospace fonts, in that order: whichever is installed first wins. */
export const DEFAULT_TERMINAL_FONT = 'Menlo, Consolas, "DejaVu Sans Mono", "Ubuntu Mono", "Liberation Mono", monospace';

export const SIDEBAR_MIN = 180;
export const SIDEBAR_MAX = 400;
export const SIDEBAR_RAIL = 52;

const defaultSettings: AppSettings = {
    terminal: {
        fontSize: 14,
        fontFamily: DEFAULT_TERMINAL_FONT,
        cursorStyle: 'block',
        cursorBlink: true,
        highlightKeywords: true,
    },
    sftp: {
        showHiddenFiles: false,
        defaultLocalPath: '',
        confirmBeforeDelete: true,
    },
    connection: {
        timeout: 30,
        keepAliveInterval: 60,
        autoReconnect: false,
        sessionLogging: false,
        sessionLogDir: '',
    },
    appearance: {
        theme: 'system',
        sidebarPosition: 'left',
        sidebarWidth: 240,
        sidebarCollapsed: false,
    },
    behavior: {
        defaultConnectionType: 'ssh',
        closeConfirmation: true,
    },
    security: {
        autoLockMinutes: 15,
        lockWithComputer: true,
    },
};

export const useSettingsStore = create<SettingsStore>()(
    persist(
        (set) => ({
            settings: defaultSettings,

            updateTerminalSettings: (terminalSettings) =>
                set((state) => ({
                    settings: {
                        ...state.settings,
                        terminal: { ...state.settings.terminal, ...terminalSettings },
                    },
                })),

            updateSftpSettings: (sftpSettings) =>
                set((state) => ({
                    settings: {
                        ...state.settings,
                        sftp: { ...state.settings.sftp, ...sftpSettings },
                    },
                })),

            updateConnectionSettings: (connectionSettings) =>
                set((state) => ({
                    settings: {
                        ...state.settings,
                        connection: { ...state.settings.connection, ...connectionSettings },
                    },
                })),

            updateAppearanceSettings: (appearanceSettings) =>
                set((state) => ({
                    settings: {
                        ...state.settings,
                        appearance: { ...state.settings.appearance, ...appearanceSettings },
                    },
                })),

            updateBehaviorSettings: (behaviorSettings) =>
                set((state) => ({
                    settings: {
                        ...state.settings,
                        behavior: { ...state.settings.behavior, ...behaviorSettings },
                    },
                })),

            updateSecuritySettings: (securitySettings) =>
                set((state) => ({
                    settings: {
                        ...state.settings,
                        security: { ...state.settings.security, ...securitySettings },
                    },
                })),

            resetToDefaults: () => set({ settings: defaultSettings }),
        }),
        {
            name: 'shellleap-settings',
            // Saved settings predate newer keys; merge per section so new defaults survive.
            merge: (persisted, current) => {
                const saved = (persisted as Partial<SettingsStore> | undefined)?.settings;
                if (!saved) return current;
                const merged = { ...defaultSettings } as AppSettings;
                const mergeSection = <K extends keyof AppSettings>(section: K) => {
                    merged[section] = { ...defaultSettings[section], ...saved[section] };
                };
                (Object.keys(defaultSettings) as (keyof AppSettings)[]).forEach(mergeSection);
                return { ...current, settings: merged };
            },
        }
    )
);
