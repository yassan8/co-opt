// Roundoff from evaluating the same physical target through different optical calculations.
export function equalityTolerance(target: number, tolerance: number): number {
    return tolerance + 32 * Number.EPSILON * Math.abs(target);
}
