export interface FileEntry {
    name: string;
    type: '-' | 'd';
    size: number;
    modifyTime: number;
}

export type Pane = 'local' | 'remote';
export type Direction = 'upload' | 'download';

export interface SftpViewProps {
    initialHostId?: string;
    /** Whether this tab is the visible one. Auto-connect waits for the first activation. */
    active?: boolean;
}

export interface MenuState {
    visible: boolean;
    x: number;
    y: number;
    /** null: the menu for the pane's empty space. */
    file: FileEntry | null;
    type: Pane;
}

/** One file to transfer. Sources and destinations are full paths. */
export interface TransferJob {
    transferId: string;
    type: Direction;
    name: string;
    src: string;
    dst: string;
    dstDir: string;
    /** The person was asked about a file of this name and chose to replace it. */
    replace?: boolean;
    /** The drop or menu click it came from. */
    batch?: { id: string; size: number };
}

export interface TransferRow extends TransferJob {
    transferred: number;
    total: number;
    status: 'queued' | 'active' | 'cancelling' | 'done' | 'error' | 'cancelled' | 'kept';
    error?: string;
}

export interface ConflictQuestion {
    type: Direction;
    existing: FileEntry;
    incoming: FileEntry;
    /** Conflicts left in this batch, including this one. */
    remaining: number;
    /** Files in the whole batch. */
    batchSize: number;
}

export type ConflictAnswer = { choice: 'replace' | 'skip' | 'cancel'; applyAll: boolean };

export interface CreateDialogState {
    pane: Pane;
    kind: 'folder' | 'file';
    value: string;
    error: string | null;
    busy: boolean;
}
