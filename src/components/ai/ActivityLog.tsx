'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button, Dialog, inputClass, cn } from '../ui';
import { aiCall } from '@/lib/ai';

interface Entry {
    at: string;
    actor: string;
    action: string;
    host?: string;
    detail?: string;
    decision: string;
    reason?: string;
    bytes?: number;
    redactions?: number;
}

const tone: Record<string, string> = {
    denied: 'text-danger',
    failed: 'text-danger',
    approved: 'text-success',
    allowed: 'text-fg',
    info: 'text-muted',
};

export function ActivityLog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const [data, setData] = useState<{ entries: Entry[]; brokenAt: number; total: number } | null>(null);
    const [error, setError] = useState('');
    const [q, setQ] = useState('');

    useEffect(() => {
        if (!open) return;
        setData(null);
        setError('');
        aiCall<{ entries: Entry[]; brokenAt: number; total: number }>('ai-audit-read')
            .then(setData)
            .catch((e) => setError((e as Error).message));
    }, [open]);

    const rows = useMemo(() => {
        const list = [...(data?.entries ?? [])].reverse();
        const s = q.trim().toLowerCase();
        return s ? list.filter((e) => [e.actor, e.action, e.host, e.detail, e.decision, e.reason].some((v) => v?.toLowerCase().includes(s))) : list;
    }, [data, q]);

    return (
        <Dialog open={open} onClose={onClose} title="Activity log" width={820} footer={<Button onClick={onClose}>Close</Button>}>
            <div className="flex flex-col gap-3">
                {data && data.brokenAt !== -1 && (
                    <p className="flex gap-2 rounded-lg bg-danger-soft p-3 text-[13px] text-danger">
                        <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                        The log was changed outside ShellLeap: entries from number {data.brokenAt + 1} on can’t be trusted.
                    </p>
                )}
                <input className={inputClass} placeholder="Filter by host, action or agent" aria-label="Filter activity" value={q} onChange={(e) => setQ(e.target.value)} />
                {error && <p className="text-[13px] text-danger">{error}</p>}
                <div className="max-h-[56vh] overflow-auto rounded-lg border border-line">
                    {!data && !error && <p className="p-4 text-[13px] text-muted">Loading…</p>}
                    {data && rows.length === 0 && <p className="p-4 text-[13px] text-muted">{data.total ? 'Nothing matches that filter.' : 'Nothing has used AI or agents yet.'}</p>}
                    {rows.length > 0 && (
                        <table className="w-full text-[12.5px]">
                            <thead className="sticky top-0 bg-raised text-left text-subtle">
                                <tr>
                                    <th className="px-3 py-2 font-medium">When</th>
                                    <th className="px-3 py-2 font-medium">Who</th>
                                    <th className="px-3 py-2 font-medium">What</th>
                                    <th className="px-3 py-2 font-medium">Host</th>
                                    <th className="px-3 py-2 font-medium">Result</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-line">
                                {rows.map((e, i) => (
                                    <tr key={i} className="align-top">
                                        <td className="px-3 py-2 text-muted whitespace-nowrap tabular-nums">{new Date(e.at).toLocaleString()}</td>
                                        <td className="px-3 py-2 text-fg whitespace-nowrap">{e.actor}</td>
                                        <td className="px-3 py-2">
                                            <div className="text-fg">{e.action}</div>
                                            {e.detail && <div className={cn('text-muted font-mono break-all')}>{e.detail}</div>}
                                            {(e.redactions ?? 0) > 0 && <div className="text-warning">{e.redactions} redacted</div>}
                                        </td>
                                        <td className="px-3 py-2 text-muted">{e.host ?? ''}</td>
                                        <td className={cn('px-3 py-2', tone[e.decision] ?? 'text-fg')}>
                                            {e.decision}
                                            {e.reason && <div className="text-muted">{e.reason}</div>}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            </div>
        </Dialog>
    );
}
