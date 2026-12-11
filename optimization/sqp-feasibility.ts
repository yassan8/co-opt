type Bounds = { min?: number | null; max?: number | null } | undefined;

// A box-clipped SQP step can violate nonlinear limits even when its linear model is feasible.
// Correct along the scaled constraint normal and re-evaluate the real constraints at every step.
export async function restoreSqpFeasibility(
    trial: number[], jacobian: number[][], scales: number[], bounds: Bounds[],
    evaluate: (x: number[]) => Promise<number[]>,
): Promise<number[] | null> {
    let point = trial;
    let previous: { index: number; violation: number; distance: number } | undefined;
    for (let pass = 0; pass <= 12; pass++) {
        const residuals = await evaluate(point);
        if (!residuals.length || residuals.length !== jacobian.length || !residuals.every(Number.isFinite)) return null;
        const violation = Math.max(...residuals);
        if (violation <= 0) return point;
        if (pass === 12) break;
        const index = residuals.indexOf(violation);
        const gradient = jacobian[index];
        const normal = gradient.map((slope, i) => {
            const { min, max } = bounds[i] ?? {};
            if ((min != null && point[i] <= min && slope > 0) ||
                (max != null && point[i] >= max && slope < 0)) return 0;
            return slope * scales[i] ** 2;
        });
        const normSquared = normal.reduce((sum, v, i) => sum + v * gradient[i], 0);
        if (!(normSquared > 0) || !Number.isFinite(normSquared)) return null;
        // Re-estimate the slope along successive corrections when the base Jacobian is stale.
        const gain = previous?.index === index && previous.violation > violation
            ? Math.min(2, previous.distance / (previous.violation - violation)) : 1;
        const distance = violation * gain * 1.01 + Number.EPSILON;
        previous = { index, violation, distance };
        const next = point.map((v, i) => Math.min(bounds[i]?.max ?? Infinity,
            Math.max(bounds[i]?.min ?? -Infinity, v - distance * normal[i] / normSquared)));
        if (next.every((v, i) => v === point[i])) break;
        point = next;
    }
    return null;
}
