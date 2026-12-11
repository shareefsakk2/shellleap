'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Sparkles, X } from 'lucide-react';
import { Button, IconButton } from '../ui';
import { useAi } from '@/lib/ai';

/** One-time card that tells people AI exists. Never shown again once dismissed or used. */
export function AiWhatsNew() {
    const router = useRouter();
    const status = useAi((s) => s.status);
    const configure = useAi((s) => s.configure);

    useEffect(() => {
        if (!status) useAi.getState().refresh();
    }, [status]);

    if (!status?.unlocked || status.whatsNewSeen || status.enabled) return null;

    const seen = () => configure({ whatsNewSeen: true }).catch((e) => console.warn('[AI] Could not save that the notice was seen:', (e as Error)?.message));

    return (
        <div className="fixed right-4 bottom-10 z-50 w-[360px] rounded-xl bg-overlay border border-line-strong shadow-pop p-4 animate-rise" role="status">
            <div className="flex items-start gap-3">
                <Sparkles size={16} className="text-accent shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-medium text-fg">New: AI help, with your own key</p>
                    <p className="text-[13px] text-muted mt-1">
                        Press Ctrl+I in a terminal and describe what you want: AI writes the command at your prompt, ready for you to check and run. It also explains errors and edits config files in SFTP with a diff to review. Use an Anthropic, OpenAI or OpenRouter key, or a model on this computer. It stays off until you set it up.
                    </p>
                </div>
                <IconButton size="sm" label="Dismiss" className="-mt-1 -mr-1" onClick={seen}>
                    <X size={14} />
                </IconButton>
            </div>
            <div className="flex justify-end gap-2 mt-3">
                <Button size="sm" variant="ghost" onClick={seen}>
                    Not now
                </Button>
                <Button
                    size="sm"
                    variant="primary"
                    onClick={() => {
                        seen();
                        router.push('/settings?tab=ai');
                    }}
                >
                    Set up
                </Button>
            </div>
        </div>
    );
}
