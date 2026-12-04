import { withSourceSpectrum } from './broadband-spectrum';
import {
  type DesignConnection,
  type PhysicalSurfaceType,
} from '../data/surface-schema.ts';
import type { Configuration } from '../data/table-configuration.ts';
import { reflowCoherentAssembly, worldPortPosition } from './coherent-port-layout.ts';
import type {
  CoherentAssemblyDesign,
  SurfaceSequence,
  CoherentDetectorSpec,
  CoherentPhysicalComponent,
  CoherentSourceSpec,
  ComponentTransform,
  OpticalPort,
  Vec3Mm,
} from './coherent-assembly.ts';
import { calculateSurfaceOrigins } from '../raytracing/core/ray-tracing.ts';
import { resolveComponentTransform } from './coherent-assembly.ts';
import { normalizePortRouteConfiguration } from './port-routes.ts';
import { sequentialTraceRows, type PhysicalSurface } from '../data/optical-subsystems';
import { subsystemGeometry } from '../data/subsystem-geometry';
import { Euler, MathUtils } from 'three';
import { gratingProfileFromParameters } from './grating-response.ts';
import { defaultRcwaGrating } from './rcwa-grating.ts';

const finite = (value: unknown, fallback = 0): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const positive = (value: unknown, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};
const sourceHalfAngleDeg = (parameters: Record<string, any>): number => {
  const numericalAperture = finite(parameters.numericalAperture, NaN);
  const ambientIndex = positive(parameters.ambientRefractiveIndex, 1);
  if (Number.isFinite(numericalAperture) && numericalAperture >= 0) {
    return Math.asin(Math.min(1, numericalAperture / ambientIndex)) * 180 / Math.PI;
  }
  return Math.max(0, finite(parameters.divergenceDeg));
};
const identityTransform = () => ({
  positionMm: { x: 0, y: 0, z: 0 },
  rotationDeg: { x: 0, y: 0, z: 0 },
});
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function portsForPhysicalSurface(type: PhysicalSurfaceType): OpticalPort[] {
  const inPort = { id: 'in', label: 'Input', localPositionMm: { x: 0, y: 0, z: 0 }, localDirection: { x: 0, y: 0, z: -1 } };
  const outPort = { id: 'out', label: 'Output', localPositionMm: { x: 0, y: 0, z: 0 }, localDirection: { x: 0, y: 0, z: 1 } };
  if (type === 'BroadbandSource' || type === 'FrequencyCombSource') return [{ ...outPort, id: 'emit', label: 'Emit' }];
  if (type === 'AreaDetector' || type === 'TimeDetector') return [{ ...inPort, id: 'detect', label: 'Detect' }];
  if (type === 'FoldMirror') {
    return [
      { ...inPort, id: 'in', label: 'Incident' },
      { ...inPort, id: 'out', label: 'Reflected' },
    ];
  }
  if (type === 'BeamSplitter') {
    return [
      { ...inPort, id: 'common', label: 'Common' },
      { ...outPort, id: 'transmit', label: 'Transmit' },
      { id: 'reflect', label: 'Reflect', localPositionMm: { x: 0, y: 0, z: 0 }, localDirection: { x: 1, y: 0, z: 0 } },
      { id: 'recombine', label: 'Recombine', localPositionMm: { x: 0, y: 0, z: 0 }, localDirection: { x: -1, y: 0, z: 0 } },
    ];
  }
  if (type === 'Target') {
    return [
      { ...inPort, id: 'incident', label: 'Incident' },
      { ...inPort, id: 'specular', label: 'Specular' },
      { id: 'scatter', label: 'Scatter', localPositionMm: { x: 0, y: 0, z: 0 }, localDirection: { x: 0, y: 1, z: 0 } },
    ];
  }
  if (type === 'ReflectionGrating') {
    return [
      { ...inPort, id: 'incident', label: 'Incident' },
      { ...inPort, id: 'order-0', label: 'Order 0' },
      { id: 'order+1', label: 'Order +1', localPositionMm: { x: 0, y: 0, z: 0 }, localDirection: { x: 0.5, y: 0, z: -0.8660254037844386 } },
      { id: 'order-1', label: 'Order -1', localPositionMm: { x: 0, y: 0, z: 0 }, localDirection: { x: -0.5, y: 0, z: -0.8660254037844386 } },
    ];
  }
  return [inPort, outPort];
}

