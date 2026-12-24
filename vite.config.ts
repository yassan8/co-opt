import { createHash } from 'node:crypto';
import { defineConfig } from "vite";
import { desktopSite } from './scripts/desktop-site.mjs';
import { manualSite } from './scripts/manual-site.mjs';
import react from "@vitejs/plugin-react";
import { readFileSync } from 'fs';
import { resolve } from 'path';

export default defineConfig(({ mode }) => ({
  base: mode === 'desktop' ? '/' : '/co-opt/',
  server: {
    host: '127.0.0.1',
    port: 5176,
    strictPort: true,
    watch: {
      // WebView2 and ZIP extraction lock verification files while tests run.
      ignored: ['**/src-tauri/target/**', '**/rust-wasm/target/**', '**/.tmp/desktop-verification/**',
        '**/.tmp/verify-packages/**', '**/.tmp/packages/**', '**/.tmp/optics/**']
    }
  },
  preview: { host: '127.0.0.1', port: 5176, strictPort: true },
  worker: {
    format: 'es'
  },
  plugins: [
    react(),
    manualSite(),
    mode === 'desktop' && desktopSite(),
    {
      name: 'coopt-wasm-thread-headers',
      configureServer(server) {
        server.middlewares.use((_request, response, next) => {
          response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
          response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
          next();
        });
      },
      configurePreviewServer(server) {
        server.middlewares.use((_request, response, next) => {
          response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
          response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
          next();
        });
      }
    },
    {
      name: 'inject-main-script',
      transformIndexHtml: {
        order: 'post',
        handler(html, ctx) {
          if (resolve(ctx.filename) !== resolve(__dirname, 'index.html')) return html;
          const theme = readFileSync(resolve(__dirname, 'public/themes/dark.css'));
          const themeHash = createHash('sha256').update(theme).digest('hex').slice(0, 16);
          const logo = readFileSync(resolve(__dirname, 'public/manual/co-opt-tab.svg'));
          const iconHash = createHash('sha256').update(logo).digest('hex').slice(0, 16);
          html = html.replace('__COOPT_THEME_HASH__', themeHash).replace('__COOPT_ICON_HASH__', iconHash);
          // In production: Remove the dev mode main.ts script tag and add bundled version
          // In development: Keep the /main.ts script tag as-is
          if (ctx.bundle) {
            if (mode !== 'desktop') {
              // Include workers and WASM loaded lazily, invisible to a running tab.
              const names = Object.keys(ctx.bundle).filter(name =>
                /^assets\/[\w.-]+\.(js|css|wasm)$/.test(name)).sort();
              const compute = names.filter(name =>
                /\.wasm$|\/(surface_origins|rust-raytracing-wasm|optimizer-spot-worker|optimizer-wasm-bridge)-/.test(name));
              const build = createHash('sha256').update(names.join('\n')).update(themeHash).update(iconHash)
                .digest('hex').slice(0, 16);
              html = html.replace('</head>', '  <meta name="coopt-build" content="' + build + '">\n' +
                '  <meta name="coopt-compute-assets" content="' + compute.join(' ') + '">\n</head>');
            }
            // Production mode: replace with bundled version
            html = html.replace(/<script type="module" src="\/main\.ts"><\/script>\s*/g, '');
            
            // Find the main.js bundle file name from the bundle
            const mainChunk = Object.values(ctx.bundle).find(
              (chunk: any) => chunk.type === 'chunk' && chunk.name === 'main'
            );
            if (mainChunk && 'fileName' in mainChunk) {
              const scriptTag = `<script type="module" crossorigin src="${mode === 'desktop' ? '/' : '/co-opt/'}${mainChunk.fileName}"></script>\n`;
              // Insert main.js script as the first script tag (before app.js)
              // Find the first <script type="module" and insert before it
              const firstScriptMatch = html.match(/(<script type="module" crossorigin src="[^"]+app-[^"]+\.js"><\/script>)/);
              if (firstScriptMatch) {
                return html.replace(firstScriptMatch[1], scriptTag + '  ' + firstScriptMatch[1]);
              }
              // Fallback: insert before </head>
              return html.replace('</head>', '  ' + scriptTag + '</head>');
            }
          }
          // Development mode: keep the /main.ts script tag as-is
          return html;
        }
      }
    }
  ],
  resolve: {
    dedupe: ["three"],
    alias: {
      OrbitControls: "three/examples/jsm/controls/OrbitControls.js",
      three: "three"
    }
  },
  optimizeDeps: {
    entries: ["index.html"],
    include: ["three", "three/examples/jsm/controls/OrbitControls.js"]
  },
  build: {
    rollupOptions: {
      input: {
        app: "index.html",
        main: "main.ts",
        ...(mode === 'desktop' ? {} : { download: 'download/index.html', usage: 'usage/v1.html' }),
      },
      output: {
        assetFileNames: 'assets/[name]-[hash][extname]',
        entryFileNames: (chunkInfo) => {
          // Keep main.js with a stable name for script tags
          if (chunkInfo.name === 'main') {
            return 'assets/main-[hash].js';
          }
          return 'assets/[name]-[hash].js';
        }
      }
    }
  }
}));
