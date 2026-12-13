import assert from 'node:assert/strict';
import { sourceSpectrum, parseSourceSpectrum, withSourceSpectrum, spectralTransferAt, validateSpectralTransfer, transformLimitedHeightFwhmUm } from '../analysis/broadband-spectrum.ts';
import { broadbandSamplingReport, compareBroadbandRuns } from '../analysis/broadband-sampling.ts';
import { buildHybridAssemblyFromConfiguration, createPhysicalSurface } from '../analysis/hybrid-design.ts';
import { runPortRoutedTrace } from '../analysis/port-routed-trace.ts';
import { quantumEfficiency, synthesizeDetectorLinearOpdCameraRaster, convolveDetectorFieldsWithCoherentPsf } from '../analysis/detector-signal.ts';
import { createGenericCoherentAssemblyDesign, reconstructSurfaceFromDetectorSignal } from '../analysis/coherent-assembly.ts';
import { buildNonSequentialTraceRequest } from '../analysis/nonsequential-trace.ts';
// Persistence adapter is browser-owned, but its pure mapping is tested without an app session.
globalThis.window ??= {};
const { applyHybridDesignToConfiguration } = await import('../data/coherent-config-store.ts');

const close = (a, b, tolerance = 1e-10) => assert.ok(Math.abs(a - b) < tolerance, `${a} ≠ ${b} (tolerance ${tolerance})`);
const source = { kind: 'supercontinuum', centerWavelengthNm: 600, minWavelengthNm: 450, maxWavelengthNm: 1000, bandwidthFwhmNm: 200, spectralSamples: 65, totalPowerW: 1 };
// Preserve the old Gaussian/equal-point calculation exactly for existing configurations.
const points = sourceSpectrum(source);
const weights = points.map((p,i) => Math.exp(-4 * Math.log(2) * ((p.wavelengthNm - 600) / 200) ** 2) * (i === 0 || i === points.length - 1 ? 0.5 : 1));
const total = weights.reduce((a,b)=>a+b,0);
points.forEach((p,i)=>close(p.powerFraction, weights[i]/total, 1e-15));
assert.equal(sourceSpectrum({ ...source, spectralSamples: 999 }).length, 999);
const measuredSource = withSourceSpectrum({ ...source, numericalAperture: 0.1 }, parseSourceSpectrum('wavelength_nm,density\n640,1\n460,0.5'));
assert.equal(measuredSource.minWavelengthNm, 460); assert.equal(measuredSource.maxWavelengthNm, 640);
assert.equal(measuredSource.totalPowerW, 1); assert.equal(measuredSource.numericalAperture, 0.1);

// Independent integral: a flat per-nm spectrum has mean wavelength (a+b)/2,
// irrespective of lambda or reciprocal-lambda quadrature.
for (const spectralIntegration of ['wavelength', 'wavenumber']) {
  const points = sourceSpectrum({ ...source, spectralShape: 'flat', spectralIntegration, spectralSamples: 4097 });
  close(points.reduce((s, p) => s + p.powerFraction, 0), 1);
  close(points.reduce((s, p) => s + p.powerFraction * p.wavelengthNm, 0), 725, 0.0001);
}
const tableSource = { ...source, spectralIntegration: 'wavelength', spectralShape: 'csv', spectrumCsv: [{ wavelengthNm: 450, powerWPerNm: 1 }, { wavelengthNm: 1000, powerWPerNm: 3 }] };
const tableSpectrum = sourceSpectrum(tableSource);
close(tableSpectrum.at(-1).powerFraction / tableSpectrum[0].powerFraction, 3);
assert.throws(() => sourceSpectrum({ ...tableSource, spectrumCsv: [] }), /two wavelength/);
assert.throws(() => sourceSpectrum({ ...tableSource, spectrumCsv: [{ wavelengthNm: 450, powerWPerNm: -1 }, { wavelengthNm: 1000, powerWPerNm: 2 }] }), /negative/);
assert.throws(() => sourceSpectrum({ ...tableSource, maxWavelengthNm: 2400 }), /complete/);
assert.throws(() => sourceSpectrum({ ...tableSource, spectralSamples: 5000 }), /4097/);
const transfer = { points: [{ wavelengthNm: 450, efficiency: 0.25, phaseDeg: 90 }, { wavelengthNm: 1000, efficiency: 0.25, phaseDeg: 90 }], provenance: 'synthetic test' };
validateSpectralTransfer(transfer);
assert.equal(spectralTransferAt(transfer, 400).power, 0);
close(spectralTransferAt(transfer, 600).phaseRad, Math.PI / 2);
assert.throws(() => validateSpectralTransfer({ points: [{ wavelengthNm: 500, efficiency: 1.1, phaseDeg: 0 }, { wavelengthNm: 600, efficiency: 1, phaseDeg: 0 }] }), /between 0 and 1/);

