import assert from 'node:assert/strict';
import { cloneOptimizeConfigWithLiveObjectRows, missingSpotInput } from '../src/app/optimize-run-config.ts';

const persisted = {
  activeConfigId: 'cfg-1',
  configurations: [
    {
      id: 'cfg-1',
      name: 'Config 1',
      object: [
        { id: 1, position: 'ImageHeight', yHeightAngle: 0 },
        { id: 2, position: 'ImageHeight', yHeightAngle: 21.6 },
      ],
    },
    {
      id: 'cfg-2',
      name: 'Config 2',
      object: [{ id: 1, position: 'Angle', yHeightAngle: 5 }],
    },
  ],
};

const liveRows = Array.from({ length: 11 }, (_, index) => ({
  id: index + 1,
  position: 'ImageHeight',
  xHeightAngle: 0,
  yHeightAngle: 2.16 * index,
}));

const synchronized = cloneOptimizeConfigWithLiveObjectRows(persisted, liveRows);

assert.notEqual(synchronized, persisted, 'configuration must be cloned');
assert.equal(synchronized.configurations[0].object.length, 11, 'all live Field rows must be retained');
assert.deepEqual(synchronized.configurations[0].object, liveRows);
assert.deepEqual(
  synchronized.configurations[1].object,
  persisted.configurations[1].object,
  'inactive configurations must not be changed',
);
assert.equal(persisted.configurations[0].object.length, 2, 'persisted input must not be mutated');

liveRows[0].yHeightAngle = 999;
assert.equal(
  synchronized.configurations[0].object[0].yHeightAngle,
  0,
  'live rows must be deeply cloned',
);

const unchangedForEmptyLiveTable = cloneOptimizeConfigWithLiveObjectRows(persisted, []);
assert.deepEqual(unchangedForEmptyLiveTable, persisted, 'an unavailable live table must not erase fields');

const selected = persisted.configurations[0];
selected.fieldSets = [{ id: 'default', rows: selected.object }, { id: 'new', rows: [] }];
selected.sourceSets = [{ id: 'visible', rows: [] }];
const wavelengths = [486.1327, 587.5618, 656.2725].map(nm => ({ wavelength: nm / 1000 }));
const run = cloneOptimizeConfigWithLiveObjectRows(persisted, liveRows, {
  fieldSetId: 'new', sourceSetId: 'visible', sourceRows: wavelengths,
});
const cfg = run.configurations[0];
assert.deepEqual(cfg.fieldSets[0].rows, selected.object);
assert.deepEqual(cfg.fieldSets[1].rows, liveRows);
assert.deepEqual(cfg.sourceSets[0].rows, wavelengths);
assert.deepEqual(cfg.source, wavelengths);
const spot = { id: 1, operand: 'SPOT_SIZE_ANNULAR', fieldScope: '8', wavelengthScope: '3' };
assert.equal(missingSpotInput([spot], run), null);
assert.equal(missingSpotInput([{ ...spot, wavelengthScope: '4' }], run).kind, 'wave');
assert.equal(missingSpotInput([spot], persisted).kind, 'field');
assert.equal(missingSpotInput([{ ...spot, enabled: false }], persisted), null);
console.log('PASS optimize Field preservation and selected analysis sets');
