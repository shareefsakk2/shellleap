'use client';

import { lockApp } from '@/lib/lock';
import { LockArt } from './LockArt';
import { UpdateNotice } from './UpdateNotice';
import { AiWhatsNew } from './ai/AiWhatsNew';
import { TitleBar } from './TitleBar';
import { Sidebar } from './Sidebar';
import { StatusBar } from './StatusBar';
import { SessionWorkspace } from './SessionWorkspace';
import { aboutOpenFiles } from '@/lib/openFiles';
import { AuthPrompts } from './AuthPrompts';
import { usePathname } from 'next/navigation';
import { useState, useEffect, Suspense } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useSettingsStore } from '@/stores/settingsStore';
import { useConnectionStore, isLive } from '@/stores/connectionStore';
import { useAppTheme } from '@/hooks/useAppTheme';
import { STORAGE_FAILED_EVENT } from '@/utils/electronStorage';
import { Button, ConfirmDialog, inputClass, cn } from './ui';
import clsx from 'clsx';

export function ShellLayout({ children }: { children: React.ReactNode }) {
    useAppTheme();
    const pathname = usePathname();
    const isHome = !pathname || pathname === '/' || pathname === '/index.html';
    const sidebarPosition = useSettingsStore((state) => state.settings.appearance.sidebarPosition);
    const closeConfirmation = useSettingsStore((state) => state.settings.behavior.closeConfirmation);
    const liveCount = useConnectionStore((s) => Object.values(s.connections).filter(isLive).length);

    const [securityStatus, setSecurityStatus] = useState<{ isEncrypted: boolean; isUnlocked: boolean; canRemember?: boolean } | null>(null);
    const [password, setPassword] = useState('');
    const [confirm, setConfirm] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [error, setError] = useState('');
    const [confirmQuit, setConfirmQuit] = useState(false);
    const [openFiles, setOpenFiles] = useState(''); // about files opened with "Edit remote", for the quit question
    const [saveFailed, setSaveFailed] = useState(false);

    useEffect(() => {
        const onFailed = () => setSaveFailed(true);
        window.addEventListener(STORAGE_FAILED_EVENT, onFailed);
        return () => window.removeEventListener(STORAGE_FAILED_EVENT, onFailed);
    }, []);

    useEffect(() => {
        if (typeof window !== 'undefined' && window.electron) {
            checkSecurity();
        } else {
            // Browser dev mode fallback
            setSecurityStatus({ isEncrypted: true, isUnlocked: true });
        }
    }, []);

    // Keep the main process told whether closing the window needs a warning.
    useEffect(() => {
        // The count, so a native fallback question can name it (0 = no warning)
        window.electron?.send('set-close-guard', closeConfirmation ? liveCount : 0, closeConfirmation);
    }, [closeConfirmation, liveCount]);

    // Automatic lock: the main process watches idle time and the computer's own lock and sleep
    const security = useSettingsStore((state) => state.settings.security);
    useEffect(() => {
        window.electron?.invoke('security-set-autolock', { idleMinutes: security.autoLockMinutes, onSystemLock: security.lockWithComputer });
    }, [security.autoLockMinutes, security.lockWithComputer]);
    useEffect(() => {
        if (!window.electron) return;
        const off = window.electron.on('security-locked', () => window.location.reload());
        // Ctrl+Shift+L locks from anywhere, the terminal included
        const onKey = (e: KeyboardEvent) => {
            if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === 'KeyL') {
                e.preventDefault();
                e.stopPropagation();
                lockApp();
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => { off?.(); window.removeEventListener('keydown', onKey, true); };
    }, []);

    useEffect(() => {
        if (!window.electron) return;
        const onCloseRequested = async () => {
            setOpenFiles(await aboutOpenFiles());
            setConfirmQuit(true);
        };
        const offRequested = window.electron.on('app-close-requested', onCloseRequested);
        const offCancelled = window.electron.on('app-close-cancelled', () => setConfirmQuit(false));
        return () => { offRequested?.(); offCancelled?.(); };
    }, []);

    // Tell the main process once the quit question is really on screen (after a
    // painted frame). If it never hears that, it asks with a native dialog instead.
    useEffect(() => {
        if (!window.electron) return;
        if (!confirmQuit) {
            window.electron.send('close-prompt', 'closed');
            return;
        }
        let id = requestAnimationFrame(() => {
            id = requestAnimationFrame(() => window.electron.send('close-prompt', 'shown'));
        });
        return () => cancelAnimationFrame(id);
    }, [confirmQuit]);

    const checkSecurity = async () => {
        const status = await window.electron.invoke('security-get-status');
        setSecurityStatus(status);
    };

    const handleUnlock = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        const res = await window.electron.invoke('security-set-password', password);
        if (res.success) {
            setPassword('');
            // Stores loaded while locked got nothing; reload so they read the unlocked data
            window.location.reload();
        } else {
            setError(res.error || 'That password is incorrect.');
        }
    };

    const handleSetup = async (e: React.FormEvent) => {
        e.preventDefault();
        if (password.length < 8) return setError('Use at least 8 characters.');
        if (password !== confirm) return setError('The two passwords do not match.');
        const res = await window.electron.invoke('security-set-password', password);
        if (res.success) {
            setPassword('');
            // Reload so every store re-reads now that the master key exists
            window.location.reload();
        } else {
            setError(res.error || 'Could not create the vault.');
        }
    };

    if (!securityStatus) return null; // Loading

    const locked = !securityStatus.isUnlocked || !securityStatus.isEncrypted;
    const isSetup = !securityStatus.isEncrypted;

    return (
        <div className="flex flex-col h-screen bg-surface text-fg overflow-hidden">
            <TitleBar locked={locked} />

            {locked ? (
                <div className="relative flex-1 flex items-center justify-center p-6 bg-canvas overflow-hidden">
                    <LockArt />
                    <form onSubmit={isSetup ? handleSetup : handleUnlock} className="relative w-full max-w-[340px] animate-rise">
                        <img src="/logo.svg" alt="" width={40} height={40} className="w-10 h-10 mb-5" draggable={false} />
                        <h1 className="text-[18px] font-semibold text-fg">
                            {isSetup ? 'Create a master password' : 'Unlock ShellLeap'}
                        </h1>
                        <p className="text-[14px] text-muted mt-1.5 leading-relaxed">
                            {isSetup
                                ? `Saved hosts, passwords and pasted keys are encrypted on this computer with AES-256-GCM. ${
                                      securityStatus.canRemember === false
                                          ? 'No system keychain was found, so ShellLeap will ask for this password each time it starts.'
                                          : 'The password is remembered in your system keychain, so you won’t be asked at every start. After ShellLeap locks, you type it again.'
                                  }`
                                : 'Enter your master password to decrypt your hosts and keys.'}
                        </p>

                        <div className="relative mt-5">
                            <input
                                autoFocus
                                type={showPassword ? 'text' : 'password'}
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                placeholder="Master password"
                                aria-label="Master password"
                                className={cn(inputClass, 'h-9 pr-9')}
                            />
                            <button
                                type="button"
                                onClick={() => setShowPassword(!showPassword)}
                                aria-label={showPassword ? 'Hide password' : 'Show password'}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-subtle hover:text-fg"
                            >
                                {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                            </button>
                        </div>
                        {isSetup && (
                            <input
                                type={showPassword ? 'text' : 'password'}
                                value={confirm}
                                onChange={(e) => setConfirm(e.target.value)}
                                placeholder="Repeat password"
                                aria-label="Repeat master password"
                                className={cn(inputClass, 'h-9 mt-2')}
                            />
                        )}
                        {isSetup && !error && <p className="text-xs text-subtle mt-2">At least 8 characters.</p>}
                        {error && <p className="text-xs text-danger mt-2">{error}</p>}

                        <Button type="submit" variant="primary" className="w-full h-9 mt-4">
                            {isSetup ? 'Create vault' : 'Unlock'}
                        </Button>

                        {isSetup && (
                            <p className="text-xs text-subtle mt-4 leading-relaxed">
                                There is no recovery. If you forget this password, saved hosts and keys cannot be decrypted.
                            </p>
                        )}
                    </form>
                </div>
            ) : (
                <div className={clsx('flex-1 flex overflow-hidden relative animate-fade', sidebarPosition === 'right' && 'flex-row-reverse')}>
                    <Sidebar />
                    <main className={clsx('flex-1 min-w-0 flex flex-col overflow-hidden relative bg-canvas rounded-xl border border-line', sidebarPosition === 'right' ? 'ml-2' : 'mr-2')}>
                        {/* Persistent session layer: never unmounted, so connections survive navigation */}
                        <div className={clsx('absolute inset-0 z-0 flex flex-col', isHome ? 'visible animate-fade' : 'invisible pointer-events-none')}>
                            <SessionWorkspace visible={isHome} />
                        </div>

                        {/* Page layer (Hosts, Keychain, Settings) */}
                        <div className={clsx('absolute inset-0 flex flex-col', isHome ? 'z-10 pointer-events-none' : 'z-20 bg-canvas')}>
                            {/* Keyed by route so each page switch plays a short entrance */}
                            <div key={pathname} className={clsx('flex-1 min-h-0 flex flex-col', !isHome && 'animate-page')}>
                                <Suspense fallback={null}>{children}</Suspense>
                            </div>
                        </div>
                    </main>
                </div>
            )}

            {!locked && saveFailed && (
                <div role="alert" className="flex items-center gap-3 mx-2 mb-1 px-3 py-2 rounded-lg border border-danger/40 bg-danger-soft text-[13px] text-fg">
                    <span>
                        A change could not be saved to disk, so it will be lost when ShellLeap closes. Check that the ShellLeap
                        settings folder is writable, then make the change again.
                    </span>
                    <button className="ml-auto shrink-0 text-muted hover:text-fg" onClick={() => setSaveFailed(false)}>
                        Dismiss
                    </button>
                </div>
            )}
            {!locked && <StatusBar />}
            {!locked && <AuthPrompts />}
            {!locked && <AiWhatsNew />}
            {!locked && <UpdateNotice />}

            <ConfirmDialog
                open={confirmQuit}
                title="Quit ShellLeap?"
                message={
                    <>
                        {(liveCount > 0 || !openFiles) && <p>{`${liveCount} ${liveCount === 1 ? 'session is' : 'sessions are'} still connected. Quitting ends ${liveCount === 1 ? 'it' : 'them'}.`}</p>}
                        {openFiles && <p className={liveCount > 0 ? 'mt-2 break-words' : 'break-words'}>{openFiles}</p>}
                    </>
                }
                cancelLabel={openFiles ? 'Keep ShellLeap open' : undefined}
                confirmLabel="Quit"
                danger
                onCancel={() => setConfirmQuit(false)}
                onConfirm={() => {
                    setConfirmQuit(false);
                    window.electron.invoke('window-force-close');
                }}
            />
        </div>
    );
}
