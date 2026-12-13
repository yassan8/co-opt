/** Sampling of the sequential layout only. Analysis grids have their own weights and scale. */
export type LayoutPupilPattern = 'cross' | 'annular' | 'grid';
export type AreaPattern = Exclude<LayoutPupilPattern, 'cross'>;

export function layoutPupilOffsets(pattern: AreaPattern, requested: number, radius: number) {
    const points = [{ offsetU: 0, offsetV: 0 }];
    if (requested <= 1) return points;

    if (pattern === 'annular') {
        // A complete set of k rings contains 1 + 8(1 + ... + k) = (2k+1)^2 rays.
        const rings = Math.max(1, Math.round((Math.sqrt(requested) - 1) / 2));
        for (let ring = 1; ring <= rings; ring++) {
            const r = radius * ring / rings;
            const n = 8 * ring;
            for (let j = 0; j < n; j++) {
                const theta = 2 * Math.PI * j / n;
                points.push({
                    offsetU: j % (n/2) === n/4 ? 0 : r * Math.cos(theta),
                    offsetV: j % (n/2) === 0 ? 0 : r * Math.sin(theta),
                });
            }
        }
    } else {
        // Clip a centered square lattice to a disk. Include the first diagonals
        // even at low density, then scale the outermost complete shell to the rim.
        const limit = Math.max(2, Math.round(requested / Math.PI));
        const half = Math.floor(Math.sqrt(limit));
        let outer = 0;
        for (let y = -half; y <= half; y++) {
            for (let x = -half; x <= half; x++) {
                const d2 = x*x + y*y;
                if (!d2 || d2 > limit) continue;
                outer = Math.max(outer, d2);
                points.push({ offsetU: x, offsetV: y });
            }
        }
        const step = radius / Math.sqrt(outer);
        for (const p of points) {
            p.offsetU *= step;
            p.offsetV *= step;
        }
    }
    return points;
}
