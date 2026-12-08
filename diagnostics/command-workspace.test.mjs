import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCommands, readNumber, surfaceIndices, newLensDocument, planCommands, singletExample, CommandError } from '../src/commands/command-engine.ts';
const session = () => ({ surface: 1, radiusMode: true });
const fake = { resolveGlass: name => name.toUpperCase(), paraxial: doc => ({ focalLength: 50, imageDistance: 48, backFocalLength: 48, entrancePupilDiameter: Number(doc.rows.find(row => row.__commandStop)?.semidia || 5) * 2, exitPupilDiameter: 10 }) };
const run = (text, doc = newLensDocument(), state = session()) => planCommands(text, doc, state, fake);

test('coordinate breaks keep their own units and reject optical edits in an atomic batch', () => {
  const doc = newLensDocument();
  doc.rows.splice(1, 0, {surfType: 'Coordinate Break', decenterX: 1, decenterY: -2, tiltX: 5, order: 0});
  const listing = run('S1; SUR S1', doc).messages.join('\n');
  assert.match(listing, /偏心 XYZ \(1, -2, 0\) mm/);
  assert.match(listing, /傾き XYZ \(5, 0, 0\) °/);
  for (const cmd of ['THI 8', 'RDY S1..2 50', 'S1 40 5', 'STO S1', 'SPH S1']) {
    assert.throws(() => run('RDY S2 30\n' + cmd, doc), error => error.line === 2 && /座標変換/.test(error.message));
  }
  assert.equal(doc.rows[2].radius, 'INF');
});

test('quoted separators, comments, doubled quotes and physical line numbers', () => {
  const parsed = parseCommands("! header\nTIT 'a; b! c''s'; RDY S1 5 ! trailing\n# comment\nTHI S1 1");
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed[0].tokens, ['TIT', "a; b! c's"]);
  assert.equal(parsed[1].line, 2); assert.equal(parsed[2].line, 4);
  assert.throws(() => parseCommands("TIT 'unclosed\nRDY S1 20"), error => error instanceof CommandError && error.line === 1);
});
test('numeric grammar rejects expressions and normalizes infinity and scientific values', () => {
  assert.equal(readNumber('−1.2D-3'), -.0012);
  assert.equal(readNumber('1e11', true), 'INF');
  assert.equal(readNumber('INF', true), 'INF');
  assert.throws(() => readNumber('3*2')); assert.throws(() => readNumber('1e999'));
  assert.equal(run('RDY S1 0').document.rows[1].radius, 'INF');
  assert.equal(run('CUY S1 .02').document.rows[1].radius, 50);
});
test('batch is atomic including the session and the source document', () => {
  const doc = newLensDocument(), state = session(), before = structuredClone(doc);
  assert.throws(() => run('RDM NO\nRDY S1 40\nUNSUPPORTED X', doc, state), error => error.line === 3);
  assert.deepEqual(doc, before); assert.equal(state.radiusMode, true);
  assert.throws(() => run('RDY S1 40\nUNDO'), /単独/);
});
test('one wavelength syntax accepts both common scales and explicit units', () => {
  const micrometres = run('WL 0.4861327 0.5875618; REF 2; WTW 1 2');
  const nanometres = run('WL 486.1327 587.5618; REF 2; WTW 1 2');
  micrometres.document.source.forEach((row, i) => assert.ok(Math.abs(row.wavelength - nanometres.document.source[i].wavelength) < 1e-12));
  assert.equal(nanometres.document.source[1].primary, 'Primary Wavelength');
  const explicit = run('WL 50nm 10um 0.5875618µm 656.2725nm');
  assert.deepEqual(explicit.document.source.map(row => row.wavelength), [.05, 10, .5875618, .6562725]);
  assert.throws(() => run('WL 50'), /単位/); assert.throws(() => run('WL 10'), /単位/);
  assert.throws(() => run('WL 0'), /波長/); assert.throws(() => run('REF 1.5'), /整数/); assert.throws(() => run('WTW -1'), /重み/);
  assert.throws(() => run('MODE CODEV'), /統一/);
});
test('surface ranges shift data and preserve object and image boundaries', () => {
  const plan = run('INS S2..4; RDY S2..4 30; THI S3 2; DEL S2');
  assert.equal(plan.document.rows.length, 5); assert.equal(plan.document.rows[2].thickness, 2);
  assert.deepEqual(surfaceIndices('S1..SI', plan.document), [1,2,3,4]);
  assert.throws(() => run('DEL SO'), /物面/); assert.throws(() => run('DEL SI'), /像面/);
  assert.throws(() => run('RDY S2..1 4'), /範囲/); assert.throws(() => run('INS S0'), /物面/);
});
test('surface shorthand, curvature mode, asphere orders and sphere reset', () => {
  const plan = run('INS S2; RDM NO; S1 .02 5 N-BK7; A S1 1e-8; B S1 2e-10; J S1 3e-20; K S1 -1');
  assert.equal(plan.document.rows[1].radius, 50);
  assert.equal(plan.document.rows[1].coef1, 1e-8); assert.equal(plan.document.rows[1].coef2, 2e-10); assert.equal(plan.document.rows[1].coef9, 3e-20);
  const reset = run('SPH S1', plan.document).document.rows[1];
  assert.equal(reset.conic, 0); assert.equal(reset.coef1, 0); assert.equal(reset.surfType, 'Spherical');
});
test('extra arguments, unsupported solves, invalid aperture and macro statements fail', () => {
  for (const input of ['RDY S1 2 ignored', 'VIE XZ', 'STO SO', 'CIR S1 -1', 'THI S1 HMY 2', 'INS Z2', 'FOR ^i 1 3', 'DDM I']) assert.throws(() => run(input));
});
test('field axis updates preserve the other axis at matching positions', () => {
  const doc = run('YAN 0 5 10; XAN 1 2 3').document;
  assert.deepEqual(doc.fields.map(row => row.yHeightAngle), [0,5,10]);
  assert.deepEqual(doc.fields.map(row => row.xHeightAngle), [1,2,3]);
  assert.ok(doc.fields.every(row => row.position === 'Angle'));
});
test('analysis commands run immediately and GO shares the same analysis context', () => {
  const view = run('VIE'); assert.equal(view.actions[0].value, 'render');
  assert.equal(run('GO', view.document, view.session).actions[0].value, 'render');
  assert.equal(run('VIE;GO').actions.length, 1);
  assert.equal(run('SPO').actions[0].value, 'spot-diagram');
});
test('focus stays active across geometry edits and a numeric final thickness releases it', () => {
  const plan = run('INS S2; PIM'); assert.equal(plan.document.rows[2].thickness, 48);
  assert.equal(plan.document.rows[2].__commandParaxialFocus, true);
  const manual = run('THI S2 60',plan.document); assert.equal(manual.document.rows[2].thickness, 60);
  assert.equal(manual.document.rows[2].__commandParaxialFocus, undefined);
});

