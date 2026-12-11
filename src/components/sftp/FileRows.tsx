import clsx from 'clsx';
import { AlertCircle, FileText, Folder } from 'lucide-react';
import type { FileEntry, Pane } from './types';
import { formatBytes, formatDate } from './format';

const rowClass = (isSelected: boolean) =>
    clsx(
        'flex items-center gap-2 h-7 px-3 text-[14px] text-fg cursor-default select-none transition-colors',
        isSelected ? 'bg-accent-soft' : 'hover:bg-hover'
    );

export function ColumnHeader() {
    return (
        <div className="flex items-center gap-2 h-7 px-3 border-b border-line text-xs text-subtle shrink-0 select-none">
            <span className="w-3.5 shrink-0" />
            <span className="flex-1">Name</span>
            <span className="w-20 text-right">Size</span>
            <span className="w-36 text-right">Modified</span>
        </div>
    );
}

export function PathErrorLine({ message }: { message: string | null }) {
    return message ? (
        <div role="alert" className="shrink-0 flex items-center gap-2 px-3 py-1.5 border-b border-line text-xs text-danger">
            <AlertCircle size={13} className="shrink-0" />
            <span className="min-w-0 truncate" title={message}>{message}</span>
        </div>
    ) : null;
}

/** The rows of one pane: ".." first, then the listing. */
export function FileRows({ files, pane, selectedNames, onOpenDir, onUp, showUp, onDragStart, onDragEnd, onContextMenu, onRowClick }: {
    files: FileEntry[];
    pane: Pane;
    selectedNames: string[];
    onOpenDir: (f: FileEntry) => void;
    onUp: () => void;
    showUp: boolean;
    onDragStart: (e: React.DragEvent, file: FileEntry, source: Pane) => void;
    onDragEnd: () => void;
    onContextMenu: (e: React.MouseEvent, file: FileEntry, type: Pane) => void;
    onRowClick: (e: React.MouseEvent, file: FileEntry, pane: Pane) => void;
}) {
    return (
        <>
            {showUp && (
                <div className={rowClass(false)} onDoubleClick={onUp}>
                    <Folder size={14} className="text-sftp shrink-0" />
                    <span className="truncate flex-1">..</span>
                </div>
            )}
            {files.map((f) => (
                <div
                    key={f.name}
                    draggable
                    onDragStart={(e) => onDragStart(e, f, pane)}
                    onDragEnd={onDragEnd}
                    onContextMenu={(e) => onContextMenu(e, f, pane)}
                    onClick={(e) => onRowClick(e, f, pane)}
                    className={rowClass(selectedNames.includes(f.name))}
                    onDoubleClick={() => (f.type === 'd' ? onOpenDir(f) : undefined)}
                >
                    {f.type === 'd' ? <Folder size={14} className="text-sftp shrink-0" /> : <FileText size={14} className="text-subtle shrink-0" />}
                    <span className="truncate flex-1">{f.name}</span>
                    <span className="w-20 text-right text-xs text-muted font-mono tabular-nums shrink-0">{f.type === 'd' ? '' : formatBytes(f.size)}</span>
                    <span className="w-36 text-right text-xs text-subtle tabular-nums shrink-0 truncate">{formatDate(f.modifyTime)}</span>
                </div>
            ))}
        </>
    );
}
