import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {WIN_ANALYSIS_ITEMS} from '../../src/app/analysis-menu.ts';
import {manualSite} from '../../scripts/manual-site.mjs';

const root = new URL('../../', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL('documentation/manual/'+name+'.json',root),'utf8'));
const topics = read('methods');
const refs = read('bibliography');

test('manual methods cover every analysis menu entry and identify the source files', () => {
  assert.deepEqual(Object.values(topics).map(t=>t.analysis).filter(Boolean).sort(),
    WIN_ANALYSIS_ITEMS.map(t=>t.value).sort());
  assert.ok(topics.optimization);
  for (const ref of refs) {
    assert.equal(new URL(ref.url).protocol,'https:');
    if (!['theory','related','comparison'].includes(ref.basis))
      assert.ok(existsSync(new URL(ref.basis,root)),ref.basis);
  }
  for (const {files,notes} of Object.values(topics)) {
    assert.ok(files.length && notes.length);
    for (const name of files) assert.ok(existsSync(new URL(name,root)),name);
  }
});

test('both languages link from calculation notes to references and back', () => {
  const pages = new Map(), site = manualSite();
  site.configResolved({root:fileURLToPath(root)});
  site.generateBundle.call({emitFile({fileName,source}) { pages.set(fileName,source); }});
  for (const lang of ['ja','en']) {
    const get = key => pages.get('manual/'+lang+'/'+key+'.html');
    const index = get('references');
    for (const {id} of refs) assert.ok(index.includes('id="'+id+'"'),id);
    for (const [slug,topic] of Object.entries(topics)) {
      const page = get(slug);
      const ids=[...page.matchAll(/\sid="([^"]+)"/g)].map(m=>m[1]);
      assert.ok(ids.includes('method-references'),slug);
      assert.equal(new Set(ids).size,ids.length,lang+'/'+slug+' duplicate anchors');
      for (const note of topic.notes) for (const id of note.refs) {
        assert.ok(page.includes('href="references.html#'+id+'"'),slug+'/'+id);
        const entry = index.split('id="'+id+'"')[1].split('</div>')[0];
        assert.ok(entry.includes('href="'+slug+'.html#method-references"'),id+'/'+slug);
      }
    }
    assert.ok(get('optimization').includes('id="escape"'));
  }
});