const defaultParameters: Record<PhysicalSurfaceType, Record<string, unknown>> = {
  BroadbandSource: { centerWavelengthNm: 587.5618, minWavelengthNm: 435.8343, maxWavelengthNm: 656.2725, spectralSamples: 31, totalPowerW: 0.001, beamDiameterMm: 5, divergenceDeg: 0, spatialProfile: 'gaussian', renderSpatialSamples: 9, detectorSpatialSamples: 81, spatialSamples: 81, coherenceGroupId: 'source-1' },
  FrequencyCombSource: { centerWavelengthNm: 1550, repetitionRateHz: 100e6, ceoFrequencyHz: 20e6, lineCount: 101, lineWidthHz: 1000, totalPowerW: 0.001, beamDiameterMm: 2, renderSpatialSamples: 9, detectorSpatialSamples: 81, spatialSamples: 81, coherenceGroupId: 'comb-1' },
  BeamSplitter: {
    widthMm: 20,
    heightMm: 20,
    depthMm: 3,
    beamSplitterModel: 'ideal',
    reflectionPort: 'reflect',
    reflectance: 0.5,
    transmittance: 0.5,
    reflectedPhaseDeg: 90,
    transmittedPhaseDeg: 0,
    substrateMaterial: 'N-BK7',
    substrateIndexNd: 1.5168,
    substrateAbbeNumber: 64.17,
    substrateThicknessMm: 3,
    wedgeDeg: 0,
    backSurfaceReflectance: 0,
  },
  FoldMirror: { widthMm: 25, heightMm: 25, depthMm: 3, reflectance: 0.98 },
  NDFilter: { widthMm: 25, heightMm: 25, depthMm: 3, transmission: 0.5, substrateMaterial: 'N-BK7', substrateIndexNd: 1.5168, substrateAbbeNumber: 64.17 },
  ReflectionGrating: { widthMm: 30, heightMm: 30, depthMm: 6, grooveDensityLinesPerMm: 600, order: 1, allowedOrders: [1], efficiency: 0.75, blazeAngleDeg: 0, blazeWavelengthNm: 550, delayModel: 'diffractive-phase', detectorMagnification: 1, grooveDirectionX: 0, grooveDirectionY: 1, grooveDirectionZ: 0, gratingResponseModel: 'legacy', grooveProfile: 'rectangular', grooveDutyCycle: 0.5, grooveDepthUm: 0.1375, substrateReflectivity: 1 },
  Target: { widthMm: 50, heightMm: 50, depthMm: 5, profile: 'flat', interaction: 'specular', surfaceResponse: 'specular-normal', reflectance: 0.7, amplitudeUm: 0, periodMm: 2, stepPositionMm: 0, scatterSamples: 16, scatterA: 1, scatterB: 0.01, scatterG: 2, scatterSigmaDeg: 5, bsdfSamples: [] },
  AreaDetector: { pixelCountX: 1024, pixelCountY: 1024, pixelPitchUm: 5, quantumEfficiency: 0.8, fillFactor: 1, exposureTimeS: 0.01, saturationElectrons: 30000, bitDepth: 16, frontOnly: true, calibrationMinUm: -80, calibrationMaxUm: 80 },
  TimeDetector: { samplingRateHz: 1e9, sampleCount: 4096, detectionBandwidthHz: 500e6, integrationTimeS: 1e-3, responsivity: 0.8 },
  STLObject: { widthMm: 10, heightMm: 10, depthMm: 10, stlPath: '', interaction: 'absorbing' },
};

export function createPhysicalSurface(type: PhysicalSurfaceType, id: string): PhysicalSurface {
  return { id, type, parameters: clone(defaultParameters[type]) };
}

function componentKind(type: PhysicalSurfaceType): CoherentPhysicalComponent['kind'] {
  const map: Record<PhysicalSurfaceType, CoherentPhysicalComponent['kind']> = {
    BroadbandSource: 'source', FrequencyCombSource: 'source', BeamSplitter: 'beam-splitter',
    FoldMirror: 'mirror', NDFilter: 'attenuator', ReflectionGrating: 'reflection-grating',
    Target: 'target', AreaDetector: 'detector', TimeDetector: 'time-detector', STLObject: 'stl-object',
  };
  return map[type];
}

