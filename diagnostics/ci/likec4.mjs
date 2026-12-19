import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

const source = readFileSync('documentation/architecture/co-opt.c4', 'utf8');
const ids = [...source.matchAll(/^\s*view\s+(\w+)[^{\n]*\{/gm)].map(match => match[1]);
const views = [...source.matchAll(/^\s*view\s+(\w+)[^{\n]*\{\s*title\s+'([^']+)'/gm)];
assert.deepEqual(views.map(match => match[1]), ids, 'Each view needs a title');
for (const id of ['index', 'phoneDesign', 'nativeFft', 'surfacePath', 'surfaceCalculation', 'surfaceEditing', 'surfaceAnalysis', 'optimizerWorkflow', 'surfaceShapeReview', 'pupilAiming', 'pupilAcceleration', 'pupilIntegration', 'pupilVerification', 'requirementPath', 'automationFlow', 'priorities', 'implementationStatus', 'autoEdgeChecks', 'ciToday', 'implemented', 'spectralPsf', 'executionUi', 'instructions']) {
  assert.ok(ids.includes(id), 'Missing architecture view: ' + id);
}
// A title alone can appear while the diagram is empty. For the release
// views also require the actual stages and connections to fit a laptop.
const flows = {
  index: {
    group: '', edges: 6,
    stages: 'routing audit roadmap current entry target pipeline automation delivery',
  },
  implemented: {
    group: 'current', edges: 21,
    stages: 'cli mcp workspace web desktop downloads saved psf rust wasm execution',
  },
  phoneDesign: {
    group: 'current.web', edges: 9,
    stages: 'display small large variables diagram evaluate proof',
  },
  surfacePath: {
    group: 'current.saved', edges: 8,
    stages: 'inputs resolve classic contract wasm native core proof',
  },
  surfaceCalculation: {
    group: 'pupilSurface', edges: 8,
    stages: 'geometry sampling trace quality metrics gradient refine evidence',
  },
  surfaceEditing: {
    group: 'surfaceTools', edges: 7,
    stages: 'lens coefficients settings project layout results solver',
  },
  surfaceAnalysis: {
    group: 'lensAnalysis', edges: 10,
    stages: 'lens normal gauss trace geometry image study checks',
  },
  optimizerWorkflow: {
    group: 'optimizerStudy', edges: 19,
    stages: 'variables objectives panel monitor multistart standard coefficients bounds trialLimits spot rayStep aperture proof timed',
  },
  surfaceShapeReview: {
    group: 'surfaceReview', edges: 10,
    stages: 'draft equation survey local sag gap scope design',
  },
  pupilAiming: {
    group: 'stopSolution', edges: 9,
    stages: 'fan solve continuation physical draw blocked unresolved compare',
  },
  pupilAcceleration: {
    group: 'apertureSpeed', edges: 9,
    stages: 'input contact fallback search paired direct reduce comparison',
  },
  pupilVerification: {
    group: 'pupilValidation', edges: 12,
    stages: 'cases matched separate axial offAxis allFields differential record',
  },
  pupilIntegration: {
    group: 'pupilDomain', edges: 10,
    stages: 'request fixed limits weights rays integral sensitivity reference',
  },
  requirementPath: {
    group: 'merit', edges: 9,
    stages: 'inputs kernel browser host regression optiland external decision',
  },
  nativeFft: {
    group: 'current.gpu', edges: 9,
    stages: 'profile cpu aim cube cufft output validation',
  },
  executionUi: {
    group: 'current.execution', edges: 8,
    stages: 'start nativeCall wasmCall scriptCall trace receipt test',
  },
  spectralPsf: {
    group: 'current.psf', edges: 8,
    stages: 'request select browser native general output parity',
  },
  automationFlow: {
    group: 'automation', edges: 14,
    stages: 'commit contracts physics web desktop integration compare decision stop pages prepare release',
  },
  implementationStatus: {
    group: 'audit', edges: 6,
    stages: 'access host testing browsers reuse coverage shared performance quality',
  },
  autoEdgeChecks: {
    group: 'edgeAudit', edges: 7,
    stages: 'design trial trace compare repair decide commit rollback',
  },
  priorities: {
    group: 'roadmap', edges: 5,
    stages: 'verify timing core jobs contracts gpu',
  },
  ciToday: {
    group: 'pipeline', edges: 19,
    stages: 'pr local diagnostics dev typecheck native optics vite regression desktop parity gate bundle pages kits publish',
  },
};

async function checkFlow(page, id) {
  const { group, edges, stages } = flows[id];
  const nodes = stages.split(' ').map(stage => group ? group + '.' + stage : stage);
  try {
    await page.waitForFunction(({ nodes, edges }) => {
      if (document.querySelectorAll('.react-flow__edge').length < edges) return false;
      const rendered = new Map(Array.from(document.querySelectorAll('.react-flow__node'), n => [n.dataset.id, n]));
      return nodes.every(key => {
        const node = rendered.get(key);
        if (!node?.innerText.trim()) return false;
        const { x, y, width, height } = node.getBoundingClientRect();
        return width >= 145 && height >= 78 && x >= 0 && y >= 0 && x + width <= innerWidth && y + height <= innerHeight;
      });
    }, { nodes, edges }, { timeout: 10000 });
  } catch (error) {
    const boxes = await page.locator('.react-flow__node').evaluateAll(elements => elements.map(n => {
      const { x, y, width, height } = n.getBoundingClientRect();
      return [n.dataset.id, ...[x, y, width, height].map(Math.round)];
    }));
    const count = await page.locator('.react-flow__edge').count();
    throw new Error(id + ': expected ' + nodes.length + ' readable stages and at least ' + edges
      + ' links. Found ' + count + ' links. Nodes [id,x,y,w,h] ' + JSON.stringify(boxes), { cause: error });
  }
}

const url = pathToFileURL('tools/development/generated/likec4/index.html').href;
const browser = await chromium.launch({
  headless: true,
  channel: process.platform === 'win32' && process.env.COOPT_CHROMIUM !== '1' ? 'msedge' : undefined,
});
try {
  const page = await browser.newPage({ offline: true, viewport: { width: 1440, height: 930 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const [, id, title] of views) {
    await page.goto(url + '#/view/' + id + '/');
    await page.waitForFunction(title => document.body.innerText.includes(title)
      && document.querySelectorAll('.react-flow__node').length > 0, title, { timeout: 15000 });
    await page.locator('.react-flow__node').first().waitFor({ state: 'visible', timeout: 10000 });
    if (flows[id]) await checkFlow(page, id);
    assert.deepEqual(errors, [], id + ': diagram rendering error');
    console.log('LikeC4 offline: ' + id + ' — ' + title);
  }
  console.log(views.length + ' diagrams verified');
} finally {
  await browser.close();
}
