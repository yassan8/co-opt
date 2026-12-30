import { createHash } from 'node:crypto';
import { defineConfig, type PreviewServer, type ViteDevServer } from "vite";
import { existsSync, createReadStream } from "node:fs";
import { desktopSite } from './scripts/desktop-site.mjs';
import { manualSite } from './scripts/manual-site.mjs';
import react from "@vitejs/plugin-react";
import { readFileSync } from 'fs';
import { resolve } from 'path';

// Serve only a locally generated, standalone co-film file on the same origin.
// This optional route is never copied into a Web or Desktop distribution.
function localFilm(server: ViteDevServer | PreviewServer) {
  const html=resolve(__dirname,'../../co-film/co-film.html');
  server.middlewares.use((req,res,next)=>{
    if (!['GET','HEAD'].includes(req.method||'') || req.url?.split('?')[0]!=='/co-film/' ||
        !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(req.headers.host||'') ||
        !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress||'') ||
        !existsSync(html)) return next();
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    if(req.method==='HEAD')return res.end();
    createReadStream(html).on('error',()=>res.destroy()).pipe(res);
  });
}
// The sibling distribution is useful for isolated round-trip tests. Never
// expose its source, Git state, build tools or a general-purpose file route.
function localLight(server: ViteDevServer | PreviewServer) {
  const root=resolve(__dirname,'../../co-light/dist');
  const mime:Record<string,string>={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',
    wasm:'application/wasm',css:'text/css',svg:'image/svg+xml',txt:'text/plain; charset=utf-8',json:'application/json'};
  server.middlewares.use((req,res,next)=>{
    const path=req.url?.split('?')[0]||'';
    if(!['GET','HEAD'].includes(req.method||'')||
       !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(req.headers.host||'')||
       !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress||'')||
       !existsSync(resolve(root,'version.json')))return next();
    if(path==='/co-opt/co-light/'||path==='/co-opt/co-light/index.html'||path==='/co-light'){
      res.writeHead(302,{Location:'/co-light/?coopt_analytics=off','Cache-Control':'no-store'});return res.end();
    }
    if(!path.startsWith('/co-light/'))return next();
    const name=path.slice('/co-light/'.length)||'index.html';
    if(!/^(?:index\.html|third-party\.txt|version\.json|assets\/[0-9a-f]{16}\/(?:main\.js|worker\.js|co_light_bg\.wasm|(?:main|base|dark)\.css|icon\.svg))$/.test(name)){
      res.writeHead(404);return res.end();
    }
    const file=resolve(root,name);
    if(!existsSync(file)){res.writeHead(404);return res.end();}
    res.setHeader('Content-Type',mime[name.split('.').pop()!]);
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    if(req.method==='HEAD')return res.end();
    createReadStream(file).on('error',()=>res.destroy()).pipe(res);
  });
}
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
    mode!=='desktop' && process.env.COOPT_LOCAL_FILM!=='0' && {
      name:'coopt-local-film', configureServer:localFilm, configurePreviewServer:localFilm,
    },
    mode!=='desktop' && process.env.COOPT_LOCAL_LIGHT!=='0' && {
      name:'coopt-local-light', configureServer:localLight, configurePreviewServer:localLight,
    },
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