class Storage { map = new Map(); getItem(key) { return this.map.get(key) ?? null; } setItem(key,value) { this.map.set(key,String(value)); } removeItem(key) { this.map.delete(key); } clear() { this.map.clear(); } }
globalThis.window = globalThis;
globalThis.localStorage = new Storage();
globalThis.document = { getElementById: () => null, querySelectorAll: () => [], addEventListener() {} };
const events = new EventTarget(); globalThis.addEventListener = events.addEventListener.bind(events); globalThis.dispatchEvent = events.dispatchEvent.bind(events);
const { browserCommandServices, toTracingRows, readCommandDocument, commitCommandPlan } = await import('../src/commands/browser-command-host.ts');
const { saveSystemConfigurations, loadSystemConfigurations } = await import('../data/table-configuration.ts');
const { calculateGlassRefractiveIndex, getGlassDataWithSellmeier } = await import('../data/glass.ts');

test('real singlet EFL matches the thick lens equation and a curved stop retains power', async () => {
  const plan = planCommands(singletExample(), newLensDocument(), session(), browserCommandServices);
  const data = browserCommandServices.paraxial(plan.document);
  const n = calculateGlassRefractiveIndex(getGlassDataWithSellmeier('N-BK7'), .5875618);
  const expected = 1 / ((n - 1) * (1/50 - 1/-50 + (n - 1) * 5 / (n * 50 * -50)));
  assert.ok(Math.abs(data.focalLength - expected) < 1e-7, `EFL ${data.focalLength}, expected ${expected}`);
  assert.ok(Math.abs(data.entrancePupilDiameter - 20) < 1e-7);
  assert.ok(Math.abs(plan.document.rows[2].thickness - data.imageDistance) < 1e-7);
  const physical = toTracingRows(plan.document);
  assert.equal(physical.filter(row => row['object type'] === 'Stop').length, 1);
  assert.equal(physical[2].radius, 50);
});
test('new command design persists surfaces, wavelengths and comments alongside existing configurations', async () => {
  const before = { configurations: [{ id: 1, name: 'Original', schemaVersion:'0.2', opticalSubsystems:[{id:"sequential",source:"rows",rows:newLensDocument().rows}], source:newLensDocument().source, object:newLensDocument().fields, systemData:{}, metadata:{ created:'', modified:'', locked:false } }], activeConfigId:1, meritFunction:[], systemRequirements:[], optimizationRules:{} };
  saveSystemConfigurations(before);
  let undoCommand;
  globalThis.undoHistory = { isExecuting:false, record: command => { undoCommand=command; } };
  const original=readCommandDocument();
  const plan = planCommands(singletExample()+"\nSLB S1 'Front; lens!'", original.document, session(), browserCommandServices);
  await commitCommandPlan(plan,original.configId);
  const saved=readCommandDocument();
  assert.equal(saved.document.rows.length, 4); assert.equal(saved.document.rows[1].comment,'Front; lens!');
  assert.equal(saved.document.source.length, 3); assert.equal(saved.document.source[1].wavelength,.5875618);
  assert.equal(saved.document.rows[1].__commandStop,true); assert.equal(saved.owned,true);
  assert.equal(loadSystemConfigurations().configurations.length,2);
  assert.ok(undoCommand); await undoCommand.undo();
  assert.equal(readCommandDocument().configId,'1'); assert.equal(loadSystemConfigurations().configurations.length,1);
  await undoCommand.execute(); assert.equal(readCommandDocument().document.title,'BK7 singlet');
});
test('LEN aliases and PIM yes/no share a single command syntax', () => {
  assert.equal(run('LEN').newLens,true);
  assert.equal(run('LEN NEW').newLens,true);
  const focused=run('LEN; INS S2; PIM YES');
  assert.equal(focused.document.rows[2].__commandParaxialFocus,true);
  const released=run('PIM NO',focused.document);
  assert.equal(released.document.rows[2].__commandParaxialFocus,undefined);
  assert.equal(released.document.rows[2].thickness,48);
});

