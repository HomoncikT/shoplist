#!/usr/bin/env node
/**
 * Code coverage of the whole Playwright suite (`npm run coverage:e2e`; extra args go to Playwright).
 *
 * - Server: every Node process runs with NODE_V8_COVERAGE (the shared test server and the private
 *   servers the API specs start). c8 maps the V8 data back to server/src through tsx's source maps.
 * - Web: the app is built with inline source maps (COVERAGE=1), and an auto fixture in fixtures.ts
 *   records V8 JS coverage of every Chromium page. monocart maps it back to web/src.
 *   WebKit runs the same tests but cannot report coverage.
 *
 * Reports: coverage/e2e/server and coverage/e2e/web (index.html + coverage-final.json).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const e2eDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(e2eDir, '..');
const out = join(root, 'coverage', 'e2e');
const raw = { node: join(out, 'raw-node'), server: join(out, 'raw-server'), web: join(out, 'raw-web') };
rmSync(out, { recursive: true, force: true });
Object.values(raw).forEach((d) => mkdirSync(d, { recursive: true }));

const preload = pathToFileURL(join(e2eDir, 'scripts', 'coverage-preload.mjs')).href;
const run = spawnSync('npx', ['playwright', 'test', ...process.argv.slice(2)], {
  cwd: e2eDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    COVERAGE: '1',
    COVERAGE_WEB_DIR: raw.web,
    NODE_V8_COVERAGE: raw.node,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import ${preload}`.trim(),
  },
});

// Every Node process wrote coverage (Playwright workers, npm, vite...). Keep only server/src, which
// also keeps c8 from running out of memory on thousands of large files.
// A server that is still shutting down may be writing its last file: skip one that does not parse.
for (const file of readdirSync(raw.node)) {
  let data;
  try {
    data = JSON.parse(readFileSync(join(raw.node, file), 'utf8'));
  } catch {
    continue;
  }
  const result = data.result.filter((s) => s.url.includes('/server/src/'));
  if (!result.length) continue;
  const maps = Object.fromEntries(Object.entries(data['source-map-cache'] ?? {}).filter(([k]) => k.includes('/server/src/')));
  writeFileSync(join(raw.server, file), JSON.stringify({ result, 'source-map-cache': maps }));
}
console.log('\nServer code exercised by the Playwright suite:');
const c8 = spawnSync(
  'npx',
  ['c8', 'report', '--temp-directory', raw.server, '--src', root, '--include', 'server/src/**',
    '--reporter', 'text', '--reporter', 'html', '--reporter', 'json', '--reports-dir', join(out, 'server')],
  { cwd: root, stdio: 'inherit' },
);

console.log('\nWeb code exercised by the Playwright suite (Chromium):');
const require = createRequire(import.meta.url);
const MCR = require('monocart-coverage-reports');
const mcr = MCR({
  name: 'ShopList web (Playwright, Chromium)',
  outputDir: join(out, 'web'),
  reports: [['text'], ['html'], ['json', { file: 'coverage-final.json' }]],
  entryFilter: (e) => e.url.includes('/assets/') && e.url.endsWith('.js'),
  sourceFilter: (s) => !s.includes('node_modules') && (s.startsWith('src/') || s.startsWith('contract/')),
  cleanCache: true,
  logging: 'error',
});
for (const file of readdirSync(raw.web)) {
  const entries = JSON.parse(readFileSync(join(raw.web, file), 'utf8'));
  if (entries.length) await mcr.add(entries);
}
await mcr.generate();
console.log(`\nHTML reports: ${join('coverage', 'e2e', 'server', 'index.html')} and ${join('coverage', 'e2e', 'web', 'index.html')}`);

rmSync(raw.node, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
process.exit(run.status || c8.status || 0);
