import { surfaceMetadata, assertSurfaceReader, checkSurfaceRow } from './surface-contract.mjs';
import { primaryTraceRows, primaryPrescriptionRows } from '../../data/optical-subsystems';
import { runNativeOpdMap, runNativeOpdRmsWaves } from '../desktop/ipc/client';
import { designConfigurations, selectDesignConfiguration } from './configurations.mjs';
import type { CliCall } from './cli-engine';
import type { z } from 'zod';
import type { waveCondition } from './operation-schema.mjs';

export const ANALYSIS_API_VERSION = '1';
export type WavefrontCondition = z.infer<typeof waveCondition>;
export interface DesignIdentity {
  fileName?: string;
  documentSha256?: string;
}

export function canonical(value: any): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
export async function sha256Text(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function prescriptionIdentity(config:any) {
  const opticalSystemRows=primaryTraceRows(config)??config.opticalSystem;
  const settings=config.opticalSubsystems?.find((g:any)=>g.id==='sequential')?.surfaceV1??config.surfaceV1;
  const metadata=surfaceMetadata(primaryPrescriptionRows(config)??opticalSystemRows,settings);
  const prescriptionSha256=await sha256Text(canonical({
    opticalSystemRows,sourceRows:config.source,objectRows:config.object,
    systemData:{entrancePupilDiameterMm:config.systemData?.entrancePupilDiameterMm,
    ...(config.systemData?.opdReferenceMode ? {opdReferenceMode:config.systemData.opdReferenceMode} : {}),
      imageSpace:config.systemData?.imageSpace, afocalReferencePlane:config.systemData?.afocalReferencePlane},...metadata,
  }));
  return {metadata,prescriptionSha256,opticalSystemRows};
}
export async function inspectSavedDesign(document: any, identity: DesignIdentity = {}) {
  assertSurfaceReader(document);
  return { apiVersion: ANALYSIS_API_VERSION, ...identity, configurations: await Promise.all(designConfigurations(document).map(async config => {
    const {opticalSystemRows,prescriptionSha256,metadata}=await prescriptionIdentity(config);
    return { ...metadata, configurationId: config.id, configurationName: config.name, prescriptionSha256, surfaceCount: opticalSystemRows?.length ?? 0,
      fieldCount: config.object?.length ?? 0, wavelengthsNm: (config.source ?? []).map((row: any) => Number(row.wavelength) * 1000),
      entrancePupilDiameterMm: config.systemData?.entrancePupilDiameterMm ?? null,
      imageSpace:config.systemData?.imageSpace === 'afocal' ? 'afocal' : 'focal',
      afocalReferencePlane:config.systemData?.imageSpace === 'afocal' ? (config.systemData.afocalReferencePlane ?? 'exit-pupil') : null,
      ...(config.systemData?.opdReferenceMode ? {opdReferenceMode:config.systemData.opdReferenceMode} : {}),
      savedReferenceSphereRadiusMm: config.systemData?.optalixReferenceSphereRadiusMm ?? null };
  })) };
}

/** Evaluate the selected saved image plane, without reading UI state or refocusing. */
export async function analyzeSavedDesignWavefront(document: any, condition: WavefrontCondition, identity: DesignIdentity = {}, host?: CliCall) {
  const config = selectDesignConfiguration(document, condition.configurationId);
  const field = Number(condition.field), wavelengthNm = Number(condition.wavelengthNm), gridSize = condition.gridSize ?? 1025;
  if (!Number.isInteger(field) || field < 1 || field > (config.object?.length ?? 0)) throw new Error('Field must identify an existing saved field (1-based).');
  if (!Number.isFinite(wavelengthNm) || wavelengthNm <= 0) throw new Error('wavelengthNm must be positive.');
  if (!Number.isInteger(gridSize) || gridSize < 17 || gridSize > 2049) throw new Error('gridSize must be an integer from 17 to 2049.');
  const pupilRadiusMm = condition.pupilRadiusMm ?? Number(config.systemData?.entrancePupilDiameterMm) / 2;
  const radiusMm = condition.referenceSphereRadiusMm ?? Number(config.systemData?.optalixReferenceSphereRadiusMm);
  if (condition.pupilRadiusMm !== undefined && (!Number.isFinite(pupilRadiusMm) || pupilRadiusMm <= 0)) throw new Error('pupilRadiusMm must be positive.');
  const savedMode = config.systemData?.opdReferenceMode;
  const referenceMode = condition.referenceMode ?? (config.systemData?.imageSpace === 'afocal' ? 'afocal-image-space'
    : savedMode ?? (Number.isFinite(radiusMm) && radiusMm > 0 ? 'optalix-direct' : 'exit-pupil'));
  const afocal = referenceMode === 'afocal-image-space';
  if (!afocal && (condition.afocalReferencePlane != null || condition.exitPupilPositionFromLastSurfaceMm != null)) {
    throw new Error('Afocal plane settings require afocal-image-space mode.');
  }
  const afocalReferencePlane = afocal ? condition.afocalReferencePlane ?? config.systemData?.afocalReferencePlane ?? 'exit-pupil' : undefined;
  if (condition.exitPupilPositionFromLastSurfaceMm != null && afocalReferencePlane !== 'exit-pupil') {
    throw new Error('An explicit exit pupil position requires the exit-pupil reference plane.');
  }
  if (!['exit-pupil','real-exit-pupil','image-sphere','optalix-direct','afocal-image-space'].includes(referenceMode)) throw new Error('Unsupported reference mode.');
  if (referenceMode !== 'optalix-direct' && condition.referenceSphereRadiusMm !== undefined) {
    throw new Error('referenceSphereRadiusMm requires optalix-direct mode.');
  }
  if (referenceMode === 'optalix-direct' && (!Number.isFinite(radiusMm) || radiusMm <= 0)) throw new Error('Set a positive reference sphere radius in mm.');
  const explicitSphere = referenceMode === 'optalix-direct';
  const real = referenceMode==='real-exit-pupil';
  if (real && config.systemData?.imageSpace==='afocal') throw Error('A real exit-pupil sphere requires a focal image space.');
  const opdDisplayMode=condition.opdDisplayMode ?? (real || (savedMode && referenceMode==='exit-pupil') ? 'pistonTiltRemoved' : 'raw');
  const removeTilt=opdDisplayMode==='pistonTiltRemoved';
  if (explicitSphere && removeTilt) throw Error('OpTaliX direct mode uses its own piston-only RMS.');
  const pupilSamplingMode = real || ((savedMode || removeTilt) && referenceMode==='exit-pupil') || explicitSphere || (Number.isFinite(pupilRadiusMm) && pupilRadiusMm > 0) ? 'entrance' as const : 'stop' as const;
  const opticalSystemRows = primaryTraceRows(config) ?? config.opticalSystem;
  opticalSystemRows.forEach(checkSurfaceRow);
  if (!Array.isArray(opticalSystemRows) || !opticalSystemRows.length) throw new Error('The selected configuration has no sequential optical prescription.');
  const images = opticalSystemRows.map((row: any, index: number) => /image/i.test(String(row['object type'] ?? '')) ? index : -1).filter((index: number) => index >= 0);
  if (!images.length) throw new Error('The saved prescription has no image plane.');
  const surfaceIndex = images[images.length - 1];
  const wavelengthUm = wavelengthNm / 1000;
  const request = { opticalSystemRows, sourceRows: config.source ?? [], objectRows: config.object ?? [],
    objectIndex: field - 1, wavelengthUm, opdReferenceWavelengthUm: wavelengthUm, surfaceIndex,
    pupilRadiusMm: Number.isFinite(pupilRadiusMm) && pupilRadiusMm > 0 ? pupilRadiusMm : undefined,
    pupilSamplingMode, pupilNormalizationMode: 'fixed-entrance-pupil' as const,
    referenceMode, afocalReferencePlane, exitPupilPositionFromLastSurfaceMm:condition.exitPupilPositionFromLastSurfaceMm,
    opdDisplayMode,
    referenceSphereOptions: { referenceSphereWavelengthMode: 'per-wavelength' as const } };
  // The two-pass path is only needed for a user-supplied radius. In the
  // automatic modes the RMS response contains the chief and its geometry.
  const measured = (afocal || real || referenceMode==='exit-pupil') ? await runNativeOpdRmsWaves({...request, gridSize},host) : undefined;
  const chief = () => runNativeOpdMap({ ...request, gridSize: 17 });
  const initial = measured ?? (host ? await (await import('./cli-engine')).prepareScalar(host,chief) : await chief());
  const center = initial.chiefImagePoint;
  const incident = initial.chiefSurfaceTrace?.find(entry => entry.surfaceIndex === initial.targetSurface)?.direction;
  if (!center || (explicitSphere && !incident)) throw new Error('The chief ray did not reach the saved image surface.');
  const direction = incident && { x: -incident.x, y: -incident.y, z: -incident.z };
  const geometry = { center, direction, radiusMm };
  const result = measured ?? await runNativeOpdRmsWaves({ ...request, gridSize, referenceSphereGeometry: explicitSphere ? geometry : undefined },host);
  if (!Number.isFinite(result.rmsWaves) || result.sampleCount <= 0 || result.hitCount <= 0) throw new Error('The calculation returned no valid wavefront samples.');
  if (result.usedObjectIndex !== field - 1 || result.targetSurface !== surfaceIndex ||
      Math.abs(result.wavelengthUm - wavelengthUm) > 1e-12) {
    throw new Error('The solver returned an unexpected field, image plane or wavelength.');
  }
  const model = (await inspectSavedDesign(document, identity)).configurations.find(entry => String(entry.configurationId) === String(config.id))!;
  return { apiVersion: ANALYSIS_API_VERSION,
    model: { fileName: identity.fileName, documentSha256: identity.documentSha256,
      id: identity.documentSha256 ? 'sha256:' + identity.documentSha256 + '/configuration:' + config.id : 'sha256:' + model.prescriptionSha256,
      configurationId: config.id, configurationName: config.name,
      prescriptionSha256: model.prescriptionSha256,
      calculationInputSha256: model.prescriptionSha256, modifiedSinceOpen: false },
    rms: { value: result.rmsWaves, unit: 'waves', opticalPathRmsUm: result.rmsWaves * wavelengthUm },
    conditions: { field, savedField: config.object[field - 1], wavelengthNm, wavelengthUm, normalizationWavelengthUm: wavelengthUm,
      gridSize, pupilRadiusMm: initial.effectivePupilRadiusMm ?? request.pupilRadiusMm ?? null, pupilSampling: result.pupilSamplingMode ?? pupilSamplingMode, pupilNormalization: 'fixed-entrance-pupil', pupilGrid: 'circular, uniform Cartesian grid',
      imageSurface: result.targetSurface, imageSurfaceId: opticalSystemRows[result.targetSurface]?.id,
      imagePlane: 'saved image surface, no refocus', chiefImagePoint: center,
      referenceMode, opdDisplayMode, ...(result.exitPupil ? {exitPupil:result.exitPupil} : {}),
      ...(afocal ? {afocalPlane:result.afocalPlane, imageSpaceIndex:result.imageSpaceIndex} : {}),
      referenceSphere: afocal ? null : explicitSphere
        ? { mode: referenceMode, wavelengthMode: 'per-wavelength', ...geometry, radiusSource: condition.referenceSphereRadiusMm === undefined ? 'saved configuration' : 'explicit request' }
        : { mode: referenceMode, wavelengthMode: 'per-wavelength', radiusMm: result.referenceSphereRadiusMm ?? result.currentReferenceSphereRadiusMm ?? null,
          center:result.referenceSphereCenter ?? center, selectedImagePoint:result.selectedImagePoint ?? null,
          radiusSource: real ? result.exitPupil?.source : 'co-opt automatic reference' },
      removedTerms: explicitSphere ? ['piston (mean of valid OPD samples)'] : removeTilt ? ['piston','tilt'] : [],
      retainedTerms: [...(removeTilt?[]:['tilt']),'defocus','astigmatism','higher orders'],
      rmsDefinition: explicitSphere ? 'sqrt(mean((OPD - mean(OPD))^2)), equal weight per valid pupil sample'
        : removeTilt ? 'sqrt(mean(residual^2)), piston and tilt removed at the saved image plane'
        : 'sqrt(mean(OPD^2)), chief-referenced raw OPD, equal weight per valid pupil sample',
      backend: result.backend, method: 'co-opt OPD and scalar RMS' },
    samples: { requested: result.sampleCount, valid: result.hitCount, referenceCorrected: result.referenceCorrectedSampleCount ?? null },
    diagnostics: { ...(host ? {rayonWorkersObserved:(result as any).rayonWorkersObserved ?? 0, accelerator:(result as any).accelerator ?? null, fallback:(result as any).fallback, cudaRays:(result as any).cudaRays ?? 0,
      cpuRetriedRays:(result as any).cpuRetriedRays ?? 0} : {}), message: result.message, chiefReferenceMode: result.chiefReferenceMode, referenceOpdRmsUm: result.referenceOpdRmsUm } };
}
