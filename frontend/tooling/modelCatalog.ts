import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { Plugin } from 'vite';
import type { ModelCatalog } from '../src/types/viewer.ts';

/** Discover exports without renaming files or changing glTF resource paths. */
export function discoverRobotModel(directory: string): ModelCatalog {
  const exports: string[] = [];
  function visit(folder: string): void {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && /\.(gltf|glb)$/i.test(entry.name)) {
        exports.push(`/models/robot/${relative(directory, path).split(sep).map(encodeURIComponent).join('/')}`);
      }
    }
  }
  try { visit(directory); }
  catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
  }
  exports.sort();
  const first = exports[0];
  if (!first) return { kind: 'missing' };
  if (exports.length > 1) return { kind: 'ambiguous', candidates: exports };
  return { kind: 'ready', url: first };
}

export function modelCatalogPlugin(directory: string): Plugin {
  return {
    name: 'robot-model-catalog',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (new URL(request.url || '/', 'http://localhost').pathname !== '/models/catalog.json') {
          next(); return;
        }
        response.setHeader('Content-Type', 'application/json');
        response.setHeader('Cache-Control', 'no-store');
        response.end(JSON.stringify(discoverRobotModel(directory)));
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'models/catalog.json', source: JSON.stringify(discoverRobotModel(directory)) });
    },
  };
}
