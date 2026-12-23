import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { changeRisk, deniedReason, isNetworkPath } from '../ai/policy';
import * as files from './files';
import { Tool, ToolRefused, HOST, str, schema, approve, visible, stopped } from './toolkit';
import { MAX_TRANSFER, unblocked, sftpError, risky, isBinary, BINARY_NOTE, inDataDir, localPath, secretKinds, statOf, sameTarget, lookToWrite, replaceFile } from './changeHelpers';

/** Uploads and downloads by agents, and the record of them. */

export interface Transfer {
    id: string;
    agentId: string;
    kind: 'upload' | 'download';
    from: string;
    to: string;
    bytes: number;
    state: 'done' | 'failed';
    error?: string;
    at: string;
}
export const transfers: Transfer[] = [];
export const record = (t: Transfer) => {
    transfers.push(t);
    if (transfers.length > 100) transfers.shift();
};

export const TRANSFER_TOOLS: Tool[] = [
    {
        name: 'upload',
        title: 'Upload file',
        description: 'Copy a file from this computer to a host (up to 100 MB). Files that look like they hold secrets are refused. Asks the person first, unless they gave full control.',
        tier: 2,
        hostScoped: true,
        input: schema({ host: HOST, local_path: str('Absolute path of the file on this computer'), remote_path: str('Destination path on the host') }, ['host', 'local_path', 'remote_path']),
        run: async (a, ctx) => {
            const local = localPath(a.local_path);
            let real: string;
            let st: fs.Stats;
            try {
                real = fs.realpathSync(local);
                st = fs.statSync(real);
            } catch {
                throw new ToolRefused(`${local} does not exist on this computer`);
            }
            if (isNetworkPath(real)) throw new ToolRefused('local_path can’t be on a network share');
            if (inDataDir(real) || inDataDir(local)) throw new ToolRefused('Refused: that is in ShellLeap’s own data folder, which holds the vault and keys.');
            if (!st.isFile()) throw new ToolRefused(`${local} is not a regular file`);
            if (st.size > MAX_TRANSFER) throw new ToolRefused('Files over 100 MB can’t be uploaded by agents');
            const data = fs.readFileSync(real); // read once: what was checked is what is sent
            if (data.length !== st.size) throw new ToolRefused(`${local} changed while it was being read`);
            const byName = deniedReason(real.replace(/\\/g, '/'));
            if (byName) throw new ToolRefused(`Refused: ${byName}.`);
            const kinds = await secretKinds(data, ctx);
            if (kinds.length) throw new ToolRefused(`Refused: ${local} contains what look like ${kinds.join(', ')}.`);
            const dst = await files.checkedTarget(ctx.agent.id, ctx.host!.id, a.remote_path, unblocked(ctx));
            const seen = await lookToWrite(dst.s, dst.real);
            const old = seen.entry;
            const rk = risky(ctx, dst.risk);
            await approve(ctx, {
                what: `upload\n${real}\n${dst.real}`,
                message: `“${ctx.agent.name}” wants to upload a file from this computer${old ? `, replacing ${dst.real}` : ''}:`,
                detail: visible(`${real} (${st.size} bytes)\n→ ${dst.real}`) + (isBinary(data) ? BINARY_NOTE : '') + rk.note,
                allowLabel: 'Upload',
                danger: rk.danger,
                need: rk.need,
            });
            await sameTarget(ctx, a.remote_path, dst);
            // A file that is replaced keeps its own permissions and owner: a private one stays private
            const t: Transfer = { id: crypto.randomUUID(), agentId: ctx.agent.id, kind: 'upload', from: real, to: dst.real, bytes: st.size, state: 'done', at: new Date().toISOString() };
            try {
                await replaceFile(dst.s, dst.real, data, old ? { mode: old.mode!, uid: old.uid, gid: old.gid } : { mode: st.mode }, () => stopped(ctx), seen);
            } catch (e: any) {
                t.state = 'failed';
                t.error = e.message;
                record(t);
                throw e;
            }
            record(t);
            return { transfer_id: t.id, to: dst.real, bytes: st.size };
        },
        detail: (a) => `${a.local_path} → ${a.remote_path}`,
    },
    {
        name: 'download',
        title: 'Download file',
        description:
            'Copy a file from a host to this computer (up to 100 MB). Files that can hold secrets, and text files in which ShellLeap finds secrets, are refused: a downloaded file isn’t redacted. Won’t replace an existing local file. Asks the person first, unless they gave full control.',
        tier: 2,
        hostScoped: true,
        input: schema({ host: HOST, remote_path: str('File on the host'), local_path: str('Absolute destination path on this computer') }, ['host', 'remote_path', 'local_path']),
        run: async (a, ctx) => {
            const given = path.resolve(localPath(a.local_path));
            let folder: string;
            try {
                folder = fs.realpathSync(path.dirname(given)); // a linked folder is checked where it really is
            } catch {
                throw new ToolRefused(`${path.dirname(given)} does not exist`);
            }
            if (isNetworkPath(folder)) throw new ToolRefused('local_path can’t be on a network share');
            const local = path.join(folder, path.basename(given));
            if (inDataDir(local) || inDataDir(given)) throw new ToolRefused('Refused: that is in ShellLeap’s own data folder, which holds the vault and keys.');
            let there = true;
            try { fs.lstatSync(local); } catch { there = false; }
            if (there) throw new ToolRefused(`${local} already exists`);
            const localRisk = changeRisk(local.replace(/\\/g, '/'));
            if (localRisk.refuse || localRisk.destructive) throw new ToolRefused(`Refused: ${localRisk.refuse ?? localRisk.destructive}. Agents can’t download there.`);
            const { s, real } = await files.checked(ctx.agent.id, ctx.host!.id, a.remote_path, unblocked(ctx));
            const st = await statOf(s, real);
            if (!st?.isFile()) throw new ToolRefused(`${real} is not a regular file`);
            if (st.size > MAX_TRANSFER) throw new ToolRefused('Files over 100 MB can’t be downloaded by agents');
            // Look at the start first: a binary file can't be checked, so the person is told before allowing
            const head = await files.readRange(s, real, 0, Math.min(8000, st.size)).catch((e) => Promise.reject(sftpError(e, real)));
            const binary = isBinary(head);
            await approve(ctx, {
                what: `download\n${real}\n${local}`,
                message: `“${ctx.agent.name}” wants to download a file to this computer:`,
                detail: visible(`${real} (${st.size} bytes)\n→ ${local}`) + (binary ? BINARY_NOTE : ''),
                allowLabel: 'Download',
                need: 2,
            });
            // The window can sit open for minutes: a link put there meanwhile must not change what is downloaded
            if ((await files.checked(ctx.agent.id, ctx.host!.id, a.remote_path, unblocked(ctx))).real !== real) throw new ToolRefused(`${real} changed while the person was being asked. Nothing was downloaded.`);
            const t: Transfer = { id: crypto.randomUUID(), agentId: ctx.agent.id, kind: 'download', from: real, to: local, bytes: st.size, state: 'done', at: new Date().toISOString() };
            const tmp = path.join(folder, `.shellleap-dl-${crypto.randomBytes(6).toString('hex')}`);
            try {
                const buf = await files.readRange(s, real, 0, st.size).catch((e) => Promise.reject(sftpError(e, real)));
                if (isBinary(buf) !== binary) throw new ToolRefused(`${real} changed while the person was being asked. Nothing was downloaded.`);
                const kinds = await secretKinds(buf, ctx);
                if (stopped(ctx)) throw new ToolRefused('Stopped. Nothing was downloaded.');
                if (kinds.length) throw new ToolRefused(`Refused: ${real} contains what look like ${kinds.join(', ')}, and a downloaded file isn’t redacted.`);
                fs.writeFileSync(tmp, buf, { mode: 0o600, flag: 'wx' });
                fs.linkSync(tmp, local); // fails if something appeared there meanwhile
                fs.rmSync(tmp, { force: true });
            } catch (e: any) {
                fs.rmSync(tmp, { force: true });
                t.state = 'failed';
                t.error = e.message;
                record(t);
                throw e;
            }
            record(t);
            return { transfer_id: t.id, to: local, bytes: st.size };
        },
        detail: (a) => `${a.remote_path} → ${a.local_path}`,
    },
    {
        name: 'get_transfer_status',
        title: 'Transfers',
        description: 'This agent’s recent uploads and downloads.',
        tier: 0,
        hostScoped: false,
        input: schema({}),
        run: async (_a, ctx) => transfers.filter((t) => t.agentId === ctx.agent.id).map(({ agentId, ...t }) => t),
    },
];
