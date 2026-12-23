'use client';

import clsx, { ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** clsx + tailwind-merge: later classes override earlier ones (w-56 beats w-full). */
export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));
import { forwardRef, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/** Number of open dropdowns; dialogs leave Escape to them while any is open. */
let openPopovers = 0;

/* ------------------------------------------------------------------ */
/* Buttons                                                             */
/* ------------------------------------------------------------------ */

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
type ButtonSize = 'sm' | 'md';

const buttonBase =
    'inline-flex items-center justify-center gap-1.5 font-medium whitespace-nowrap rounded-lg transition-[color,background-color,border-color,box-shadow,transform] duration-100 active:scale-[0.97] disabled:opacity-50 disabled:pointer-events-none [&>svg]:shrink-0';

const buttonVariants: Record<ButtonVariant, string> = {
    primary: 'bg-accent text-accent-fg hover:opacity-90',
    secondary: 'bg-raised text-fg border border-line-strong hover:bg-hover',
    ghost: 'text-muted hover:text-fg hover:bg-hover',
    danger: 'bg-danger text-white hover:brightness-110',
};

const buttonSizes: Record<ButtonSize, string> = {
    sm: 'h-7 px-2.5 text-xs',
    md: 'h-8 px-3 text-[14px]',
};

export function buttonClass(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', extra?: string) {
    return cn(buttonBase, buttonVariants[variant], buttonSizes[size], extra);
}

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: ButtonVariant;
    size?: ButtonSize;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
    { variant = 'secondary', size = 'md', className, type = 'button', ...props },
    ref
) {
    return <button ref={ref} type={type} className={buttonClass(variant, size, className)} {...props} />;
});

interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    label: string;
    size?: 'sm' | 'md';
    active?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
    { label, size = 'md', active, className, type = 'button', ...props },
    ref
) {
    return (
        <button
            ref={ref}
            type={type}
            aria-label={label}
            title={label}
            className={clsx(
                'inline-flex items-center justify-center rounded-lg transition-[color,background-color,transform] duration-100 active:scale-[0.92] shrink-0',
                size === 'sm' ? 'w-6 h-6' : 'w-7 h-7',
                active ? 'bg-hover text-fg' : 'text-muted hover:text-fg hover:bg-hover',
                className
            )}
            {...props}
        />
    );
});

/* ------------------------------------------------------------------ */
/* Form fields                                                         */
/* ------------------------------------------------------------------ */

export const inputClass =
    'h-9 w-full rounded-lg bg-field border border-line-strong px-3 text-[14px] text-fg placeholder:text-subtle transition-[border-color,box-shadow] hover:border-subtle/70 focus:border-accent/70 focus:shadow-[0_0_0_3px_var(--accent-soft)] focus:outline-none';

export const Input = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input(
    { className, ...props },
    ref
) {
    return <input ref={ref} className={cn(inputClass, className)} {...props} />;
});

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
    return (
        <label className="block">
            <span className="block text-[13px] font-medium text-fg/85 mb-1.5">{label}</span>
            {children}
            {hint && <span className="block text-xs text-subtle mt-1.5">{hint}</span>}
        </label>
    );
}

export function Kbd({ children }: { children: React.ReactNode }) {
    return <span className="text-[12px] text-subtle tabular-nums">{children}</span>;
}

/* ------------------------------------------------------------------ */
/* Menu: positioned in a portal, kept inside the window, closes on    */
/* outside click, Escape, scroll or resize.                           */
/* ------------------------------------------------------------------ */

export type MenuEntry =
    | {
          label: string;
          icon?: React.ReactNode;
          shortcut?: string;
          danger?: boolean;
          disabled?: boolean;
          onSelect: () => void;
      }
    | 'separator';

interface MenuProps {
    x: number;
    y: number;
    items: MenuEntry[];
    onClose: () => void;
    minWidth?: number;
    /** Elements that should not count as "outside" (e.g. the trigger button). */
    ignoreRefs?: React.RefObject<HTMLElement>[];
}

