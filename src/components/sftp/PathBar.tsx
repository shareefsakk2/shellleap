import { useState, useEffect, useRef } from 'react';
import { inputClass, cn } from '../ui';

/**
 * Path bar: an input showing the current folder. Typing edits a draft; Enter navigates
 * (the listing only changes if the folder opens), Escape or leaving the field reverts.
 */
export function PathBar({ path, label, error, onNavigate, onClearError }: {
    path: string;
    label: string;
    error: string | null;
    onNavigate: (path: string) => Promise<boolean>;
    onClearError: () => void;
}) {
    const [draft, setDraft] = useState(path);
    const [editing, setEditing] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!editing) setDraft(path);
    }, [path, editing]);

    const revert = () => {
        setEditing(false);
        setDraft(path);
        onClearError();
    };

    return (
        <input
            ref={inputRef}
            value={editing ? draft : path}
            onFocus={() => { setEditing(true); setDraft(path); }}
            onChange={(e) => {
                setDraft(e.target.value);
                if (error) onClearError();
            }}
            onKeyDown={async (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    const target = draft.trim() || path;
                    if (await onNavigate(target)) {
                        setEditing(false);
                        inputRef.current?.blur();
                    }
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    revert();
                    inputRef.current?.blur();
                }
            }}
            onBlur={() => { if (editing) revert(); }}
            className={cn(inputClass, 'h-7 flex-1 min-w-0 font-mono text-xs', error && 'border-danger/70 focus:border-danger/70')}
            spellCheck={false}
            aria-label={label}
            aria-invalid={!!error}
            title="Type a path and press Enter. Esc goes back."
        />
    );
}
