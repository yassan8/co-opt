import assert from 'node:assert/strict';
import { requirementConstraintResiduals, restoreSqpFeasibility } from '../optimization/sqp-feasibility.ts';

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

console.log('SQP equality, inequality and box-bound checks passed');
