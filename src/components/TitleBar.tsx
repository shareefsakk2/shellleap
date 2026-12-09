'use client';

import { Minus, Square, X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useSessionStore, tabTitle } from '@/stores/sessionStore';
import { useHostStore } from '@/stores/hostStore';

const pageNames: Record<string, string> = {
    '/hosts/': 'Hosts',
    '/keychain/': 'Keychain',
    '/settings/': 'Settings',
};

/** `locked`: on the setup/unlock screen, where no page or tab name applies. */
export function TitleBar({ locked = false }: { locked?: boolean }) {
    const pathname = usePathname() || '/';
    const sessions = useSessionStore((s) => s.sessions);
    const activeId = useSessionStore((s) => s.activeSessionId);
    const hosts = useHostStore((s) => s.hosts);

    const minimize = () => window.electron?.invoke('window-minimize');
    const maximize = () => window.electron?.invoke('window-maximize');
    const close = () => window.electron?.invoke('window-close');

    // Window title: the page, or on the sessions view the active tab and its address
    const page = pageNames[pathname.endsWith('/') ? pathname : pathname + '/'];
    let context: React.ReactNode = locked ? null : page;
    if (!page && !locked) {
        const active = sessions.find((s) => s.id === activeId);
        const host = active && hosts.find((h) => h.id === active.hostId);
        context = active ? (
            <>
                <span className="text-fg">{tabTitle(active, sessions)}</span>
                {host && (
                    <span className="text-subtle font-mono ml-2">
                        {host.username}@{host.address}
                        {host.port && host.port !== 22 ? `:${host.port}` : ''}
                    </span>
                )}
            </>
        ) : (
            'Sessions'
        );
    }

    return (
        <div className="h-12 shrink-0 flex items-center bg-surface select-none drag-region">
            <div className="flex items-center gap-3 pl-4 w-[200px] shrink-0">
                <img src="/logo.svg" alt="" className="w-[26px] h-[26px] object-contain" draggable={false} />
                <span className="text-[17px] font-semibold tracking-tight text-fg">ShellLeap</span>
            </div>
            <div className="flex-1 min-w-0 text-center text-xs text-muted truncate px-4">{context}</div>
            <div className="flex items-center h-full no-drag-region w-[200px] justify-end shrink-0">
                <button onClick={minimize} aria-label="Minimize" className="h-full w-11 flex items-center justify-center text-muted hover:bg-hover hover:text-fg transition-colors">
                    <Minus size={14} />
                </button>
                <button onClick={maximize} aria-label="Maximize" className="h-full w-11 flex items-center justify-center text-muted hover:bg-hover hover:text-fg transition-colors">
                    <Square size={11} />
                </button>
                <button onClick={close} aria-label="Close window" className="h-full w-11 flex items-center justify-center text-muted hover:bg-danger hover:text-white transition-colors">
                    <X size={15} />
                </button>
            </div>
        </div>
    );
}
