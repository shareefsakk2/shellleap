import type { HostColor } from '@/stores/hostStore';

/** Literal class names so Tailwind keeps them. */
export const hostColorClass: Record<HostColor, { dot: string; bar: string; text: string }> = {
    red: { dot: 'bg-red-500', bar: 'bg-red-500', text: 'text-red-500' },
    orange: { dot: 'bg-orange-500', bar: 'bg-orange-500', text: 'text-orange-500' },
    yellow: { dot: 'bg-yellow-500', bar: 'bg-yellow-500', text: 'text-yellow-500' },
    green: { dot: 'bg-emerald-500', bar: 'bg-emerald-500', text: 'text-emerald-500' },
    blue: { dot: 'bg-sky-500', bar: 'bg-sky-500', text: 'text-sky-500' },
    purple: { dot: 'bg-violet-500', bar: 'bg-violet-500', text: 'text-violet-500' },
};
