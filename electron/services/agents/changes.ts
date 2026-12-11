import type { Tool } from './toolkit';
import { hostsAndGroups } from '../ai/vault';
import { COMMAND_TOOLS } from './commandTools';
import { FILE_TOOLS, DELETE_TOOL } from './fileTools';
import { TRANSFER_TOOLS, transfers } from './transferTools';
import { FORWARD_TOOLS, forwards } from './forwardTools';
import { TERMINAL_TOOLS } from './terminalTools';

export { closeForwardsWhere, agentForwards } from './forwardTools';
export { agentShells } from './terminalTools';

/**
 * Tools that change things (tier 2) or destroy them (tier 3). Each one shows the person
 * exactly what will happen in a native dialog before doing it: the command, the diff,
 * the paths. Destructive ones are red and asked every time.
 */

/** In the order agents see them. */
export const CHANGE_TOOLS: Tool[] = [...COMMAND_TOOLS, ...FILE_TOOLS, ...TRANSFER_TOOLS, ...FORWARD_TOOLS, DELETE_TOOL, ...TERMINAL_TOOLS];

/** For tests. */
export const __changes = { forwards, transfers, hostsAndGroups };
