import { hostsForLogin } from '../ai/vault';
import { redactTerminal } from '../ai/redact';
import { destructiveReason, historyExpansionRisk, HISTORY_EXPANSION_MESSAGE } from '../ai/commands';
import { openTerminals, sshTarget, terminalBuffer, terminalWrite, localTypingRefusal, LOCAL_LABEL } from '../shells';
import { Ctx, Tool, ToolRefused, str, int, bool, schema, approve, visible, effectiveTier, visibleHosts, recheck, blocked, offerAccess, offerHost, undecidedHost, localHost, LOCAL_HOST_ID } from './toolkit';
import type { VaultHost } from '../ai/vault';

/** The person's open terminals, as agents see and use them. */

export interface AgentShell {
    id: string;
    host: VaultHost;
    /** A local tab: the host is "This computer", with its own level for this agent. */
    local?: boolean;
    /** Local tabs: which one, counting from 1 in the order they were opened. */
    tab?: number;
}

/**
 * Open shell tabs this agent can see, with the host they're connected to. SSH tabs count
 * by their login's saved hosts. Local tabs count by the agent's "This computer" level:
 * listed unless it is Off, so an agent that hasn't been decided on can name one and ask.
 */
export function agentShells(ctx: Ctx): AgentShell[] {
    const { hosts, groups } = visibleHosts(ctx.agent);
    const open = openTerminals();
    const local = localHost();
    const localGrant = ctx.agent.grants[LOCAL_HOST_ID];
    const localShown = !localGrant || effectiveTier(ctx.agent, local, []) >= 1;
    const locals: AgentShell[] = localShown
        ? open.flatMap((t) => (t.kind === 'local' ? [t] : [])).map((t, i) => ({ id: t.id, host: local, local: true, tab: i + 1 }))
        : [];
    const ssh = open
        .flatMap((t) => (t.kind === 'ssh' ? [t.ssh] : []))
        .map((sh): AgentShell | null => {
            // Same address, port and user. Every saved host with that login counts: if one of
            // them is hidden from this agent (production, say), so is the tab. Otherwise the
            // one with the least access counts.
            const all = hostsForLogin(sh);
            if (!all.length || all.some((h) => !hosts.some((v) => v.id === h.id))) return null;
            const match = hosts.filter((h) => all.some((x) => x.id === h.id)).sort((a, b) => effectiveTier(ctx.agent, a, groups) - effectiveTier(ctx.agent, b, groups) || Number(!!ctx.agent.grants[a.id]?.auto) - Number(!!ctx.agent.grants[b.id]?.auto));
            return { id: sh.id, host: match[0] };
        })
        .filter((x): x is AgentShell => !!x);
    return [...ssh, ...locals];
}

/**
 * SSH tabs on servers the person hasn't decided on for this agent: listed by name so the agent
 * can ask for one. Only when every saved host with that login is visible or undecided, so a
 * tab on a server that's off or production stays hidden. Using one asks the person once.
 */
export function undecidedShells(ctx: Ctx): { id: string; host: VaultHost }[] {
    const { hosts, all, groups } = visibleHosts(ctx.agent);
    const seen = new Set(agentShells(ctx).map((x) => x.id));
    return openTerminals()
        .flatMap((t) => (t.kind === 'ssh' && !seen.has(t.ssh.id) ? [t.ssh] : []))
        .flatMap((sh) => {
            const logins = hostsForLogin(sh).filter((h) => all.some((x) => x.id === h.id));
            const open = logins.filter((h) => undecidedHost(ctx.agent, h, groups));
            if (!open.length || logins.some((h) => !open.includes(h) && !hosts.some((v) => v.id === h.id))) return [];
            return [{ id: sh.id, host: open[0] }];
        });
}

/** How a tab is named to agents: the server's name, or "This computer (tab N)". */
export const shellName = (sh: AgentShell) => (sh.local ? `${LOCAL_LABEL} (tab ${sh.tab})` : sh.host.label);

/**
 * The tab a call names, if this agent can see it. A local tab the person hasn't decided on for
 * this agent asks them once (Keep off, Read only, Ask before changes) before anything else.
 */
export async function shellFor(ctx: Ctx, id: unknown): Promise<AgentShell> {
    let sh = agentShells(ctx).find((x) => x.id === id);
    if (!sh) {
        // A tab on a server not decided yet: ask the person once, as naming the server would
        const pending = undecidedShells(ctx).find((x) => x.id === id);
        if (!pending || !(await offerHost(ctx, pending.host.id))) throw new ToolRefused(pending ? `The person didn’t allow ${ctx.agent.name} to use ${pending.host.label}.` : 'No such terminal. Call list_sessions.');
        const again = blocked(ctx.agent.id);
        if (!again.agent) throw new ToolRefused(again.why);
        ctx.agent = again.agent;
        sh = agentShells(ctx).find((x) => x.id === id);
        if (!sh) throw new ToolRefused('No such terminal. Call list_sessions.');
    }
    ctx.host = sh.host;
    // The tab counts as whichever of its saved servers allows least, looked up again each time
    ctx.tab = (agent) => agentShells({ ...ctx, agent }).find((x) => x.id === id)?.host;
    if (sh.local && !ctx.agent.grants[LOCAL_HOST_ID]) {
        const allowed = await offerAccess(ctx, {
            id: LOCAL_HOST_ID,
            label: LOCAL_LABEL,
            message: `“${ctx.agent.name}” wants to use the terminal tabs on this computer, where your own shell runs as you (${sh.host.username}). What may it do there?`,
            detail:
                'Keep off: it can’t see or use your local terminals.\n\n' +
                'Read only: it reads what your local terminals show, and never types in them.\n\n' +
                'Ask before changes: it reads without asking; every time it wants to type in a local terminal, a window shows you exactly what first.\n\n' +
                'Only terminal tabs, no file tools. But a command typed in a tab can read and change your files. Your answer is saved for this agent. To change it, open Settings → AI and agents.',
        });
        const again = blocked(ctx.agent.id);
        if (!again.agent) throw new ToolRefused(again.why);
        ctx.agent = again.agent;
        if (!allowed) throw new ToolRefused(`The person didn’t allow ${ctx.agent.name} to use the terminals on this computer.`);
    }
    return sh;
}

