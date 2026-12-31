import { projectLensAperture } from './lens-aperture';
import { setDesignVariableValue } from '../optimization/design-variables';
import { resolveOptalixLayout, type OptalixInterferometerPrescription } from '../import-export/optalix-interferometer';
import type { Configuration } from './table-configuration';

export const subsystemColors = ['#64748b', '#1680bb', '#b65112', '#15805b'];

export type Coordinates = [number, number, number];
/** Interaction surface in a spatial scene. Exact lens prescriptions are stored in LDE rows. */
export interface PhysicalSurface {
  id: string;
  type: import('./surface-schema').PhysicalSurfaceType;
  label?: string;
  pathId?: string;
  parameters: Record<string, any>;
  metadata?: Record<string, unknown>;
  variables?: Record<string, any>;
}
export type OpticalSubsystem = {
  id: string;
  name: string;
  visible: boolean;
} & (
    | { source: 'route'; setting: number; first: number; last: number }
    | { source: 'rows'; firstSurfaceNumber?: number; rows: Configuration['opticalSystem']; positionMm: Coordinates; rotationDeg: Coordinates; pathId?: string; rootTransformVariables?: Record<string, unknown> }
  );

/** Common entrance and exit sections have one owner. Branch paths share their boundary vertices. */
export function prescriptionSubsystems(design: OptalixInterferometerPrescription): OpticalSubsystem[] {
  const paths = design.routes.map(resolveOptalixLayout);
  if (!paths.length || paths.some(path => !path.length)) return [];
  const base = paths[0];
  const section = (i: number, first: number, last: number, name: string): OpticalSubsystem => ({
    id: `route-${design.routes[i].setting}-${first}-${last}`, source: 'route', name, visible: true,
    setting: design.routes[i].setting, first: paths[i][first].id, last: paths[i][last].id,
  });
  const same = (a: typeof base[number], b: typeof base[number]) =>
    a.id === b.id && a.frame.elements.every((v, i) => Math.abs(v - b.frame.elements[i]) < 1e-7)
    && ['APE', 'CUY', 'CUX', 'GLA', 'APT', 'CIR', 'REX', 'REY'].every(k => String(a.fields.get(k)) === String(b.fields.get(k)));
  let prefix = 0, tail = 0;
  const length = Math.min(...paths.map(p => p.length));
  while (prefix < length && paths.every(p => same(base[prefix], p[prefix]))) prefix++;
  while (tail < length - prefix && paths.every(p => same(base[base.length - tail - 1], p[p.length - tail - 1]))) tail++;
  const groups: OpticalSubsystem[] = [];
  if (prefix) groups.push(section(0, 0, prefix - 1, 'Shared input'));
  paths.forEach((p, i) => {
    if (p.length > prefix + tail) groups.push(section(i, Math.max(0, prefix - 1), Math.min(p.length - 1, p.length - tail),
      i === 0 ? 'Measurement arm' : i === 1 ? 'Reference arm' : `Path ${i + 1}`));
  });
  if (tail) groups.push(section(0, base.length - tail, base.length - 1, 'Imaging arm'));
  return groups;
}

export function opticalSubsystems(config?: Configuration | null): OpticalSubsystem[] {
  const groups = config?.opticalSubsystems ?? (config?.interferometerPrescription ? prescriptionSubsystems(config.interferometerPrescription.design) : []);
  // Direct, centered CLI designs can omit the identity pose. Present it to
  // both the placement editor and the layout without mutating the source.
  const missing = (g: OpticalSubsystem) => g.source === 'rows' && (!g.rotationDeg || !g.positionMm);
  return groups.some(missing) ? groups.map(g => g.source === 'rows' && missing(g)
    ? { ...g, positionMm:g.positionMm ?? [0,0,0], rotationDeg:g.rotationDeg ?? [0,0,0] }
    : g) : groups;
}

export function subsystemSurfaces(config: Configuration, group: Extract<OpticalSubsystem, { source: 'route' }>) {
  const route = config.interferometerPrescription?.design.routes.find(r => r.setting === group.setting);
  return route ? resolveOptalixLayout(route).filter(s => s.id >= group.first && s.id <= group.last) : [];
}

export type RowSubsystem = Extract<OpticalSubsystem, { source: 'rows' }>;
export type RouteSubsystem = Extract<OpticalSubsystem, { source: 'route' }>;
/** A placement link uses the upstream exit frame as the downstream pose reference. */
export interface SubsystemConnection { from: string; to: string; align: boolean; sharedSurface?: boolean; interaction?: 'reflect' | 'transmit' }