function physicalComponent(surface: PhysicalSurface): CoherentPhysicalComponent {
  const type = surface.type as PhysicalSurfaceType;
  const p = surface.parameters ?? {};
  const beamSplitterModel = String(p.beamSplitterModel ?? 'ideal').toLowerCase();
  const beamDiameter = positive(p.beamDiameterMm, 5);
  const pixelWidth = positive(p.pixelCountX, 1024) * positive(p.pixelPitchUm, 5) * 1e-3;
  const pixelHeight = positive(p.pixelCountY, 1024) * positive(p.pixelPitchUm, 5) * 1e-3;
  const width = type === 'AreaDetector' ? pixelWidth : positive(p.widthMm, beamDiameter + 10);
  const height = type === 'AreaDetector' ? pixelHeight : positive(p.heightMm, beamDiameter + 10);
  const depth = positive(p.depthMm, type.endsWith('Source') ? 30 : type.includes('Detector') ? 10 : 3);
  const ports = portsForPhysicalSurface(type).map((port) => {
    let localDirection = port.localDirection;
    if (type === 'ReflectionGrating' && /^order[+-]?\d+$/i.test(port.id)) {
      const order = Number(port.id.match(/([+-]?\d+)$/)?.[1] ?? p.order ?? 0);
      const shift = order * positive(p.blazeWavelengthNm, 600) * 1e-6 * positive(p.grooveDensityLinesPerMm, 600);
      if (Math.abs(shift) <= 1) localDirection = { x: shift, y: 0, z: -Math.sqrt(Math.max(0, 1 - shift * shift)) };
    }
    const directionLength = Math.hypot(localDirection.x, localDirection.y, localDirection.z) || 1;
    const direction = {
      x: localDirection.x / directionLength,
      y: localDirection.y / directionLength,
      z: localDirection.z / directionLength,
    };
    if (type === 'ReflectionGrating' && p.coplanarGratingPorts === true) {
      return { ...port, localDirection, localPositionMm: { x: 0, y: 0, z: -depth / 2 } };
    }
    if (type === 'BeamSplitter' && beamSplitterModel !== 'cube') {
      // Ideal, plate and pellicle split at their optical surface. A cube has
      // real entrance/exit faces, while a flat splitter keeps all ports on the
      // coated plane and lets the tracer calculate the substrate displacement.
      return {
        ...port,
        localPositionMm: { x: 0, y: 0, z: 0 },
      };
    }
    const faceScale = 0.5 / Math.max(
      Math.abs(direction.x) / Math.max(width, 1e-9),
      Math.abs(direction.y) / Math.max(height, 1e-9),
      Math.abs(direction.z) / Math.max(depth, 1e-9),
      1e-9,
    );
    return {
      ...port,
      // Ports live on the physical envelope, not at the component centre.
      // This keeps connection lines readable around splitters and detectors.
      localPositionMm: {
        x: direction.x * faceScale,
        y: direction.y * faceScale,
        z: direction.z * faceScale,
      },
    };
  });
  return {
    id: String(surface.id),
    label: String(surface.label ?? p.label ?? type),
    kind: componentKind(type),
    shape: type === 'FoldMirror' ? 'cylinder' : 'box',
    autoTransform: identityTransform(),
    manualOffset: {
      positionMm: { x: finite(p.positionXmm), y: finite(p.positionYmm), z: finite(p.positionZmm) },
      rotationDeg: { x: finite(p.rotationXdeg), y: finite(p.rotationYdeg), z: finite(p.rotationZdeg) },
    },
    dimensions: { widthMm: width, heightMm: height, depthMm: depth, apertureDiameterMm: positive(p.apertureDiameterMm, Math.min(width, height)) },
    dimensionConfidence: p.dimensionConfidence === 'Exact' ? 'Exact' : p.dimensionConfidence === 'Missing' ? 'Missing' : 'Estimated',
    radialClearanceMm: finite(p.radialClearanceMm, 5),
    axialClearanceMm: finite(p.axialClearanceMm, 3),
    powerEfficiency: finite(p.efficiency ?? p.reflectance ?? p.transmission, 1),
    spectralTransfer: p.spectralTransfer ? clone(p.spectralTransfer) : undefined,
    gratingProfile: type === 'ReflectionGrating' ? gratingProfileFromParameters(p) : undefined,
    rcwaGrating: type === 'ReflectionGrating' && p.gratingResponseModel === 'rcwa' ? structuredClone(p.rcwaGrating ?? defaultRcwaGrating()) : undefined,
    pathIds: [String(surface.pathId ?? 'main')],
    ports,
    metadata: {
      source: 'optical-surface',
      surfaceType: type,
      ...(type === 'BeamSplitter' ? {
        beamSplitterModel,
        reflectionPort: String(p.reflectionPort ?? 'reflect').toLowerCase() === 'recombine' ? 'recombine' : 'reflect',
        substrateIndexNd: positive(p.substrateIndexNd, 1.5168),
        substrateThicknessMm: positive(p.substrateThicknessMm, depth),
        wedgeDeg: finite(p.wedgeDeg, 0),
      } : {}),
      ...(type === 'ReflectionGrating' ? {
        gratingModelName: String(p.gratingModelName ?? ''),
        order: Math.round(finite(p.order, 1)),
        grooveDirectionX: finite(p.grooveDirectionX, 0),
        grooveDirectionY: finite(p.grooveDirectionY, 1),
        grooveDirectionZ: finite(p.grooveDirectionZ, 0),
        grooveDensityLinesPerMm: positive(p.grooveDensityLinesPerMm, 600),
      } : {}),
      ...surface.metadata,
    },
  };
}

