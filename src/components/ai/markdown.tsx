import React from 'react';

/**
 * The small part of Markdown models use in plain-text answers: **bold**, `code`, bullet and
 * numbered lists, headings and line breaks. Everything becomes React elements with the
 * text as text: nothing from the model is ever parsed as HTML. Command blocks are split
 * out before this (see AnswerPart) and are not handled here.
 */

const CODE_CLASS = 'font-mono text-[12.5px] px-1 py-px rounded bg-field border border-line';

/** `code` and **bold** (or __bold__) inside one line. */
export function inline(text: string): React.ReactNode[] {
    const out: React.ReactNode[] = [];
    text.split(/`([^`\n]+)`/g).forEach((piece, i) => {
        if (i % 2) {
            out.push(
                <code key={`c${i}`} className={CODE_CLASS}>
                    {piece}
                </code>
            );
            return;
        }
        piece.split(/\*\*(\S(?:[^*\n]*\S)?)\*\*|__(\S(?:[^_\n]*\S)?)__/g).forEach((bit, j) => {
            // split() with two groups yields: text, group 1, group 2, text, ...
            if (bit === undefined || bit === '') return;
            out.push(
                j % 3 === 0 ? (
                    <React.Fragment key={`t${i}.${j}`}>{bit}</React.Fragment>
                ) : (
                    <strong key={`b${i}.${j}`} className="font-semibold">
                        {bit}
                    </strong>
                )
            );
        });
    });
    return out;
}

type Block = { t: 'p'; lines: string[] } | { t: 'h'; s: string } | { t: 'ul' | 'ol'; start: number; items: string[][] };

const BULLET = /^\s*[-*+•]\s+(.*)$/;
const NUMBER = /^\s*(\d{1,4})[.)]\s+(.*)$/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;

function blocks(text: string): Block[] {
    const out: Block[] = [];
    let cur: Block | null = null;
    const flush = () => {
        if (cur) out.push(cur);
        cur = null;
    };
    for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
        if (!line.trim()) {
            flush();
            continue;
        }
        const h = HEADING.exec(line);
        const b = BULLET.exec(line);
        const n = NUMBER.exec(line);
        if (h) {
            flush();
            out.push({ t: 'h', s: h[1] });
        } else if (b || n) {
            const kind = b ? 'ul' : 'ol';
            const c = cur as Block | null;
            if (!c || c.t !== kind) {
                flush();
                cur = { t: kind, start: n ? Number(n[1]) : 1, items: [] };
            }
            (cur as Extract<Block, { items: string[][] }>).items.push([b ? b[1] : n![2]]);
        } else {
            const c = cur as Block | null;
            // An indented line under a list item continues that item
            if (c && (c.t === 'ul' || c.t === 'ol') && /^\s+/.test(line)) c.items[c.items.length - 1].push(line.trim());
            else if (c && c.t === 'p') c.lines.push(line);
            else {
                flush();
                cur = { t: 'p', lines: [line] };
            }
        }
    }
    flush();
    return out;
}

/** Lines joined with line breaks, each with its inline formatting. */
function lines(ls: string[]) {
    return ls.map((l, i) => (
        <React.Fragment key={i}>
            {i > 0 && <br />}
            {inline(l)}
        </React.Fragment>
    ));
}

export function Markdown({ text, className }: { text: string; className?: string }) {
    return (
        <div className={className ?? 'flex flex-col gap-2 break-words select-text'}>
            {blocks(text).map((b, i) => {
                if (b.t === 'h') return <p key={i} className="font-semibold text-fg">{inline(b.s)}</p>;
                if (b.t === 'p') return <p key={i}>{lines(b.lines)}</p>;
                const items = b.items.map((it, j) => (
                    <li key={j} className="pl-0.5">
                        {lines(it)}
                    </li>
                ));
                return b.t === 'ul' ? (
                    <ul key={i} className="list-disc pl-5 space-y-1 marker:text-subtle">
                        {items}
                    </ul>
                ) : (
                    <ol key={i} start={b.start} className="list-decimal pl-5 space-y-1 marker:text-subtle">
                        {items}
                    </ol>
                );
            })}
        </div>
    );
}
