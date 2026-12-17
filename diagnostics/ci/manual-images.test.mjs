import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {manualSite} from '../../scripts/manual-site.mjs';

test('published manual figures resolve to the reviewed images in both languages', () => {
  const site = manualSite();
  const figures = new Map();
  site.configResolved({root: process.cwd()});
  site.generateBundle.call({
    emitFile({fileName, source}) {
      const lang = /^manual\/(ja|en)\//.exec(fileName)?.[1];
      if (!lang) return;
      const images = figures.get(lang) ?? new Set();
      figures.set(lang, images);
      for (const [tag] of source.matchAll(/<img\b[^>]*>/gi)) {
        const src = /\bsrc="\.\.\/images\/([^"]+)"/.exec(tag)?.[1];
        if (!src) continue; // The shared masthead has its own logo.
        assert.match(src, /^[\w.-]+$/, fileName);
        assert.match(tag, /\balt="[^"]+"/, fileName + ' ' + src);
        const bytes = readFileSync(resolve('public/manual/images', src));
        assert.ok(bytes.length > 0, fileName + ' ' + src);
        const revision = /^(ja|en)-.+-([\da-f]{12})\.png$/.exec(src);
        if (revision) {
          assert.equal(revision[1], lang, fileName + ' ' + src);
          assert.equal(createHash('sha256').update(bytes).digest('hex').slice(0,12), revision[2],
            'Update the filename and its reference when recapturing ' + src);
        }
        images.add(src);
      }
    }
  });
  for (const lang of ['ja', 'en']) assert.ok(figures.get(lang)?.size, lang);
});
