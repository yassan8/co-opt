import type {
  DesignConnection,
  PortRoute,
  PortRouteSet,
  PortRouteStep,
  PortRouteTraversalDirection,
} from '../data/surface-schema.ts';
import type { Configuration } from '../data/table-configuration.ts';

export interface PortRouteIssue {
  routeId: string;
  stepIndex?: number;
  connectionId?: string;
  port?: { surfaceId: string; portId: string };
  message: string;
}

export interface DirectedConnectionStep {
  connection: DesignConnection;
  direction: PortRouteTraversalDirection;
  departure: { surfaceId: string; portId: string };
  arrival: { surfaceId: string; portId: string };
}

export interface ResolvedPortRoute {
  route: PortRoute;
  steps: DirectedConnectionStep[];
  valid: boolean;
  issues: PortRouteIssue[];
}

export interface NormalizedPortRouteConfiguration {
  routes: PortRoute[];
  routeSets: PortRouteSet[];
  resolvedRoutes: ResolvedPortRoute[];
  issues: PortRouteIssue[];
  generated: boolean;
}

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function id(value: unknown): string {
  return String(value ?? '').trim();
}

function groupComponentIds(config: Configuration): Set<string> {
  return new Set((config.opticalSubsystems ?? []).map(group => 'sequential-group:' + group.id));
}

export function directConnectionStep(
  connection: DesignConnection,
  direction: PortRouteTraversalDirection,
): DirectedConnectionStep {
  const reverse = direction === 'reverse';
  return {
    connection,
    direction,
    departure: clone(reverse ? connection.to : connection.from),
    arrival: clone(reverse ? connection.from : connection.to),
  };
}

export function resolvePortRoute(config: Configuration, route: PortRoute): ResolvedPortRoute {
  const byId = new Map((config.designConnections ?? []).map((connection) => [id(connection.id), connection]));
  const blocks = new Set((config.opticalSurfaces ?? []).map(surface => surface.id));
  for (const groupId of groupComponentIds(config)) blocks.add(groupId);
  const issues: PortRouteIssue[] = [];
  const steps: DirectedConnectionStep[] = [];

  for (let stepIndex = 0; stepIndex < (route.steps ?? []).length; stepIndex += 1) {
    const step = route.steps[stepIndex];
    const connection = byId.get(id(step.connectionId));
    if (!connection) {
      issues.push({ routeId: route.id, stepIndex, connectionId: id(step.connectionId), message: 'Connection was removed.' });
      continue;
    }
    if (step.direction === 'reverse' && connection.allowReverse !== true) {
      issues.push({ routeId: route.id, stepIndex, connectionId: connection.id, message: 'Reverse traversal is disabled for this connection.' });
    }
    const directed = directConnectionStep(connection, step.direction === 'reverse' ? 'reverse' : 'forward');
    if (id(step.departurePortId)) directed.departure.portId = id(step.departurePortId);
    if (id(step.arrivalPortId)) directed.arrival.portId = id(step.arrivalPortId);
    if (!blocks.has(directed.departure.surfaceId)) {
      issues.push({ routeId: route.id, stepIndex, connectionId: connection.id, port: directed.departure, message: 'Departure component is missing.' });
    }
    if (!blocks.has(directed.arrival.surfaceId)) {
      issues.push({ routeId: route.id, stepIndex, connectionId: connection.id, port: directed.arrival, message: 'Arrival component is missing.' });
    }
    const previous = steps[steps.length - 1];
    if (previous && previous.arrival.surfaceId !== directed.departure.surfaceId) {
      issues.push({
        routeId: route.id,
        stepIndex,
        connectionId: connection.id,
        port: directed.departure,
        message: `Route is discontinuous after ${previous.arrival.surfaceId}:${previous.arrival.portId}.`,
      });
    } else if (previous && previous.arrival.surfaceId === directed.departure.surfaceId) {
      const componentId = directed.departure.surfaceId;
      if (groupComponentIds(config).has(componentId)) {
        const entry = previous.arrival.portId;
        const exit = directed.departure.portId;
        if (!((entry === 'front' && exit === 'back') || (entry === 'back' && exit === 'front'))) {
          issues.push({ routeId: route.id, stepIndex, connectionId: connection.id, port: directed.departure, message: 'Exact Sequential Group must be crossed between Front and Back.' });
        }
      }
    }
    steps.push(directed);
  }

  if (steps.length === 0) issues.push({ routeId: route.id, message: 'Route has no connection steps.' });
  const first = steps[0];
  const last = steps[steps.length - 1];
  if (route.sourceId && first && id(route.sourceId) !== first.departure.surfaceId) {
    issues.push({ routeId: route.id, stepIndex: 0, port: first.departure, message: 'Saved source does not match the first route component.' });
  }
  if (route.detectorId && last && id(route.detectorId) !== last.arrival.surfaceId) {
    issues.push({ routeId: route.id, stepIndex: steps.length - 1, port: last.arrival, message: 'Saved detector does not match the last route component.' });
  }
  return { route: clone(route), steps, valid: issues.length === 0 && route.enabled !== false, issues };
}

function sourceAndDetectorIds(config: Configuration): { sources: Set<string>; detectors: Set<string> } {
  const surfaces = config.opticalSurfaces ?? [];
  const sources = new Set<string>();
  const detectors = new Set<string>();
  for (const {id: blockId, type} of surfaces) {
    if (type === 'BroadbandSource' || type === 'FrequencyCombSource') sources.add(blockId);
    if (type === 'AreaDetector' || type === 'TimeDetector') detectors.add(blockId);
  }
  return { sources, detectors };
}

