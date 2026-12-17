import type { Configuration } from '../data/table-configuration';
import { opticalSubsystems, type RowSubsystem } from '../data/optical-subsystems';
import { compileSubsystemPaths } from './subsystem-interferometer';
import { interferometerIndex } from './interferometer-prescription-trace';
import { resolveOptalixLayout } from '../import-export/optalix-interferometer';
import type { Beam } from './interferogram-detector';

function resolveRoutes(config: Configuration) {
  const groups = opticalSubsystems(config);
  if (groups.length) return compileSubsystemPaths(config);
  // Older sequential files can consist of LDE rows only.
  if (!config.opticalSystem?.length) throw Error('No optical path.');
  const group: RowSubsystem = {id:'sequential', name:config.name, source:'rows', visible:true,
    positionMm:[0,0,0], rotationDeg:[0,0,0], rows:config.opticalSystem};
  return compileSubsystemPaths({...config, opticalSubsystems:[group]});
}

export function availablePaths(configs: Configuration[]) {
  const errors: string[] = [];
  const paths = configs.flatMap(config => {
    try {
      const routes = resolveRoutes(config);
      const groups = opticalSubsystems(config);
      return routes.map(({route,groupIds},i) => {
        const arm = groups.find(g => groupIds.includes(g.id) &&
          !routes.some(other => other.route !== route && other.groupIds.includes(g.id)));
        const suffix = routes.length > 1 ? ' / ' + (i+1) + (arm ? ' · ' + arm.name : '') : '';
        return {key:JSON.stringify([config.id,i]), config, route, name:config.name+suffix};
      });
    } catch(e) { errors.push(config.name + ' · ' + (e instanceof Error ? e.message : String(e))); return []; }
  });
  return {paths,errors};
}

export function prepareBeam(path: ReturnType<typeof availablePaths>['paths'][number], wavelengthNm: number, end: number): Beam {
  const config = path.config;
  const index = interferometerIndex(config.scanAirIndex ?? config.interferometerPrescription?.airIndex);
  const surfaces = path.route.surfaces.slice(0,end+1);
  if (surfaces.length < 2) throw Error('Choose an observation surface after the entrance.');
  const route = {...path.route, surfaces};
  const layout = resolveOptalixLayout(route);
  const materials = new Set(layout.map(s => s.fields.get('GLA')?.[0] ?? 'AIR'));
  const indices = Object.fromEntries(Array.from(materials, m => [m,index(m,wavelengthNm)]));
  return {route, indices, diameter:Number(config.systemData?.entrancePupilDiameterMm) || 0};
}
