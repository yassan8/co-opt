import assert from 'node:assert/strict';
import {
  getOptimizedResultApplySnapshots,
  injectActiveOpticalRows,
  selectCanonicalOptimizedRows,
} from '../src/app/optimized-result-sync.ts';

const snapshot = {
  activeConfigId: 'wide',
  configurations: [{
    id: 'wide',
    opticalSubsystems: [{ id:'sequential', source:'rows', rows:[{id:0, configurationSurfaceId:'lens-front', radius:42}] }],
    opticalSystem: [{ radius: 100 }],
  }],
};
const staleDirectRows = [{ radius: 200 }];
const canonicalRows = selectCanonicalOptimizedRows(
  snapshot,
  staleDirectRows,
);

assert.deepEqual(canonicalRows.map(row=>row.radius), [42]);
const injected = injectActiveOpticalRows(snapshot, canonicalRows);
assert.deepEqual(injected.configurations[0].opticalSystem, canonicalRows);
assert.deepEqual(snapshot.configurations[0].opticalSystem, [{ radius: 100 }]);

const received = getOptimizedResultApplySnapshots({
  rows: canonicalRows,
  afterConfigSnapshot: snapshot,
  afterRowsSnapshot: staleDirectRows,
});
assert.deepEqual(received.afterConfig.configurations[0].opticalSubsystems, snapshot.configurations[0].opticalSubsystems);
assert.deepEqual(received.afterConfig.configurations[0].opticalSystem, canonicalRows);
assert.deepEqual(received.afterRows, staleDirectRows);

console.log('optimized result sync smoke: PASS');