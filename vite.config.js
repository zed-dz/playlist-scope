import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';

// Offline notes on the phone run the engine's own Python (study.py, study_page.py)
// in the browser with Pyodide. Its runtime files are copied next to the app as
// /pyodide/ so they load with no internet (also from the phone app's bundled copy).
const PYODIDE_FILES = ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];
function pyodideFiles() {
  const from = path.resolve(__dirname, 'node_modules/pyodide');
  return {
    name: 'pyodide-files',
    configureServer(server) {
      server.middlewares.use('/pyodide/', (req, res, next) => {
        const f = path.join(from, (req.url || '').split('?')[0].replace(/^\//, ''));
        if (!PYODIDE_FILES.includes(path.basename(f)) || !fs.existsSync(f)) return next();
        if (f.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm');
        if (f.endsWith('.mjs')) res.setHeader('Content-Type', 'text/javascript');
        fs.createReadStream(f).pipe(res);
      });
    },
    writeBundle(opts) {
      const out = path.join(opts.dir || path.resolve(__dirname, 'dist'), 'pyodide');
      fs.mkdirSync(out, { recursive: true });
      for (const f of PYODIDE_FILES) {
        const src = path.join(from, f);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(out, f));
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), pyodideFiles()],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
  // Absolute paths (/assets/...): Vercel, the PC engine and the phone app's bundled
  // copy (served at the root of https://appassets.androidplatform.net/) all use them.
  build: {
    target: 'es2022',
    sourcemap: true,
    // Keep assets as files (no inlining).
    assetsInlineLimit: 0,
  },
  server: {
    port: 5173,
    fs: { allow: ['.'] },
    // Proxy to the local ingest server during dev
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
});
