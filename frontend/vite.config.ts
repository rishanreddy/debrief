import { readFileSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { modelCatalogPlugin } from './tooling/modelCatalog.ts';

export default defineConfig(({ mode }) => {
  const root = resolve(import.meta.dirname, '..');
  const frontendRoot = resolve(root, 'frontend');
  const env = loadEnv(mode, root, '');
  const cert = env.DEV_HTTPS_CERT;
  const key = env.DEV_HTTPS_KEY;
  if (Boolean(cert) !== Boolean(key)) {
    throw new Error('Set both DEV_HTTPS_CERT and DEV_HTTPS_KEY for HTTPS.');
  }
  const strictModelAssets: Plugin = {
    name: 'strict-model-assets',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = new URL(request.url || '/', 'http://localhost').pathname;
        const isPublicAsset = pathname.startsWith('/models/') || pathname.startsWith('/vendor/');
        const isTestFixture = pathname.startsWith('/tests/fixtures/');
        if (!isPublicAsset && !isTestFixture) { next(); return; }
        const base = isTestFixture ? frontendRoot : resolve(frontendRoot, 'public');
        let candidate: string;
        try { candidate = resolve(base, `.${decodeURIComponent(pathname)}`); }
        catch { response.statusCode = 400; response.end('Invalid asset URL'); return; }
        if (!candidate.startsWith(`${base}${sep}`) || !statSync(candidate, { throwIfNoEntry: false })?.isFile()) {
          // Vite's SPA fallback would otherwise return HTML as a missing .bin or texture.
          response.statusCode = 404;
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({ detail: 'Model or VR asset not found', path: pathname }));
          return;
        }
        next();
      });
    },
  };
  return {
    resolve: { alias: { '@': resolve(frontendRoot, 'src') } },
    plugins: [react(), tailwindcss(), modelCatalogPlugin(resolve(frontendRoot, 'public/models/robot')), strictModelAssets],
    envDir: root,
    server: {
      port: 5173,
      strictPort: true,
      allowedHosts: env.DEV_TUNNEL_HOST ? [env.DEV_TUNNEL_HOST] : [],
      hmr: env.DEV_TUNNEL_HOST ? { host: env.DEV_TUNNEL_HOST, protocol: 'wss', clientPort: 443 } : undefined,
      https: cert && key ? {
        cert: readFileSync(resolve(root, cert)),
        key: readFileSync(resolve(root, key)),
      } : undefined,
      proxy: {
        '/api': { target: env.BACKEND_URL || 'http://127.0.0.1:8000', xfwd: true },
        '/oauth': { target: env.BACKEND_URL || 'http://127.0.0.1:8000', xfwd: true },
      },
    },
    build: {
      rolldownOptions: { output: { manualChunks: id => id.includes('/node_modules/aframe/') ? 'aframe' : undefined } },
      chunkSizeWarningLimit: 1500,
    },
  };
});
