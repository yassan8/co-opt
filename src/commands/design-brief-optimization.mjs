import { displaySurfaceNumber, primaryTraceRows, surfaceIdentity } from '../../data/optical-subsystems';
import { getActiveAnalysisSetId, loadSystemConfigurations, saveSystemConfigurations, setActiveAnalysisSetId } from '../../data/table-configuration';
import { cellControl, resolvePickups, setEffectiveNumber } from '../../data/lens-cell-controls';
import { prescriptionRowOwner } from '../../optimization/design-variables';
import { minimizeLensResiduals, variableScale } from '../../optimization/lens-variables';
import { preloadOptimizerWasmBridge } from '../../rust-wasm/ts/optimization/optimizer-wasm-bridge';
import { runNativeOpdRmsWaves, runNativeParaxialMetrics } from '../desktop/ipc/client';
import { imageSpaceRequest } from '../analysis/image-space.mjs';
import { refreshConfigurationList } from '../../ui/configuration-handlers';

const fields = ['coef1','coef2'];
const legacyWavefront = {
  gridSize:33, referenceMode:'exit-pupil', opdDisplayMode:'pistonRemoved', pupilSamplingMode:'stop', chiefRayMode:'stop-center',
  referenceSphereOptions:{
    referenceSphereWavelengthMode:'per-wavelength', opdDisplayMode:'pistonRemoved', exitPupilPositionSign:'as-is',
    exitPupilPlaneDefinition:'surface-local-axis', chiefImagePoint:'chief-ray-image-point', sphereIntersection:'exit-pupil-side',
    opticalPathSign:'positive', exitPupilDirection:'image-to-exit-pupil',
  },
};