export const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

export const TERMINAL_TOOLS: Tool[] = [
    {
        name: 'read_terminal',
        title: 'Read terminal',
        description: 'Recent output of one of the person’s open terminal tabs (see list_sessions): an SSH tab, or a local one on this computer. Needs read only or more on its host (for local tabs, on "This computer"). Secrets ShellLeap recognises come back as [REDACTED].',
        tier: 0,
        hostScoped: false,
        input: schema({ session_id: str('From list_sessions'), lines: int('How many lines, default 100', 1, 2000) }, ['session_id']),
        run: async (a, ctx) => {
            const sh = await shellFor(ctx, a.session_id);
            recheck(ctx, 1);
            ctx.need = 1;
            const buf = terminalBuffer(sh.id);
            if (buf === null) throw new ToolRefused('That terminal is closed');
            // Redacted as one text before it is cut into lines, so a secret the shell wrapped isn't split
            const tail = buf.length > 512 * 1024 ? buf.slice(buf.indexOf('\n', buf.length - 512 * 1024) + 1) : buf;
            const lines = redactTerminal(tail.replace(ANSI, '').replace(/\r(?!\n)/g, '\n').replace(/\r/g, ''), ctx.secrets).text.split('\n');
            while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
            return { host: shellName(sh), lines: lines.slice(-(a.lines ?? 100)) };
        },
    },
    {
        name: 'send_to_terminal',
        title: 'Type in terminal',
        changes: true,
        description:
            'Type one line into one of the person’s open terminal tabs (clearing what is on the line first), optionally pressing Enter. Works in SSH tabs and in local tabs on this computer (not on Windows). The person sees it and approves it each time, unless they gave full control on its host (or on "This computer"). Needs ask before changes or full control.',
        tier: 0,
        hostScoped: false,
        input: schema({ session_id: str('From list_sessions'), text: { ...str('What to type, one line'), maxLength: 4000 }, enter: bool('Press Enter after typing (default false)') }, ['session_id', 'text']),
        run: async (a, ctx) => {
            const text = String(a.text);
            if (!text.trim()) throw new ToolRefused('Give the text to type');
            if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) throw new ToolRefused('One line of text, without tabs or control characters');
            if (historyExpansionRisk(text)) throw new ToolRefused(HISTORY_EXPANSION_MESSAGE);
            const sh = await shellFor(ctx, a.session_id);
            let where: string;
            let runsAs: string;
            if (sh.local) {
                // Ctrl-E Ctrl-U and the prompt check don't work in PowerShell or cmd
                const refused = localTypingRefusal();
                if (refused) throw new ToolRefused(refused);
                where = `local terminal on this computer (tab ${sh.tab}, your own shell as ${sh.host.username})`;
                runsAs = 'The tab is your own shell on this computer: it runs as you, with your files, settings and keys, not the agent’s. If you started ssh or sudo in it, it goes there instead.';
            } else {
                const tab = sshTarget(sh.id);
                if (!tab) throw new ToolRefused('That terminal is closed');
                // A tab that forwards the person's SSH agent lets whatever runs there use every key in it
                if (tab.agentForward || hostsForLogin(tab).some((h) => h.agentForward))
                    throw new ToolRefused('That terminal forwards the person’s SSH agent (their keys) to the server, so agents can’t type in it. Use run_command, which runs on the agent’s own connection.');
                const login = `${tab.username}@${tab.address}${Number(tab.port) && Number(tab.port) !== 22 ? `:${tab.port}` : ''}`;
                where = `${sh.host.label} terminal (logged in as ${login})`;
                runsAs = `The tab is logged in as ${login}: it runs with that login’s access, not the agent’s.`;
            }
            // Judged as a command even without Enter: whatever is typed may be run by the next Enter
            const destructive = destructiveReason(text);
            recheck(ctx, destructive ? 3 : 2);
            await approve(ctx, {
                what: `type\n${sh.id}\n${text}\n${a.enter ? 'enter' : ''}`,
                message: `“${ctx.agent.name}” wants to type in your ${where}${a.enter ? ' and press Enter' : ''}:`,
                detail:
                    visible(text) +
                    `\n\n${runsAs}` +
                    '\n\nAnything already typed on that line is cleared first. If a program like an editor is open in that tab, the text goes to it instead.' +
                    (destructive ? `\n\nThis ${destructive}. It can’t be undone.` : ''),
                allowLabel: a.enter ? 'Type and run' : 'Type it',
                danger: !!destructive,
                remember: false,
                need: destructive ? 3 : 2,
            });
            // Ctrl-E Ctrl-U first: Enter runs only what the person approved, not text already on the line
            if (!terminalWrite(sh.id, '\u0005\u0015' + text + (a.enter ? '\r' : ''))) throw new ToolRefused('That terminal is closed');
            return { typed: true, enter: !!a.enter };
        },
        detail: (a) => `${a.text}${a.enter ? ' ⏎' : ''}`,
    },
];
