import { chmod, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

function program(): string {
  const path = process.env.DEBRIEF_E2E_OPENCODE;
  if (!path) throw new Error('The acceptance server has no OpenCode location.');
  return path;
}

/** "Install" a stand-in OpenCode where the acceptance server looks for the real one. `env` sets how it behaves. */
export async function installOpenCode(env: Record<string, string> = {}): Promise<void> {
  const fake = resolve(import.meta.dirname, '../../backend/tests/fake_opencode.py');
  const settings = Object.entries(env).map(([name, value]) => `${name}='${value}'`).join(' ');
  await writeFile(program(), `#!/bin/sh\n${settings} exec python3 "${fake}" "$@"\n`);
  await chmod(program(), 0o755);
}

export async function removeOpenCode(): Promise<void> {
  await rm(program(), { force: true });
}
