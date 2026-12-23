import crypto from 'crypto';
import { changeRisk } from '../ai/policy';
import { redact } from '../ai/redact';
import * as files from './files';
import { changedLines, dialogDiff, screenLines } from './diff';
import { dialogLineBudget } from './approvals';
import { Tool, ToolRefused, HOST, str, bool, schema, approve, visible, stopped } from './toolkit';
import { MAX_WRITE, unblocked, p, sftpError, risky, walkTree, sameTarget, sameEntry, lookToWrite, replaceFile } from './changeHelpers';

/** Agent tools that change remote files and folders. */

export const FILE_TOOLS: Tool[] = [
    {
        name: 'write_file',
        title: 'Write file',
        description:
            'Create or replace a text file (up to 1 MB). The person sees a diff and approves it, unless they gave full control. Files that can hold secrets are refused, and so is content with [REDACTED] in it: ShellLeap won’t write placeholders over real secrets.',
        tier: 2,
        hostScoped: true,
        input: schema({ host: HOST, path: str('File path'), content: { ...str('The whole new content of the file'), maxLength: MAX_WRITE } }, ['host', 'path', 'content']),
        run: async (a, ctx) => {
            const content = String(a.content);
            if (content.includes('[REDACTED')) throw new ToolRefused('The content has [REDACTED] in it. Leave those lines out, or ask the person to edit them.');
            if (content.includes('\0')) throw new ToolRefused('Only text files can be written');
            const { s, real, exists, risk } = await files.checkedTarget(ctx.agent.id, ctx.host!.id, a.path, unblocked(ctx));
            const rk = risky(ctx, risk);
            let old = '';
            let keep: { mode: number; uid?: number; gid?: number } | undefined;
            const seen = await lookToWrite(s, real);
            const st = seen.entry;
            if (st) {
                if (st.size! > MAX_WRITE) throw new ToolRefused(`${real} is over 1 MB; edit it some other way`);
                const buf = await files.readRange(s, real, 0, st.size!).catch((e) => Promise.reject(sftpError(e, real)));
                if (buf.subarray(0, 8000).includes(0)) throw new ToolRefused(`${real} is a binary file`);
                old = buf.toString('utf8');
                keep = { mode: st.mode!, uid: st.uid, gid: st.gid };
            }
            if (st && old === content) return { path: real, changed: false };
            const shownOld = redact(old, ctx.secrets).text;
            const shownNew = redact(content, ctx.secrets).text;
            // The person must be able to see every changed line as it will be written
            const shown = changedLines(shownOld, shownNew);
            if (shown.length !== changedLines(old, content).length || shown.some((l) => l.includes('[REDACTED')))
                throw new ToolRefused('This change touches lines with secrets in them, which ShellLeap can’t show the person. Leave those lines as they are, or ask the person to edit them.');
            if (shown.some((l) => l.length > 500)) throw new ToolRefused('A changed line is over 500 characters, too long to show the person. Edit this file some other way.');
            const message = st ? `“${ctx.agent.name}” wants to change ${real}:` : `“${ctx.agent.name}” wants to create ${real}:`;
            // As much of the diff as this screen can show, with the message, note and host line
            const room = dialogLineBudget() - screenLines(message) - screenLines(rk.note) - 3;
            const diff = dialogDiff(shownOld, shownNew, Math.max(4, room));
            // Every changed line must be on screen: what isn't seen isn't approved
            if (diff.hiddenChanges > 0)
                throw new ToolRefused(`This change is too big to show the person in one approval window (${diff.hiddenChanges} changed lines wouldn’t fit). Make it in smaller steps.`);
            await approve(ctx, {
                what: `write\n${real}\n${crypto.createHash('sha256').update(content).digest('hex')}`,
                message,
                detail: visible(diff.text) + rk.note,
                allowLabel: st ? 'Save changes' : 'Create file',
                danger: rk.danger,
                need: rk.need,
            });
            await sameTarget(ctx, a.path, { real, exists });
            if (st) {
                // Someone else may have saved it meanwhile: don't overwrite what the diff didn't show
                const now = await files.readRange(s, real, 0, MAX_WRITE + 1).catch((e) => Promise.reject(sftpError(e, real)));
                if (now.toString('utf8') !== old) throw new ToolRefused(`${real} changed while the person was being asked. Nothing was written; read it again and retry.`);
            }
            await replaceFile(s, real, Buffer.from(content, 'utf8'), keep, () => stopped(ctx), seen);
            return { path: real, changed: true, created: !st, bytes: Buffer.byteLength(content) };
        },
        detail: (a) => String(a.path ?? ''),
    },
    {
        name: 'mkdir',
        title: 'Make folder',
        description: 'Create a folder (its parent must exist). Asks the person first, unless they gave full control.',
        tier: 2,
        hostScoped: true,
        input: schema({ host: HOST, path: str('Folder to create') }, ['host', 'path']),
        run: async (a, ctx) => {
            const { s, real, exists, risk } = await files.checkedTarget(ctx.agent.id, ctx.host!.id, a.path, unblocked(ctx));
            if (exists) throw new ToolRefused(`${real} already exists`);
            const rk = risky(ctx, risk);
            await approve(ctx, { what: `mkdir\n${real}`, message: `“${ctx.agent.name}” wants to create a folder:`, detail: visible(real) + rk.note, allowLabel: 'Create folder', danger: rk.danger, need: rk.need });
            await sameTarget(ctx, a.path, { real, exists });
            await p<void>((cb) => s.mkdir(real, cb)).catch((e) => Promise.reject(sftpError(e, real)));
            return { path: real, created: true };
        },
        detail: (a) => String(a.path ?? ''),
    },
    {
        name: 'move',
        title: 'Move or rename',
        description: 'Move or rename a file or folder. The destination must not exist. Asks the person first, unless they gave full control.',
        tier: 2,
        hostScoped: true,
        input: schema({ host: HOST, from: str('Existing path'), to: str('New path') }, ['host', 'from', 'to']),
        run: async (a, ctx) => {
            const src = await files.checkedEntry(ctx.agent.id, ctx.host!.id, a.from, unblocked(ctx));
            const dst = await files.checkedTarget(ctx.agent.id, ctx.host!.id, a.to, unblocked(ctx));
            if (dst.exists) throw new ToolRefused(`${dst.real} already exists`);
            // A folder takes its contents along: what's inside is checked as if it moved one by one
            const inside = src.st.isDirectory() ? await walkTree(src.s, src.real) : { plan: [], risk: undefined };
            let landing: string | undefined; // and where it lands
            for (const x of inside.plan) {
                const r = changeRisk(dst.real + x.p.slice(src.real.length));
                if (r.refuse) throw new ToolRefused(`Refused: ${r.refuse}.`);
                landing ??= r.destructive;
            }
            const rk = risky(ctx, src.risk, dst.risk, inside.risk, landing);
            await approve(ctx, { what: `move\n${src.real}\n${dst.real}`, message: `“${ctx.agent.name}” wants to move:`, detail: visible(`${src.real}\n→ ${dst.real}`) + rk.note, allowLabel: 'Move', danger: rk.danger, need: rk.need });
            await sameEntry(ctx, a.from, src);
            await sameTarget(ctx, a.to, dst);
            await p<void>((cb) => src.s.rename(src.real, dst.real, cb)).catch((e) => Promise.reject(sftpError(e, src.real)));
            return { from: src.real, to: dst.real };
        },
        detail: (a) => `${a.from} → ${a.to}`,
    },
    {
        name: 'chmod',
        title: 'Change permissions',
        description: 'Set a file’s permission bits (octal, like 644). Asks the person first, unless they gave full control; setuid, setgid and world-writable are asked in red.',
        tier: 2,
        needs: (a) => (/^[0-7]{3,4}$/.test(String(a.mode)) && (parseInt(String(a.mode), 8) & 0o6002) ? 3 : 2),
        hostScoped: true,
        input: schema({ host: HOST, path: str('Path'), mode: str('Octal mode, like 644 or 0755') }, ['host', 'path', 'mode']),
        run: async (a, ctx) => {
            if (!/^[0-7]{3,4}$/.test(String(a.mode))) throw new ToolRefused('Give an octal mode like 644');
            const mode = parseInt(String(a.mode), 8);
            const bits = !!(mode & 0o6002);
            const { s, real, exists, risk } = await files.checkedTarget(ctx.agent.id, ctx.host!.id, a.path, unblocked(ctx));
            if (!exists) throw new ToolRefused(`${real} does not exist`);
            const rk = risky(ctx, bits ? 'this makes the file run as its owner, or writable by every user on the server' : undefined, risk);
            await approve(ctx, {
                what: `chmod\n${real}\n${mode.toString(8)}`,
                message: `“${ctx.agent.name}” wants to set ${real} to ${mode.toString(8).padStart(3, '0')}:`,
                detail: visible(real) + rk.note,
                allowLabel: 'Change',
                danger: rk.danger,
                need: rk.need,
            });
            await sameTarget(ctx, a.path, { real, exists });
            await p<void>((cb) => s.chmod(real, mode, cb)).catch((e) => Promise.reject(sftpError(e, real)));
            return { path: real, mode: mode.toString(8) };
        },
        detail: (a) => `${a.path} ${a.mode}`,
    },
];

