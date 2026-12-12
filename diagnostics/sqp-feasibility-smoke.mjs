import assert from 'node:assert/strict';
import { boundedDifferenceStep, needsSqpRelinearization, requirementConstraintResiduals, restoreSqpFeasibility, solveBoxSqpStep } from '../optimization/sqp-feasibility.ts';

const band = ([x]) => [49.95 - x ** 2, x ** 2 - 50.05];
const jacobian = [[-15], [15]];
const bounds = [{ min: 6, max: 9 }];
for (const start of [6.8, Math.sqrt(50), 7.4]) {
    const point = await restoreSqpFeasibility([start], jacobian, [1], bounds, band);
    assert.ok(point && band(point).every(v => v <= 0));
}
const blocked = await restoreSqpFeasibility([2, 2], [[1, 1]], [1, 1],
    [{ min: 2 }, { min: 0 }], ([x, y]) => [x + y - 3]);
assert.ok(blocked && blocked[0] === 2 && blocked[1] >= 0 && blocked[1] <= 1);
assert.equal(await restoreSqpFeasibility([8], jacobian, [1], [{ min: 8 }], band), null);
assert.equal(await restoreSqpFeasibility([7], jacobian, [1], bounds, () => [NaN, 1]), null);

const equal = (x, target, tolerance = 0) => requirementConstraintResiduals('=', x, target, tolerance);
assert.ok(equal(4.6 + 1e-9, 4.6).some(c => c > 0));
assert.ok(equal(4.6 - 1e-9, 4.6).some(c => c > 0));
assert.ok(equal(4.6 + Number.EPSILON * 4, 4.6).every(c => c <= 0));
assert.ok(equal(3.1, 3, 0.2).every(c => c <= 0));
assert.ok(equal(2.7, 3, 0.2).some(c => c > 0));

// A box-clipped step must correct the inequality and the equality together.
const coupled = ([x, y]) => [x * x - 50.05, 49.95 - x * x, ...equal(x / y, 4.6)];
for (const point of [[7.7, 2], [6.6, 1]]) {
    const [x, y] = point;
    const slopes = [[2*x, 0], [-2*x, 0], [1/y, -x/y**2], [-1/y, x/y**2]];
    const fixed = await restoreSqpFeasibility(point, slopes, [10, 1], [{min: 6, max: 8}, {min: 1, max: 2}],
        coupled, new Set([2]));
    assert.ok(fixed && coupled(fixed).every(v => v <= 0));
}
assert.equal(await restoreSqpFeasibility([1], [[1], [-1]], [1], [{max: 1}], ([x]) => equal(x, 2), new Set([0])), null);

// The S3 thickness is just below its upper bound. Perturb into the box
// instead of evaluating a clipped probe and dividing by the requested step.
const thickness = 3.499999395306687;
const step = boundedDifferenceStep(thickness, 0.08, {min: 1.5, max: 3.5});
assert.ok(step < 0 && Math.abs(step + 0.08) < 1e-12);
assert.equal(boundedDifferenceStep(3, 1, {min: 3, max: 3}), 0);
assert.equal(boundedDifferenceStep(3, 1, {min: 3, max: 3.25}), 0.25);
assert.equal(boundedDifferenceStep(-24, 0.1, {min: -24, max: -20}), -23.9 + 24);
assert.equal(needsSqpRelinearization([2], [[1]], [-1], [1]), false);
assert.equal(needsSqpRelinearization([2], [[1]], [-1], [0.5]), true);

// The initial step preserves dx + dy = 0. Clamping x alone violates this;
// the second solve must also recompute y.
const equations = [[1,1]];
const rhs = [0];
const boxed = solveBoxSqpStep([2,2], [{max: 2.5}, {}], equations, rhs, [], (rows, offsets) => {
    if (rows.length === 1) return {dx: [2,-2]};
    assert.deepEqual(rows, [[1,1],[1,0]]);
    assert.deepEqual(offsets, [0,-0.5]);
    return {dx: [-offsets[1],offsets[1]]};
});
assert.deepEqual(boxed.dx, [0.5,-0.5]);
assert.deepEqual(equations, [[1,1]]);
assert.deepEqual(rhs, [0]);

// An interior start can cross only one end of a two-sided focal length range.
for (const sign of [-1,1]) {
    const step = solveBoxSqpStep([50], [{}], [], [], [
        {row: [1], offset: -0.05}, {row: [-1], offset: -0.05},
    ], (rows, offsets) => {
        if (!rows.length) return {dx: [sign]};
        assert.deepEqual(rows, [[sign]]);
        return {dx: [-offsets[0] / sign]};
    });
    assert.deepEqual(step.dx, [sign * 0.05]);
}
assert.equal(solveBoxSqpStep([0], [{}], [], [], [], () => null), null);

console.log('SQP equality, inequality and box-bound checks passed');
