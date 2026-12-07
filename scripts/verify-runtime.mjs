import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';

const database = process.env.TEST_DATABASE_URL;
const redis = process.env.TEST_REDIS_URL;
if (
  !database ||
  !URL.canParse(database) ||
  !/(?:^|[_-])test(?:[_-]|$)/i.test(new URL(database).pathname.slice(1)) ||
  !redis
) {
  throw new Error(
    'Set TEST_DATABASE_URL to an isolated test database and TEST_REDIS_URL to disposable Redis'
  );
}
const base = { ...process.env, NODE_ENV: 'production', DATABASE_URL: database, REDIS_URL: redis };
async function probe(overrides) {
  const startedAt = Date.now();
  const child = spawn(
    'node',
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      "import {GET} from './src/app/api/ready/route.ts'; const r=await GET(); console.log(JSON.stringify({status:r.status,body:await r.json()}));",
    ],
    { env: { ...base, ...overrides }, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.resume();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Readiness probe exceeded 7 seconds'));
    }, 7000);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error('Readiness subprocess failed'));
    });
  });
  return { ...JSON.parse(output.trim()), elapsedMs: Date.now() - startedAt };
}
assert.equal((await probe({})).status, 200);
for (const override of [
  { DATABASE_URL: 'postgres://unused@127.0.0.1:1/test' },
  { REDIS_URL: 'redis://127.0.0.1:1' },
]) {
  const result = await probe(override);
  assert.equal(result.status, 503);
  assert.equal(result.body.ok, false);
}
const sockets = new Set();
const server = createServer((socket) => {
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
});
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const result = await probe({ REDIS_URL: `redis://127.0.0.1:${server.address().port}` });
  assert.equal(result.status, 503);
  assert.equal(result.body.redis, false);
  console.log(
    `Healthy, failed DB/Redis and unresponsive Redis handshake passed (${result.elapsedMs}ms)`
  );
} finally {
  for (const socket of sockets) socket.destroy();
  server.close();
}