export function connectedSubsystems(config: Configuration): SubsystemConnection[] {
  const edges = config.subsystemConnections ?? [];
  if (config.subsystemRouting === 'explicit') return edges;
  const inherited = prescriptionConnections(opticalSubsystems(config));
  return [...inherited.filter(a => !edges.some(b => a.from === b.from && a.to === b.to)), ...edges];
}

export function scanInputSignature(c?: Configuration) {
  if (!c) return '';
  const groups=opticalSubsystems(c).map(({name,visible,...optics})=>optics.source==='rows'?{
    ...optics,rows:optics.rows.map(row=>{
      const {configurationSurfaceId,configurationLensValues,lensCellControls,lensConstraints,...effective}=row;
      return effective;
    }),
  }:optics);
  return JSON.stringify([c.id,c.name,groups,connectedSubsystems(c),c.scanAirIndex,c.interferometerPrescription,c.importedSourceSpectrum,c.meridionalScanSettings,c.physicalOptics]);
}

export function prescriptionConnections(groups: OpticalSubsystem[]): SubsystemConnection[] {
  const routes = groups.filter((g): g is RouteSubsystem => g.source === 'route');
  return routes.flatMap((a, index) => routes.slice(index + 1).filter(b => a.last === b.first && (a.first !== b.first || a.last !== b.last))
    .map(b => ({ from: a.id, to: b.id, align: false })));
}

export function canConnectSubsystems(edges: SubsystemConnection[], from: string, to: string) {
  if (!from || !to || from === to || edges.some(e => e.from === from && e.to === to)) return false;
  const seen = new Set<string>();
  const targets = [to];
  while (targets.length) {
    const id = targets.pop()!;
    if (id === from) return false;
    if (seen.has(id)) continue;
    seen.add(id);
    targets.push(...edges.filter(e => e.from === id).map(e => e.to));
  }
  return true;
}

export function lensSurface(id: number, role = '') {
  return { id, 'object type': role, surfType: 'Spherical', radius: 'INF', thickness: 0, semidia: 5, material: 'AIR', comment: '' };
}

export function createRowSubsystem(name: string, rows: RowSubsystem['rows']): RowSubsystem {
  return { id: crypto.randomUUID(), source: 'rows', name, visible: true,
    rows:identifiedRows(rows), positionMm: [0, 0, 0], rotationDeg: [0, 0, 0] };
}

/** The first imported face anchors the displayed sequence. Source numbers remain provenance. */
export function displaySurfaceNumber(group: RowSubsystem, index: number): number {
  return Number(group.firstSurfaceNumber ?? group.rows[0]?.surfaceNumber ?? 0) + index;
}

export function surfaceIdentity(row: RowSubsystem['rows'][number]): string {
  return row.configurationSurfaceId ?? 'surface-' + String(row.surfaceNumber ?? row.id);
}

function identifiedRows(rows: RowSubsystem['rows']): RowSubsystem['rows'] {
  return rows.map((row,index)=>({...row, configurationSurfaceId:surfaceIdentity({...row,id:row.id??index})}));
}

export function createSequentialPrescription(rows: RowSubsystem['rows']): RowSubsystem {
  return { id: 'sequential', name: 'Optical system', source: 'rows', rows: identifiedRows(rows), visible: true,
    positionMm: [0, 0, 0], rotationDeg: [0, 0, 0] };
}

/** Render and trace a stop on a powered surface at the same vertex as its refraction. */
export function sequentialTraceRows(rows: Configuration['opticalSystem']): Configuration['opticalSystem'] {
  return rows.flatMap((surface, index) => {
    const row = { ...surface, configurationSurfaceId: surfaceIdentity(surface) };
    projectLensAperture(row);
    delete row.__commandStop;
    if (!surface.__commandStop || row['object type'] === 'Stop' || index === 0 || index === rows.length - 1) return [row];
    const stop = {...lensSurface(index, 'Stop'), semidia: surface.__commandStopSemidia ?? surface.semidia};
    return [stop, row];
  }).map((row, id) => ({...row, id}));
}

type SequentialSource = Pick<Configuration, 'opticalSubsystems' | 'scenarios' | 'activeScenarioId'>;

// V1 can aim directly at the sag of a powered surface. Keep its row and
// identity intact. The original tracer still expands command stops below.
export function primaryPrescriptionRows(config?: SequentialSource | null) {
  const scenario = config?.scenarios?.find(s => String(s.id) === String(config.activeScenarioId));
  let groups = config?.opticalSubsystems;
  if (groups && scenario?.overrides && Object.keys(scenario.overrides).length) {
    groups = structuredClone(groups);
    for (const [field, value] of Object.entries(scenario.overrides)) {
      setDesignVariableValue({opticalSubsystems:groups}, field, value);
    }
  }
  const primary = groups?.find(group => group.id === 'sequential');
  return primary?.source === 'rows' ? primary.rows : undefined;
}
export function primaryTraceRows(config?: SequentialSource | null) {
  const rows = primaryPrescriptionRows(config);
  return rows ? sequentialTraceRows(rows) : undefined;
}