export const DELETE_TOOL: Tool = {
    name: 'delete',
    title: 'Delete',
    description: 'Delete a file, a link, or (with recursive) a folder and what’s in it, up to 2000 entries. Asked every time, in red, unless the person gave full control.',
    tier: 3,
    hostScoped: true,
    input: schema({ host: HOST, path: str('What to delete'), recursive: bool('Delete a folder with everything in it') }, ['host', 'path']),
    run: async (a, ctx) => {
        // The entry itself, not where a link points: deleting a link removes only the link
        const { s, real: target, st } = await files.checkedEntry(ctx.agent.id, ctx.host!.id, a.path, unblocked(ctx));
        if (target === '/' || /^\/[^/]+$/.test(target)) throw new ToolRefused('Refusing to delete a top-level folder');
        const plan: { p: string; dir: boolean }[] = [];
        if (st.isDirectory()) {
            if (!a.recursive) {
                const list = await p<any[]>((cb) => s.readdir(target, cb)).catch(() => []); // unlistable: rmdir below refuses a non-empty folder itself
                if (list.length) throw new ToolRefused(`${target} isn’t empty. Pass recursive: true to delete it with its contents.`);
                plan.push({ p: target, dir: true });
            } else {
                plan.push(...(await walkTree(s, target)).plan);
            }
        } else plan.push({ p: target, dir: false });
        const nFiles = plan.filter((x) => !x.dir).length;
        const nDirs = plan.filter((x) => x.dir).length;
        await approve(ctx, {
            what: `delete\n${target}\n${plan.length}`,
            message: `“${ctx.agent.name}” wants to delete ${target}`,
            detail: `${st.isDirectory() ? `${nFiles} files and ${nDirs} folders` : 'One file'}. This can’t be undone.\n\n${visible(plan.slice(0, 12).map((x) => x.p).join('\n'))}${plan.length > 12 ? `\n… and ${plan.length - 12} more` : ''}`,
            allowLabel: 'Delete',
            danger: true,
            need: 3,
        });
        await sameEntry(ctx, a.path, { real: target, st });
        // What is inside must still be what the person saw: a folder swapped for a link would delete somewhere else
        if (st.isDirectory() && a.recursive) {
            const list = (x: { p: string; dir: boolean }[]) => JSON.stringify(x.map((e) => [e.p, e.dir]).sort());
            if (list((await walkTree(s, target)).plan) !== list(plan)) throw new ToolRefused(`${target} changed while the person was being asked. Nothing was deleted; try again.`);
        }
        for (const x of plan) {
            if (stopped(ctx)) throw new ToolRefused('Stopped part way');
            await p<void>((cb) => (x.dir ? s.rmdir(x.p, cb) : s.unlink(x.p, cb))).catch((e) => Promise.reject(sftpError(e, x.p)));
        }
        return { deleted: target, files: nFiles, folders: nDirs };
    },
    detail: (a) => `${a.path}${a.recursive ? ' (recursive)' : ''}`,
};