export async function optimizeDesignBrief(requirements, signal) {
  window.__cooptFlushPendingRowsToBlocks?.();
  const system = loadSystemConfigurations();
  const source = system.configurations.find(c => String(c.id) === String(system.activeConfigId));
  const group = source?.opticalSubsystems?.find(g => g.id === 'sequential' && g.source === 'rows');
  if (!group || source.opticalSubsystems.length !== 1 || source.subsystemConnections?.length) {
    throw Error('この設計指示は、単一の順次光学系を持つ構成で実行できます。');
  }
  const index = group.rows.findIndex((_,i) => displaySurfaceNumber(group,i) === requirements.surface);
  if (index < 1 || index >= group.rows.length-1) throw Error('指定面が処方内の光学面にありません。');
  const original = group.rows[index];
  if (!['Aspheric odd','Spherical'].includes(original.surfType)) throw Error('対象面は球面または奇数次非球面を指定してください。');
  if (original.surfType === 'Spherical' && (Number(original.conic) || Object.keys(original.higherOdd ?? {}).length ||
      Array.from({length:11},(_,i) => Number(original['coef'+i])).some(Boolean))) {
    throw Error('球面に未使用の非球面データがあります。奇数次非球面に切り替えてから実行してください。');
  }
  const surfaceId = surfaceIdentity(original);
  const owner = prescriptionRowOwner(group.id,surfaceId);
  const scenario = source.scenarios?.find(s => String(s.id) === String(source.activeScenarioId));
  if (fields.some(key => cellControl(original,key)?.mode === 'S' || Object.hasOwn(scenario?.overrides ?? {}, owner+'.'+key))) {
    throw Error('指定した係数はソルバーまたはシナリオから設定されています。');
  }
  const sourceSetId = getActiveAnalysisSetId('source',source);
  const fieldSetId = getActiveAnalysisSetId('field',source);
  const objectRows = source.fieldSets?.find(s => s.id === fieldSetId)?.rows ?? source.object;
  const objectIndex = requirements.field-1;
  if (!objectRows?.[objectIndex]) throw Error('指定したFieldが構成にありません。');
  const wavelengthUm = requirements.wavelengthNm/1000;
  const sourceRows = [{id:1,wavelength:wavelengthUm,primary:true,weight:1}];
  const wavefront = source.systemData?.opdReferenceMode && source.systemData.imageSpace !== 'afocal'
    ? imageSpaceRequest(source.systemData,'opd-rms',{gridSize:33,wavelengthUm}).request
    : legacyWavefront;
  const parameters = {...wavefront, wavelengthUm, objectIndex, sourceRows, objectRows};
  const template = structuredClone(source);
  const row = template.opticalSubsystems[0].rows[index];
  row.surfType = 'Aspheric odd';
  const initial = fields.map(key => original.surfType === 'Spherical' ? 0 : Number(row[key] ?? 0));
  if (!initial.every(Number.isFinite)) throw Error('非球面係数に有限の値を設定してください。');
  const scales = fields.map((key,i) => variableScale(row,key,initial[i]));
  const axes = values => ({A3:values[0], A5:values[1]});
  let evaluations = 0;

  function prescription(values) {
    const candidate = structuredClone(template);
    const target = candidate.opticalSubsystems[0].rows[index];
    fields.forEach((key,i) => setEffectiveNumber(target,key,values[i]));
    if (resolvePickups(candidate)) throw Error('関連するソルバーが指定された2係数以外の値を変更します。');
    return candidate;
  }
  async function measure(config) {
    signal?.throwIfAborted();
    const opticalSystemRows = primaryTraceRows(config);
    const payload = {...parameters,opticalSystemRows};
    const paraxial = await runNativeParaxialMetrics({opticalSystemRows,objectRows,sourceRows});
    const effectiveFocalLengthMm = paraxial.metrics.EFL;
    if (!Number.isFinite(effectiveFocalLengthMm) || effectiveFocalLengthMm === 0) {
      throw Error('有効焦点距離を評価できません。結像レンズを含む順次光学系を読み込むか、LDEに入力してください。');
    }
    const opd = await runNativeOpdRmsWaves(payload);
    if (!Number.isFinite(opd.rmsWaves) || opd.usedObjectIndex !== objectIndex || opd.wavelengthUm !== wavelengthUm) {
      throw Error('指定波長・画角で波面RMSを評価できません。開口と像面を確認してください。');
    }
    const grid = opd.displayOpdGrid.flat();
    const samples = grid.filter(Number.isFinite);
    if (samples.length < 3) throw Error('波面評価に必要な瞳サンプルがありません。');
    evaluations++;
    return {samples, mask:grid.map(Number.isFinite).join(','), wavefrontRmsWaves:opd.rmsWaves, effectiveFocalLengthMm,
      reference:opd.exitPupil ? {referenceMode:opd.referenceMode,exitPupil:opd.exitPupil,referenceSphereRadiusMm:opd.referenceSphereRadiusMm} : undefined};
  }

  const baseline = await measure(source);
  const scaledInitial = initial.map((v,i) => v/scales[i]);
  let bestValues = initial, best = baseline;
  if (!await preloadOptimizerWasmBridge()) throw Error('最適化エンジンを起動できません。');
  await minimizeLensResiduals(scaledInitial, async x => {
    const values = x.map((v,i) => v*scales[i]);
    const trial = await measure(prescription(values));
    if (trial.mask !== baseline.mask) throw Error('瞳の有効サンプルが変化しました。');
    if (Math.abs(trial.effectiveFocalLengthMm-baseline.effectiveFocalLengthMm) > requirements.toleranceMm) {
      throw Error('焦点距離の許容差を超えました。');
    }
    if (trial.wavefrontRmsWaves < best.wavefrontRmsWaves) { best = trial; bestValues = values; }
    const norm = Math.sqrt(trial.samples.length);
    return trial.samples.map(v => v/norm);
  }, 1e-4, signal);

  const metrics = (values,result) => ({coefficients:axes(values),wavefrontRmsWaves:result.wavefrontRmsWaves,
    effectiveFocalLengthMm:result.effectiveFocalLengthMm, ...(result.reference && {reference:result.reference})});
  const before = metrics(initial,baseline);
  const after = metrics(bestValues,best);
  const deltaRms = after.wavefrontRmsWaves-before.wavefrontRmsWaves;
  const deltaEfl = after.effectiveFocalLengthMm-before.effectiveFocalLengthMm;
  const checks = {wavefrontRmsDecreased:deltaRms < -Math.max(1e-12,before.wavefrontRmsWaves*1e-9),
    effectiveFocalLengthWithinTolerance:Math.abs(deltaEfl) <= requirements.toleranceMm};
  const passed = Object.values(checks).every(Boolean);
  const report = {requirements,sourceConfiguration:{id:source.id,name:source.name},candidateConfiguration:null,
    surface:{groupId:group.id,id:surfaceId,number:requirements.surface},units:{A3:'mm^-2',A5:'mm^-4',wavefrontRms:'waves',effectiveFocalLength:'mm'},
    conditions:{...wavefront,wavelengthNm:requirements.wavelengthNm,field:requirements.field,fieldSetId,object:objectRows[objectIndex],validPupilSamples:baseline.samples.length},
    before,after,delta:{wavefrontRmsWaves:deltaRms,effectiveFocalLengthMm:deltaEfl},checks,passed,evaluations};
  if (!passed) return report;

  signal?.throwIfAborted();
  window.__cooptFlushPendingRowsToBlocks?.();
  const latest = loadSystemConfigurations();
  const live = latest.configurations.find(c => String(c.id) === String(source.id));
  if (String(latest.activeConfigId) !== String(source.id) || JSON.stringify(live) !== JSON.stringify(source) ||
      getActiveAnalysisSetId('field',live) !== fieldSetId) throw Error('計算中に元の構成が変更されました。再実行してください。');
  const candidate = prescription(bestValues);
  candidate.id = Math.max(0,...latest.configurations.map(c => Number(c.id)||0))+1;
  candidate.name = source.name+' · S'+requirements.surface+' A3/A5 #'+candidate.id;
  report.candidateConfiguration = {id:candidate.id,name:candidate.name};
  delete candidate.meridionalScan;
  delete candidate.meridionalScanComparison;
  delete candidate.connectedScanComparison;
  delete candidate.cameraScanStudy;
  const now = new Date().toISOString();
  candidate.metadata = {...candidate.metadata,created:now,modified:now,locked:false,optimizationTarget:report};
  latest.configurations.push(candidate);
  saveSystemConfigurations(latest);
  const persisted = loadSystemConfigurations().configurations.find(c => c.id === candidate.id);
  if (persisted?.metadata?.optimizationTarget?.candidateConfiguration?.id !== candidate.id) throw Error('候補構成を保存できませんでした。');
  setActiveAnalysisSetId('source',candidate,sourceSetId);
  setActiveAnalysisSetId('field',candidate,fieldSetId);
  refreshConfigurationList();
  window.dispatchEvent(new Event('coopt:system-configurations-updated'));
  return report;
}