test('EVAL validates an operand before committing edits and preserves named arguments', () => {
  const doc = newLensDocument();
  const plan = input => planCommands(input, doc, session(), browserCommandServices);
  const evaluated = plan('eval efl PARAM3=Y param1=1');
  assert.equal(evaluated.changed, false);
  assert.deepEqual(evaluated.actions, [{ kind: 'evaluate', operand: 'EFL', parameters: { param3: 'Y', param1: '1' } }]);
  for (const invalid of ['EVAL missing', 'EVAL EFL param4=X', 'EVAL EFL param1=1 param1=2', 'EVAL REQMATH']) {
    assert.throws(() => plan('RDY S1 20\n' + invalid), error => error instanceof CommandError && error.line === 2);
  }
});

test('ANALYSIS and GO open the same menu entry and validate its identifier', () => {
  const start = run('analysis through-focus-mtf');
  assert.equal(start.changed, false);
  assert.deepEqual(start.actions, [{ kind: 'analysis', value: 'through-focus-mtf' }]);
  assert.deepEqual(run('GO', start.document, start.session).actions, start.actions);
  assert.match(run('HELP ANALYSIS').messages.join(' '), /through-focus-mtf/);
  assert.throws(() => run('ANALYSIS typo'), CommandError);
  assert.throws(() => run('ANALYSIS mtf typo'), CommandError);
});

test('an explicitly sized physical stop survives a later command without changing clear aperture', async () => {
  const system=loadSystemConfigurations();
  const cfg=system.configurations.find(c=>String(c.id)===String(system.activeConfigId));
  delete cfg.systemData.entrancePupilDiameterMm;
  cfg.opticalSubsystems.find(g=>g.id==='sequential').rows.find(row=>row.__commandStop).__commandStopSemidia=12;
  saveSystemConfigurations(system);
  const before=readCommandDocument();
  assert.equal(before.document.rows[1].__commandStopSemidia,12);
  assert.equal(before.document.systemData.entrancePupilDiameterMm,undefined);
  const clearRadius=before.document.rows[1].semidia;
  const plan=planCommands('RDY S1 65',before.document,session(),browserCommandServices);
  await commitCommandPlan(plan,before.configId);
  const after=readCommandDocument();
  assert.equal(after.document.rows[1].__commandStopSemidia,12);
  assert.equal(after.document.rows[1].semidia,clearRadius);
  assert.ok(Math.abs(browserCommandServices.paraxial(after.document).entrancePupilDiameter-24)<1e-7);
});