export function Menu({ x, y, items, onClose, minWidth = 200, ignoreRefs = [] }: MenuProps) {
    const ref = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState({ left: x, top: y });
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    // The default `[]` is a new array each render; the outside-click listener reads the latest
    const ignoreRefsRef = useRef(ignoreRefs);
    ignoreRefsRef.current = ignoreRefs;

    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const r = el.getBoundingClientRect();
        const pad = 8;
        let left = x;
        let top = y;
        if (left + r.width > window.innerWidth - pad) left = Math.max(pad, window.innerWidth - r.width - pad);
        if (top + r.height > window.innerHeight - pad) top = Math.max(pad, y - r.height);
        setPos({ left, top });
    }, [x, y]);

    useEffect(() => {
        const onDown = (e: MouseEvent) => {
            const t = e.target as Node;
            if (ref.current?.contains(t)) return;
            if (ignoreRefsRef.current.some((r) => r.current?.contains(t))) return;
            onCloseRef.current();
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                onCloseRef.current();
            }
        };
        const onBlur = () => onCloseRef.current();
        window.addEventListener('mousedown', onDown);
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('resize', onBlur);
        window.addEventListener('blur', onBlur);
        return () => {
            window.removeEventListener('mousedown', onDown);
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('resize', onBlur);
            window.removeEventListener('blur', onBlur);
        };
    }, []);

    // Arrow-key navigation between items
    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || []);
        if (!buttons.length) return;
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === 'ArrowDown' ? (i + 1) % buttons.length : (i - 1 + buttons.length) % buttons.length;
        buttons[next].focus();
    };

    useEffect(() => {
        ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    }, []);

    return createPortal(
        <div
            ref={ref}
            role="menu"
            onKeyDown={onKeyDown}
            className="fixed z-[200] p-1 rounded-2xl bg-overlay border border-line-strong shadow-pop animate-pop"
            // Grows out of the point it was opened from
            style={{ left: pos.left, top: pos.top, minWidth, transformOrigin: `${x - pos.left}px ${y - pos.top}px` }}
        >
            {items.map((item, i) =>
                item === 'separator' ? (
                    <div key={`sep-${i}`} className="my-1 mx-1 h-px bg-line" />
                ) : (
                    <button
                        key={item.label}
                        role="menuitem"
                        disabled={item.disabled}
                        onClick={() => {
                            onClose();
                            item.onSelect();
                        }}
                        className={clsx(
                            'w-full h-8 px-2.5 rounded-md flex items-center gap-2.5 text-[14px] text-left transition-colors disabled:opacity-40',
                            item.danger ? 'text-danger hover:bg-danger-soft focus-visible:bg-danger-soft' : 'text-fg hover:bg-hover focus-visible:bg-hover'
                        )}
                        style={{ outline: 'none' }}
                    >
                        <span className="w-4 flex justify-center text-muted shrink-0 -translate-y-px">{item.icon}</span>
                        <span className="flex-1 truncate">{item.label}</span>
                        {item.shortcut && <Kbd>{item.shortcut}</Kbd>}
                    </button>
                )
            )}
        </div>,
        document.body
    );
}

/* ------------------------------------------------------------------ */
/* Dialogs                                                             */
/* ------------------------------------------------------------------ */

interface DialogProps {
    open: boolean;
    onClose: () => void;
    title: string;
    children: React.ReactNode;
    footer?: React.ReactNode;
    width?: number;
}

export function Dialog({ open, onClose, title, children, footer, width = 440 }: DialogProps) {
    const ref = useRef<HTMLDivElement>(null);
    // Closing fades out: the last open content stays on screen for those 120 ms
    const [leaving, setLeaving] = useState(false);
    const last = useRef({ title, children, footer });
    if (open) last.current = { title, children, footer };
    const wasOpen = useRef(open);
    useEffect(() => {
        if (wasOpen.current && !open) {
            setLeaving(true);
            const t = setTimeout(() => setLeaving(false), 120);
            wasOpen.current = open;
            return () => clearTimeout(t);
        }
        wasOpen.current = open;
        setLeaving(false);
    }, [open]);
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            // An open dropdown inside the dialog gets Escape first
            if (e.key === 'Escape' && openPopovers === 0) {
                e.stopPropagation();
                onCloseRef.current();
            }
        };
        window.addEventListener('keydown', onKey, true);
        const prev = document.activeElement as HTMLElement | null;
        // Focus the first field, else the dialog itself
        requestAnimationFrame(() => {
            const first = ref.current?.querySelector<HTMLElement>('[data-autofocus], input:not([type=hidden]), select, textarea');
            (first || ref.current)?.focus();
        });
        return () => {
            window.removeEventListener('keydown', onKey, true);
            prev?.focus?.();
        };
    }, [open]);

    if (!open && !leaving) return null;
    const shown = open ? { title, children, footer } : last.current;

    return createPortal(
        <div
            className={cn('fixed inset-0 z-[150] flex items-center justify-center bg-scrim p-6', open ? 'animate-fade' : 'animate-fade-out pointer-events-none')}
            onMouseDown={(e) => {
                if (open && e.target === e.currentTarget) onClose();
            }}
        >
            <div
                ref={ref}
                role="dialog"
                aria-modal="true"
                aria-label={shown.title}
                tabIndex={-1}
                className={cn('w-full max-h-[85vh] flex flex-col rounded-xl bg-overlay border border-line-strong shadow-pop', open ? 'animate-dialog' : 'animate-dialog-out')}
                style={{ maxWidth: width }}
            >
                <div className="flex items-center justify-between px-6 pt-5 pb-1 shrink-0">
                    <h2 className="text-[16px] font-semibold tracking-tight text-fg">{shown.title}</h2>
                    <IconButton label="Close" size="sm" onClick={onClose}>
                        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                            <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                        </svg>
                    </IconButton>
                </div>
                <div className="px-6 pt-4 pb-6 overflow-y-auto">{shown.children}</div>
                {shown.footer && <div className="flex justify-end gap-2 px-6 py-4 border-t border-line bg-surface/50 rounded-b-2xl shrink-0">{shown.footer}</div>}
            </div>
        </div>,
        document.body
    );
}

