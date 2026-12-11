import assert from 'node:assert/strict';
import { restoreSqpFeasibility } from '../optimization/sqp-feasibility.ts';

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
console.log('SQP nonlinear constraint and box-bound checks passed');
