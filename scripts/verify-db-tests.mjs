import { spawnSync } from 'node:child_process';

const raw = process.env.TEST_DATABASE_URL;
if (
  !raw ||
  !URL.canParse(raw) ||
  !/(?:^|[_-])test(?:[_-]|$)/i.test(new URL(raw).pathname.slice(1))
) {
  console.error(
    'Set TEST_DATABASE_URL to an isolated database with test in its name; refusing skipped or shared-DB verification.'
  );
  process.exit(1);
}
const result = spawnSync('pnpm', ['test'], { stdio: 'inherit', env: process.env });
process.exit(result.status ?? 1);