function inferredLabel(index: number, detectorId: string): string {
  return detectorId ? `Path ${index + 1} → ${detectorId}` : `Optical path ${index + 1}`;
}

/** Auto discovery deliberately rejects cycles. Round trips and recombination stay explicit. */
export function discoverSimplePortRoutes(config: Configuration, maxSteps = 64): PortRoute[] {
  const connections = config.designConnections ?? [];
  const { sources, detectors } = sourceAndDetectorIds(config);
  const edgesByDeparture = new Map<string, DirectedConnectionStep[]>();
  for (const connection of connections) {
    const forward = directConnectionStep(connection, 'forward');
    const list = edgesByDeparture.get(forward.departure.surfaceId) ?? [];
    list.push(forward);
    edgesByDeparture.set(forward.departure.surfaceId, list);
    if (connection.allowReverse === true) {
      const reverse = directConnectionStep(connection, 'reverse');
      const reverseList = edgesByDeparture.get(reverse.departure.surfaceId) ?? [];
      reverseList.push(reverse);
      edgesByDeparture.set(reverse.departure.surfaceId, reverseList);
    }
  }

  const found: PortRoute[] = [];
  const exactGroups = groupComponentIds(config);
  const visit = (
    sourceId: string,
    componentId: string,
    entryPortId: string | null,
    steps: PortRouteStep[],
    usedConnections: Set<string>,
    visitedPorts: Set<string>,
    visitedComponents: Set<string>,
  ) => {
    if (steps.length > maxSteps) return;
    if (detectors.has(componentId) && steps.length > 0) {
      const routeIndex = found.length;
      found.push({
        id: `auto-route-${routeIndex + 1}`,
        label: inferredLabel(routeIndex, componentId),
        enabled: true,
        sourceId: sourceId,
        detectorId: componentId,
        steps: clone(steps),
      });
      return;
    }
    for (const edge of edgesByDeparture.get(componentId) ?? []) {
      if (usedConnections.has(edge.connection.id)) continue;
      const departurePort = edge.departure.portId;
      if (entryPortId && exactGroups.has(componentId)) {
        const canonicalEntry = entryPortId;
        const crossesGroup = (canonicalEntry === 'front' && departurePort === 'back')
          || (canonicalEntry === 'back' && departurePort === 'front');
        if (!crossesGroup) continue;
      }
      const arrivalPort = edge.arrival.portId;
      const portKey = `${edge.arrival.surfaceId}:${arrivalPort}`;
      if (visitedPorts.has(portKey) || visitedComponents.has(edge.arrival.surfaceId)) continue;
      const nextUsed = new Set(usedConnections);
      nextUsed.add(edge.connection.id);
      const nextVisited = new Set(visitedPorts);
      nextVisited.add(portKey);
      const nextComponents = new Set(visitedComponents);
      nextComponents.add(edge.arrival.surfaceId);
      visit(
        sourceId,
        edge.arrival.surfaceId,
        arrivalPort,
        [...steps, { connectionId: edge.connection.id, direction: edge.direction }],
        nextUsed,
        nextVisited,
        nextComponents,
      );
    }
  };
  for (const sourceId of sources) visit(sourceId, sourceId, null, [], new Set(), new Set([`${sourceId}:emit`]), new Set([sourceId]));
  return found;
}

function createRouteSets(config: Configuration, routes: PortRoute[]): PortRouteSet[] {
  const resolved = routes.map((route) => resolvePortRoute(config, route)).filter((route) => route.valid);
  const detectorRoutes = new Map<string, string[]>();
  for (const entry of resolved) {
    const detectorId = id(entry.route.detectorId) || id(entry.steps[entry.steps.length - 1]?.arrival.surfaceId);
    if (!detectorId) continue;
    const list = detectorRoutes.get(detectorId) ?? [];
    list.push(entry.route.id);
    detectorRoutes.set(detectorId, list);
  }
  return Array.from(detectorRoutes, ([detectorId, routeIds], index) => ({
    id: `route-set-${index + 1}`,
    label: `Detector ${detectorId}`,
    detectorId,
    routeIds,
    measurementRouteId: routeIds[0],
    referenceRouteId: routeIds[1],
  }));
}

export function normalizePortRouteConfiguration(config: Configuration): NormalizedPortRouteConfiguration {
  const saved = Array.isArray(config.portRoutes) ? clone(config.portRoutes) : [];
  const baseRoutes = saved.length ? saved : discoverSimplePortRoutes(config);
  const routes = baseRoutes.map((route) => {
    const resolved = resolvePortRoute(config, route);
    const first = resolved.steps[0];
    const last = resolved.steps[resolved.steps.length - 1];
    return {
      ...route,
      // The ordered path is authoritative. Keeping duplicate endpoint IDs as
      // the source of truth made a renamed/replaced Source or Detector leave a
      // visually correct route in an unusable "missing endpoint" state.
      sourceId: first?.departure.surfaceId || id(route.sourceId) || undefined,
      detectorId: last?.arrival.surfaceId || id(route.detectorId) || undefined,
    };
  });
  const routeSets = Array.isArray(config.routeSets) && config.routeSets.length > 0
    ? clone(config.routeSets)
    : createRouteSets(config, routes);
  const resolvedRoutes = routes.map((route) => resolvePortRoute(config, route));
  return {
    routes,
    routeSets,
    resolvedRoutes,
    issues: resolvedRoutes.flatMap((route) => route.issues),
    generated: saved.length === 0,
  };
}
