import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';

export default async function teardown(): Promise<void> {
  const models = process.env.DEBRIEF_E2E_MODELS_DIR;
  if (models && dirname(models) === tmpdir() && basename(models).startsWith('debrief-acceptance-')) {
    await rm(models, { recursive: true, force: true });
  }
  const logs = process.env.DEBRIEF_E2E_DATA_DIR;
  if (logs && dirname(logs) === tmpdir() && basename(logs).startsWith('debrief-log-acceptance-')) {
    await rm(logs, { recursive: true, force: true });
  }
  const station = process.env.DEBRIEF_E2E_DS_LOGS;
  if (station && dirname(station) === tmpdir() && basename(station).startsWith('debrief-ds-logs-')) {
    await rm(station, { recursive: true, force: true });
  }
}
