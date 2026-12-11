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
    const A = a.split('\n');
    const B = b.split('\n');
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