function physical(type, id, parameters) { const b = createPhysicalSurface(type, id); Object.assign(b.parameters, parameters); return b; }
function fixture(type = 'NDFilter') {
  const reflect = type === 'ReflectionGrating';
  const opticalSurfaces = [physical('BroadbandSource', 'source', { ...tableSource, positionZmm: -21, depthMm: 2, beamDiameterMm: 0.01, divergenceDeg: 0, spectralSamples: 9 }),
    physical(type, 'part', { positionZmm: 20, widthMm: 10, heightMm: 10, depthMm: 1, substrateMaterial: 'AIR', transmission: 1, efficiency: 1, order: 0, allowedOrders: [0], grooveDensityLinesPerMm: 600, delayModel: 'diffractive-phase' }),
    physical('AreaDetector', 'camera', { positionZmm: reflect ? -100 : 100, frontOnly: false, pixelCountX: 16, pixelCountY: 16, pixelPitchUm: 1000, quantumEfficiencyCurve: [{ wavelengthNm: 450, value: 0.2 }, { wavelengthNm: 1000, value: 0.4 }], quantumEfficiencyOutside: 'zero' })];
  const connections = [{ id: 'a', from: { surfaceId: 'source', portId: 'emit' }, to: { surfaceId: 'part', portId: reflect ? 'incident' : 'in' }, autoPlace: false }, { id: 'b', from: { surfaceId: 'part', portId: reflect ? 'order0' : 'out' }, to: { surfaceId: 'camera', portId: 'detect' }, autoPlace: false }];
  return { id: 1, name: 'Broadband numeric verification', assemblyRoutingMode: 'engineered-paths', opticalSurfaces, opticalSubsystems: [], designConnections: connections,
    portRoutes: [{ id: 'route', label: 'test', sourceId: 'source', detectorId: 'camera', steps: connections.map(c => ({ connectionId: c.id, direction: 'forward' })) }], routeSets: [{ id: 'set', detectorId: 'camera', routeIds: ['route'] }] };
}
const runOptions = { spatialSamples: 1, spectralFieldsOnly: true, renderRayLimit: 0 };
for (const type of ['NDFilter', 'ReflectionGrating']) {
  const config = fixture(type);
  const plain = await runPortRoutedTrace(config, runOptions);
  assert.equal(plain.routeMetrics[0].valid, true, plain.routeMetrics[0].failureReason);
  config.opticalSurfaces[1].parameters.spectralTransfer = transfer;
  const changed = await runPortRoutedTrace(config, runOptions);
  const a = plain.detectors[0].spectralFields, b = changed.detectors[0].spectralFields;
  assert.equal(a.length, 9); assert.equal(b.length, 9);
  a.forEach((p, i) => { close(Math.hypot(b[i].fieldRe, b[i].fieldIm) / Math.hypot(p.fieldRe, p.fieldIm), 0.5); close(b[i].fieldRe, -0.5 * p.fieldIm, 1e-8); close(b[i].fieldIm, 0.5 * p.fieldRe, 1e-8); close(b[i].coatingPhaseRad, Math.PI / 2); });
  const design = buildHybridAssemblyFromConfiguration(config);
  close(quantumEfficiency(design.detector, 450), 0.2); close(quantumEfficiency(design.detector, 1000), 0.4); close(quantumEfficiency(design.detector, 1100), 0);
  const roundTrip = structuredClone(config); applyHybridDesignToConfiguration(roundTrip, design);
  const reloaded = buildHybridAssemblyFromConfiguration(JSON.parse(JSON.stringify(roundTrip)));
  assert.deepEqual(reloaded.source.spectrumCsv, design.source.spectrumCsv);
  assert.equal(reloaded.source.spectralIntegration, 'wavelength');
  assert.deepEqual(reloaded.detector.quantumEfficiency, design.detector.quantumEfficiency);
  assert.deepEqual(reloaded.components.find(c => c.id === 'part').spectralTransfer, transfer);
  if (type === 'ReflectionGrating') {
    design.components.find(c => c.id === 'part').metadata.gratingModelName = 'Configurable test grating';
    design.components.find(c => c.id === 'part').metadata.grooveDensityLinesPerMm = 300;
    design.grating.grooveDensityLinesPerMm = 300;
    applyHybridDesignToConfiguration(roundTrip, design);
    const gratingReloaded = buildHybridAssemblyFromConfiguration(roundTrip);
    assert.equal(gratingReloaded.grating.grooveDensityLinesPerMm, 300);
    assert.equal(gratingReloaded.components.find(c => c.id === 'part').metadata.gratingModelName, 'Configurable test grating');
    config.opticalSurfaces[1].parameters.spectralTransfer = { ...transfer, diffractionOrder: 1 };
    await assert.rejects(runPortRoutedTrace(config, runOptions), /path uses diffraction order 0.*table is for order 1/);
  }
  const detectorSignal = convolveDetectorFieldsWithCoherentPsf({ spectralFields: b, width: 16, height: 16, detector: design.detector, spectralPsf: [], inputPlane: 'detector' });
  assert.ok(detectorSignal.signal.integratedPowerW > 0);
}
// A known 0.25 power efficiency gives a 0.5 field/cross-term, not 0.25.
close(Math.sqrt(1 * spectralTransferAt(transfer, 600).power), 0.5);
const overloaded = fixture(); overloaded.opticalSurfaces[0].parameters.spectralSamples = 4097;
await assert.rejects(runPortRoutedTrace(overloaded, { spatialSamples: 4096 }), /limit 1,000,000/);
// A single selected wavelength is independent of the full source grid.
const selectedLine = await runPortRoutedTrace(overloaded, { ...runOptions, spectralLineIndex: 0, spatialSamples: 256 });
assert.equal(selectedLine.routeMetrics[0].valid, true);
assert.ok(selectedLine.detectors[0].spectralFields.length > 0);