interface PanelProps extends DialogProps {
    /** Tucked away as a round button; the conversation is kept. */
    hidden?: boolean;
    onHide?: () => void;
    /** Shown on the round button while something is still on its way. */
    busy?: boolean;
    /** Something sits along the bottom edge (an input bar): the round button moves up. */
    raised?: boolean;
    /** Ends the conversation (the panel's own button), as opposed to hiding it. */
    onEnd?: () => void;
    /** Muted text after the title, such as the server's name. */
    subtitle?: string;
    /** The X ends the conversation (`onEnd`); a separate button hides it. */
    closeEnds?: boolean;
}

/**
 * A floating panel on the right of its pane, for information such as an AI answer. Not
 * modal and not a portal: it belongs to its tab, and the terminal stays usable around it.
 * Hiding it leaves a round button in the corner that brings it back.
 */
/** The round AI button in the bottom-right of a terminal pane. */
export function AiBubble({ label, onClick, busy, raised }: { label: string; onClick: () => void; busy?: boolean; raised?: boolean }) {
    return (
        <button
            type="button"
            onClick={onClick}
            title={label}
            aria-label={label}
            className={cn(
                'absolute right-4 z-30 w-11 h-11 rounded-full flex items-center justify-center bg-accent text-accent-fg shadow-pop hover:brightness-110 active:scale-[0.94] transition-transform animate-pop',
                raised ? 'bottom-16' : 'bottom-4'
            )}
        >
            {busy ? (
                <svg width="22" height="22" viewBox="0 0 24 24" className="animate-spin" aria-hidden>
                    <path d="M21 12a9 9 0 1 1-6.2-8.6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                </svg>
            ) : (
                <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden>
                    <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z" fill="currentColor" />
                </svg>
            )}
        </button>
    );
}

