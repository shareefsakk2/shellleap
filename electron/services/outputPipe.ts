import { StringDecoder } from 'string_decoder';
import type { WebContents } from 'electron';
import type fs from 'fs';

/**
 * Terminal output from the remote (or local) shell to the window, built so heavy output
 * (a long `cat`, a chatty build, `tail -f` on a busy log) can never freeze or bloat the app:
 *
 * - UTF-8 is decoded across chunk boundaries (no broken characters).
 * - Output is batched: at most one IPC message per frame instead of one per packet.
 * - Flow control: the window acknowledges what it has drawn; when it falls behind by
 *   HIGH_WATER bytes the source is paused, and resumed below LOW_WATER. The shell then
 *   simply waits, exactly as it would on a slow real terminal.
 * - The reattach buffer is a bounded list of chunks (no per-chunk copying of megabytes).
 */

const BATCH_MS = 8;
const BATCH_MAX = 256 * 1024;
const HIGH_WATER = 2 * 1024 * 1024;
const LOW_WATER = 512 * 1024;
/** If the window stops acknowledging (reloaded, crashed), don't stay paused forever. */
const ACK_TIMEOUT_MS = 5000;
const ANSI = /\x1b\[[0-?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[@-Z\\-_]|\r/g;

export interface PipeSource {
    pause(): void;
    resume(): void;
}

export class OutputPipe {
    private decoder = new StringDecoder('utf8');
    private pending: string[] = [];
    private pendingLen = 0;
    private timer: NodeJS.Timeout | null = null;
    private unacked = 0;
    private paused = false;
    private ackTimer: NodeJS.Timeout | null = null;
    private chunks: string[] = [];
    private chunksLen = 0;
    private closed = false;
    log?: fs.WriteStream;
    private logBlocked = false;
    /** The window stopped acknowledging; flow control is off until it acknowledges again. */
    private ackless = false;

    constructor(
        private channel: string,
        public sender: WebContents,
        private source: PipeSource,
        private bufferLimit = 2 * 1024 * 1024
    ) {}

    push(data: Buffer | string) {
        if (this.closed) return;
        const str = typeof data === 'string' ? data : this.decoder.write(data);
        if (!str) return;
        this.remember(str);
        if (this.log) {
            // A slow disk must not grow memory either: wait for the log to drain
            if (!this.log.write(str.replace(ANSI, '')) && !this.logBlocked) {
                this.logBlocked = true;
                this.updatePause();
                this.log.once('drain', () => {
                    this.logBlocked = false;
                    this.updatePause();
                });
            }
        }
        this.pending.push(str);
        this.pendingLen += str.length;
        if (this.pendingLen >= BATCH_MAX) this.flush();
        else if (!this.timer) this.timer = setTimeout(() => this.flush(), BATCH_MS);
    }

    private remember(str: string) {
        this.chunks.push(str);
        this.chunksLen += str.length;
        while (this.chunksLen > this.bufferLimit && this.chunks.length > 1) {
            this.chunksLen -= this.chunks.shift()!.length;
        }
    }

    private flush() {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        if (!this.pendingLen) return;
        const out = this.pending.length === 1 ? this.pending[0] : this.pending.join('');
        this.pending = [];
        this.pendingLen = 0;
        if (this.sender.isDestroyed()) return;
        this.sender.send(this.channel, out);
        this.unacked += out.length;
        this.updatePause();
    }

    /** The window finished drawing `bytes` characters. */
    ack(bytes: number) {
        this.ackless = false;
        this.unacked = Math.max(0, this.unacked - (Number(bytes) || 0));
        this.updatePause();
    }

    /** A new view attached: it starts from the buffer, so nothing is outstanding. */
    reattach(sender: WebContents) {
        this.sender = sender;
        this.flush();
        this.unacked = 0;
        this.updatePause();
    }

    private updatePause() {
        const lagging = !this.ackless && this.unacked > HIGH_WATER;
        const behind = lagging || this.logBlocked;
        const caughtUp = (this.ackless || this.unacked < LOW_WATER) && !this.logBlocked;
        if (!this.paused && behind && !this.closed) {
            this.paused = true;
            this.source.pause();
            this.ackTimer = setTimeout(() => {
                // No acknowledgement for a while: assume the view is gone and carry on
                this.ackTimer = null;
                this.ackless = true;
                this.unacked = 0;
                this.updatePause();
            }, ACK_TIMEOUT_MS);
        } else if (this.paused && caughtUp) {
            this.paused = false;
            if (this.ackTimer) clearTimeout(this.ackTimer);
            this.ackTimer = null;
            this.source.resume();
        }
    }

    buffer() {
        // Drop a partial escape sequence/line at the cut so a replay starts cleanly
        const all = this.chunks.join('');
        if (this.chunksLen <= this.bufferLimit) return all;
        const nl = all.indexOf('\n', all.length - this.bufferLimit);
        return nl >= 0 ? all.slice(nl + 1) : all.slice(-this.bufferLimit);
    }

    close(trailer?: string) {
        if (this.closed) return;
        const rest = this.decoder.end();
        if (rest) this.push(rest);
        this.flush();
        this.closed = true;
        if (this.timer) clearTimeout(this.timer);
        if (this.ackTimer) clearTimeout(this.ackTimer);
        if (this.paused) {
            this.paused = false;
            try { this.source.resume(); } catch { /* gone */ }
        }
        try { this.log?.end(trailer); } catch { /* closed */ }
    }
}
