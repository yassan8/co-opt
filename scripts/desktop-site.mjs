import { readFileSync } from 'node:fs';

// Preserve the Pages path and browser-specific scripts in normal Web builds.
// The WebView runs from its own origin with no CDN or analytics dependency.
export function desktopSite() {
  const files = {
    'vendor/tabulator.min.css': 'tabulator-tables/dist/css/tabulator.min.css',
    'vendor/tabulator.min.js': 'tabulator-tables/dist/js/tabulator.min.js',
    'vendor/lz-string.min.js': 'lz-string/libs/lz-string.min.js',
    'legal/tabulator.txt': 'tabulator-tables/LICENSE',
    'legal/lz-string.txt': 'lz-string/LICENSE',
  };
  return [
    {
      name: 'desktop-html',
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          return html.replace(/<!-- web-only:start -->[\s\S]*?<!-- web-only:end -->/g, '')
            .replace('href="/co-opt/favicon.ico"', 'href="/favicon.ico"');
        },
      },
      generateBundle() {
        for (const [fileName, from] of Object.entries(files)) {
          this.emitFile({ type: 'asset', fileName, source: readFileSync('node_modules/' + from) });
        }
      },
    },
    {
      name: 'desktop-vendor',
      transformIndexHtml: {
        order: 'post',
        handler(html) {
          return html.replace('</head>', `  <link href="/vendor/tabulator.min.css" rel="stylesheet">
  <script src="/vendor/tabulator.min.js"></script>
  <script src="/vendor/lz-string.min.js"></script>
</head>`);
        },
      },
    },
  ];
}
