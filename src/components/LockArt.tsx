'use client';

/**
 * Quiet contour lines behind the unlock and setup screens, like a map: rings around two
 * points just off the top-left and bottom-right corners, so the middle stays clear for
 * the form. Every fourth line is in the logo colour. Purely decorative.
 */

function ring(cx: number, cy: number, r: number, seed: number) {
    const n = 48;
    const pts: [number, number][] = [];
    for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const w = 1 + 0.12 * Math.sin(a * 3 + seed) + 0.07 * Math.sin(a * 5 + seed * 1.7);
        pts.push([cx + Math.cos(a) * r * w, cy + Math.sin(a) * r * w * 0.8]);
    }
    // Closed Catmull-Rom spline through the points, as cubic Béziers, so the line is smooth
    const f = (v: number) => v.toFixed(1);
    let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
    for (let i = 0; i < n; i++) {
        const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
        d += `C${f(p1[0] + (p2[0] - p0[0]) / 6)} ${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)} ${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])} ${f(p2[1])}`;
    }
    return d + 'Z';
}

const GROUPS = [
    { cx: 60, cy: 60, seed: 0.4 },
    { cx: 1560, cy: 960, seed: 2.1 },
].map((g) => ({ ...g, rings: Array.from({ length: 11 }, (_, i) => ({ d: ring(g.cx, g.cy, (i + 1) * 48, g.seed + (i + 1) * 0.18), accent: (i + 1) % 4 === 0 })) }));

export function LockArt() {
    return (
        <svg className="lock-art absolute inset-0 w-full h-full pointer-events-none select-none" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" aria-hidden focusable="false">
            {GROUPS.map((g, gi) => (
                <g key={gi} className="lock-drift" style={{ transformOrigin: `${g.cx}px ${g.cy}px`, animationDirection: gi ? 'reverse' : 'normal' }} fill="none" strokeWidth="1.4" strokeLinejoin="round" shapeRendering="geometricPrecision">
                    {g.rings.map((r, i) => (
                        <path key={i} d={r.d} stroke={r.accent ? '#f2603f' : 'var(--fg)'} strokeOpacity={r.accent ? 0.35 : 0.09} />
                    ))}
                </g>
            ))}
        </svg>
    );
}