const camera = { pixelCountX: 1246, pixelCountY: 1024, pixelPitchUm: 10, bitDepth: 8, responsivity: 1, quantumEfficiency: [{ wavelengthNm: 550, value: 0.42 }], measurementHeightRangeMm: 1, targetHeightResolutionUm: 6 };
assert.equal(camera.pixelCountX, 1246); assert.equal(camera.pixelCountY, 1024); assert.equal(camera.bitDepth, 8);
close(camera.quantumEfficiency[0].value, 0.42);
const wideSynthetic = { ...source, minWavelengthNm: 450, maxWavelengthNm: 2200, centerWavelengthNm: 1300,
  spectralShape: 'flat', spectralIntegration: 'wavenumber', spectralSamples: 129 };
const coarseReport = broadbandSamplingReport(wideSynthetic, camera, 0.1953125);
assert.equal(coarseReport.spectralPass, false); assert.equal(coarseReport.carrierPass, false);
assert.ok(coarseReport.minimumUniformKSamples > 3500);
const fineReport = broadbandSamplingReport({ ...wideSynthetic, spectralSamples: 4097 }, camera, 0.1953125);
assert.equal(fineReport.spectralPass, true); // Still NOT a 1 mm Camera certification: carrier fails.

// Independently generate paired fields. A coating phase proportional to 1/lambda
// must move the delay ridge; efficiency alone must not move an ideal balanced peak.
const generic = createGenericCoherentAssemblyDesign();
const legacyTableDesign = structuredClone(generic);
legacyTableDesign.source.spectralShape = 'csv';
legacyTableDesign.source.spectrumCsv = tableSource.spectrumCsv;
legacyTableDesign.sources = [legacyTableDesign.source];
assert.throws(() => buildNonSequentialTraceRequest(legacyTableDesign), /require compiled Optical System routes/);
// Independent continuous uniform-wavenumber spectrum: envelope is sinc(2π h Δk).
// Its half-amplitude root is 1.895494267; this checks width and the reflected-height factor of two.
const uniformK = Array.from({ length: 4097 }, (_, i) => ({ wavelengthNm: 1000 / (1 + i / 4096), weight: i === 0 || i === 4096 ? 0.5 : 1 }));
close(transformLimitedHeightFwhmUm(uniformK), 1.895494267 / Math.PI, 0.00003);
assert.equal(transformLimitedHeightFwhmUm([{ wavelengthNm: 600, weight: 1 }]), undefined);
const detector = { ...generic.detector, pixelCountX: 32, pixelCountY: 512, pixelPitchUm: 10, exposureTimeS: 0.001,
  quantumEfficiency: [{ wavelengthNm: 500, value: 0.5 }, { wavelengthNm: 700, value: 0.5 }], quantumEfficiencyOutside: 'zero' };
