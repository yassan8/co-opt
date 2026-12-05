import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { reflectiveGratingResponse as response, reflectionGratingAngles, validateGratingProfile } from '../analysis/grating-response.ts';
import { createReflectionGratingSetup, gratingSetupDocument } from '../analysis/grating-setups.ts';
import { buildHybridAssemblyFromConfiguration } from '../analysis/hybrid-design.ts';
import { runPortRoutedTrace } from '../analysis/port-routed-trace.ts';
import { buildNonSequentialTraceRequest } from '../analysis/nonsequential-trace.ts';
globalThis.window ??= {};
const { applyHybridDesignToConfiguration } = await import('../data/coherent-config-store.ts');
const close = (a, b, tolerance = 1e-10) => assert.ok(Math.abs(a - b) <= tolerance, `${a} != ${b} ±${tolerance}`);
const rect = { kind: 'rectangular', dutyCycle: 0.5, depthUm: 0.1625, blazeAngleDeg: 12, reflectivity: 1 };
close(response(rect, 650, 0, 600, 1).power, 0);
close(response(rect, 650, 1, 600, 1).power, 4 / Math.PI ** 2);
close(response(rect, 650, -1, 600, 1).power, 4 / Math.PI ** 2);
close(response(rect, 650, 2, 600, 1).power, 0);
close(response({ ...rect, depthUm: 0 }, 650, 0, 600, 1).power, 1);
close(response({ ...rect, depthUm: 0 }, 650, 1, 600, 1).power, 0);
// A phase-depth change affects the efficiency and complex phase, not the order direction.
assert.ok(response(rect, 1300, 1, 600, 1).power < 0.21);
assert.throws(() => validateGratingProfile({ ...rect, dutyCycle: 1 }), /duty/);
assert.throws(() => validateGratingProfile({ ...rect, reflectivity: 2 }), /reflectivity/);
assert.throws(() => response(rect, 650, 0.5, 600, 1), /Invalid/);
assert.throws(() => reflectionGratingAngles('littrow', 6000, 650, 1), /propagate/);
assert.throws(() => reflectionGratingAngles('littman', 600, 650, 1, 90), /propagate/);

// Independent midpoint integration of the complex screen over one period.
for (const profile of [rect, { ...rect, dutyCycle: 0.31, depthUm: 0.42, reflectivity: 0.8 }, { ...rect, kind: 'blazed', blazeAngleDeg: 11.2 }, { ...rect, kind: 'blazed', blazeAngleDeg: -8.3 }]) {
  for (const nm of [450, 650, 1000]) for (const m of [-2, -1, 0, 1, 2]) {
    const cosine = Math.cos(0.4), n = 1.1, samples = 20000;
    let re = 0, im = 0;
    for (let i = 0; i < samples; i++) {
      const u = (i + 0.5) / samples;
      const depth = profile.kind === 'rectangular' ? (u < profile.dutyCycle ? profile.depthUm : 0) : u * 1000 / 600 * Math.tan(profile.blazeAngleDeg * Math.PI / 180);
      const phase = 4 * Math.PI * n * depth * cosine / (nm * 1e-3) - 2 * Math.PI * m * u;
      re += Math.cos(phase) / samples; im += Math.sin(phase) / samples;
    }
    const actual = response(profile, nm, m, 600, cosine, n);
    close(actual.amplitudeRe, Math.sqrt(profile.reflectivity) * re, 1e-7);
    close(actual.amplitudeIm, Math.sqrt(profile.reflectivity) * im, 1e-7);
  }
  const power = Array.from({ length: 2001 }, (_, i) => response(profile, 650, i - 1000, 600, 1).power).reduce((a, b) => a + b, 0);
  assert.ok(power <= profile.reflectivity + 1e-10); close(power, profile.reflectivity, 0.001);
}

