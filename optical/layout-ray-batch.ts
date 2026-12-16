import { displayColour, readPalette } from '../src/shared/optical-palette';
import { BufferAttribute, BufferGeometry, LineBasicMaterial, LineSegments, type Object3D } from 'three';

// Object zero uses blue for the layout cross, red for ordinary numbered rays.
const colors = [0xff0000, 0x00cc00, 0xff8000, 0x8000ff, 0xff0080, 0x00ff80, 0xffff00, 0xaa00ff, 0xffaa00, 0x00aaff];

export function rayLineColor(objectId: string | number): number {
  if (typeof objectId === 'number') return colors[objectId % colors.length];
  const key = String(objectId ?? '').split('-ray', 1)[0];
  if (key === 'cross-horizontal' || key === 'cross-vertical') return 0x0000ff;
  const field = /^(?:chief|rim-reference|cross-horizontal|cross-vertical)-obj(\d+)$/.exec(key);
  if (field) return field[1] === '0' ? 0x0000ff : colors[Number(field[1]) % colors.length];
  let hash = 0;
  for (const c of String(objectId ?? '')) hash += c.charCodeAt(0);
  return colors[hash % colors.length];
}

// Recolour existing ray batches without recomputing the optical system or
// resetting the camera. Each batch retains its original material colour.
export function updateRayPalette(host: any) {
  const scene=host.scene ?? host.getScene?.();
  const camera=host.camera ?? host.getCamera?.();
  const renderer=host.renderer ?? host.getRenderer?.();
  const mode=readPalette('layout');
  scene?.traverse?.((line:any)=>{
    const info=line.userData?.opticalPalette;
    if (!info || !line.material?.color) return;
    const colour=displayColour(mode,info.slot,info.um);
    line.material.color.set(colour ?? info.original);
  });
  if (scene && camera) renderer?.render?.(scene,camera);
}


type Point = { x: number; y: number; z: number };
type Path = { points: readonly Point[]; rayNumber: number };
export type RaySpan = { start: number; count: number; rayNumber: number; objectId: string };

/** Collect consecutive rays with the same field and orientation. Never reorder
 * overlapping fields or join the last point of one ray to the next ray. */
export class LayoutRayBatch {
  private key = '';
  private um?: number;
  private paths: Path[] = [];
  private capacity = 0;

  constructor(private readonly parent: Object3D, private readonly projection?: 'XZ' | 'YZ') {}

  add(key: string, rayNumber: number, points: readonly Point[], wavelengthUm?: number) {
    if (points.length < 2) return;
    if (this.key !== key || this.um !== wavelengthUm) this.flush();
    this.um = wavelengthUm;
    this.key = key;
    this.paths.push({ points, rayNumber });
    this.capacity += points.length;
  }

  flush() {
    if (!this.paths.length) return;
    const xyz = new Float32Array(this.capacity * 3);
    const Index = this.capacity >= 65535 ? Uint32Array : Uint16Array;
    const indices = new Index(2 * (this.capacity - this.paths.length));
    const raySpans: RaySpan[] = [];
    let vertices = 0, end = 0;
    for (const {points, rayNumber} of this.paths) {
      const start = vertices;
      for (const point of points) {
        if (!Number.isFinite(point?.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) continue;
        xyz[3 * vertices] = this.projection === 'YZ' ? 0 : point.x;
        xyz[3 * vertices + 1] = this.projection === 'XZ' ? 0 : point.y;
        xyz[3 * vertices + 2] = point.z;
        if (vertices > start) {
          indices[end++] = vertices - 1;
          indices[end++] = vertices;
        }
        vertices++;
      }
      if (vertices - start < 2) { vertices = start; continue; }
      raySpans.push({ start, count: vertices - start, rayNumber, objectId: this.key + '-ray' + rayNumber });
    }
    this.capacity = 0;
    this.paths.length = 0;
    if (!raySpans.length) return;

    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(xyz.subarray(0, vertices * 3), 3));
    geometry.setIndex(new BufferAttribute(indices.subarray(0, end), 1));
    const slot=Number(/-obj(\d+)$/.exec(this.key)?.[1] ?? 0);
    const original=rayLineColor(this.key);
    const material = new LineBasicMaterial({
      color: displayColour(readPalette('layout'),slot,this.um) ?? original, linewidth: 2, depthTest: false, depthWrite: false,
    });
    const lines = new LineSegments(geometry, material);
    lines.renderOrder = 100000;
    lines.frustumCulled = false;
    lines.userData = {
      opticalPalette: {slot, um:this.um, original},
      type: 'optical-ray', rayType: 'crossBeam', isRayLine: true, colorMode: 'object',
      objectId: raySpans[0].objectId, rayNumber: raySpans[0].rayNumber, raySpans,
    };
    this.parent.add(lines);
  }
}