const spectral = sourceSpectrum({ ...source, minWavelengthNm: 500, maxWavelengthNm: 700, spectralSamples: 257, spectralIntegration: 'wavenumber' });
function raster(heightUm, coatingDelayUm = 0, efficiency = 1) {
  const fields = [];
  spectral.forEach((p, i) => {
    for (let x = 0; x < 32; x++) for (const routeId of ['m', 'r']) fields.push({
      sourceId: 's', routeId, lineIndex: i, pupilXmm: x, pupilYmm: 0, pixelX: x, pixelY: 256, coherenceGroupId: 's', wavelengthNm: p.wavelengthNm, frequencyHz: p.frequencyHz,
      opticalPathLengthMm: routeId === 'm' ? 10 + 2 * heightUm(x) / 1000 : 10,
      detectorDelaySlopeMmPerMm: routeId === 'r' ? 0.01 : undefined,
      fieldRe: Math.sqrt(p.powerFraction * (routeId === 'r' ? efficiency : 1)), fieldIm: 0,
      coatingPhaseRad: routeId === 'm' ? 2 * Math.PI * coatingDelayUm * 1000 / p.wavelengthNm : 0,
    });
  });
  return synthesizeDetectorLinearOpdCameraRaster({ spectralFields: fields, measurementRouteId: 'm', referenceRouteId: 'r', detector, cameraXMin: 0, cameraXMax: 31, integratePixelResponse: true });
}
const flat = raster(() => 0), measured = raster(x => 2 * Math.sin(2 * Math.PI * x / 31));
const peak = r => { let index = 0; for (let y = 0; y < r.height; y++) if (r.powerWPerPixel[y * 32] > r.powerWPerPixel[index * 32]) index = y; return index; };
assert.ok(Math.abs(peak(raster(() => 0, 0, 0.25)) - peak(flat)) <= 1);
assert.ok(Math.abs(peak(raster(() => 0, 2)) - peak(flat) - 20) <= 1, '2 µm coating OPD moves ridge 20 pixels');
assert.ok(flat.electronsPerPixel.every(v => Number.isFinite(v) && v >= 0));
const recoveryOptions = { powerWPerPixel: measured.electronsPerPixel, flatReferencePowerWPerPixel: flat.electronsPerPixel, width: 32, height: 512, detector,
  grating: { ...generic.grating, incidenceAngleDeg: 0, grooveDensityLinesPerMm: 600, order: 1, detectorMagnification: 36 }, sourceCenterWavelengthNm: 600, sourceBandwidthFwhmNm: 200,
  baseOpdMm: 0, targetSpanMm: 2, calibrationMinUm: -4, calibrationMaxUm: 4, spectralSampleCount: 257, maximumDetectorPixelsX: 32, maximumDetectorPixelsY: 512 };
const recovery = reconstructSurfaceFromDetectorSignal(recoveryOptions);
const expected = recovery.xMm.map((_, x) => 2 * Math.sin(2 * Math.PI * x / 31));
const rms = Math.sqrt(recovery.recoveredHeightUm.reduce((sum, h, i) => sum + (h - expected[i]) ** 2, 0) / 32);
assert.ok(rms < 0.2, `Known-height Camera recovery RMS = ${rms}`);
const irrelevantTarget = reconstructSurfaceFromDetectorSignal({ ...recoveryOptions, comparisonTarget: { ...generic.target, kind: 'sine', amplitudeUm: 1000 } });
assert.deepEqual(irrelevantTarget.recoveredHeightUm, recovery.recoveredHeightUm);
const a = { key: 'fixed optics', samples: [65], waveform: [1, 2, 3], xMm: [0, 1], heightUm: [0, 2] };
const b = { ...a, samples: [129], waveform: [1, 2, 3.1], heightUm: [0, 2.1] };
assert.ok(compareBroadbandRuns(a, b).heightRmsUm > 0);
assert.equal(compareBroadbandRuns(a, { ...b, key: 'changed optics' }), null);
assert.equal(compareBroadbandRuns(a, a), null);
console.log(JSON.stringify({ ok: true, knownHeightCameraRmsUm: rms, minimumSamplesFor1mm: coarseReport.minimumUniformKSamples,
  limits: 'Analytic scalar model and synthetic routes.' }, null, 2));