const options = { wavelengthNm: 650, densityLinesPerMm: 600, order: 1, profile: rect };
const traceOptions = { spatialSamples: 1, spectralFieldsOnly: true, renderRayLimit: 50 };
const examples = [];
for (const layout of ['littrow', 'littman']) for (const kind of ['rectangular', 'blazed']) {
  const angles = reflectionGratingAngles(layout, 600, 650, 1, 30);
  const profile = { ...rect, kind, blazeAngleDeg: reflectionGratingAngles('littrow', 600, 650, 1).incidenceAngleDeg };
  const config = createReflectionGratingSetup({ ...options, layout, profile });
  const result = await runPortRoutedTrace(config, traceOptions);
  const metric = result.routeMetrics[0];
  assert.equal(metric.valid, true, metric.failureReason); assert.equal(metric.reachedRays, 1);
  close(metric.oplMm, layout === 'littrow' ? 400 : 500, 1e-8);
  close(metric.centroidXmm, 0, 1e-8); close(metric.centroidYmm, 0, 1e-8);
  const first = response(profile, 650, 1, 600, Math.cos(angles.incidenceAngleDeg * Math.PI / 180));
  const second = response(profile, 650, 1, 600, Math.cos(angles.diffractionAngleDeg * Math.PI / 180));
  const expectedPower = 0.001 * 0.5 * 0.5 * first.power * (layout === 'littman' ? second.power : 1);
  close(metric.receivedPowerW, expectedPower, 1e-12);
  close(result.detectors[0].spectralFields[0].coatingPhaseRad, first.phaseRad + (layout === 'littman' ? second.phaseRad : 0));
  if (kind === 'blazed' && layout === 'littrow') close(first.power, 1);
  // Save/reload through the actual component-to-surface adapter, not just JSON cloning.
  const design = buildHybridAssemblyFromConfiguration(config);
  assert.throws(() => buildNonSequentialTraceRequest(design), /compiled Optical System routes/);
  applyHybridDesignToConfiguration(config, design);
  const reload = JSON.parse(JSON.stringify(config));
  assert.deepEqual(buildHybridAssemblyFromConfiguration(reload).components.find(c => c.id === 'grating').gratingProfile, profile);
  close((await runPortRoutedTrace(reload, traceOptions)).routeMetrics[0].receivedPowerW, expectedPower);
  // Geometry remains fixed when the source band is broadened.
  const broadband = createReflectionGratingSetup({ ...options, layout, profile, minWavelengthNm: 640, maxWavelengthNm: 660 });
  const broad = await runPortRoutedTrace(broadband, { ...traceOptions, spatialSamples: 9 });
  assert.equal(broad.routeMetrics[0].valid, true); assert.equal(broad.routeMetrics[0].reachedRays, broad.routeMetrics[0].launchedRays);
  assert.equal(new Set(broad.detectors[0].spectralFields.map(f => f.wavelengthNm)).size, 33);
  assert.ok(new Set(broad.detectors[0].spectralFields.map(f => f.pixelX.toFixed(5))).size > 9, 'broadband angular dispersion must not be realigned away');
  const invalid = structuredClone(config);
  invalid.opticalSurfaces.find(b => b.id === 'grating').parameters.spectralTransfer = { diffractionOrder: 1, points: [{ wavelengthNm: 600, efficiency: 0.8, phaseDeg: 0 }, { wavelengthNm: 700, efficiency: 0.8, phaseDeg: 0 }] };
  await assert.rejects(runPortRoutedTrace(invalid, traceOptions), /not both/);
  broadband.id = examples.length + 1; examples.push(broadband);
}
// Negative-order Littrow uses the opposite signed blaze and also returns to Camera.
const negative = createReflectionGratingSetup({ ...options, layout: 'littrow', order: -1, profile: { ...rect, kind: 'blazed', blazeAngleDeg: -reflectionGratingAngles('littrow', 600, 650, 1).incidenceAngleDeg } });
close((await runPortRoutedTrace(negative, traceOptions)).routeMetrics[0].receivedPowerW, 0.00025);
if (process.argv.includes('--write-examples')) writeFileSync('Examples/Reflection_Grating_Littrow_Littman.json', JSON.stringify(gratingSetupDocument(examples), null, 2) + '\n');
console.log(JSON.stringify({ ok: true, tests: 'scalar Fourier coefficients, energy, phase, fixed-pose broadband, Littrow single pass, Littman double pass, JSON/adapter round trip, invalid input, invalid routing mode', examples: examples.length }));
