import type { NativeOpdMapRequest } from './contracts/optics';

export function normalizeOpdDisplayMode(input: unknown): NonNullable<NativeOpdMapRequest['opdDisplayMode']> {
  switch (input) {
    case 'raw':
    case 'pistonRemoved':
    case 'pistonTiltRemoved':
    case 'pistonDefocusRemoved':
    case 'pistonTiltDefocusRemoved':
      return input;
    default:
      return 'pistonTiltRemoved';
  }
}
