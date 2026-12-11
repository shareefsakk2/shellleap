import type { FileEntry } from './types';

export const remoteJoinPath = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir.replace(/\/+$/, '')}/${name}`);

export const newTransferId = () =>
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `t-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Checks a new file or folder name against the rules and the current listing. */
export function validateName(name: string, files: FileEntry[]): string | null {
    if (!name.trim()) return 'Enter a name.';
    if (name.includes('/')) return 'Names can’t contain “/”.';
    if (name === '.' || name === '..') return '“.” and “..” can’t be used as names.';
    if (files.some((f) => f.name === name)) return `“${name}” already exists in this folder. Choose another name.`;
    return null;
}

export const formatBytes = (bytes: number) => {
    if (!bytes) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

export const formatDate = (ms: number) => {
    if (!ms) return '';
    const d = new Date(ms);
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: '2-digit' }) +
        ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
};

export const fileFacts = (f: FileEntry) => [formatBytes(f.size), formatDate(f.modifyTime)].filter(Boolean).join(' · ');
