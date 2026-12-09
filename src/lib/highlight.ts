/**
 * Keyword highlighting for terminal output.
 *
 * Sits between the shell and xterm. Colours words like "error" or "warning" and IP
 * addresses, but only in text the server sent without colour: anything already coloured
 * is left alone, and full-screen programs (vim, htop, less) are never touched.
 *
 * It keeps escape-sequence state across chunks, so a sequence split over two chunks is
 * still understood. A word split over two chunks is simply not coloured.
 */

const ESC = '\x1b';
const BEL = '\x07';

/** Standard ANSI colours, so the terminal theme decides the exact shade. */
const RED = 31;
const GREEN = 32;
const YELLOW = 33;
const MAGENTA = 35;
const CYAN = 36;

const RULES: { color: number; source: string }[] = [
    { color: RED, source: String.raw`\b(?:errors?|fatal|fail(?:ed|ure|s)?|denied|refused|panic(?:ked)?|exception|critical|crit|emerg|unreachable|segfault|killed|not found|no such file or directory)\b` },
    { color: YELLOW, source: String.raw`\b(?:warn(?:ing|ings)?|deprecated|timeout|timed out|retry(?:ing)?)\b` },
    { color: GREEN, source: String.raw`\b(?:ok|success(?:ful)?|succeeded|passed|healthy|active \(running\)|enabled|done)\b` },
    { color: CYAN, source: String.raw`\b(?:info|notice|debug|trace)\b` },
    { color: MAGENTA, source: String.raw`\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b` },
];

const PATTERN = new RegExp(RULES.map((r) => `(${r.source})`).join('|'), 'gi');

/** Above this, a chunk is a flood (cat of a big file): pass it through untouched for speed. */
const MAX_CHUNK = 256 * 1024;

type State = 'text' | 'esc' | 'csi' | 'osc' | 'oscEsc' | 'str' | 'strEsc';

export class OutputHighlighter {
    enabled: boolean;
    private state: State = 'text';
    private seq = '';
    private seqSent = 0;
    /** Colours or reverse video the server set that are still in effect. */
    private fg = false;
    private bg = false;
    private reverse = false;
    /** Alternate screen: a full-screen program owns the display. */
    private alternate = false;

    constructor(enabled = true) {
        this.enabled = enabled;
    }

    reset() {
        this.state = 'text';
        this.seq = '';
        this.seqSent = 0;
        this.fg = this.bg = this.reverse = false;
        this.alternate = false;
    }

    process(chunk: string): string {
        // Cheap path: no work when off and no state to keep... but state must stay right
        // for when it's switched back on, so the scan always runs.
        const colour = this.enabled && chunk.length <= MAX_CHUNK;
        let out = '';
        let run = '';
        const flushRun = () => {
            if (!run) return;
            out += colour && !this.styled && !this.alternate ? colourise(run) : run;
            run = '';
        };

        for (let i = 0; i < chunk.length; i++) {
            const ch = chunk[i];
            switch (this.state) {
                case 'text':
                    if (ch === ESC) {
                        flushRun();
                        this.state = 'esc';
                        this.seq = ch;
                        this.seqSent = 0;
                    } else {
                        // Take all plain text up to the next escape in one slice
                        const next = chunk.indexOf(ESC, i);
                        const end = next === -1 ? chunk.length : next;
                        run += chunk.slice(i, end);
                        i = end - 1;
                    }
                    break;
                case 'esc':
                    this.seq += ch;
                    if (ch === '[') this.state = 'csi';
                    else if (ch === ']') this.state = 'osc';
                    else if (ch === 'P' || ch === 'X' || ch === '^' || ch === '_') this.state = 'str';
                    else if (ch >= ' ' && ch <= '/') {
                        /* intermediate byte, e.g. ESC ( B: keep reading */
                    } else this.endSeq();
                    break;
                case 'csi': {
                    this.seq += ch;
                    const code = ch.charCodeAt(0);
                    if (code >= 0x40 && code <= 0x7e) {
                        this.csiDone(this.seq.slice(2, -1), ch);
                        this.endSeq();
                    }
                    break;
                }
                case 'osc':
                case 'str':
                    this.seq += ch;
                    if (ch === BEL && this.state === 'osc') this.endSeq();
                    else if (ch === ESC) this.state = this.state === 'osc' ? 'oscEsc' : 'strEsc';
                    break;
                case 'oscEsc':
                case 'strEsc':
                    this.seq += ch;
                    this.endSeq();
                    break;
            }
            if (this.state === 'text' && this.seq) {
                out += this.seq.slice(this.seqSent);
                this.seq = '';
                this.seqSent = 0;
            }
        }
        flushRun();
        // A sequence still open at the end of the chunk: send what we have, keep parsing it next time
        if (this.state !== 'text' && this.seq.length > this.seqSent) {
            out += this.seq.slice(this.seqSent);
            this.seqSent = this.seq.length;
        }
        return out;
    }

    private endSeq() {
        this.state = 'text';
    }

    private csiDone(params: string, final: string) {
        if (final === 'm') {
            this.sgr(params);
        } else if ((final === 'h' || final === 'l') && params.startsWith('?')) {
            const modes = params.slice(1).split(';');
            if (modes.some((m) => m === '1049' || m === '1047' || m === '47')) this.alternate = final === 'h';
        }
    }

    private sgr(params: string) {
        const codes = params === '' ? [0] : params.split(/[;:]/).map((p) => (p === '' ? 0 : Number(p)));
        for (let i = 0; i < codes.length; i++) {
            const c = codes[i];
            if (c === 0) this.fg = this.bg = this.reverse = false;
            else if ((c >= 30 && c <= 37) || (c >= 90 && c <= 97)) this.fg = true;
            else if ((c >= 40 && c <= 47) || (c >= 100 && c <= 107)) this.bg = true;
            else if (c === 39) this.fg = false;
            else if (c === 49) this.bg = false;
            else if (c === 7) this.reverse = true;
            else if (c === 27) this.reverse = false;
            else if (c === 38 || c === 48) {
                if (c === 38) this.fg = true;
                else this.bg = true;
                // Skip the colour's own arguments: 5;n or 2;r;g;b (2::r:g:b has an extra empty slot)
                const kind = codes[i + 1];
                if (kind === 5) i += 2;
                else if (kind === 2) i += params.includes('::') ? 5 : 4;
            }
        }
    }

    /** Text already has a colour (fore- or background) or is reversed: leave it alone. */
    private get styled() {
        return this.fg || this.bg || this.reverse;
    }
}

function colourise(text: string): string {
    PATTERN.lastIndex = 0;
    if (!PATTERN.test(text)) return text;
    PATTERN.lastIndex = 0;
    return text.replace(PATTERN, (match, ...groups) => {
        const idx = groups.findIndex((g, n) => n < RULES.length && g !== undefined);
        return idx === -1 ? match : `${ESC}[${RULES[idx].color}m${match}${ESC}[39m`;
    });
}