test('surface-first notation is atomic and preserves numeric shorthand and surface ranges', () => {
  const doc = run('S2 INS; s1 rdy 1000; S1..S2 THI 5; SO THI INF; S2 50 6 AIR; S2 STO').document;
  assert.equal(doc.rows[1].radius,1000); assert.equal(doc.rows[1].thickness,5);
  assert.equal(doc.rows[2].thickness,6); assert.equal(doc.rows[2].__commandStop,true);
  assert.deepEqual(run('S1..2 FLIP',doc).actions,[{kind:'flip',first:1,last:2}]);
  for (const cmd of ['S1 A1 1', 'S1 AODD 4 1', 'S1 AEVEN 3 1', 'S1 AEVEN 0 1', 'S1 AEVEN 4 x', 'S1 WL 500nm']) {
    assert.throws(()=>run('S1 RDY 9; '+cmd,doc)); assert.equal(doc.rows[1].radius,1000);
  }
});

test('commanded even orders match the analytic sag, intersection, normal and vertex curvature', async () => {
  const { asphericSurfaceZ, asphericSagDerivative } = await import('../optical/surface-math.ts');
  const { asphericSag, intersectAsphericSurface, intersectAsphericSurfaceBatch, surfaceNormal } = await import('../raytracing/core/ray-tracing.ts');
  const { getSafeRadius } = await import('../raytracing/core/ray-paraxial.ts');
  for (const radius of ['INF','1000']) {
    const doc=run('S1 RDY '+radius+'; S1 K -1; S1 A2 0.01; S1 A4 -1e-5; S1 AEVEN 6 2e-8; S1 A24 1e-24').document;
    const row=doc.rows[1], base=radius==='INF'?0:1/1000, r=2;
    const sag=(base/2+0.01)*r**2-1e-5*r**4+2e-8*r**6+1e-24*r**24;
    const slope=(base+0.02)*r-4e-5*r**3+12e-8*r**5+24e-24*r**23;
    const ray={pos:{x:r,y:0,z:-5},dir:{x:0,y:0,z:1}};
    for (const z of [asphericSurfaceZ(r,row),asphericSag(r,row),intersectAsphericSurface(ray,row)?.z,intersectAsphericSurfaceBatch([ray],row)[0]?.z]) {
      assert.ok(Math.abs(z-sag)<1e-9, 'sag or ray intersection '+z+' vs '+sag);
    }
    assert.ok(Math.abs(asphericSagDerivative(r,row)-slope)<1e-12);
    const n=surfaceNormal({x:r,y:0,z:sag},row);
    assert.ok(Math.abs(-n.x/n.z-slope)<1e-12);
    assert.ok(Math.abs(1/getSafeRadius(row)-(base+0.02))<1e-12);
    const cleared=run('S1 SPH',doc).document.rows[1]; assert.equal(cleared.coef0,0); assert.equal(cleared.higherEven,undefined);
  }
});

test('odd asphere commands keep physical orders across ranges, readback, K and shape changes', async () => {
  const {asphericSag, intersectAsphericSurface} = await import('../raytracing/core/ray-tracing.ts');
  const {asphericSagDerivative} = await import('../optical/surface-math.ts');
  for (const radius of ['INF','1000']) {
    const doc=run('S2 INS; S1..2 RDY '+radius+'; S1..2 A3 1e-6; s1 aOdD 5 2e-9; S1 AODD 23 1e-12; S1 K -1').document;
    const row=doc.rows[1];
    assert.equal(row.surfType,'Aspheric odd');
    assert.equal(doc.rows[2].coef1,1e-6); assert.equal(row.coef2,2e-9);
    const output=run('S1 SUR',doc).messages.join('\n');
    assert.match(output,/A3=0.000001\s+A5=2e-9\s+A23=1e-12/);
    const r=2, c=radius==='INF'?0:0.001;
    const sag=c*r*r/2+1e-6*r**3+2e-9*r**5+1e-12*r**23;
    assert.ok(Math.abs(asphericSag(r,row,'odd')-sag)<1e-12);
    assert.ok(Math.abs(asphericSagDerivative(r,row,'odd')-(c*r+3e-6*r**2+1e-8*r**4+23e-12*r**22))<1e-12);
    const hit=intersectAsphericSurface({pos:{x:r,y:0,z:-5},dir:{x:0,y:0,z:1}},row,'odd');
    assert.ok(Math.abs(hit.z-sag)<1e-9);
    for(const cmd of ['S1 A4 1','S1 AEVEN 3 1','S1 AOdd 4 1','S1 AOdd 1 1','S1 AOdd 3.5 1']) assert.throws(()=>run(cmd,doc));
    const cleared=run('S1 SPH; S1 A4 1e-8',doc).document.rows[1];
    assert.equal(cleared.surfType,'Aspheric even');assert.equal(cleared.higherOdd,undefined);
    assert.throws(()=>run('S1 A4 1; S1 A5 2'));
  }
});
