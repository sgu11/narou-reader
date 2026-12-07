import { unlink, writeFile } from 'node:fs/promises';
import { checkReadiness } from '@/modules/system/infra/readiness';

const heartbeatFile = '/tmp/shosetu-worker-ready.json';
let acceptingHeartbeats = false;

export async function refreshWorkerReadiness() {
  if (!acceptingHeartbeats) return;
  const readiness = await checkReadiness();
  if (!readiness.ok || !acceptingHeartbeats) return;
  await writeFile(heartbeatFile, JSON.stringify({ pid: process.pid, at: Date.now() }));
  if (!acceptingHeartbeats) await clearWorkerReadiness();
}

export async function clearWorkerReadiness() {
  acceptingHeartbeats = false;
  try {
    await unlink(heartbeatFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function initializeWorkerReadiness() {
  await clearWorkerReadiness();
  acceptingHeartbeats = true;
}
