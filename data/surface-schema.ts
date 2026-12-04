export const PRESCRIPTION_VERSION = '0.2';
export const DEFAULT_STOP_SEMI_DIAMETER = 5;
export const PHYSICAL_SURFACE_TYPES = [
  'BroadbandSource',
  'FrequencyCombSource',
  'BeamSplitter',
  'FoldMirror',
  'NDFilter',
  'ReflectionGrating',
  'Target',
  'AreaDetector',
  'TimeDetector',
  'STLObject',
] as const;

export type PhysicalSurfaceType = typeof PHYSICAL_SURFACE_TYPES[number];
export interface DesignConnectionEndpoint {
  surfaceId: string;
  portId: string;
}

export interface DesignConnection {
  id: string;
  from: DesignConnectionEndpoint;
  to: DesignConnectionEndpoint;
  distanceMm: number;
  azimuthDeg?: number;
  elevationDeg?: number;
  /** Passive connections may be traversed in either direction by an explicit route. */
  allowReverse?: boolean;
  autoPlace: boolean;
  /** Distinguishes ordinary generated placement from an intentional geometry override. */
  placementOverride?: boolean;
  pathLabel?: string;
  /** Continuous route-layout variables use the same F/V convention as optical variables. */
  variables?: Partial<Record<'distanceMm' | 'azimuthDeg' | 'elevationDeg', {
    value?: number;
    optimize?: { mode?: 'F' | 'V'; min?: number; max?: number; scale?: number };
  }>>;
  manualOffset?: {
    positionMm: { x: number; y: number; z: number };
    rotationDeg: { x: number; y: number; z: number };
  };
}

export type PortRouteTraversalDirection = 'forward' | 'reverse';

export interface PortRouteStep {
  connectionId: string;
  direction: PortRouteTraversalDirection;
  /** Route-specific port used when one physical link returns through another optical port. */
  departurePortId?: string;
  arrivalPortId?: string;
}

export interface PortRoute {
  id: string;
  label: string;
  enabled?: boolean;
  sourceId?: string;
  detectorId?: string;
  /** An explicit ordered list may reference the same connection more than once. */
  steps: PortRouteStep[];
}

export interface PortRouteSet {
  id: string;
  label: string;
  detectorId: string;
  routeIds: string[];
  measurementRouteId?: string;
  referenceRouteId?: string;
  /** Added to measurement OPL - reference OPL for calibrated interference. */
  opdCalibrationMm?: number;
}
