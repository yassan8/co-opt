export interface RouteAsphere {
  mode: 'none' | 'even' | 'odd';
  conic: number;
  coefficients: number[];
}

export interface OptalixInterferometerPrescription {
  detectorSurface: number;
  routes: Array<{
    setting: number;
    surfaces: Array<{ id: number; label: string; prescription: string[]; overrides: string[]; worldFrame?: number[]; asphere?: RouteAsphere }>;
  }>;
}

export function resolveOptalixLayout(route: OptalixInterferometerPrescription['routes'][number]) {
  const frames = new Map<number, Matrix4>();
  return route.surfaces.map((surface, index) => {
    const fields = new Map(surface.prescription.map(line => {
      const [key, ...values] = line.split(/\s+/);
      return [key, values] as const;
    }));
    const [reference, offset = '0'] = fields.get('SREF') ?? ['1'];
    const ref = reference === 'AUTO' ? route.surfaces[index - 1]?.id ?? 1 : Number(reference);
    const tilt = Array.from({ length: 6 }, (_, i) => Number(fields.get('TILT')?.[i] ?? 0));
    let distance = Number(offset);
    for (const override of surface.overrides) {
      const [key, value] = override.split(' ');
      const index = ['XDE', 'YDE', 'ZDE', 'ADE', 'BDE', 'CDE'].indexOf(key);
      if (index >= 0) tilt[index] = Number(value);
      else if (key === 'THR') distance = Number(value);
      else fields.set(key, [value]);
    }
    const rad = -Math.PI / 180;
    const frame = new Matrix4().makeRotationFromEuler(new Euler(tilt[3] * rad, tilt[4] * rad, tilt[5] * rad, 'XYZ'))
      .setPosition(tilt[0], tilt[1], distance + tilt[2]);
    if (surface.worldFrame) {
      frame.fromArray(surface.worldFrame);
    } else if (ref > 1 || (reference === 'AUTO' && index > 0)) {
      const parent = frames.get(ref);
      if (!parent) throw new Error(`S${surface.id} references unresolved S${ref}.`);
      frame.premultiply(parent);
    }
    frames.set(surface.id, frame);
    return { id: surface.id, label: surface.label, position: new Vector3().setFromMatrixPosition(frame),
      normal: new Vector3(0, 0, 1).transformDirection(frame), frame, fields, asphere: surface.asphere };
  });
}

/** Keep the per-configuration geometry for explicit INT2P paths. */
export function readOptalixInterferometer(text: string): OptalixInterferometerPrescription {
  const arms = /^\s*INT2P\s+(\d+)\s+(\d+)\s+(\d+)\b/m.exec(text);
  if (!arms) throw new Error('The OpTaliX file has no INT2P interferometer declaration.');
  const [, first, second, detector] = arms.map(Number);
  const surfaces = new Map<number, { label: string; lines: string[]; zoom: string[][] }>();
  const zoom: Array<{ id: number; fields: string[] }> = [];
  let active: number | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const surface = /^SUR\s+(\d+)\b/.exec(line);
    const override = /^ZOO\s+(\S+)\s+S(\d+)\s+(.+)$/.exec(line);
    if (surface) {
      active = Number(surface[1]);
      surfaces.set(active, { label: '', lines: [], zoom: [] });
    } else if (override) {
      zoom.push({ id: Number(override[2]), fields: [override[1], ...override[3].split(/\s+/)] });
    } else if (active !== undefined && /^\s+/.test(raw) && line) {
      const entry = surfaces.get(active)!;
      entry.lines.push(line);
      if (line.startsWith('COM ')) entry.label = line.slice(4);
    }
  }
  for (const entry of zoom) surfaces.get(entry.id)?.zoom.push(entry.fields);
  if (first < 1 || second < 1 || first === second || !surfaces.has(detector)) {
    throw new Error('INT2P must identify two distinct configurations and a defined detector surface.');
  }
  return { detectorSurface: detector, routes: [first, second].map(setting => ({
    setting,
    surfaces: Array.from(surfaces).filter(([id]) => id > 0 && id <= detector).sort(([a], [b]) => a - b).map(([id, entry]) => ({
      id,
      label: entry.label,
      prescription: entry.lines,
      overrides: entry.zoom.flatMap(([key, ...values]) => values[setting - 1] === undefined
        ? [] : [`${key} ${values[setting - 1]}`]),
    })),
  })) };
}
import { Euler, Matrix4, Vector3 } from 'three';
