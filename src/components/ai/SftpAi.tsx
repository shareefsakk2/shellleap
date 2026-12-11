'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, MessageSquareText, Sparkles, Wand2 } from 'lucide-react';
import { Button, Dialog, MenuEntry, inputClass } from '../ui';
import { AiDialog } from './AiDialog';
import { aiCall, AiRequest, aiReady, useAi } from '@/lib/ai';

interface Entry {
    name: string;
    type: '-' | 'd';
    size: number;
    modifyTime: number;
}

interface Ask {
    title: string;
    label: string;
    placeholder: string;
    build: (text: string) => AiRequest;
    dialogTitle: string;
}

/**
 * AI and secret-check pieces of the SFTP view, kept out of SftpView so the file
 * manager stays readable. The upload check works even when AI is off: it only
 * looks at local files and never sends anything.
 */
export function useSftpAi({ sessionId, hostId, remotePath, onEdited }: { sessionId: string; hostId: string; remotePath: () => string; onEdited: () => void }) {
    const status = useAi((s) => s.status);
    const [ask, setAsk] = useState<Ask | null>(null);
    const [askText, setAskText] = useState('');
    const [dialog, setDialog] = useState<{ req: AiRequest; title: string } | null>(null);
    const [secrets, setSecrets] = useState<{ path: string; reason: string }[] | null>(null);
    const secretsResolve = useRef<((go: boolean) => void) | null>(null);

    useEffect(() => {
        if (!status) useAi.getState().refresh();
    }, [status]);

    const ready = aiReady(status);
    const join = (name: string) => {
        const dir = remotePath();
        return dir.endsWith('/') ? dir + name : `${dir}/${name}`;
    };

    /** Remote file menu entries. Empty when AI is off. */
    const fileEntries = (file: Entry): MenuEntry[] => {
        if (!ready || file.type !== '-') return [];
        const path = join(file.name);
        return [
            'separator',
            { label: 'Explain this file', icon: <Sparkles size={14} />, onSelect: () => setDialog({ title: `Explain ${file.name}`, req: { purpose: 'file-explain', hostId, file: { sessionId, path } } }) },
            {
                label: 'Edit with AI…',
                icon: <Wand2 size={14} />,
                onSelect: () => {
                    setAskText('');
                    setAsk({
                        title: `Edit ${file.name} with AI`,
                        label: 'What should change?',
                        placeholder: 'Raise worker_connections to 4096',
                        dialogTitle: `Edit ${file.name}`,
                        build: (request) => ({ purpose: 'file-edit', hostId, request, file: { sessionId, path } }),
                    });
                },
            },
        ];
    };

    /** Blank-area entry for the remote pane. */
    const folderEntries = (files: Entry[]): MenuEntry[] => {
        if (!ready) return [];
        return [
            'separator',
            {
                label: 'Ask about this folder…',
                icon: <MessageSquareText size={14} />,
                onSelect: () => {
                    setAskText('');
                    const listing = files
                        .slice(0, 500)
                        .map((f) => `${f.type === 'd' ? 'dir ' : 'file'} ${String(f.size).padStart(12)} ${f.modifyTime ? new Date(f.modifyTime).toISOString().slice(0, 16) : ''} ${f.name}`)
                        .join('\n');
                    setAsk({
                        title: 'Ask about this folder',
                        label: 'Your question',
                        placeholder: 'Which files take the most space?',
                        dialogTitle: 'About this folder',
                        build: (request) => ({ purpose: 'folder', hostId, sessionId, request, text: `Folder: ${remotePath()}\n${listing}` }),
                    });
                },
            },
        ];
    };

    /** Before an upload: true to go ahead. Asks only when a file looks like it holds secrets. */
    const checkUpload = async (paths: string[]): Promise<boolean> => {
        let findings: { path: string; reason: string }[] = [];
        try {
            findings = (await aiCall<{ findings: { path: string; reason: string }[] }>('ai-scan-upload', { paths })).findings;
        } catch (e) {
            console.warn('[AI] Secret scan before upload failed; uploading without it:', (e as Error)?.message);
            return true;
        }
        if (!findings.length) return true;
        return new Promise<boolean>((resolve) => {
            secretsResolve.current = resolve;
            setSecrets(findings);
        });
    };
    const answerSecrets = (go: boolean) => {
        secretsResolve.current?.(go);
        secretsResolve.current = null;
        setSecrets(null);
    };

    const submitAsk = () => {
        if (!ask || !askText.trim()) return;
        setDialog({ title: ask.dialogTitle, req: ask.build(askText.trim()) });
        setAsk(null);
    };

    const element = (
        <>
            <Dialog
                open={!!ask}
                onClose={() => setAsk(null)}
                title={ask?.title ?? ''}
                footer={
                    <>
                        <Button variant="ghost" onClick={() => setAsk(null)}>
                            Cancel
                        </Button>
                        <Button variant="primary" disabled={!askText.trim()} onClick={submitAsk}>
                            Continue
                        </Button>
                    </>
                }
            >
                <label className="flex flex-col gap-1.5">
                    <span className="text-[13px] font-medium text-fg/85">{ask?.label}</span>
                    <input
                        autoFocus
                        className={inputClass}
                        value={askText}
                        placeholder={ask?.placeholder}
                        onChange={(e) => setAskText(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && submitAsk()}
                    />
                </label>
            </Dialog>

            <Dialog
                open={!!secrets}
                onClose={() => answerSecrets(false)}
                title="Upload files that may hold secrets?"
                footer={
                    <>
                        <Button variant="ghost" onClick={() => answerSecrets(false)}>
                            Cancel upload
                        </Button>
                        <Button variant="danger" onClick={() => answerSecrets(true)}>
                            Upload anyway
                        </Button>
                    </>
                }
            >
                <div className="flex flex-col gap-3 text-[14px]">
                    <p className="flex gap-2 text-muted">
                        <AlertTriangle size={15} className="shrink-0 mt-0.5 text-warning" />
                        Anyone who can read the destination folder on the server could read these.
                    </p>
                    <ul className="max-h-60 overflow-auto rounded-lg border border-line divide-y divide-line">
                        {(secrets ?? []).map((f) => (
                            <li key={f.path} className="px-3 py-2">
                                <div className="font-mono text-[12.5px] text-fg break-all">{f.path.split(/[\\/]/).pop()}</div>
                                <div className="text-[12.5px] text-subtle">{f.reason}</div>
                            </li>
                        ))}
                    </ul>
                </div>
            </Dialog>

            <AiDialog request={dialog?.req ?? null} title={dialog?.title ?? ''} onClose={() => setDialog(null)} onApplied={onEdited} />
        </>
    );

    return { fileEntries, folderEntries, checkUpload, element };
}
