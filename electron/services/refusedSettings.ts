import path from 'path';
import { dataDir, isVaultUnlocked, onUnencrypted, takeFound } from './storage';
import { registry } from './agents/registry';
import { aiConfig } from './ai/gateway';
import { audit } from './ai/audit';
import { notice } from './agents/approvals';

/*
 * Settings files that should be encrypted and are not. ShellLeap never writes agent or AI
 * settings that way, so such a file came from something else: it is not used, and kept under
 * another name (storage.ts). Servers and logins can come unencrypted from ShellLeap 0.1, so
 * they are carried over, but they decide what an agent reaches: what agents and AI were
 * allowed before no longer counts (Origin in storage.ts), and the person gives it again.
 */

/** The window is there, so what is found from now on is told at once. */
let started = false;
/** What is found while looking is told in the same go. */
let looking = false;
onUnencrypted(() => {
    if (started && !looking) setImmediate(tellRefused);
});

const PART: Record<string, { what: string; now: string }> = {
    'agent-registry': { what: 'agent settings', now: 'Agent access is off and no agent is paired.' },
    'ai-config': { what: 'AI settings', now: 'AI is turned off, and its settings and API keys are empty.' },
};

const DAMAGED: Record<string, string> = {
    'host-storage': 'servers',
    'identity-storage': 'passwords and keys',
    'snippet-storage': 'snippets',
    'session-storage': 'open tabs',
    'agent-registry': 'agent settings',
    'ai-config': 'AI settings',
};

/** Tell the person once what was not used, and what that means. */
export function tellRefused() {
    if (!isVaultUnlocked()) return; // after the unlock
    started = true;
    looking = true;
    try {
        registry();
        aiConfig(); // both are looked at now, if nothing did before
    } finally {
        looking = false;
    }
    const { refused: files, replaced, damaged } = takeFound();
    if (damaged.length) {
        const names = damaged.map((k) => DAMAGED[k] ?? 'some settings');
        notice(
            `ShellLeap can’t read your saved ${names.join(' and ')}`,
            `The file is there, but it could not be read, or it is damaged. ShellLeap left it as it is and will not save over it.${damaged.some((k) => PART[k]) ? '\n\nAgents or AI may be off until it can be read.' : ''}\n\nRestart ShellLeap first. If this message comes back, keep a copy of the file, and then replace it with a copy from a backup of your computer:\n${damaged.map((k) => path.join(dataDir(), `${k}.json`)).join('\n')}`
        );
    }
    if (files.length) {
        const parts = files.map((f) => PART[f.key] ?? { what: 'settings', now: '' });
        for (const f of files) audit({ actor: 'ShellLeap', action: 'settings:refused', detail: `${f.file}: not encrypted`, decision: 'info' });
        notice(
            `ShellLeap did not use your saved ${parts.map((p) => p.what).join(' and ')}`,
            `ShellLeap always encrypts these settings, but the saved file was not encrypted. Something other than ShellLeap may have changed it.\n\n${parts.map((p) => p.now).join(' ')} Your servers, terminals and files work as before.\n\nIf you didn’t change the file yourself, check which programs run on this computer. Then set up agents and AI again in Settings → AI and agents.\n\nThe file is kept for you to look at:\n${files.map((f) => path.join(dataDir(), f.file)).join('\n')}`
        );
    }
    if (replaced) {
        audit({ actor: 'ShellLeap', action: 'settings:access-reset', detail: 'Servers or logins were not encrypted: agents and AI are turned off', decision: 'info' });
        notice(
            'Agents and AI are turned off',
            'Your saved servers or logins were not encrypted, or were replaced by another copy. A very old version of ShellLeap can have saved them unencrypted, but another program may also have changed them.\n\nYour servers are still here, and they are encrypted from now on. Agents and AI no longer have the access you gave them.\n\nCheck the address, user and Production setting of your servers. Then turn agents and AI on again, and choose their access, in Settings → AI and agents.'
        );
    }
}
