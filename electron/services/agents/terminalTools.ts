import { hostsForLogin } from '../ai/vault';
import { redactTerminal } from '../ai/redact';
import { destructiveReason, historyExpansionRisk, HISTORY_EXPANSION_MESSAGE } from '../ai/commands';
import { openShells, shellBuffer, shellWrite } from '../ssh';
import { Ctx, Tool, ToolRefused, str, int, bool, schema, approve, visible, effectiveTier, visibleHosts, requireTier } from './toolkit';

/** The person's open terminals, as agents see and use them. */

/** Open shell tabs on hosts this agent can see, with the host they're connected to. */
export function agentShells(ctx: Ctx) {
    const { hosts, groups } = visibleHosts(ctx.agent);
    return openShells()
        .map((sh) => {
            // Same address, port and user. Every saved host with that login counts: if one of
            // them is hidden from this agent (production, say), so is the tab. Otherwise the
            // one with the least access counts.
            const all = hostsForLogin(sh);
            if (!all.length || all.some((h) => !hosts.some((v) => v.id === h.id))) return null;
            const match = hosts.filter((h) => all.some((x) => x.id === h.id)).sort((a, b) => effectiveTier(ctx.agent, a, groups) - effectiveTier(ctx.agent, b, groups) || Number(!!ctx.agent.grants[a.id]?.auto) - Number(!!ctx.agent.grants[b.id]?.auto));
            return { id: sh.id, host: match[0] };
        })
        .filter((x): x is NonNullable<typeof x> => !!x);
}

export function shellFor(ctx: Ctx, id: unknown) {
    const sh = agentShells(ctx).find((x) => x.id === id);
    if (!sh) throw new ToolRefused('No such terminal. Call list_sessions.');
    ctx.host = sh.host;
    return sh;
}

export const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

export const TERMINAL_TOOLS: Tool[] = [
    {
        name: 'read_terminal',
        title: 'Read terminal',
        description: 'Recent output of one of the person’s open terminal tabs (see list_sessions). Needs read only or more on its host. Secrets come back as [REDACTED].',
        tier: 0,
        hostScoped: false,
        input: schema({ session_id: str('From list_sessions'), lines: int('How many lines, default 100', 1, 2000) }, ['session_id']),
        run: async (a, ctx) => {
            const sh = shellFor(ctx, a.session_id);
            requireTier(ctx.agent, sh.host, 1);
            const buf = shellBuffer(sh.id);
            if (buf === null) throw new ToolRefused('That terminal is closed');
            // Redacted as one text before it is cut into lines, so a secret the shell wrapped isn't split
            const tail = buf.length > 512 * 1024 ? buf.slice(buf.indexOf('\n', buf.length - 512 * 1024) + 1) : buf;
            const lines = redactTerminal(tail.replace(ANSI, '').replace(/\r(?!\n)/g, '\n').replace(/\r/g, ''), ctx.secrets).text.split('\n');
            while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
            return { host: sh.host.label, lines: lines.slice(-(a.lines ?? 100)) };
        },
    },
    {
        name: 'send_to_terminal',
        title: 'Type in terminal',
        changes: true,
        description:
            'Type one line into one of the person’s open terminal tabs (clearing what is on the line first), optionally pressing Enter. The person sees it and approves it each time, unless they gave full control on its host. Needs ask before changes or full control.',
        tier: 0,
        hostScoped: false,
        input: schema({ session_id: str('From list_sessions'), text: { ...str('What to type, one line'), maxLength: 4000 }, enter: bool('Press Enter after typing (default false)') }, ['session_id', 'text']),
        run: async (a, ctx) => {
            const text = String(a.text);
            if (!text.trim()) throw new ToolRefused('Give the text to type');
            if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) throw new ToolRefused('One line of text, without tabs or control characters');
            if (historyExpansionRisk(text)) throw new ToolRefused(HISTORY_EXPANSION_MESSAGE);
            const sh = shellFor(ctx, a.session_id);
            const tab = openShells().find((x) => x.id === sh.id);
            if (!tab) throw new ToolRefused('That terminal is closed');
            // A tab that forwards the person's SSH agent lets whatever runs there use every key in it
            if (tab.agentForward || hostsForLogin(tab).some((h) => h.agentForward))
                throw new ToolRefused('That terminal forwards the person’s SSH agent (their keys) to the server, so agents can’t type in it. Use run_command, which runs on the agent’s own connection.');
            const login = `${tab.username}@${tab.address}${Number(tab.port) && Number(tab.port) !== 22 ? `:${tab.port}` : ''}`;
            // Judged as a command even without Enter: whatever is typed may be run by the next Enter
            const destructive = destructiveReason(text);
            requireTier(ctx.agent, sh.host, destructive ? 3 : 2);
            await approve(ctx, {
                what: `type\n${sh.id}\n${text}\n${a.enter ? 'enter' : ''}`,
                message: `“${ctx.agent.name}” wants to type in your ${sh.host.label} terminal (logged in as ${login})${a.enter ? ' and press Enter' : ''}:`,
                detail:
                    visible(text) +
                    `\n\nThe tab is logged in as ${login}: it runs with that login’s access, not the agent’s.` +
                    '\n\nAnything already typed on that line is cleared first. If a program like an editor is open in that tab, the text goes to it instead.' +
                    (destructive ? `\n\nThis ${destructive}. It can’t be undone.` : ''),
                allowLabel: a.enter ? 'Type and run' : 'Type it',
                danger: !!destructive,
                remember: false,
                need: destructive ? 3 : 2,
            });
            // Ctrl-E Ctrl-U first: Enter runs only what the person approved, not text already on the line
            if (!shellWrite(sh.id, '\u0005\u0015' + text + (a.enter ? '\r' : ''))) throw new ToolRefused('That terminal is closed');
            return { typed: true, enter: !!a.enter };
        },
        detail: (a) => `${a.text}${a.enter ? ' ⏎' : ''}`,
    },
];
