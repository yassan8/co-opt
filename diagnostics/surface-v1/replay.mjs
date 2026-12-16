// Reference process is kept separate from the Native Rust WebView.
import '../../tools/local/model.mjs';
import {readFileSync} from 'node:fs';
import {runSavedAnalysis} from '../../src/analysis/saved-design.mjs';
import {transportCases} from './transport-cases.mjs';

const fixture=name=>JSON.parse(readFileSync('tests/fixtures/surface-'+name+'.json','utf8'));
const output=[];
for (const {request} of transportCases(fixture('e1'),fixture('v1').groups.nurbs)) {
  const result=await runSavedAnalysis(request);
  if (result.conditions?.backend!=='rust-wasm') throw Error('Expected Rust-WASM reference');
  output.push(result);
}
process.stdout.write(JSON.stringify(output));
