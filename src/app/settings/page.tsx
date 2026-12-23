'use client';

import { lockApp } from '@/lib/lock';
import { useSettingsStore, DEFAULT_TERMINAL_FONT } from '@/stores/settingsStore';
import { Terminal, FolderOpen, Wifi, Palette, MousePointer, RotateCcw, Archive, Sparkles, Lock, Info } from 'lucide-react';
import { AiSettings } from '@/components/ai/AiSettings';
import { UpdateSettings } from '@/components/UpdateNotice';
import { useSearchParams } from 'next/navigation';
import { ExportBackupDialog, ImportBackupDialog } from '@/components/BackupDialogs';
import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { buttonClass, Button, ConfirmDialog, PageHeader, inputClass, cn, Select, Toggle } from '@/components/ui';

type SettingsTab = 'terminal' | 'sftp' | 'connection' | 'appearance' | 'behavior' | 'ai' | 'security' | 'backup' | 'about';

const tabs: { id: SettingsTab; label: string; icon: React.ReactNode }[] = [
    { id: 'terminal', label: 'Terminal', icon: <Terminal size={15} /> },
    { id: 'sftp', label: 'SFTP', icon: <FolderOpen size={15} /> },
    { id: 'connection', label: 'Connection', icon: <Wifi size={15} /> },
    { id: 'appearance', label: 'Appearance', icon: <Palette size={15} /> },
    { id: 'behavior', label: 'Behavior', icon: <MousePointer size={15} /> },
    { id: 'ai', label: 'AI and agents', icon: <Sparkles size={15} /> },
    { id: 'security', label: 'Security', icon: <Lock size={15} /> },
    { id: 'backup', label: 'Backup', icon: <Archive size={15} /> },
    { id: 'about', label: 'About', icon: <Info size={15} /> },
];

