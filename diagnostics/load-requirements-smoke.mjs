import assert from 'node:assert/strict';
import { isCurrentProject } from '../data/project-format.ts';

const config = { id: 1, opticalSubsystems: [{id:'sequential', source:'rows', rows:[{id:0},{id:1}]}] };
const system = { configurations: [config], activeConfigId: 1 };
assert.ok(isCurrentProject({ configurations: system, systemRequirements: [{ id: 1, operand: 'EFFL' }] }));
assert.equal(isCurrentProject({configurations: {...system, configurations:[{id:1, blocks:[{blockId:'obsolete'}]}]}}), false);
assert.equal(isCurrentProject([config]), false);
assert.equal(isCurrentProject({systemConfigSnapshot: system}), false);
assert.equal(isCurrentProject({configurations: {...system, activeConfigId: 2}}), false);