export function normalizeDesignConnections(surfaces: PhysicalSurface[], input: unknown, extraComponentIds: string[] = []): DesignConnection[] {
  const ids = new Set([
    ...surfaces.map((surface) => String(surface.id ?? '')).filter(Boolean),
    ...extraComponentIds.map(String).filter(Boolean),
  ]);
  return (Array.isArray(input) ? input : []).filter((connection: any) => (
    connection && ids.has(String(connection.from?.surfaceId ?? '')) && ids.has(String(connection.to?.surfaceId ?? ''))
  )).map((connection: any, index): DesignConnection => ({
    id: String(connection.id ?? `connection-${index + 1}`),
    from: { surfaceId: String(connection.from.surfaceId), portId: String(connection.from.portId ?? 'out') },
    to: { surfaceId: String(connection.to.surfaceId), portId: String(connection.to.portId ?? 'in') },
    distanceMm: Math.max(0, finite(connection.distanceMm, 10)),
    azimuthDeg: Number.isFinite(Number(connection.azimuthDeg)) ? Number(connection.azimuthDeg) : undefined,
    elevationDeg: Number.isFinite(Number(connection.elevationDeg)) ? Number(connection.elevationDeg) : undefined,
    allowReverse: connection.allowReverse === true,
    autoPlace: connection.autoPlace !== false,
    placementOverride: connection.placementOverride === true,
    pathLabel: String(connection.pathLabel ?? 'main'),
    manualOffset: connection.manualOffset ? clone(connection.manualOffset) : undefined,
    variables: connection.variables ? clone(connection.variables) : undefined,
  }));
}

