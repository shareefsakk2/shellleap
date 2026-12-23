import { audit } from './ai/audit';
import { notice } from './agents/approvals';
import { dataDir } from './storage';

/*
 * No change by an agent or an AI task without a record of it in the activity log. Reading
 * goes on without one: a full disk should not keep an agent from finding out what fills it.
 */

let told = false;

/**
 * Record a change right before it is made. False when the log can't be written: the change
 * must not be made then. The person is told once, until the log works again.
 */
export function auditChange(entry: Parameters<typeof audit>[0]): boolean {
    const written = audit(entry);
    if (!written && !told)
        notice(
            'ShellLeap can’t write its activity log',
            `Agents and AI tasks can’t change anything until it can, because there would be no record of it. They can still read what you allowed.\n\nCheck that the disk isn’t full and that ShellLeap may write to its data folder:\n${dataDir()}`
        );
    told = !written;
    return written;
}
