import { storageGetItem, storageSetItem } from './ui-storage-gateway.ts';

export const OPTIMIZE_RAY_GRID_SIZE_KEY = 'coopt.optimize.rayGridSize';
export const OPTIMIZE_RAY_GRID_SIZES = [4, 8, 16, 32, 64, 128, 256, 512, 1024] as const;
export type OptimizeRayGridSize = number;

export const DEFAULT_OPTIMIZE_RAY_GRID_SIZE: OptimizeRayGridSize = 8;

export function sanitizeOptimizeRayGridSize(value: unknown): OptimizeRayGridSize {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 4 && Number.isSafeInteger(parsed * parsed)
    ? parsed
    : DEFAULT_OPTIMIZE_RAY_GRID_SIZE;
}

export function loadOptimizeRayGridSize(): OptimizeRayGridSize {
  try {
    return sanitizeOptimizeRayGridSize(storageGetItem(OPTIMIZE_RAY_GRID_SIZE_KEY));
  } catch (_) {
    return DEFAULT_OPTIMIZE_RAY_GRID_SIZE;
  }
}

export function saveOptimizeRayGridSize(value: unknown): OptimizeRayGridSize {
  const gridSize = sanitizeOptimizeRayGridSize(value);
  try {
    storageSetItem(OPTIMIZE_RAY_GRID_SIZE_KEY, String(gridSize));
  } catch (_) {}
  return gridSize;
}

export function optimizeRayCountFromGridSize(value: unknown): number {
  const gridSize = sanitizeOptimizeRayGridSize(value);
  return gridSize * gridSize;
}
