import clsx from 'clsx';
import { Download, Upload, X } from 'lucide-react';
import { Button, IconButton } from '../ui';
import type { TransferRow } from './types';
import { formatBytes } from './format';

/** The floating transfer panel: one row per queued, running or finished transfer. */
export function TransferList({ transferRows, onCancel, onDismiss, onCancelAll, onClearFinished }: {
    transferRows: TransferRow[];
    onCancel: (transferId: string) => void;
    onDismiss: (transferId: string) => void;
    onCancelAll: () => void;
    onClearFinished: () => void;
}) {
    const pendingCount = transferRows.filter((t) => t.status === 'queued' || t.status === 'active' || t.status === 'cancelling').length;
    const transferStatusText = (t: TransferRow) => {
        switch (t.status) {
            case 'queued': return 'Queued';
            case 'cancelling': return 'Cancelling…';
            case 'cancelled': return 'Cancelled';
            case 'done': return formatBytes(t.total);
            case 'kept': return 'Old file kept';
            case 'error': return 'Failed';
            default: return `${formatBytes(t.transferred)} / ${formatBytes(t.total)}`;
        }
    };

    if (transferRows.length === 0) return null;
    return (
        <div className="absolute bottom-3 right-3 w-96 max-w-[calc(100%-1.5rem)] bg-overlay border border-line-strong shadow-pop rounded-lg overflow-hidden">
            <div className="h-9 pl-3 pr-1.5 flex items-center gap-2 border-b border-line text-xs font-medium text-muted">
                <span>Transfers</span>
                <span className="tabular-nums text-subtle">{pendingCount > 0 ? `${pendingCount} left` : transferRows.length}</span>
                <span className="ml-auto" />
                {pendingCount > 0 ? (
                    <Button size="sm" variant="ghost" onClick={onCancelAll}>Cancel all</Button>
                ) : (
                    <Button size="sm" variant="ghost" onClick={onClearFinished}>Clear</Button>
                )}
            </div>
            <div className="max-h-48 overflow-y-auto custom-scrollbar divide-y divide-line">
                {transferRows.map((t) => {
                    const stoppable = t.status === 'queued' || t.status === 'active';
                    return (
                        <div key={t.transferId} className="pl-3 pr-1.5 py-2">
                            <div className="flex items-center gap-2 mb-1.5">
                                {t.type === 'upload'
                                    ? <Upload size={14} className="text-sftp shrink-0" />
                                    : <Download size={14} className="text-ssh shrink-0" />}
                                <span className="truncate flex-1 text-[13px] text-fg" title={t.dst}>{t.name}</span>
                                <span className={clsx('text-xs font-mono tabular-nums shrink-0', t.status === 'error' ? 'text-danger' : 'text-muted')}>
                                    {transferStatusText(t)}
                                </span>
                                <IconButton
                                    size="sm"
                                    label={stoppable ? `Cancel ${t.type} of ${t.name}` : 'Dismiss'}
                                    onClick={() => (stoppable ? onCancel(t.transferId) : onDismiss(t.transferId))}
                                    disabled={t.status === 'cancelling'}
                                    className="disabled:opacity-50 disabled:pointer-events-none"
                                >
                                    <X size={12} />
                                </IconButton>
                            </div>
                            <div className="h-1 bg-raised rounded-full overflow-hidden">
                                <div
                                    className={clsx(
                                        'h-full rounded-full transition-[width,background-color] duration-300 ease-out',
                                        t.status === 'done' ? 'bg-success'
                                            : t.status === 'error' ? 'bg-danger'
                                                : t.status === 'cancelled' || t.status === 'kept' || t.status === 'cancelling' ? 'bg-subtle'
                                                    : 'bg-accent'
                                    )}
                                    style={{ width: `${t.status === 'done' ? 100 : t.total ? Math.min(100, (t.transferred / t.total) * 100) : 0}%` }}
                                />
                            </div>
                            {t.status === 'error' && t.error && (
                                <div className="mt-1 text-xs text-danger truncate" title={t.error}>{t.error}</div>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
