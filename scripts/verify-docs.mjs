import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { dirname, relative, resolve } from 'node:path';
import markdown from 'prettier/plugins/markdown';

const documents = [
  'AGENTS.md',
  'README.md',
  'README.en.md',
  'docs/architecture.md',
  'docs/reader-rendering.md',
  'docs/runtime-operations.md',
  'docs/translation-prompts.md',
  'docs/translation-workbench.md',
];
const privatePatterns = [
  ['local user path', /\/Users\/[A-Za-z]/],
  [
    'internal host URL',
    /(?:\b[a-z][a-z\d+.-]*:)?\/\/(?:[^\s/?#"'<>@]+@)?(?:[a-z\d-]+\.)+(?:local|lan|internal)\.?(?![\w.-])/i,
  ],
];
const ipv4Literal = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?!\w|\.\w)/g;
const excludedFiles = new Set(['pnpm-lock.yaml', 'scripts/verify-docs.mjs']);
const ignoredDirs = new Set(['.git', '.next', 'node_modules', 'test-results', 'playwright-report', '.worktrees']);
const root = process.cwd();
const errors = [];

function hasPrivateIp(contents) {
  for (const [address] of contents.matchAll(ipv4Literal)) {
    if (!isIPv4(address)) continue;
    const [first, second] = address.split('.').map(Number);
    if (
      first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      (first === 100 && second >= 64 && second <= 127)
    ) {
      return true;
    }
  }
  return false;
}

async function parseMarkdown(path) {
  return markdown.parsers.markdown.parse(readFileSync(path, 'utf8'));
}

function* descendants(node) {
  yield node;
  for (const child of node.children ?? []) yield* descendants(child);
}

function headingText(node) {
  return node.value ?? node.alt ?? (node.children ?? []).map(headingText).join('');
}

async function hasAnchor(path, anchor) {
  const headings = new Set();
  for (const node of descendants(await parseMarkdown(path))) {
    if (
      node.type === 'html' &&
      [...node.value.matchAll(/\bid=["']([^"']+)["']/g)].some((match) => match[1] === anchor)
    ) {
      return true;
    }
    if (node.type !== 'heading') continue;
    const base = headingText(node)
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    let slug = base;
    for (let index = 1; headings.has(slug); index += 1) slug = `${base}-${index}`;
    if (slug === anchor) return true;
    headings.add(slug);
  }
  return false;
}

async function checkLinks(file) {
  const path = resolve(root, file);
  if (!existsSync(path)) {
    errors.push(`${file}: required document missing`);
    return;
  }
  for (const node of descendants(await parseMarkdown(path))) {
    const link = node.url;
    if (!link || /^(?:[a-z][a-z\d+.-]*:|\/)/i.test(link)) continue;
    const [linkPath, anchor] = link.split('#', 2);
    const [target] = linkPath.split('?', 1);
    try {
      const destination = target ? resolve(dirname(path), decodeURIComponent(target)) : path;
      if (
        existsSync(destination) &&
        (!anchor ||
          !destination.endsWith('.md') ||
          (await hasAnchor(destination, decodeURIComponent(anchor))))
      ) {
        continue;
      }
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
    }
    errors.push(`${file}:${node.position.start.line}: broken relative link ${link}`);
  }
}

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!ignoredDirs.has(entry.name)) walkFiles(resolve(dir, entry.name), out);
      continue;
    }
    out.push(relative(root, resolve(dir, entry.name)).replaceAll('\\', '/'));
  }
  return out;
}

for (const file of documents) await checkLinks(file);

const alias = resolve(root, 'CLAUDE.md');
const aliasInfo = lstatSync(alias, { throwIfNoEntry: false });
if (
  aliasInfo &&
  (!aliasInfo.isSymbolicLink() || resolve(root, readlinkSync(alias)) !== resolve(root, 'AGENTS.md'))
) {
  errors.push('CLAUDE.md: must be a symlink to AGENTS.md');
}

for (const file of walkFiles(root)) {
  if (excludedFiles.has(file)) continue;
  const path = resolve(root, file);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isFile()) continue;
  const raw = readFileSync(path);
  if (raw.includes(0)) continue;
  const contents = raw.toString('utf8');
  for (const [label, pattern] of privatePatterns) {
    if (pattern.test(contents)) errors.push(`${file}: ${label}`);
  }
  if (hasPrivateIp(contents)) errors.push(`${file}: private IP address`);
}

if (errors.length > 0) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Verified ${documents.length} documents and the file privacy guard.`);
}
