import { useEffect, useState, type MutableRefObject } from 'react';
import type { TransferRow } from './types';

/** Rows for the transfer panel, kept in step with the main process's progress events. */
export function useTransferRows(sessionId: string, mounted: MutableRefObject<boolean>) {
    const [transfers, setTransfers] = useState<Map<string, TransferRow>>(new Map());

    const patchTransfer = (transferId: string, patch: Partial<TransferRow>) => {
        setTransfers((prev) => {
            const row = prev.get(transferId);
            if (!row) return prev;
            const next = new Map(prev);
            next.set(transferId, { ...row, ...patch });
            return next;
        });
    };

    const removeTransfer = (transferId: string) => {
        setTransfers((prev) => {
            if (!prev.has(transferId)) return prev;
            const next = new Map(prev);
            next.delete(transferId);
            return next;
        });
    };

    /** Finished rows clear themselves after a moment; failed ones stay until dismissed. */
    const removeLater = (transferId: string) => {
        setTimeout(() => {
            if (!mounted.current) return;
            setTransfers((prev) => {
                const row = prev.get(transferId);
                if (!row || (row.status !== 'done' && row.status !== 'cancelled' && row.status !== 'kept')) return prev;
                const next = new Map(prev);
                next.delete(transferId);
                return next;
            });
        }, 3000);
    };

    useEffect(() => {
        const handleProgress = (_: any, data: any) => {
            // data: { id, transferId, type, file, transferred, total, status? }
            if (data?.id !== sessionId || !data.transferId) return;
            // The final state comes from the transfer's own result; events only move the bar
            if (data.status) return;
            setTransfers((prev) => {
                const row = prev.get(data.transferId);
                // Late events after a cancel are ignored
                if (!row || row.status !== 'active') return prev;
                const next = new Map(prev);
                next.set(data.transferId, { ...row, transferred: data.transferred, total: data.total || row.total });
                return next;
            });
        };

        const unsubscribe = window.electron.on('sftp-transfer-progress', handleProgress);
        return () => unsubscribe?.();
    }, [sessionId]);

    return { transfers, setTransfers, patchTransfer, removeTransfer, removeLater };
}
