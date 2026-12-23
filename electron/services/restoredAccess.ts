import { onVaultUnlock, isVaultUnlocked, readStore } from './storage';
import { takeDamaged } from './accessNote';
import { tellRefused } from './refusedSettings';
import { takeRestored as agentChanges } from './agents/registry';
import { takeRestored as taskChanges } from './ai/gateway';
import { hostsAndGroups } from './ai/vault';
import { audit } from './ai/audit';
import { notice } from './agents/approvals';
import { LOCAL_HOST_ID } from './agents/toolkit';
import { LOCAL_LABEL } from './shells';

/** One thing that was lowered before the last start, was not saved, and is in use again. */
export interface Restored {
    /** An agent's name, or "AI tasks". */
    who: string;
    hostId?: string;
    /** Its access now, in the words of the settings page. */
    now: string;
}

const SHOWN = 8;

/**
 * Tell the person once which lower access is used again, because ShellLeap closed before it
 * could be saved. Nothing is said when there was no note: ShellLeap ending badly is not a sign
 * that access was lowered.
 */
export function tellRestored() {
    if (!isVaultUnlocked()) return; // after the unlock
    tellRefused();
    const { hosts } = hostsAndGroups();
    const names = new Map(hosts.map((h) => [h.id, h.label]));
    names.set(LOCAL_HOST_ID, LOCAL_LABEL);
    // A server that is no longer saved can't be used, so there is nothing to tell about it.
    // But when the list itself can't be read, the person still hears that something is lower.
    const listed = !!readStore('host-storage');
    const lines = [...agentChanges(), ...taskChanges()].filter((c) => !c.hostId || !listed || names.has(c.hostId)).map((c) => `${c.who}${c.hostId ? ` on ${names.get(c.hostId) ?? 'a server whose name can’t be read now'}` : ''}: ${c.now}`.replace(/\s+/g, ' '));
    if (lines.length) {
        for (const l of lines) audit({ actor: 'ShellLeap', action: 'settings:lower-access-kept', detail: l, decision: 'info' });
        const more = lines.length - SHOWN;
        notice(
            'ShellLeap kept access lowered',
            `Before ShellLeap last closed, you lowered what agents or AI may do, and it could not be saved in the settings. The lower access is in use now:\n\n${lines.slice(0, SHOWN).join('\n')}${more > 0 ? `\nand ${more} more, listed in the activity log` : ''}\n\nTo give more access again, change it in Settings → AI and agents.`
        );
    }
    if (takeDamaged())
        notice(
            'Check what agents and AI may do',
            'Before ShellLeap last closed, a change that lowers what agents or AI may do may not have been saved. ShellLeap’s note of it can’t be read, so the old access may be in use again.\n\nCheck the access of your agents and AI tasks in Settings → AI and agents.'
        );
}

onVaultUnlock(() => setImmediate(tellRestored));