export function Drawer({ open, onClose, title, children, footer, width = 440, hidden, onHide, busy, raised, onEnd, subtitle, closeEnds }: PanelProps) {
    const ref = useRef<HTMLDivElement>(null);
    const shown = open && !hidden;
    const busyAnim = useRef(false);
    const fromButton = useRef(false);
    /** Once it has been tucked away, coming back is the grow animation, never the slide-in. */
    const noSlide = useRef(false);
    useEffect(() => {
        if (!open) noSlide.current = false;
    }, [open]);

    /**
     * How the panel moves into the round button and back, like a macOS window minimising:
     * it squashes first, then shrinks and slides into the button's centre.
     */
    const genie = useCallback((el: HTMLElement) => {
        const pane = el.parentElement?.parentElement?.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        if (!pane) return null;
        const dx = pane.right - 16 - 22 - (r.left + r.width / 2);
        const dy = pane.bottom - (raised ? 64 : 16) - 22 - (r.top + r.height / 2);
        return [
            { transform: 'none', opacity: 1, offset: 0 },
            { transform: `translate(${dx * 0.3}px, ${dy * 0.15}px) scale(0.82, 0.55)`, opacity: 1, offset: 0.45 },
            { transform: `translate(${dx}px, ${dy}px) scale(0.05)`, opacity: 0.2, offset: 1 },
        ];
   }, [raised]);
    const still = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const minimize = () => {
        if (!onHide) return onClose();
        const el = ref.current;
        const frames = el && !still() ? genie(el) : null;
        if (!el || !frames || busyAnim.current) return onHide();
        busyAnim.current = true;
        const a = el.animate(frames, { duration: 360, easing: 'cubic-bezier(0.5, 0, 0.75, 0)', fill: 'forwards' });
        a.onfinish = a.oncancel = () => {
            busyAnim.current = false;
            onHide();
        };
    };
    const hideRef = useRef(minimize);
    hideRef.current = minimize;

    // Grows back out of the round button
    useLayoutEffect(() => {
        if (!shown || !fromButton.current) return;
        fromButton.current = false;
        const el = ref.current;
        const frames = el && !still() ? genie(el) : null;
        if (el && frames) el.animate([...frames].reverse().map((f) => ({ ...f, offset: 1 - f.offset })), { duration: 340, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' });
    }, [shown, genie]);

    useEffect(() => {
        if (!shown) return;
        // Escape hides it only while focus is inside, so the terminal keeps its Escape key
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && openPopovers === 0 && ref.current?.contains(document.activeElement)) {
                e.stopPropagation();
                hideRef.current();
            }
        };
        window.addEventListener('keydown', onKey, true);
        requestAnimationFrame(() => {
            const first = ref.current?.querySelector<HTMLElement>('[data-autofocus], input:not([type=hidden]), select, textarea');
            (first || ref.current)?.focus();
        });
        return () => window.removeEventListener('keydown', onKey, true);
    }, [shown]);

    if (!open) return null;

    if (hidden)
        return (
            <AiBubble
                label={`Show “${title}”`}
                busy={busy}
                raised={raised}
                onClick={() => {
                    fromButton.current = true;
                    noSlide.current = true;
                    onHide?.();
                }}
            />
        );

    // Centred on the right edge of its pane; the layer itself lets clicks through
    return (
        <div className="absolute inset-y-0 left-3 right-3 z-30 flex items-center justify-end pointer-events-none" style={{ paddingBlock: 64 }}>
        <section
            ref={ref}
            role="complementary"
            aria-label={title}
            tabIndex={-1}
            className={cn('pointer-events-auto flex flex-col max-h-full rounded-xl bg-overlay border border-line-strong shadow-pop outline-none', !noSlide.current && 'animate-drawer')}
            style={{ width: `min(${width}px, 100%)` }}
        >
            <div className="flex items-center justify-between gap-2 pl-4 pr-2 py-2 border-b border-line shrink-0">
                <h2 className="flex items-baseline gap-2 min-w-0 text-[14px] font-semibold tracking-tight text-fg">
                    <span className={subtitle ? 'shrink-0' : 'min-w-0 truncate'}>{title}</span>
                    {subtitle && <span className="min-w-0 truncate text-[13px] font-normal tracking-normal text-subtle">{subtitle}</span>}
                </h2>
                {closeEnds && onEnd ? (
                    <div className="flex items-center gap-0.5">
                        {onHide && (
                            <IconButton label="Hide (Esc). The round button brings it back" size="sm" onClick={minimize}>
                                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                                    <path d="M2 6h8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                                </svg>
                            </IconButton>
                        )}
                        <IconButton label="End this conversation" size="sm" onClick={onEnd}>
                            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                                <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                            </svg>
                        </IconButton>
                    </div>
                ) : (
                <div className="flex items-center gap-0.5">
                    {onEnd && (
                        <IconButton label="End this conversation" size="sm" onClick={onEnd}>
                            <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden>
                                <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                        </IconButton>
                    )}
                    <IconButton label={onHide ? 'Hide (Esc). The round button brings it back' : 'Close (Esc)'} size="sm" onClick={minimize}>
                        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                            <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                        </svg>
                    </IconButton>
                </div>
                )}
            </div>
            <div className="flex-1 min-h-0 px-4 py-3 overflow-y-auto">{children}</div>
            {footer && <div className="flex justify-end flex-wrap gap-2 px-3 py-2.5 border-t border-line bg-surface/50 rounded-b-xl shrink-0">{footer}</div>}
        </section>
        </div>
    );
}

interface ConfirmProps {
    open: boolean;
    title: string;
    message: React.ReactNode;
    confirmLabel: string;
    /** Names what staying means, and gets the keyboard focus. */
    cancelLabel?: string;
    danger?: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}

