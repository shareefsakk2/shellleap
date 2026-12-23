'use client';

import { useEffect } from 'react';
import { Download, X } from 'lucide-react';
import { Button, IconButton, Toggle } from './ui';
import { subscribeUpdates, useUpdates } from '@/lib/updates';

/** Says a newer version is out. It never installs anything: Download opens the file in the browser. */
export function UpdateNotice() {
    const state = useUpdates((s) => s.state);
    const closed = useUpdates((s) => s.closed);
    const { close, skip, download } = useUpdates.getState();

    useEffect(() => subscribeUpdates(), []);

    const v = state?.available?.version;
    if (!v || state?.skipped === v || closed.includes(v)) return null;

    return (
        <div className="fixed right-4 top-12 z-50 w-[340px] max-w-[calc(100vw-2rem)] rounded-xl bg-overlay border border-line-strong shadow-pop p-4 animate-slide-right" role="status" aria-live="polite">
            <div className="flex items-start gap-3">
                <Download size={16} className="text-accent shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-medium text-fg">ShellLeap {v} is available</p>
                    <p className="text-[13px] text-muted mt-1">
                        You have {state.current}. {state.available?.fileName ? `Download ${state.available.fileName} and install it` : 'Download it from the release page'} to update.
                    </p>
                </div>
                <IconButton size="sm" label="Close" className="-mt-1 -mr-1" onClick={() => close(v)}>
                    <X size={14} />
                </IconButton>
            </div>
            <div className="flex flex-wrap justify-end gap-2 mt-3">
                <Button size="sm" variant="ghost" onClick={() => skip(v)}>
                    Skip this version
                </Button>
                <Button size="sm" variant="ghost" onClick={() => download('notes')}>
                    What's new
                </Button>
                <Button size="sm" variant="primary" onClick={() => download('file')}>
                    Download
                </Button>
            </div>
        </div>
    );
}

/** Settings rows: automatic checks on or off, and a button to check now. */
export function UpdateSettings({ Row }: { Row: (p: { label: string; description?: string; children: React.ReactNode }) => any }) {
    const state = useUpdates((s) => s.state);
    const { check, setAuto, download } = useUpdates.getState();
    useEffect(() => subscribeUpdates(), []);

    const status = !state
        ? ''
        : state.checking
          ? 'Checking…'
          : state.error
            ? state.error
            : state.available
              ? `ShellLeap ${state.available.version} is available.`
              : state.lastChecked
                ? `You're up to date. Last checked ${new Date(state.lastChecked).toLocaleString()}.`
                : 'Not checked yet.';

    return (
        <>
            <Row label="Check for updates automatically" description="Once a day, ShellLeap asks GitHub for the latest release and tells you if there is a newer one. It doesn’t download the new version by itself. GitHub counts these checks, which tells us roughly how many copies are in use; ShellLeap adds nothing that identifies you.">
                <Toggle label="Check for updates automatically" checked={!!state?.auto} onChange={(c) => setAuto(c)} />
            </Row>
            <Row label={`Version ${state?.current ?? ''}`} description={status}>
                <div className="flex gap-2">
                    {state?.available && (
                        <Button size="sm" variant="primary" onClick={() => download('file')}>
                            Download {state.available.version}
                        </Button>
                    )}
                    <Button size="sm" disabled={state?.checking} onClick={() => check()}>
                        Check for updates
                    </Button>
                </div>
            </Row>
        </>
    );
}
