'use client';

/**
 * Quiet contour lines behind the unlock and setup screens, like a map: rings around two
 * points just off the top-left and bottom-right corners, so the middle stays clear for
 * the form. Every fourth line is in the logo colour. Purely decorative.
 */

function ring(cx: number, cy: number, r: number, seed: number) {
    const pts: string[] = [];
    for (let i = 0; i < 72; i++) {
        const a = (i / 72) * Math.PI * 2;
        const w = 1 + 0.12 * Math.sin(a * 3 + seed) + 0.07 * Math.sin(a * 5 + seed * 1.7);
        pts.push(`${(cx + Math.cos(a) * r * w).toFixed(1)} ${(cy + Math.sin(a) * r * w * 0.8).toFixed(1)}`);
    }
    return `M${pts.join('L')}Z`;
}

const GROUPS = [
    { cx: 60, cy: 60, seed: 0.4 },
    { cx: 1560, cy: 960, seed: 2.1 },
].map((g) => ({ ...g, rings: Array.from({ length: 11 }, (_, i) => ({ d: ring(g.cx, g.cy, (i + 1) * 48, g.seed + (i + 1) * 0.18), accent: (i + 1) % 4 === 0 })) }));

export function LockArt() {
    return (
        <svg className="lock-art absolute inset-0 w-full h-full pointer-events-none select-none" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" aria-hidden focusable="false">
            {GROUPS.map((g, gi) => (
                <g key={gi} className="lock-drift" style={{ transformOrigin: `${g.cx}px ${g.cy}px`, animationDirection: gi ? 'reverse' : 'normal' }} fill="none" strokeWidth="1.4">
                    {g.rings.map((r, i) => (
                        <path key={i} d={r.d} stroke={r.accent ? '#f2603f' : 'var(--fg)'} strokeOpacity={r.accent ? 0.35 : 0.09} />
                    ))}
                </g>
            ))}
        </svg>
    );
}
