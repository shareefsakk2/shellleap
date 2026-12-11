import type { Pane } from './types';

/**
 * A compact chip used as the drag image: the file name (or a count) with an arrow
 * showing which way it will go. The browser's default is a faint copy of the whole row.
 */
export function dragChip(names: string[], source: Pane): HTMLElement {
    const el = document.createElement('div');
    const label = names.length === 1 ? names[0] : `${names.length} items`;
    el.textContent = `${source === 'local' ? '\u2191' : '\u2193'}  ${label}`;
    Object.assign(el.style, {
        position: 'fixed', top: '-1000px', left: '-1000px', padding: '6px 12px', borderRadius: '8px',
        font: '500 13px/1.3 system-ui, sans-serif', whiteSpace: 'nowrap', maxWidth: '320px', overflow: 'hidden', textOverflow: 'ellipsis',
        background: getComputedStyle(document.documentElement).getPropertyValue('--sftp').trim() || '#5fb2ff', color: '#0a0a0b',
        boxShadow: '0 6px 20px rgba(0,0,0,.35)',
    });
    document.body.appendChild(el);
    // The browser snapshots it during dragstart; remove it right after
    setTimeout(() => el.remove(), 0);
    return el;
}
