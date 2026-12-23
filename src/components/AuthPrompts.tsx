'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { ShieldAlert, ShieldQuestion, KeyRound } from 'lucide-react';
import { Button, Dialog, Field, Input } from './ui';

/**
 * Questions the main process asks mid-login: trusting a server's key, and
 * keyboard-interactive prompts (one-time codes, PAM). One at a time, in order.
 */
type Prompt =
    | {
          requestId: string;
          kind: 'hostkey';
          host: string;
          port: number;
          keyType: string;
          fingerprint: string;
          status: 'new' | 'changed';
          previousFingerprint?: string;
      }
    | {
          requestId: string;
          kind: 'keyboard';
          host: string;
          username: string;
          name?: string;
          instructions?: string;
          prompts: { prompt: string; echo: boolean }[];
          /** An agent's connection is waiting on this login. */
          agent?: string;
      };

const reply = (requestId: string, answer: any) => window.electron.invoke('auth-prompt-reply', { requestId, answer });

export function AuthPrompts() {
    const [queue, setQueue] = useState<Prompt[]>([]);
    const [answers, setAnswers] = useState<string[]>([]);
    const firstInput = useRef<HTMLInputElement>(null);
    const current = queue[0];
    // On Hosts, Settings and the other pages a login question waits behind a small notice
    // instead of covering the page; Answer opens it right there
    const onSessions = usePathname() === '/';
    const [answerHere, setAnswerHere] = useState<string | null>(null);
    const showing = !!current && (onSessions || answerHere === current.requestId);

    useEffect(() => {
        if (!window.electron) return;
        const offAsk = window.electron.on('auth-prompt', (_: any, p: Prompt) => setQueue((q) => [...q, p]));
        const offCancel = window.electron.on('auth-prompt-cancel', (_: any, { requestId }: { requestId: string }) =>
            setQueue((q) => q.filter((p) => p.requestId !== requestId))
        );
        return () => {
            offAsk?.();
            offCancel?.();
        };
    }, []);

    useEffect(() => {
        if (current?.kind === 'keyboard') {
            setAnswers(current.prompts.map(() => ''));
            setTimeout(() => firstInput.current?.focus(), 50);
        }
        // `current` keeps its identity while it heads the queue, so this runs once per prompt
    }, [current, showing]);

    if (!current) return null;

    if (!showing) {
        const what = current.kind === 'hostkey' ? `${current.host} needs you to check its server key` : `${current.host} is waiting for ${current.username ? current.username + '’s ' : 'a '}login`;
        return (
            <div role="status" className="fixed right-4 bottom-10 z-50 flex items-center gap-3 rounded-lg bg-overlay border border-line-strong shadow-pop pl-3 pr-1.5 py-1.5 text-[13px] text-fg animate-slide-right">
                {current.kind === 'hostkey' ? <ShieldQuestion size={15} className="text-warning shrink-0" /> : <KeyRound size={15} className="text-accent shrink-0" />}
                <span>{what}</span>
                <Button size="sm" variant="primary" onClick={() => setAnswerHere(current.requestId)}>
                    Answer
                </Button>
            </div>
        );
    }

    const done = (answer: any) => {
        reply(current.requestId, answer);
        setQueue((q) => q.slice(1));
    };
    const where = (p: { host: string; port?: number }) => (p.port && p.port !== 22 ? `${p.host}:${p.port}` : p.host);

    if (current.kind === 'hostkey') {
        const changed = current.status === 'changed';
        return (
            <Dialog
                open
                onClose={() => done(false)}
                title={changed ? 'Server key has changed' : 'Trust this server?'}
                width={500}
                footer={
                    changed ? (
                        <Button variant="primary" onClick={() => done(false)} data-autofocus>
                            Don&apos;t connect
                        </Button>
                    ) : (
                        <>
                            <Button variant="ghost" onClick={() => done(false)}>
                                Cancel
                            </Button>
                            <Button variant="primary" onClick={() => done(true)} data-autofocus>
                                Trust and connect
                            </Button>
                        </>
                    )
                }
            >
                <div className="flex gap-3.5">
                    {changed ? (
                        <ShieldAlert size={22} className="text-danger shrink-0 mt-0.5" />
                    ) : (
                        <ShieldQuestion size={22} className="text-warning shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0 space-y-3 text-[14px] text-muted leading-relaxed">
                        {changed ? (
                            <p>
                                <span className="text-fg font-medium">{where(current)}</span> is presenting a different key from the one you
                                trusted before. This happens when a server is reinstalled, but it is also what an attacker intercepting the
                                connection would look like. ShellLeap won&apos;t connect.
                            </p>
                        ) : (
                            <p>
                                This is the first connection to <span className="text-fg font-medium">{where(current)}</span>. Check that the
                                fingerprint matches the server&apos;s before trusting it. It is remembered for next time.
                            </p>
                        )}
                        <div className="rounded-lg border border-line bg-field px-3 py-2.5 space-y-1.5">
                            <div className="text-xs text-subtle">{changed ? 'New key' : 'Key'} · {current.keyType}</div>
                            <div className="font-mono text-[13px] text-fg break-all">{current.fingerprint}</div>
                            {changed && current.previousFingerprint && (
                                <>
                                    <div className="text-xs text-subtle pt-1">Trusted key</div>
                                    <div className="font-mono text-[13px] text-muted break-all">{current.previousFingerprint}</div>
                                </>
                            )}
                        </div>
                        {changed && (
                            <p className="text-xs text-subtle">
                                If you know why the key changed, remove the old one in Keychain → Trusted hosts, then connect again.
                            </p>
                        )}
                    </div>
                </div>
            </Dialog>
        );
    }

    return (
        <Dialog
            open
            onClose={() => done(null)}
            title={current.name || 'Login'}
            width={440}
            footer={
                <>
                    <Button variant="ghost" onClick={() => done(null)}>
                        Cancel
                    </Button>
                    <Button variant="primary" type="submit" form="auth-prompt-form">
                        Continue
                    </Button>
                </>
            }
        >
            <form
                id="auth-prompt-form"
                className="space-y-4"
                onSubmit={(e) => {
                    e.preventDefault();
                    done(answers);
                }}
            >
                <div className="flex items-center gap-2.5 text-[14px] text-muted">
                    <KeyRound size={16} className="text-subtle shrink-0" />
                    <span className="truncate">
                        {current.prompts.length === 1 && !current.prompts[0].echo && /password/i.test(current.prompts[0].prompt)
                            ? `Log in to ${current.username}@${current.host}`
                            : `${current.username}@${current.host} needs an answer to log in`}
                    </span>
                </div>
                {current.agent && (
                    <p className="text-[13px] text-muted">
                        {current.agent} needs this login to reach the server. ShellLeap uses what you type to log in and doesn’t pass it to the agent.
                    </p>
                )}
                {current.instructions && <p className="text-[13px] text-muted whitespace-pre-wrap">{current.instructions}</p>}
                {current.prompts.map((p, i) => (
                    <Field key={i} label={p.prompt.replace(/:\s*$/, '') || 'Response'}>
                        <Input
                            ref={i === 0 ? firstInput : undefined}
                            type={p.echo ? 'text' : 'password'}
                            autoComplete={p.echo ? 'one-time-code' : 'current-password'}
                            value={answers[i] ?? ''}
                            onChange={(e) => setAnswers((a) => a.map((v, j) => (j === i ? e.target.value : v)))}
                            className={p.echo ? 'font-mono tracking-wider' : undefined}
                        />
                    </Field>
                ))}
            </form>
        </Dialog>
    );
}
