import { readFileSync } from 'node:fs';

try {
  const { pid, at } = JSON.parse(readFileSync('/tmp/shosetu-worker-ready.json', 'utf8'));
  process.kill(pid, 0);
  if (!Number.isFinite(at) || Date.now() - at > 90_000 || at > Date.now()) process.exit(1);
} catch {
  process.exit(1);
}
