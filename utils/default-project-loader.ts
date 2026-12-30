export const DEFAULT_EXAMPLE_FILE = 'JPA1981042208_ex1.json';

// New examples stay in the development menu until explicitly published.
const EXAMPLE_PROJECT_MODULES = import.meta.env.DEV
  ? import.meta.glob('../Examples/*.json', { eager: true, import: 'default' })
  : import.meta.glob([
      '../Examples/JPA1981042208_ex1.json',
      '../Examples/Cooke Triplet Start.json',
      '../Examples/Double Gauss Optimization Start.json',
      '../Examples/Double Gauss F2 Reference Start.json',
      '../Examples/Multi-zone Asphere Optimization Start.json',
      '../Examples/Multilayer AR Lens.json',
      '../Examples/Dielectric Mirror 12 Layers.json',
      '../Examples/Polarizers and Quarter Wave Plate.json',
      '../Examples/Kinoform 8 Levels.json',
      '../Examples/Gaussian Laser Focus.json',
      '../Examples/Linear Grating Spectrum.json',
      '../Examples/LED Collimator.json',
      '../Examples/Pattern Projection.json',
      '../Examples/Afocal Telescope.json',
      '../Examples/Interferogram Two Paths.json',
      '../Examples/Fizeau_Interferometer.json',
      '../Examples/Mach-Zehnder Interferometer.json',
      '../Examples/US3834556_RETROFUCUS WIDE-ANGLE LENS SYSTEM_1／3.5.json',
      '../Examples/WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json',
    ], { eager: true, import: 'default' });

type ExampleProjectEntry = {
  fileName: string;
  project: unknown;
};

function buildExampleProjectEntries(): ExampleProjectEntry[] {
  return Object.entries(EXAMPLE_PROJECT_MODULES)
    .map(([modulePath, project]) => ({
      fileName: modulePath.split('/').pop() || modulePath,
      project,
    }))
    .sort((left, right) => {
      if (left.fileName === DEFAULT_EXAMPLE_FILE) return -1;
      if (right.fileName === DEFAULT_EXAMPLE_FILE) return 1;
      return left.fileName.localeCompare(right.fileName);
    });
}

const EXAMPLE_PROJECT_ENTRIES = buildExampleProjectEntries();

function cloneExampleProject<T>(project: T): T {
  return JSON.parse(JSON.stringify(project)) as T;
}

function normalizeExampleFileName(fileName: string): string {
  const normalized = String(fileName || '').trim();
  if (!normalized) return DEFAULT_EXAMPLE_FILE;
  return normalized.endsWith('.json') ? normalized : `${normalized}.json`;
}

export function listBundledExampleProjectFiles(): string[] {
  return EXAMPLE_PROJECT_ENTRIES.map((entry) => entry.fileName);
}

export async function loadBundledExampleProjectJson(fileName = DEFAULT_EXAMPLE_FILE): Promise<any> {
  const normalizedFileName = normalizeExampleFileName(fileName);
  const entry = EXAMPLE_PROJECT_ENTRIES.find((candidate) => candidate.fileName === normalizedFileName);
  if (!entry) {
    throw new Error(`Example project not found: ${normalizedFileName}`);
  }
  return cloneExampleProject(entry.project);
}