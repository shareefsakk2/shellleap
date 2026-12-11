// Same as src/components/ai/diff.ts (the main process can't import renderer code).
export interface DiffRow {
    /** ' ' same, '+' added, '-' removed, '…' skipped run of unchanged lines */
    t: ' ' | '+' | '-' | '…';
    s: string;
}

/**
 * Line diff for reviewing an AI edit. Longest-common-subsequence on lines, with long
 * unchanged runs folded to three lines of context. Very large files fall back to a
 * prefix/suffix trim so the table stays small.
 */
export function lineDiff(a: string, b: string, context = 3): DiffRow[] {
    const A = a === '' ? [] : a.split('\n'); // an empty file has no lines, not one empty one
    const B = b === '' ? [] : b.split('\n');
    let pre = 0;
    while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
    let suf = 0;
    while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
    const a2 = A.slice(pre, A.length - suf);
    const b2 = B.slice(pre, B.length - suf);

    const mid: DiffRow[] = [];
    if (a2.length * b2.length > 4_000_000) {
        a2.forEach((s) => mid.push({ t: '-', s }));
        b2.forEach((s) => mid.push({ t: '+', s }));
    } else {
        const n = a2.length;
        const m = b2.length;
        const L: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
        for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a2[i] === b2[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
        let i = 0;
        let j = 0;
        while (i < n && j < m) {
            if (a2[i] === b2[j]) {
                mid.push({ t: ' ', s: a2[i] });
                i++;
                j++;
            } else if (L[i + 1][j] >= L[i][j + 1]) mid.push({ t: '-', s: a2[i++] });
            else mid.push({ t: '+', s: b2[j++] });
        }
        while (i < n) mid.push({ t: '-', s: a2[i++] });
        while (j < m) mid.push({ t: '+', s: b2[j++] });
    }

    const all: DiffRow[] = [...A.slice(0, pre).map((s) => ({ t: ' ' as const, s })), ...mid, ...A.slice(A.length - suf).map((s) => ({ t: ' ' as const, s }))];
    // Fold unchanged runs that are far from any change
    const near = new Uint8Array(all.length);
    all.forEach((r, k) => {
        if (r.t !== ' ') for (let d = -context; d <= context; d++) if (k + d >= 0 && k + d < all.length) near[k + d] = 1;
    });
    const out: DiffRow[] = [];
    for (let k = 0; k < all.length; ) {
        if (near[k]) {
            out.push(all[k++]);
            continue;
        }
        let e = k;
        while (e < all.length && !near[e]) e++;
        out.push({ t: '…', s: `${e - k} unchanged line${e - k === 1 ? '' : 's'}` });
        k = e;
    }
    return out;
}

/** Diff as text for a confirmation dialog: at most `maxLines` lines. */
export function diffText(a: string, b: string, maxLines = 30): string {
    return dialogDiff(a, b, maxLines).text;
}

/**
 * The diff for a dialog, and how many changed lines didn't fit. A caller asking someone to
 * approve a change must refuse when `hiddenChanges` isn't 0: what isn't seen isn't approved.
 */
export function dialogDiff(a: string, b: string, maxLines = 30): { text: string; hiddenChanges: number } {
    const rows = lineDiff(a, b, 2);
    // Unchanged lines may be cut short; changed lines are shown whole (callers refuse very long ones)
    const lines = rows.map((r) => (r.t === '…' ? `   … ${r.s}` : r.t === ' ' ? `   ${r.s.length > 160 ? r.s.slice(0, 160) + '…' : r.s}` : `${r.t}  ${r.s}`));
    // Budget by height on screen, counting wrapped lines, so the dialog's buttons stay visible
    let used = 0;
    let n = 0;
    while (n < lines.length && used + screenLines(lines[n]) <= maxLines) used += screenLines(lines[n++]);
    if (n === lines.length) return { text: lines.join('\n'), hiddenChanges: 0 };
    const hidden = rows.slice(n).filter((r) => r.t === '+' || r.t === '-').length;
    return { text: [...lines.slice(0, n), `   … ${lines.length - n} more lines not shown${hidden ? `, ${hidden} of them changed` : ''}`].join('\n'), hiddenChanges: hidden };
}

/** Lines a text takes in a dialog about 80 characters wide. */
export function screenLines(text: string): number {
    return text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(cellWidth(l) / 80)), 0);
}

/** Columns a line takes: CJK, full-width forms and emoji are two wide. */
function cellWidth(line: string): number {
    let w = 0;
    for (const ch of line) {
        const c = ch.codePointAt(0)!;
        w += (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || c >= 0x1f000 ? 2 : 1;
    }
    return w;
}

/** Lines added or removed between two texts. */
export function changedLines(a: string, b: string): string[] {
    return lineDiff(a, b, 0).filter((r) => r.t === '+' || r.t === '-').map((r) => r.t + r.s);
}