export function ConfirmDialog({ open, title, message, confirmLabel, cancelLabel, danger, onConfirm, onCancel }: ConfirmProps) {
    return (
        <Dialog
            open={open}
            onClose={onCancel}
            title={title}
            width={400}
            footer={
                <>
                    <Button variant="ghost" onClick={onCancel} data-autofocus={cancelLabel ? true : undefined}>
                        {cancelLabel ?? 'Cancel'}
                    </Button>
                    <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} data-autofocus={cancelLabel ? undefined : true}>
                        {confirmLabel}
                    </Button>
                </>
            }
        >
            <div className="text-[14px] text-muted leading-relaxed">{message}</div>
        </Dialog>
    );
}

/* ------------------------------------------------------------------ */
/* Page header used by Hosts, Keychain and Settings                    */
/* ------------------------------------------------------------------ */

export function PageHeader({ title, meta, children }: { title: string; meta?: React.ReactNode; children?: React.ReactNode }) {
    return (
        <header className="flex items-center justify-between gap-4 h-14 px-6 border-b border-line shrink-0">
            <div className="flex items-baseline gap-2 min-w-0">
                <h1 className="text-[16px] font-semibold text-fg truncate">{title}</h1>
                {meta && <span className="text-xs text-subtle">{meta}</span>}
            </div>
            <div className="flex items-center gap-2">{children}</div>
        </header>
    );
}

/* ------------------------------------------------------------------ */
/* Select: a styled replacement for <select>. Opens a list in a       */
/* portal (so dialogs never clip it), flips upward near the bottom,   */
/* supports arrows, Enter, Escape, Home/End and a filter for long     */
/* lists.                                                             */
/* ------------------------------------------------------------------ */

export interface SelectOption {
    value: string;
    label: string;
    /** Secondary text on the right, e.g. an address. */
    hint?: string;
    /** Style for the label, e.g. a font preview. */
    style?: React.CSSProperties;
}

interface SelectProps {
    value: string;
    onChange: (value: string) => void;
    options: SelectOption[];
    placeholder?: string;
    className?: string;
    size?: 'sm' | 'md';
    disabled?: boolean;
    /** Show a filter box. Defaults to on for more than 8 options. */
    searchable?: boolean;
    'aria-label'?: string;
}