function sourceFromSurface(surface: PhysicalSurface | undefined, config: Configuration): CoherentSourceSpec {
  const p = surface?.parameters ?? {};
  const mainFrontInput = (config.lensSectionInputs ?? []).find((binding) => (
    String(binding?.sectionId ?? 'main') === 'main' && binding?.port === 'Front'
  ));
  const selectedSourceSet = mainFrontInput?.mode === 'local'
    ? (config.sourceSets ?? []).find((set) => set.id === mainFrontInput.sourceSetId)
    : null;
  const sourceRows = Array.isArray(selectedSourceSet?.rows) && selectedSourceSet.rows.length > 0
    ? selectedSourceSet.rows
    : (config.source ?? []);
  const wavelengthsNm = sourceRows.map((row: any) => finite(row?.wavelength, NaN) * 1000).filter(Number.isFinite);
  const min = wavelengthsNm.length ? Math.min(...wavelengthsNm) : 435.8343;
  const max = wavelengthsNm.length ? Math.max(...wavelengthsNm) : 656.2725;
  const comb = surface?.type === 'FrequencyCombSource';
  return {
    id: String(surface?.id ?? 'sequential-source'),
    componentId: String(surface?.id ?? ''),
    kind: comb ? 'frequency-comb' : 'supercontinuum',
    centerWavelengthNm: positive(p.centerWavelengthNm, (min + max) / 2),
    minWavelengthNm: positive(p.minWavelengthNm, min),
    maxWavelengthNm: positive(p.maxWavelengthNm, max),
    bandwidthFwhmNm: positive(p.bandwidthFwhmNm, Math.max(1, max - min)),
    spectralSamples: Math.max(1, Math.round(positive(p.spectralSamples, wavelengthsNm.length || 3))),
    spectralShape: p.spectralShape,
    spectrumCsv: Array.isArray(p.spectrumCsv) ? clone(p.spectrumCsv) : undefined,
    spectralIntegration: p.spectralIntegration,
    spectrumProvenance: p.spectrumProvenance,
    totalPowerW: positive(p.totalPowerW, 0.001),
    beamDiameterMm: positive(p.beamDiameterMm, 5),
    numericalAperture: Number.isFinite(finite(p.numericalAperture, NaN))
      ? Math.max(0, finite(p.numericalAperture))
      : undefined,
    ambientRefractiveIndex: positive(p.ambientRefractiveIndex, 1),
    divergenceDeg: sourceHalfAngleDeg(p),
    spatialProfile: p.spatialProfile === 'top-hat' ? 'top-hat' : 'gaussian',
    renderSpatialSamples: Math.max(1, Math.round(positive(p.renderSpatialSamples, Math.min(9, positive(p.spatialSamples, 9))))),
    detectorSpatialSamples: Math.max(1, Math.round(positive(p.detectorSpatialSamples, positive(p.spatialSamples, 81)))),
    spatialSamples: Math.max(1, Math.round(positive(p.spatialSamples, 49))),
    coherenceGroupId: String(p.coherenceGroupId ?? 'source-1'),
    repetitionRateHz: comb ? positive(p.repetitionRateHz, 100e6) : undefined,
    ceoFrequencyHz: comb ? Math.max(0, finite(p.ceoFrequencyHz, 20e6)) : undefined,
    lineCount: comb ? Math.max(1, Math.round(positive(p.lineCount, 101))) : undefined,
    lineWidthHz: comb ? positive(p.lineWidthHz, 1000) : undefined,
    initialPhaseRad: finite(p.initialPhaseRad),
    relativePhaseRad: finite(p.relativePhaseRad),
    relativeDelayFs: finite(p.relativeDelayFs),
    groupDelayDispersionFs2: finite(p.groupDelayDispersionFs2),
  };
}

function detectorFromSurface(surface: PhysicalSurface | undefined): CoherentDetectorSpec {
  const p = surface?.parameters ?? {};
  const time = surface?.type === 'TimeDetector';
  return {
    id: String(surface?.id ?? 'image-surface-detector'),
    componentId: String(surface?.id ?? ''),
    kind: time ? 'time' : 'area',
    pixelCountX: Math.max(1, Math.round(positive(p.pixelCountX, 1024))),
    pixelCountY: Math.max(1, Math.round(positive(p.pixelCountY, 1024))),
    pixelPitchUm: positive(p.pixelPitchUm, 5),
    responsivity: positive(p.responsivity, 1),
    fillFactor: Math.min(1, Math.max(0, finite(p.fillFactor, 1))),
    exposureTimeS: positive(p.exposureTimeS, 0.01),
    saturationElectrons: positive(p.saturationElectrons, 30000),
    bitDepth: Math.max(1, Math.round(positive(p.bitDepth, 16))),
    frontOnly: p.frontOnly !== false,
    calibrationMinUm: finite(p.calibrationMinUm, -80),
    calibrationMaxUm: finite(p.calibrationMaxUm, 80),
    measurementHeightRangeMm: p.measurementHeightRangeMm,
    targetHeightResolutionUm: p.targetHeightResolutionUm,
    detectorModel: p.detectorModel,
    samplingRateHz: time ? positive(p.samplingRateHz, 1e9) : undefined,
    detectionBandwidthHz: time ? positive(p.detectionBandwidthHz, 500e6) : undefined,
    integrationTimeS: time ? positive(p.integrationTimeS, 1e-3) : undefined,
    sampleCount: time ? Math.max(1, Math.round(positive(p.sampleCount, 4096))) : undefined,
    quantumEfficiency: [{ wavelengthNm: positive(p.centerWavelengthNm, 587.5618), value: Math.min(1, Math.max(0, finite(p.quantumEfficiency, 0.8))) }],
    ...(Array.isArray(p.quantumEfficiencyCurve) && p.quantumEfficiencyCurve.length ? {
      quantumEfficiency: clone(p.quantumEfficiencyCurve),
      quantumEfficiencyOutside: p.quantumEfficiencyOutside ?? 'zero',
      quantumEfficiencyProvenance: p.quantumEfficiencyProvenance,
    } : {}),
  };
}

