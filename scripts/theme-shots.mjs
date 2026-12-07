#!/usr/bin/env node
import { mkdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const { values } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://localhost:3000' },
    out: { type: 'string', default: '.theme-shots' },
    styles: { type: 'string', default: 'cozy' },
    themes: { type: 'string', default: 'paper,sepia,night' },
    routes: { type: 'string', default: '/,/novels,/ranking,/library,/settings' },
    full: { type: 'boolean', default: false },
    width: { type: 'string', default: '1440' },
    height: { type: 'string', default: '900' },
    dpr: { type: 'string', default: '2' },
    wait: { type: 'string', default: '900' },
  },
});

const styles = values.styles
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
if (styles.length !== 1 || styles[0] !== 'cozy') {
  throw new Error('Only cozy is supported; use --themes to compare color palettes.');
}
const themes = values.themes
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const routes = values.routes
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const width = Number(values.width);
const height = Number(values.height);
const dpr = Number(values.dpr);

mkdirSync(values.out, { recursive: true });

const browser = await chromium.launch();
let count = 0;

for (const style of styles) {
  for (const theme of themes) {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: dpr,
      colorScheme: theme === 'night' ? 'dark' : 'light',
    });
    await context.addCookies([
      { name: 'theme', value: theme, url: values.base },
      { name: 'ui-style', value: style, url: values.base },
      { name: 'locale', value: 'ko', url: values.base },
    ]);
    const page = await context.newPage();

    for (const route of routes) {
      const slug = route === '/' ? 'home' : route.replace(/^\/+|\/+$/g, '').replaceAll('/', '-');
      const file = `${values.out}/${style}--${theme}--${slug}.png`;
      try {
        await page.goto(`${values.base}${route}`, { waitUntil: 'load', timeout: 30_000 });
        await page.evaluate(() => document.fonts?.ready);
        await page.waitForTimeout(Number(values.wait));
        await page.screenshot({ path: file, fullPage: values.full });
        count += 1;
        console.log(`✓ ${style}/${theme} ${route} → ${file}`);
      } catch (err) {
        console.error(`✗ ${style}/${theme} ${route}: ${err.message.split('\n')[0]}`);
      }
    }
    await context.close();
  }
}

await browser.close();
console.log(`\n${count} screenshots in ${values.out}/`);
