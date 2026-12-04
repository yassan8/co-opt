import { createDefaultPhysicalBlock } from './hybrid-design.ts';
import { expandBlocksToOpticalSystemRows, type PhysicalBlockType, type DesignConnection, type PortRouteStep } from '../data/block-schema.ts';
import type { Configuration } from '../data/table-configuration.ts';
import { reflectionGratingAngles, validateGratingProfile, type ReflectionGratingLayout, type ReflectiveGratingProfile } from './grating-response.ts';

export interface GratingSetupOptions {
  layout: ReflectionGratingLayout;
  wavelengthNm: number;
  densityLinesPerMm: number;
  order: number;
  incidenceAngleDeg?: number;
  profile: ReflectiveGratingProfile;
  minWavelengthNm?: number;
  maxWavelengthNm?: number;
}

/** Independent passive return-path example. Does not edit an existing apparatus
 * or simulate a laser cavity. All poses are fixed at the design wavelength.
 */
export function createReflectionGratingSetup(options: GratingSetupOptions): Configuration {
  const { layout, wavelengthNm, densityLinesPerMm, order, profile } = options;
  validateGratingProfile(profile);
  const angles = reflectionGratingAngles(layout, densityLinesPerMm, wavelengthNm, order, options.incidenceAngleDeg);
  const alpha = angles.incidenceAngleDeg * Math.PI / 180;
  const beta = angles.diffractionAngleDeg * Math.PI / 180;
  const min = options.minWavelengthNm ?? wavelengthNm;
  const max = options.maxWavelengthNm ?? wavelengthNm;
  if (!(Number.isFinite(min + max) && min > 0 && min <= wavelengthNm && wavelengthNm <= max)) throw new Error('Template band must contain its positive design wavelength.');
  const physical = (type: PhysicalBlockType, id: string, label: string, parameters: Record<string, unknown>) => {
    const block = createDefaultPhysicalBlock(type, id);
    Object.assign(block.parameters, parameters);
    block.metadata = { ...block.metadata, label };
    return block;
  };
  const gratingPort = order > 0 ? 'order+1' : 'order-1';
  const blocks = [
    physical('BroadbandSource', 'source', 'Collimated source · select measured spectrum', {
      positionZmm: -101, depthMm: 2, centerWavelengthNm: wavelengthNm, minWavelengthNm: min, maxWavelengthNm: max,
      spectralSamples: min === max ? 1 : 33, spectralShape: 'flat', spectralIntegration: 'wavelength',
      spectrumProvenance: 'Assumed flat spectrum for passive grating layout.',
      totalPowerW: 0.001, beamDiameterMm: 1, divergenceDeg: 0, spatialProfile: 'uniform',
      spatialSamples: 121, renderSpatialSamples: 25, detectorSpatialSamples: 121,
    }),
    physical('BeamSplitter', 'bs', 'Ideal 50:50 return pickoff', {
      beamSplitterModel: 'ideal', widthMm: 20, heightMm: 20, depthMm: 2,
      reflectance: 0.5, transmittance: 0.5, reflectedPhaseDeg: 90, transmittedPhaseDeg: 0,
    }),
    physical('ReflectionGrating', 'grating', `${layout === 'littrow' ? 'Littrow' : 'Littman–Metcalf'} · ${profile.kind} · scalar`, {
      positionXmm: Math.sin(alpha), positionZmm: 100 + Math.cos(alpha), rotationYdeg: angles.incidenceAngleDeg,
      depthMm: 2, widthMm: 60, heightMm: 40, coplanarGratingPorts: true,
      grooveDensityLinesPerMm: densityLinesPerMm, incidenceAngleDeg: angles.incidenceAngleDeg,
      order, allowedOrders: [order], blazeWavelengthNm: wavelengthNm,
      gratingResponseModel: 'scalar-profile', grooveProfile: profile.kind, grooveDutyCycle: profile.dutyCycle,
      grooveDepthUm: profile.depthUm, blazeAngleDeg: profile.blazeAngleDeg, substrateReflectivity: profile.reflectivity,
      delayModel: 'diffractive-phase', detectorMagnification: 1,
    }),
    physical('AreaDetector', 'camera', 'Grating return Camera · power / dispersion', {
      positionXmm: -101, rotationYdeg: -90, depthMm: 2, pixelCountX: 128, pixelCountY: 128, pixelPitchUm: 100,
      exposureTimeS: 1e-8, quantumEfficiency: 0.8, frontOnly: true,
    }),
  ];
  const endpoint = (blockId: string, portId: string) => ({ blockId, portId });
  const connections: DesignConnection[] = [
    { id: 'source-bs', from: endpoint('source', 'emit'), to: endpoint('bs', 'common'), autoPlace: false, distanceMm: 100 },
    { id: 'bs-grating', from: endpoint('bs', 'transmit'), to: endpoint('grating', 'incident'), autoPlace: false, distanceMm: 100, allowReverse: true },
    { id: 'bs-camera', from: endpoint('bs', 'recombine'), to: endpoint('camera', 'detect'), autoPlace: false, distanceMm: 100 },
  ];
  const steps: PortRouteStep[] = [
    { connectionId: 'source-bs', direction: 'forward' }, { connectionId: 'bs-grating', direction: 'forward' },
  ];
  if (layout === 'littman') {
    const dx = Math.sin(beta - alpha), dz = -Math.cos(beta - alpha);
    blocks.push(physical('FoldMirror', 'return-mirror', 'Littman return mirror · fixed design wavelength', {
      positionXmm: 51 * dx, positionZmm: 100 + 51 * dz, rotationYdeg: Math.atan2(dx, dz) * 180 / Math.PI,
      widthMm: 40, heightMm: 40, depthMm: 2, reflectance: 1,
    }));
    connections.push({ id: 'grating-mirror', from: endpoint('grating', gratingPort), to: endpoint('return-mirror', 'in'), autoPlace: false, distanceMm: 50, allowReverse: true });
    steps.push({ connectionId: 'grating-mirror', direction: 'forward' }, { connectionId: 'grating-mirror', direction: 'reverse', departurePortId: 'out' });
  }
  steps.push({ connectionId: 'bs-grating', direction: 'reverse', departurePortId: gratingPort }, { connectionId: 'bs-camera', direction: 'forward' });
  const expanded = expandBlocksToOpticalSystemRows(blocks);
  const fatal = expanded.issues.filter(issue => issue.severity === 'fatal');
  if (fatal.length) throw new Error(fatal.map(issue => issue.message).join('\n'));
  return {
    id: 1, name: `${layout === 'littrow' ? 'Littrow' : 'Littman–Metcalf'} · ${profile.kind} · reflection`,
    schemaVersion: '0.2', blocks, opticalSystem: expanded.rows,
    source: [{ id: 1, wavelength: wavelengthNm * 1e-3, weight: 1, primary: 'Primary Wavelength', angle: 0 }],
    object: [{ id: 1, xHeightAngle: 0, yHeightAngle: 0, position: 'Rectangle', angle: 0 }],
    systemData: {}, metadata: { created: '2026-10-22T00:00:00.000Z', modified: '2026-10-22T00:00:00.000Z', locked: false },
    meritFunction: [], sequentialGroups: [], assemblyRoutingMode: 'engineered-paths', designConnections: connections,
    portRoutes: [{ id: 'grating-return', label: 'Source → grating return → Camera', enabled: true, sourceBlockId: 'source', detectorBlockId: 'camera', steps }],
    routeSets: [{ id: 'return-signal', label: 'Passive grating return · no reference arm', detectorBlockId: 'camera', routeIds: ['grating-return'] }],
  };
}

export function gratingSetupDocument(configurations: Configuration[]) {
  if (!configurations.length) throw new Error('At least one grating setup is required.');
  const first = configurations[0];
  return { source: first.source, object: first.object, opticalSystem: first.opticalSystem, systemData: first.systemData,
    meritFunction: [], systemRequirements: [], configurations: { configurations, activeConfigId: first.id, meritFunction: [], systemRequirements: [], optimizationRules: {} } };
}
