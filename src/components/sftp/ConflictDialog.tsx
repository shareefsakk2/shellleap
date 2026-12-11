import { Button, Dialog, Toggle } from '../ui';
import type { ConflictAnswer, ConflictQuestion } from './types';
import { fileFacts } from './format';

/** Replace / skip question for one file that already exists at the destination. */
export function ConflictDialog({ conflict, applyAll, setApplyAll, onAnswer }: {
    conflict: ConflictQuestion | null;
    applyAll: boolean;
    setApplyAll: React.Dispatch<React.SetStateAction<boolean>>;
    onAnswer: (choice: ConflictAnswer['choice']) => void;
}) {
    return (
        <Dialog
            open={!!conflict}
            onClose={() => onAnswer('cancel')}
            title="Replace file?"
            width={460}
            footer={
                <>
                    <Button variant="ghost" onClick={() => onAnswer('cancel')}>Cancel</Button>
                    <Button variant="secondary" onClick={() => onAnswer('skip')}>Skip</Button>
                    <Button variant="primary" onClick={() => onAnswer('replace')} data-autofocus>Replace</Button>
                </>
            }
        >
            {conflict && (
                <div className="space-y-4 text-[14px]">
                    <p className="text-muted leading-relaxed">
                        <span className="font-mono text-fg break-all">{conflict.incoming.name}</span> already exists
                        {conflict.type === 'upload' ? ' on the server' : ' on this computer'}. Replace it with the one you are {conflict.type === 'upload' ? 'uploading' : 'downloading'}?
                    </p>
                    <div className="rounded-lg border border-line divide-y divide-line text-[13px]">
                        <div className="flex items-center gap-3 px-3 py-2">
                            <span className="w-28 shrink-0 text-muted">Existing</span>
                            <span className="text-fg tabular-nums">{fileFacts(conflict.existing)}</span>
                        </div>
                        <div className="flex items-center gap-3 px-3 py-2">
                            <span className="w-28 shrink-0 text-muted">{conflict.type === 'upload' ? 'Uploading' : 'Downloading'}</span>
                            <span className="text-fg tabular-nums">{fileFacts(conflict.incoming)}</span>
                        </div>
                    </div>
                    {conflict.remaining > 1 && (
                        <div className="flex items-center gap-3">
                            <Toggle checked={applyAll} onChange={setApplyAll} label="Apply to all remaining" />
                            <span className="text-[13px] text-fg cursor-default select-none" onClick={() => setApplyAll((v) => !v)}>
                                Apply to all remaining ({conflict.remaining - 1} more)
                            </span>
                        </div>
                    )}
                    {conflict.batchSize > 1 && (
                        <p className="text-xs text-subtle">Cancel stops this whole transfer; nothing more is copied.</p>
                    )}
                </div>
            )}
        </Dialog>
    );
}