export function Select({ value, onChange, options, placeholder = 'Select…', className, size = 'md', disabled, searchable, ...rest }: SelectProps) {
    const btnRef = useRef<HTMLButtonElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [hi, setHi] = useState(0);
    const [pos, setPos] = useState<{ left: number; width: number; top?: number; bottom?: number; maxH: number }>({ left: 0, width: 0, maxH: 300 });

    const selected = options.find((o) => o.value === value);
    const showSearch = searchable ?? options.length > 8;
    const q = query.trim().toLowerCase();
    const filtered = q ? options.filter((o) => o.label.toLowerCase().includes(q) || o.hint?.toLowerCase().includes(q)) : options;

    const place = () => {
        const r = btnRef.current?.getBoundingClientRect();
        if (!r) return;
        const below = window.innerHeight - r.bottom - 8;
        const above = r.top - 8;
        const up = below < 220 && above > below;
        const width = Math.max(r.width, 180);
        const left = Math.min(r.left, window.innerWidth - width - 8);
        setPos(up ? { left, width, bottom: window.innerHeight - r.top + 4, maxH: Math.min(320, above) } : { left, width, top: r.bottom + 4, maxH: Math.min(320, below) });
    };

    const openList = () => {
        if (disabled) return;
        place();
        setQuery('');
        setHi(Math.max(0, options.findIndex((o) => o.value === value)));
        setOpen(true);
    };

    const close = (refocus = true) => {
        setOpen(false);
        if (refocus) btnRef.current?.focus();
    };

    const choose = (o?: SelectOption) => {
        if (!o) return;
        if (o.value !== value) onChange(o.value);
        close();
    };

    useEffect(() => {
        if (!open) return;
        openPopovers++;
        const onDown = (e: MouseEvent) => {
            const t = e.target as Node;
            if (listRef.current?.contains(t) || btnRef.current?.contains(t)) return;
            close(false);
        };
        const onAway = () => close(false);
        window.addEventListener('mousedown', onDown);
        window.addEventListener('resize', onAway);
        window.addEventListener('blur', onAway);
        // Focus the filter, or the list so arrows work
        requestAnimationFrame(() => (listRef.current?.querySelector<HTMLElement>('input') || listRef.current)?.focus());
        return () => {
            openPopovers--;
            window.removeEventListener('mousedown', onDown);
            window.removeEventListener('resize', onAway);
            window.removeEventListener('blur', onAway);
        };
    }, [open]);

    // Keep the highlighted row visible
    useEffect(() => {
        if (!open) return;
        listRef.current?.querySelector<HTMLElement>(`[data-index="${hi}"]`)?.scrollIntoView({ block: 'nearest' });
    }, [hi, open]);

    const onListKey = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setHi((i) => Math.min(filtered.length - 1, i + 1));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setHi((i) => Math.max(0, i - 1));
        } else if (e.key === 'Home') {
            e.preventDefault();
            setHi(0);
        } else if (e.key === 'End') {
            e.preventDefault();
            setHi(filtered.length - 1);
        } else if (e.key === 'Enter') {
            e.preventDefault();
            choose(filtered[hi]);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close();
        } else if (e.key === 'Tab') {
            close(false);
        }
    };

    return (
        <>
            <button
                ref={btnRef}
                type="button"
                disabled={disabled}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-label={rest['aria-label']}
                onClick={() => (open ? close() : openList())}
                onKeyDown={(e) => {
                    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                        e.preventDefault();
                        openList();
                    }
                }}
                className={cn(
                    inputClass,
                    'flex items-center gap-2 text-left cursor-pointer disabled:opacity-50 disabled:cursor-default',
                    size === 'sm' && 'h-8 text-[13px]',
                    open && 'border-accent/70 shadow-[0_0_0_3px_var(--accent-soft)]',
                    className
                )}
            >
                <span className={cn('flex-1 truncate', !selected && 'text-subtle')} style={selected?.style}>
                    {selected ? selected.label : placeholder}
                </span>
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className={cn('shrink-0 text-subtle transition-transform', open && 'rotate-180')}>
                    <path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
            </button>
            {open &&
                createPortal(
                    <div
                        ref={listRef}
                        tabIndex={-1}
                        role="listbox"
                        onKeyDown={onListKey}
                        className="fixed z-[210] flex flex-col rounded-xl bg-overlay border border-line-strong shadow-pop animate-pop outline-none overflow-hidden"
                        style={{ left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxH, transformOrigin: pos.bottom !== undefined ? 'bottom center' : 'top center' }}
                    >
                        {showSearch && (
                            <div className="p-1.5 border-b border-line shrink-0">
                                <input
                                    value={query}
                                    onChange={(e) => {
                                        setQuery(e.target.value);
                                        setHi(0);
                                    }}
                                    placeholder="Filter…"
                                    aria-label="Filter options"
                                    className="w-full h-8 px-2.5 rounded-md bg-field border border-line text-[13px] text-fg placeholder:text-subtle outline-none focus:border-line-strong"
                                />
                            </div>
                        )}
                        <div className="p-1 overflow-y-auto">
                            {filtered.length === 0 ? (
                                <div className="px-2.5 py-2 text-[13px] text-subtle">No matches</div>
                            ) : (
                                filtered.map((o, i) => {
                                    const isSel = o.value === value;
                                    return (
                                        <div
                                            key={o.value}
                                            data-index={i}
                                            role="option"
                                            aria-selected={isSel}
                                            onMouseEnter={() => setHi(i)}
                                            onMouseDown={(e) => e.preventDefault()}
                                            onClick={() => choose(o)}
                                            className={cn(
                                                'flex items-center gap-2 h-8 px-2.5 rounded-md text-[14px] cursor-pointer select-none',
                                                i === hi ? 'bg-hover text-fg' : 'text-fg/90'
                                            )}
                                        >
                                            <span className="w-3.5 shrink-0 text-fg">
                                                {isSel && (
                                                    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
                                                        <path d="M3 7.5l2.5 2.5L11 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                                                    </svg>
                                                )}
                                            </span>
                                            <span className={cn('flex-1 truncate', isSel && 'font-medium')} style={o.style}>
                                                {o.label}
                                            </span>
                                            {o.hint && <span className="shrink-0 max-w-[45%] truncate text-xs text-subtle font-mono">{o.hint}</span>}
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </div>,
                    document.body
                )}
        </>
    );
}

/** On/off switch. */
export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (checked: boolean) => void; label: string }) {
    return (
        <button
            role="switch"
            aria-checked={checked}
            aria-label={label}
            type="button"
            onClick={() => onChange(!checked)}
            className={cn('relative shrink-0 w-10 h-6 rounded-full transition-colors', checked ? 'bg-accent' : 'bg-line-strong')}
        >
            <span className={cn('absolute top-1 w-4 h-4 rounded-full shadow transition-[left]', checked ? 'left-5 bg-accent-fg' : 'left-1 bg-white')} />
        </button>
    );
}
