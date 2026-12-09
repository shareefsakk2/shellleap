'use client';

import { useEffect, useState } from 'react';
import { useSettingsStore } from '@/stores/settingsStore';

export type ResolvedTheme = 'dark' | 'light';

/** Resolves the theme setting ('system' follows the OS) and applies it to <html data-theme>. */
export function useAppTheme(): ResolvedTheme {
    const theme = useSettingsStore((s) => s.settings.appearance.theme);
    const [systemDark, setSystemDark] = useState(() =>
        typeof window === 'undefined' ? true : window.matchMedia('(prefers-color-scheme: dark)').matches
    );

    useEffect(() => {
        const mq = window.matchMedia('(prefers-color-scheme: dark)');
        const onChange = () => setSystemDark(mq.matches);
        mq.addEventListener('change', onChange);
        return () => mq.removeEventListener('change', onChange);
    }, []);

    const resolved: ResolvedTheme = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme === 'light' ? 'light' : 'dark';

    useEffect(() => {
        document.documentElement.dataset.theme = resolved;
    }, [resolved]);

    return resolved;
}

/** xterm colour themes that match the app tokens. */
export const terminalThemes = {
    dark: {
        background: '#121214',
        foreground: '#d9dee7',
        cursor: '#e6e9ef',
        cursorAccent: '#121214',
        selectionBackground: 'rgba(255, 255, 255, 0.22)',
        black: '#1c1c20', red: '#f0565c', green: '#3ccf8e', yellow: '#f0b14a',
        blue: '#6b8cff', magenta: '#c38bff', cyan: '#4fc4d6', white: '#c5cbd6',
        brightBlack: '#677084', brightRed: '#ff7b80', brightGreen: '#64e0a8', brightYellow: '#ffcb6b',
        brightBlue: '#92abff', brightMagenta: '#d7a8ff', brightCyan: '#7fd9e6', brightWhite: '#ffffff',
    },
    light: {
        background: '#ffffff',
        foreground: '#1f2430',
        cursor: '#161a22',
        cursorAccent: '#ffffff',
        selectionBackground: 'rgba(24, 24, 27, 0.15)',
        black: '#161a22', red: '#c62f36', green: '#13804f', yellow: '#946010',
        blue: '#2f52d6', magenta: '#8a3fc7', cyan: '#127f91', white: '#8890a0',
        brightBlack: '#566073', brightRed: '#d23c43', brightGreen: '#17955e', brightYellow: '#b7791f',
        brightBlue: '#3a5ee8', brightMagenta: '#9d4fdb', brightCyan: '#1693a8', brightWhite: '#c5cbd6',
    },
};