type NativeSurface = OptalixInterferometerPrescription['routes'][number]['surfaces'][number];
export const prescriptionPoseFields = ['XDE', 'YDE', 'ZDE', 'ADE', 'BDE', 'CDE'] as const;
export type PrescriptionField = 'COM' | 'SUT' | 'CUY' | 'CUX' | 'GLA' | 'SREF' | 'THR' | 'REX' | 'REY' | 'GRY' | 'HOR' | typeof prescriptionPoseFields[number]
  | 'ASPHERE_MODE' | 'ASPHERE_K' | `ASPHERE_COEF_${number}`;
export function prescriptionValue(surface: NativeSurface, field: PrescriptionField): string {
  const value = (key: string) => [...surface.overrides, ...surface.prescription].find(line => line.split(/\s+/, 1)[0] === key)?.split(/\s+/).slice(1);
  if (field === 'COM') return surface.label;
  if (field === 'ASPHERE_MODE') return surface.asphere?.mode ?? 'none';
  if (field === 'ASPHERE_K') return String(surface.asphere?.conic ?? 0);
  if (field.startsWith('ASPHERE_COEF_')) return String(surface.asphere?.coefficients[Number(field.slice(13))] ?? 0);
  const poseIndex = prescriptionPoseFields.findIndex(key => key === field);
  if (poseIndex >= 0) return value(field)?.[0] ?? value('TILT')?.[poseIndex] ?? '0';
  if (field === 'SREF') return value('SREF')?.[0] ?? '1';
  if (field === 'THR') return value('THR')?.[0] ?? value('SREF')?.[1] ?? '0';
  if (field === 'GRY' || field === 'HOR') return value(field)?.[0] ?? '0';
  if (field === 'REX' || field === 'REY') return value(field)?.[0] ?? value('CIR')?.[0] ?? value('APE')?.[field === 'REX' ? 1 : 2] ?? '';
  if (field === 'CUY' || field === 'CUX') {
    const c = Number(value(field)?.[0] ?? (field === 'CUX' ? value('CUY')?.[0] : 0) ?? 0);
    return c === 0 ? 'INF' : String(1 / c);
  }
  return value(field)?.[0] ?? (field === 'SUT' ? 'SD' : 'AIR');
}

/** Persist changes into the prescription consumed by both rendering and the interferometer solver. */
export function editPrescriptionSurface(config: Configuration, group: RouteSubsystem, id: number, field: PrescriptionField, value: string) {
  const design = config.interferometerPrescription!.design;
  const surface = design.routes.find(r => r.setting === group.setting)?.surfaces.find(s => s.id === id);
  if (!surface || id < group.first || id > group.last) return;
  const previous = prescriptionValue(surface, field);
  if (previous === value) return;
  const sharedSection = !opticalSubsystems(config).some(g => g.source === 'route' && g.setting !== group.setting && g.first === group.first && g.last === group.last);
  const token = field === 'CUY' || field === 'CUX' ? (value === 'INF' ? '0' : String(1 / Number(value))) : value;
  for (const route of design.routes) {
    if (route.setting !== group.setting && !sharedSection) continue;
    const target = route.surfaces.find(s => s.id === id);
    if (!target || (route.setting !== group.setting && prescriptionValue(target, field) !== previous)) continue;
    if (field.startsWith('ASPHERE_')) {
      const asphere = target.asphere ??= {mode:'none',conic:0,coefficients:Array(10).fill(0)};
      if (field === 'ASPHERE_MODE' && (value === 'none' || value === 'even' || value === 'odd')) asphere.mode = value;
      else if (field === 'ASPHERE_K') asphere.conic = Number(value);
      else if (field.startsWith('ASPHERE_COEF_')) asphere.coefficients[Number(field.slice(13))] = Number(value);
    } else if (field === 'COM') {
      target.label = value;
      target.prescription = [...target.prescription.filter(line => !/^COM(?:\s|$)/.test(line)), 'COM ' + value];
    } else if (field === 'SREF') {
      const line = target.prescription.find(l => l.startsWith('SREF ')) ?? 'SREF 1 0';
      target.prescription = [...target.prescription.filter(l => !l.startsWith('SREF ')), line.replace(/^SREF\s+\S+/, 'SREF ' + value)];
    } else {
      target.overrides = [...target.overrides.filter(line => line.split(/\s+/, 1)[0] !== field), field + ' ' + token];
    }
  }
  if (field !== 'COM') {
    delete config.meridionalScan;
    delete config.meridionalScanComparison;
    delete config.cameraScanStudy;
  }
}
