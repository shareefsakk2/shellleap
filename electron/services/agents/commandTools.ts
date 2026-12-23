import { snippets } from '../ai/vault';
import { destructiveReason } from '../ai/commands';
import { Tool, ToolRefused, HOST, str, schema } from './toolkit';
import { cleanCommand, runCommand } from './changeHelpers';

/** Agent tools that run commands on a host. */

export const COMMAND_TOOLS: Tool[] = [
    {
        name: 'run_command',
        title: 'Run command',
        description:
            'Run a shell command on a host. With "ask before changes" the person sees the exact command and approves it (read-only commands can also be allowed for 15 minutes); commands ShellLeap recognises as deleting data, formatting disks, rebooting and similar are shown in red. Every command not on the read-only list is asked each time. With "full control" it runs without asking. Times out after 60 s; output capped at 256 KB.',
        tier: 2,
        needs: (a) => (destructiveReason(String(a.command ?? '')) ? 3 : 2),
        hostScoped: true,
        input: schema({ host: HOST, command: { ...str('The command, as you would type it'), maxLength: 4000 } }, ['host', 'command']),
        run: (a, ctx) => runCommand(ctx, cleanCommand(a.command), 'this command'),
        detail: (a) => String(a.command ?? ''),
    },
    {
        name: 'run_snippet',
        title: 'Run saved snippet',
        description: 'Run one of the person’s saved snippets (see list_snippets) on a host, by exact name. Asked like run_command.',
        tier: 2,
        needs: (a) => (destructiveReason(snippets().find((s) => s.name === a.name)?.command ?? '') ? 3 : 2),
        hostScoped: true,
        input: schema({ host: HOST, name: str('Snippet name, exactly as in list_snippets') }, ['host', 'name']),
        run: async (a, ctx) => {
            const sn = snippets().filter((s) => s.name === a.name);
            if (sn.length !== 1) throw new ToolRefused(sn.length ? 'More than one snippet has that name.' : 'No snippet with that name. Call list_snippets.');
            return runCommand(ctx, cleanCommand(sn[0].command), `the snippet “${sn[0].name}”`);
        },
        detail: (a) => String(a.name ?? ''),
    },
];
