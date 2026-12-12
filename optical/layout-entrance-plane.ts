type Point = { x: number; y: number; z: number };
type Ray = {
  objectIndex?: number;
  type?: string;
  originalRay?: { objectIndex?: number; objIndex?: number; type?: string };
  rayPath?: Point[];
  rayPathToTarget?: Point[];
};
type Plane = Point & { offset: number; chief: boolean };

const field = (ray: Ray) => Number(ray.objectIndex ?? ray.originalRay?.objectIndex ?? ray.originalRay?.objIndex ?? 0);
const pathOf = (ray: Ray) => ray.rayPath ?? ray.rayPathToTarget ?? [];
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y + a.z * b.z;

// Anchor each bundle on its chief at the requested display distance. Work
// in 3D before projecting a section, without changing any traced coordinates.
export function layoutEntrancePlanes(rays: Ray[], entranceZ: number | null) {
  const planes = new Map<number, Plane>();
  if (entranceZ !== null && Number.isFinite(entranceZ)) {
    for (const ray of rays) {
      const id = field(ray);
      const chief = (ray.originalRay?.type || ray.type || '').toLowerCase() === 'chief';
      // A clipped chief can be absent. Infinite-object rays are parallel within a field.
      if (planes.has(id) && (!chief || planes.get(id)!.chief)) continue;
      const [start, hit] = pathOf(ray);
      if (!start || !hit) continue;
      const dx = hit.x - start.x, dy = hit.y - start.y, dz = hit.z - start.z;
      const length = Math.hypot(dx, dy, dz);
      if (!Number.isFinite(length) || Math.abs(dz) < 1e-12) continue;
      const plane = {x:dx/length, y:dy/length, z:dz/length, offset:0, chief};
      plane.offset = dot(plane, hit) + (entranceZ - hit.z) / plane.z;
      planes.set(id, plane);
    }
    // For an extremely short display distance move the whole plane upstream
    // rather than letting one end of a tilted fan start inside the first lens.
    for (const ray of rays) {
      const plane = planes.get(field(ray));
      const hit = pathOf(ray)[1];
      if (!plane || !hit) continue;
      const limit = dot(plane, hit);
      if (Number.isFinite(limit)) plane.offset = Math.min(plane.offset, limit - 1e-4);
    }
  }

  return (ray: Ray, path: Point[]) => {
    const plane = planes.get(field(ray));
    const [start, hit] = path;
    if (!plane || !start || !hit) return path;
    const dx = hit.x - start.x, dy = hit.y - start.y, dz = hit.z - start.z;
    const projection = plane.x * dx + plane.y * dy + plane.z * dz;
    if (!(projection > 1e-12)) return path;
    const t = (plane.offset - dot(plane, hit)) / projection;
    if (!Number.isFinite(t) || t >= 0) return path;
    return [{ ...start, x:hit.x + t*dx, y:hit.y + t*dy, z:hit.z + t*dz }, ...path.slice(1)];
  };
}