export default function SettingsPage() {
    const { settings, updateTerminalSettings, updateSftpSettings, updateConnectionSettings, updateAppearanceSettings, updateBehaviorSettings, updateSecuritySettings, resetToDefaults } = useSettingsStore();
    const [backup, setBackup] = useState<'export' | 'import' | null>(null);
    const [activeTab, setActiveTab] = useState<SettingsTab>('terminal');
    const [confirmReset, setConfirmReset] = useState(false);
    // Hints elsewhere open this page with ?tab=ai
    const wanted = useSearchParams().get('tab');
    useEffect(() => {
        if (wanted && tabs.some((t) => t.id === wanted)) setActiveTab(wanted as SettingsTab);
    }, [wanted]);

    return (
        <div className="flex flex-col h-full bg-canvas">
            <PageHeader title="Settings">
                <Button variant="ghost" onClick={() => setConfirmReset(true)}>
                    <RotateCcw size={13} /> Reset to defaults
                </Button>
            </PageHeader>

            <div className="flex-1 min-h-0 overflow-y-auto">
              <div className="w-full max-w-[1080px] mx-auto flex gap-10 px-8 py-8">
                <nav className="w-52 shrink-0 sticky top-0 self-start flex flex-col gap-1" aria-label="Settings sections">
                    {tabs.map((tab) => (
                        <button
                            key={tab.id}
                            onClick={() => setActiveTab(tab.id)}
                            className={clsx(
                                'flex items-center gap-3 h-10 px-3 rounded-lg text-[15px] text-left transition-colors [&>svg]:-translate-y-px',
                                activeTab === tab.id ? 'bg-raised text-fg font-medium shadow-[inset_0_0_0_1px_var(--line)]' : 'text-muted hover:text-fg hover:bg-raised/60'
                            )}
                        >
                            {tab.icon}
                            {tab.label}
                        </button>
                    ))}
                </nav>

                <div className="flex-1 min-w-0">
                    <div key={activeTab} className="w-full animate-fade">
                        {activeTab === 'terminal' && (
                            <Section title="Terminal" description="Changes apply to open terminals immediately.">
                                <SettingRow label="Font size" description="12 to 20 px">
                                    <div className="flex items-center gap-3">
                                        <input
                                            type="range"
                                            min={12}
                                            max={20}
                                            value={settings.terminal.fontSize}
                                            onChange={(e) => updateTerminalSettings({ fontSize: Number(e.target.value) })}
                                            className="w-32 accent-[var(--accent)]"
                                            aria-label="Font size"
                                        />
                                        <span className="text-[14px] text-fg tabular-nums w-10 text-right">{settings.terminal.fontSize}px</span>
                                    </div>
                                </SettingRow>
                                <SettingRow label="Font family" description="Must be installed on this computer">
                                    <Select
                                        aria-label="Font family"
                                        className="w-52"
                                        value={settings.terminal.fontFamily}
                                        onChange={(v) => updateTerminalSettings({ fontFamily: v })}
                                        options={[
                                            [DEFAULT_TERMINAL_FONT, 'System monospace'],
                                            ['Menlo, Monaco, "Courier New", monospace', 'Menlo'],
                                            ['"JetBrains Mono", monospace', 'JetBrains Mono'],
                                            ['"Fira Code", monospace', 'Fira Code'],
                                            ['"Source Code Pro", monospace', 'Source Code Pro'],
                                            ['"IBM Plex Mono", monospace', 'IBM Plex Mono'],
                                            ['Consolas, monospace', 'Consolas'],
                                        ]
                                            .concat(
                                                [
                                                    DEFAULT_TERMINAL_FONT, 'Menlo, Monaco, "Courier New", monospace', '"JetBrains Mono", monospace', '"Fira Code", monospace',
                                                    '"Source Code Pro", monospace', '"IBM Plex Mono", monospace', 'Consolas, monospace',
                                                ].includes(settings.terminal.fontFamily)
                                                    ? []
                                                    : [[settings.terminal.fontFamily, settings.terminal.fontFamily]]
                                            )
                                            .map(([value, label]) => ({ value, label, style: { fontFamily: value } }))}
                                    />
                                </SettingRow>
                                <SettingRow label="Cursor style">
                                    <Segmented
                                        value={settings.terminal.cursorStyle}
                                        options={[['block', 'Block'], ['underline', 'Underline'], ['bar', 'Bar']]}
                                        onChange={(v) => updateTerminalSettings({ cursorStyle: v })}
                                    />
                                </SettingRow>
                                <SettingRow label="Blinking cursor">
                                    <Toggle label="Blinking cursor" checked={settings.terminal.cursorBlink} onChange={(c) => updateTerminalSettings({ cursorBlink: c })} />
                                </SettingRow>
                                <SettingRow
                                    label="Highlight keywords"
                                    description="Colour errors, warnings and IP addresses in output that has no colour of its own. Full-screen programs like vim are never changed."
                                >
                                    <Toggle
                                        label="Highlight keywords"
                                        checked={settings.terminal.highlightKeywords}
                                        onChange={(c) => updateTerminalSettings({ highlightKeywords: c })}
                                    />
                                </SettingRow>
                            </Section>
                        )}

                        {activeTab === 'sftp' && (
                            <Section title="SFTP">
                                <SettingRow label="Show hidden files" description="Files whose names start with a dot">
                                    <Toggle label="Show hidden files" checked={settings.sftp.showHiddenFiles} onChange={(c) => updateSftpSettings({ showHiddenFiles: c })} />
                                </SettingRow>
                                <SettingRow label="Local start folder" description="Where the local pane opens">
                                    <input
                                        type="text"
                                        value={settings.sftp.defaultLocalPath}
                                        onChange={(e) => updateSftpSettings({ defaultLocalPath: e.target.value })}
                                        placeholder="Home folder"
                                        aria-label="Local start folder"
                                        className={cn(inputClass, 'w-64 font-mono')}
                                    />
                                </SettingRow>
                                <SettingRow label="Confirm before deleting">
                                    <Toggle label="Confirm before deleting" checked={settings.sftp.confirmBeforeDelete} onChange={(c) => updateSftpSettings({ confirmBeforeDelete: c })} />
                                </SettingRow>
                            </Section>
                        )}

                        {activeTab === 'connection' && (
                            <Section title="Connection">
                                <SettingRow label="Connection timeout" description="How long to wait for a server to answer">
                                    <div className="flex items-center gap-3">
                                        <input
                                            type="range"
                                            min={10}
                                            max={60}
                                            step={5}
                                            value={settings.connection.timeout}
                                            onChange={(e) => updateConnectionSettings({ timeout: Number(e.target.value) })}
                                            className="w-32 accent-[var(--accent)]"
                                            aria-label="Connection timeout"
                                        />
                                        <span className="text-[14px] text-fg tabular-nums w-10 text-right">{settings.connection.timeout}s</span>
                                    </div>
                                </SettingRow>
                                <SettingRow label="Keep-alive interval" description="0 turns keep-alive off">
                                    <div className="flex items-center gap-3">
                                        <input
                                            type="range"
                                            min={0}
                                            max={120}
                                            step={10}
                                            value={settings.connection.keepAliveInterval}
                                            onChange={(e) => updateConnectionSettings({ keepAliveInterval: Number(e.target.value) })}
                                            className="w-32 accent-[var(--accent)]"
                                            aria-label="Keep-alive interval"
                                        />
                                        <span className="text-[14px] text-fg tabular-nums w-10 text-right">{settings.connection.keepAliveInterval}s</span>
                                    </div>
                                </SettingRow>
                                <SettingRow label="Reconnect automatically" description="After an unexpected drop, retry up to 5 times. A normal logout is not retried.">
                                    <Toggle label="Reconnect automatically" checked={settings.connection.autoReconnect} onChange={(c) => updateConnectionSettings({ autoReconnect: c })} />
                                </SettingRow>
                                <SettingRow label="Save session logs" description="Write each terminal session's output to a text file (colours stripped). Logs can contain secrets you type or print.">
                                    <Toggle label="Save session logs" checked={settings.connection.sessionLogging} onChange={(c) => updateConnectionSettings({ sessionLogging: c })} />
                                </SettingRow>
                                {settings.connection.sessionLogging && (
                                    <SettingRow label="Log folder" description={settings.connection.sessionLogDir || 'Documents/ShellLeap logs'}>
                                        <div className="flex gap-2">
                                            {settings.connection.sessionLogDir && (
                                                <Button size="sm" variant="ghost" onClick={() => updateConnectionSettings({ sessionLogDir: '' })}>
                                                    Use default
                                                </Button>
                                            )}
                                            <Button
                                                size="sm"
                                                onClick={async () => {
                                                    const dir = await window.electron.invoke('pick-path', { kind: 'folder', title: 'Folder for session logs' });
                                                    if (dir) updateConnectionSettings({ sessionLogDir: dir });
                                                }}
                                            >
                                                Choose…
                                            </Button>
                                        </div>
                                    </SettingRow>
                                )}
                            </Section>
                        )}

                        {activeTab === 'appearance' && (
                            <Section title="Appearance">
                                <SettingRow label="Theme" description="System follows your OS setting">
                                    <Segmented
                                        value={settings.appearance.theme}
                                        options={[['dark', 'Dark'], ['light', 'Light'], ['system', 'System']]}
                                        onChange={(v) => updateAppearanceSettings({ theme: v })}
                                    />
                                </SettingRow>
                                <SettingRow label="Sidebar position">
                                    <Segmented
                                        value={settings.appearance.sidebarPosition}
                                        options={[['left', 'Left'], ['right', 'Right']]}
                                        onChange={(v) => updateAppearanceSettings({ sidebarPosition: v })}
                                    />
                                </SettingRow>
                                <SettingRow label="Collapsed sidebar" description="Icons only. Toggle with Ctrl+Shift+B, or drag the sidebar edge.">
                                    <Toggle label="Collapsed sidebar" checked={settings.appearance.sidebarCollapsed} onChange={(c) => updateAppearanceSettings({ sidebarCollapsed: c })} />
                                </SettingRow>
                            </Section>
                        )}

                        {activeTab === 'behavior' && (
                            <div className="flex flex-col gap-10">
                                <Section title="Behavior">
                                    <SettingRow label="Default connection" description="What Enter and double-click open for a host">
                                        <Segmented
                                            value={settings.behavior.defaultConnectionType}
                                            options={[['ssh', 'SSH'], ['sftp', 'SFTP']]}
                                            onChange={(v) => updateBehaviorSettings({ defaultConnectionType: v })}
                                        />
                                    </SettingRow>
                                    <SettingRow label="Confirm before closing" description="Ask before closing tabs or quitting while sessions are connected, and before ending a connection used for Edit remote">
                                        <Toggle label="Confirm before closing" checked={settings.behavior.closeConfirmation} onChange={(c) => updateBehaviorSettings({ closeConfirmation: c })} />
                                    </SettingRow>
                                </Section>
                            </div>
                        )}

                        {activeTab === 'ai' && <AiSettings Row={SettingRow} Section={Section} />}

                        {activeTab === 'security' && (
                            <Section title="Lock" description="Locking forgets the master password in this app, closes every session and shows the unlock screen. ShellLeap then stays locked until the password is typed, even after a restart.">
                                <SettingRow label="Lock now" description="Also Ctrl+Shift+L, from anywhere in the app">
                                    <Button size="sm" onClick={lockApp}>
                                        <Lock size={13} /> Lock
                                    </Button>
                                </SettingRow>
                                <SettingRow label="Lock when idle" description="After this long without keyboard or mouse use. Never while a session is still printing output or a transfer is running.">
                                    <Select
                                        size="sm"
                                        aria-label="Lock when idle"
                                        value={String(settings.security.autoLockMinutes)}
                                        options={[
                                            { value: '0', label: 'Never' },
                                            { value: '5', label: 'After 5 minutes' },
                                            { value: '15', label: 'After 15 minutes' },
                                            { value: '30', label: 'After 30 minutes' },
                                            { value: '60', label: 'After 1 hour' },
                                        ]}
                                        onChange={(v) => updateSecuritySettings({ autoLockMinutes: Number(v) })}
                                    />
                                </SettingRow>
                                <SettingRow label="Lock with the computer" description="Lock when the computer locks its screen or goes to sleep">
                                    <Toggle label="Lock with the computer" checked={settings.security.lockWithComputer} onChange={(c) => updateSecuritySettings({ lockWithComputer: c })} />
                                </SettingRow>
                            </Section>
                        )}

                        {activeTab === 'about' && (
                            <div className="flex flex-col gap-10">
                                <div className="flex items-center gap-4">
                                    <img src="/logo.svg" alt="" className="w-12 h-12" draggable={false} />
                                    <div>
                                        <h2 className="text-[18px] font-semibold text-fg">ShellLeap</h2>
                                        <p className="text-[13px] text-muted">SSH and SFTP client. Free and open source under GPL-3.0-or-later.</p>
                                    </div>
                                </div>
                                <Section title="Updates">
                                    <UpdateSettings Row={SettingRow} />
                                </Section>
                                <Section title="Links">
                                    {[
                                        ['Website', 'shellleap.com', 'https://shellleap.com'],
                                        ['Release notes', 'What changed in each version', 'https://github.com/shareefsakk2/shellleap/releases'],
                                        ['Source code', 'github.com/shareefsakk2/shellleap', 'https://github.com/shareefsakk2/shellleap'],
                                        ['Report a problem', 'Open an issue on GitHub', 'https://github.com/shareefsakk2/shellleap/issues/new'],
                                    ].map(([label, description, href]) => (
                                        <SettingRow key={href} label={label} description={description}>
                                            <a href={href} target="_blank" rel="noreferrer" className={buttonClass('secondary', 'sm')}>
                                                Open
                                            </a>
                                        </SettingRow>
                                    ))}
                                </Section>
                            </div>
                        )}

                        {activeTab === 'backup' && (
                            <Section title="Backup" description="Move your hosts and keychain to another computer, or keep a copy. The file is encrypted with a passphrase you choose.">
                                <SettingRow label="Export" description="Save hosts, groups and keychain items to an encrypted .slbackup file.">
                                    <Button size="sm" onClick={() => setBackup('export')}>Export…</Button>
                                </SettingRow>
                                <SettingRow label="Import" description="Add hosts and keychain items from a backup. Nothing you already have is replaced.">
                                    <Button size="sm" onClick={() => setBackup('import')}>Import…</Button>
                                </SettingRow>
                            </Section>
                        )}
                        <ExportBackupDialog open={backup === 'export'} onClose={() => setBackup(null)} />
                        <ImportBackupDialog open={backup === 'import'} onClose={() => setBackup(null)} />
                    </div>
                </div>
              </div>
            </div>

            <ConfirmDialog
                open={confirmReset}
                title="Reset all settings?"
                message="Every setting on this page returns to its default. Hosts and keys are not affected."
                confirmLabel="Reset"
                danger
                onCancel={() => setConfirmReset(false)}
                onConfirm={() => {
                    resetToDefaults();
                    setConfirmReset(false);
                }}
            />
        </div>
    );
}

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
    return (
        <section>
            <h2 className="text-[20px] font-semibold tracking-tight text-fg">{title}</h2>
            {description && <p className="text-[14px] text-muted mt-1">{description}</p>}
            <div className="mt-6 rounded-xl border border-line bg-raised/50 divide-y divide-line">{children}</div>
        </section>
    );
}

function SettingRow({ label, description, children }: { label: string; description?: string; children: React.ReactNode }) {
    return (
        <div className="flex items-center justify-between gap-8 px-5 py-4 min-h-[68px]">
            <div className="min-w-0">
                <h3 className="text-[14px] font-medium text-fg">{label}</h3>
                {description && <p className="text-[13px] text-subtle mt-0.5">{description}</p>}
            </div>
            <div className="shrink-0">{children}</div>
        </div>
    );
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
    return (
        <div className="inline-flex p-1 gap-0.5 rounded-lg bg-field border border-line-strong" role="radiogroup">
            {options.map(([v, label]) => (
                <button
                    key={v}
                    role="radio"
                    aria-checked={value === v}
                    onClick={() => onChange(v)}
                    className={clsx(
                        'h-7 px-3.5 rounded-md text-[13px] transition-colors',
                        value === v ? 'bg-raised text-fg font-medium shadow-[inset_0_0_0_1px_var(--line-strong)]' : 'text-muted hover:text-fg'
                    )}
                >
                    {label}
                </button>
            ))}
        </div>
    );
}

