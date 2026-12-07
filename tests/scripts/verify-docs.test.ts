import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const script = resolve('scripts/verify-docs.mjs');
let root: string;

function git(...args: string[]) {
  execFileSync('git', args, { cwd: root, stdio: 'pipe' });
}

function verify() {
  return spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8', timeout: 10_000 });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'narou-docs-'));
  git('init', '-q');
  await mkdir(join(root, 'docs'));
  await Promise.all(
    ['AGENTS.md', 'README.md', 'README.en.md'].map((file) =>
      writeFile(join(root, file), '# Guide\n')
    )
  );
  await Promise.all(
    [
      'architecture',
      'reader-rendering',
      'runtime-operations',
      'translation-prompts',
      'translation-workbench',
    ].map((name) => writeFile(join(root, 'docs', `${name}.md`), '## Local heading\n'))
  );
  await symlink('AGENTS.md', join(root, 'CLAUDE.md'));
  git('add', '--all');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it('checks only tracked content and exempts the lockfile and verifier', async () => {
  const leak = ['https://example', 'internal'].join('.');
  await writeFile(join(root, 'pnpm-lock.yaml'), leak);
  await mkdir(join(root, 'scripts'));
  await writeFile(join(root, 'scripts/verify-docs.mjs'), leak);
  git('add', '--', 'pnpm-lock.yaml', 'scripts/verify-docs.mjs');
  await writeFile(join(root, 'untracked.md'), leak);

  const result = verify();
  expect(result.status, result.stderr).toBe(0);
});

it.each([
  [['', 'Users', 'demo'].join('/'), 'local user path'],
  [['https://example', 'local:3000/path'].join('.'), 'internal host URL'],
  [['//example', 'lan'].join('.'), 'internal host URL'],
  [['postgresql://api.example', 'INTERNAL./database'].join('.'), 'internal host URL'],
  ...[
    [10, 0, 0, 1],
    [172, 16, 0, 1],
    [172, 31, 255, 255],
    [192, 168, 10, 20],
    [100, 64, 0, 1],
    [100, 70, 10, 20],
    [100, 127, 255, 255],
  ].map((parts) => [parts.join('.'), 'private IP range']),
])('reports a tracked privacy leak by rule and filename', async (value, rule) => {
  const file = 'fixtures with spaces.txt';
  await writeFile(join(root, file), `Example (${value}).`);
  git('add', '--', file);

  const result = verify();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`${file}: ${rule}`);
  expect(result.stderr).not.toContain(value);
});

it('allows example URLs, email addresses, public IPs, and version strings', async () => {
  const file = 'examples.txt';
  await writeFile(
    join(root, file),
    [
      'https://example.invalid',
      'https://example.local.example.invalid',
      'demo@example.local',
      '198.51.100.1',
      '172.15.0.1',
      '172.32.0.1',
      '100.63.0.1',
      '100.128.0.1',
      [10, 0, 0, 256].join('.'),
      ['v10', 1, 2, 3].join('.'),
    ].join('\n')
  );
  git('add', '--', file);

  const result = verify();
  expect(result.status, result.stderr).toBe(0);
});

it('validates relative Markdown links, references, and anchors', async () => {
  await writeFile(
    join(root, 'README.md'),
    '[Ref][architecture]\n\n[architecture]: docs/architecture.md#local-heading\n'
  );
  expect(verify().status).toBe(0);

  await writeFile(
    join(root, 'README.md'),
    '[Missing](docs/missing.md)\n[Missing anchor](docs/architecture.md#missing)\n'
  );
  const result = verify();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('broken relative link docs/missing.md');
  expect(result.stderr).toContain('broken relative link docs/architecture.md#missing');
});

it('rejects a missing required guide and a copied agent file', async () => {
  await unlink(join(root, 'docs/runtime-operations.md'));
  await unlink(join(root, 'CLAUDE.md'));
  await writeFile(join(root, 'CLAUDE.md'), '# Guide\n');

  const result = verify();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('docs/runtime-operations.md: required document missing');
  expect(result.stderr).toContain('CLAUDE.md: must be a symlink to AGENTS.md');
});