export function buildHybridAssemblyFromConfiguration(config: Configuration): CoherentAssemblyDesign {
  const surfaces = config.opticalSurfaces ?? [];
  const components = surfaces.map(physicalComponent);
  const groups = (config.opticalSubsystems ?? []).filter(group => group.source === 'rows');
  const geometry = subsystemGeometry(config, groups);
  const surfaceSequences: SurfaceSequence[] = [];
  for (const group of groups) {
    const sequentialRows = sequentialTraceRows(group.rows);
    const surfaceOrigins = calculateSurfaceOrigins(sequentialRows);
    const pose = geometry.resolveFrames(group)!.pose;
    const rotation = new Euler().setFromRotationMatrix(pose);
    const rootTransform = {
      positionMm: { x: pose.elements[12], y: pose.elements[13], z: pose.elements[14] },
      rotationDeg: { x: MathUtils.radToDeg(rotation.x), y: MathUtils.radToDeg(rotation.y), z: MathUtils.radToDeg(rotation.z) },
    };
    const firstOrigin = surfaceOrigins[0]?.origin ?? { x: 0, y: 0, z: 0 };
    const lastOrigin = surfaceOrigins[surfaceOrigins.length - 1]?.origin ?? firstOrigin;
    const lastRotation = surfaceOrigins[surfaceOrigins.length - 1]?.rotationMatrix;
    const outputDirection = {
      x: finite(lastRotation?.[0]?.[2], 0),
      y: finite(lastRotation?.[1]?.[2], 0),
      z: finite(lastRotation?.[2]?.[2], 1),
    };
    components.push({
      id: 'sequential-group:' + group.id, label: group.name, kind: 'sequential-group', shape: 'box',
      autoTransform: identityTransform(), manualOffset: clone(rootTransform),
      dimensions: { widthMm: 0, heightMm: 0, depthMm: 0 }, dimensionConfidence: 'Exact', powerEfficiency: 1,
      pathIds: [(group.pathId ?? group.id)], ports: [
        { id: 'front', label: 'Front', localPositionMm: { ...firstOrigin }, localDirection: { x: 0, y: 0, z: -1 } },
        { id: 'back', label: 'Back', localPositionMm: { ...lastOrigin }, localDirection: outputDirection },
      ],
      metadata: {
        source: 'surface-prescription',
        sequenceId: 'sequential:' + group.id,
        groupId: group.id,
        opticalSystemRows: sequentialRows,
      },
    });
    surfaceSequences.push({
      id: 'sequential:' + group.id,
      label: group.name,
      pathId: (group.pathId ?? group.id),
      rows: sequentialRows,
      manualOffset: clone(rootTransform),
      rootTransform: clone(rootTransform),
      rootTransformVariables: clone(group.rootTransformVariables ?? {}),
    });
  }
  const designConnections = normalizeDesignConnections(
    surfaces,
    config.designConnections,
    groups.map(group => 'sequential-group:' + group.id),
  );
  const primarySequentialGroupId = groups[0] ? 'sequential-group:' + groups[0].id : '';
  if (primarySequentialGroupId) {
    const sequentialGroup = components.find((component) => component.id === primarySequentialGroupId);
    const downstreamIds = new Set(designConnections.map((connection) => String(connection.to.surfaceId)));
    const explicitlyConnectedIds = new Set(designConnections.flatMap((connection) => [
      String(connection.from.surfaceId),
      String(connection.to.surfaceId),
    ]));
    if (sequentialGroup) {
      const sequentialInput = worldPortPosition(sequentialGroup, 'front', 'to');
      for (const component of components) {
        if (component.kind !== 'source' || downstreamIds.has(component.id) || explicitlyConnectedIds.has(component.id)) continue;
        // Source XYZ is a manual offset from the natural launch position. The
        // natural position puts the physical Emit end face exactly on the
        // first surface origin of the exact sequential train.
        const sourceAtZeroManualPosition: CoherentPhysicalComponent = {
          ...component,
          manualOffset: {
            ...component.manualOffset,
            positionMm: { x: 0, y: 0, z: 0 },
          },
        };
        const emitAt = worldPortPosition(sourceAtZeroManualPosition, 'emit', 'from');
        component.autoTransform.positionMm = {
          x: component.autoTransform.positionMm.x + sequentialInput.x - emitAt.x,
          y: component.autoTransform.positionMm.y + sequentialInput.y - emitAt.y,
          z: component.autoTransform.positionMm.z + sequentialInput.z - emitAt.z,
        };
      }
    }
  }
  const coherentConnections = designConnections.map((connection) => ({
    id: connection.id,
    fromComponentId: connection.from.surfaceId,
    toComponentId: connection.to.surfaceId,
    fromPortId: connection.from.portId,
    toPortId: connection.to.portId,
    distanceMm: connection.distanceMm,
    azimuthDeg: connection.azimuthDeg,
    elevationDeg: connection.elevationDeg,
    allowReverse: connection.allowReverse === true,
    autoPlace: connection.autoPlace !== false,
    placementOverride: connection.placementOverride === true,
    variables: connection.variables ? clone(connection.variables) : undefined,
    pathId: connection.pathLabel ?? 'main',
  }));
  const pathMap = new Map<string, string[]>();
  for (const connection of designConnections) {
    const label = connection.pathLabel ?? 'main';
    const ids = pathMap.get(label) ?? [];
    if (!ids.includes(connection.from.surfaceId)) ids.push(connection.from.surfaceId);
    if (!ids.includes(connection.to.surfaceId)) ids.push(connection.to.surfaceId);
    pathMap.set(label, ids);
  }

  const sourceSurfaces = surfaces.filter((surface) => surface.type === 'BroadbandSource' || surface.type === 'FrequencyCombSource');
  const detectorSurfaces = surfaces.filter((surface) => surface.type === 'AreaDetector' || surface.type === 'TimeDetector');
  const gratingSurface = surfaces.find((surface) => surface.type === 'ReflectionGrating');
  const targetSurface = surfaces.find((surface) => surface.type === 'Target');
  const splitterSurface = surfaces.find((surface) => surface.type === 'BeamSplitter');
  const sources = sourceSurfaces.length > 0
    ? sourceSurfaces.map((surface) => sourceFromSurface(surface, config))
    : [sourceFromSurface(undefined, config)];
  const spectrumSource = sources.findIndex(source => source.kind !== 'frequency-comb');
  const targetSource = sourceSurfaces.length ? spectrumSource : 0;
  if (config.importedSourceSpectrum?.length && targetSource >= 0 && !sources[targetSource].spectrumCsv?.length) {
    sources[targetSource] = withSourceSpectrum(sources[targetSource], config.importedSourceSpectrum);
  }
  const detectors = detectorSurfaces.length > 0
    ? detectorSurfaces.map(detectorFromSurface)
    : [detectorFromSurface(undefined)];
  const source = sources[0];
  const detector = detectors[0];
  const gp = gratingSurface?.parameters ?? {};
  const tp = targetSurface?.parameters ?? {};
  const bp = splitterSurface?.parameters ?? {};
  const design: CoherentAssemblyDesign = {
    schemaVersion: '1.0', mode: 'non-sequential', preset: 'custom-hybrid', revision: Number(config.metadata?.modified ? Date.parse(config.metadata.modified) : 0) || 0,
    name: `${config.name} · Hybrid Assembly`, routingMode: config.assemblyRoutingMode === 'automatic-scene' ? 'automatic-scene' : 'engineered-paths', components, connections: coherentConnections,
    paths: Array.from(pathMap, ([id, componentIds]) => ({ id, label: id, componentIds, roundTrip: false, throughput: 1 })),
    portRoutes: [], routeSets: [],
    surfaceSequences,
    clearance: { radialMm: 5, axialMm: 3 },
    source, sources,
    beamSplitter: {
      model: ['plate', 'cube', 'pellicle'].includes(String(bp.beamSplitterModel)) ? bp.beamSplitterModel as 'plate' | 'cube' | 'pellicle' : 'ideal',
      reflectionPort: String(bp.reflectionPort ?? 'reflect').toLowerCase() === 'recombine' ? 'recombine' : 'reflect',
      reflectance: Math.max(0, finite(bp.reflectance, 0.5)),
      transmittance: Math.max(0, finite(bp.transmittance, 0.5)),
      reflectedPhaseDeg: finite(bp.reflectedPhaseDeg, 90),
      transmittedPhaseDeg: finite(bp.transmittedPhaseDeg, 0),
      substrateMaterial: String(bp.substrateMaterial ?? 'N-BK7'),
      substrateIndexNd: positive(bp.substrateIndexNd, 1.5168),
      substrateAbbeNumber: positive(bp.substrateAbbeNumber, 64.17),
      substrateThicknessMm: positive(bp.substrateThicknessMm, positive(bp.depthMm, 3)),
      wedgeDeg: finite(bp.wedgeDeg, 0),
      backSurfaceReflectance: Math.min(1, Math.max(0, finite(bp.backSurfaceReflectance, 0))),
    },
    grating: { componentId: String(gratingSurface?.id ?? ''), grooveDensityLinesPerMm: positive(gp.grooveDensityLinesPerMm, 600), incidenceAngleDeg: finite(gp.incidenceAngleDeg), order: Math.round(finite(gp.order, 1)), allowedOrders: Array.isArray(gp.allowedOrders) ? gp.allowedOrders.map(Number).filter(Number.isFinite) : [Math.round(finite(gp.order, 1))], efficiency: Math.max(0, finite(gp.efficiency, 0.75)), blazeAngleDeg: finite(gp.blazeAngleDeg, 0), blazeWavelengthNm: positive(gp.blazeWavelengthNm, source.centerWavelengthNm), grooveDirection: { x: finite(gp.grooveDirectionX), y: finite(gp.grooveDirectionY, 1), z: finite(gp.grooveDirectionZ) } as Vec3Mm, detectorMagnification: positive(gp.detectorMagnification, 1) },
    target: { kind: ['step', 'tilt', 'sine', 'csv'].includes(String(tp.profile)) ? tp.profile as any : 'flat', spanMm: positive(tp.widthMm, 10), offsetUm: finite(tp.offsetUm), amplitudeUm: finite(tp.amplitudeUm), periodMm: positive(tp.periodMm, 2), stepPositionMm: finite(tp.stepPositionMm), surfaceResponse: ['specular-normal', 'telecentric-phase'].includes(String(tp.surfaceResponse)) ? tp.surfaceResponse as any : (positive(gp.detectorMagnification, 1) > 1 + 1e-12 ? 'telecentric-phase' : 'specular-normal'), interaction: ['lambertian', 'abg', 'harvey-shack', 'bsdf-csv'].includes(String(tp.interaction)) ? tp.interaction as any : 'specular', scatterSamples: Math.max(1, Math.min(128, Math.round(positive(tp.scatterSamples, 16)))), scatterA: Math.max(0, finite(tp.scatterA, 1)), scatterB: positive(tp.scatterB, 0.01), scatterG: positive(tp.scatterG, 2), scatterSigmaDeg: positive(tp.scatterSigmaDeg, 5), bsdfSamples: Array.isArray(tp.bsdfSamples) ? tp.bsdfSamples : [] },
    detector, detectors,
    traceSettings: { maxInteractions: 24, minRelativePower: 1e-9, maxGeneratedRays: 250000, rayEpsilonMm: 1e-5, renderSegmentLimit: 25000, previewSpatialSamples: 9, previewSpectralSamples: 9 },
    attenuatorTransmission: Math.max(0, finite(surfaces.find((surface) => surface.type === 'NDFilter')?.parameters?.transmission, 1)),
    targetReflectance: Math.max(0, finite(tp.reflectance, 1)), visibility: 1, calibrationOffsetMm: 0,
  };
  const routeConfiguration = normalizePortRouteConfiguration({ ...config, designConnections });
  design.portRoutes = routeConfiguration.routes;
  design.routeSets = routeConfiguration.routeSets;
  const reflowed = reflowCoherentAssembly(design);
  const sequenceComponent = new Map(reflowed.components
    .filter((component) => component.kind === 'sequential-group')
    .map((component) => [String(component.metadata?.sequenceId ?? ''), component]));
  reflowed.surfaceSequences = reflowed.surfaceSequences.map((sequence) => {
    const component = sequenceComponent.get(sequence.id);
    return component ? {
      ...sequence,
      manualOffset: clone(component.manualOffset),
      rootTransform: resolveComponentTransform(component),
    } : sequence;
  });
  return reflowed;
}
