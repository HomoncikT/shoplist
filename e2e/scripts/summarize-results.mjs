#!/usr/bin/env node
// Summarise e2e/test-results/results.json (Playwright JSON reporter) as a markdown table of failures.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const file = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'test-results', 'results.json');
if (!existsSync(file)) {
  console.error(`No results file at ${file}. Run: npm run test:e2e`);
  process.exit(2);
}
const report = JSON.parse(readFileSync(file, 'utf8'));
const strip = (s = '') => s.replace(/\u001b\[[0-9;]*m/g, '');

const rows = [];
(function walk(suites) {
  for (const s of suites ?? []) {
    for (const spec of s.specs ?? []) {
      for (const t of spec.tests ?? []) {
        if (t.status === 'expected' || t.status === 'skipped') continue;
        const last = t.results.at(-1) ?? {};
        const msg = strip(last.error?.message ?? '').split('\n').filter(Boolean).slice(0, 3).join(' | ');
        const dir = (last.attachments ?? []).map((a) => a.path).filter(Boolean).map(dirname)[0] ?? '';
        rows.push({ status: t.status, project: t.projectName, loc: `${spec.file}:${spec.line}`, title: spec.title, msg, dir });
      }
    }
    walk(s.suites);
  }
})(report.suites);

const st = report.stats ?? {};
console.log(`passed=${st.expected ?? 0} failed=${st.unexpected ?? 0} flaky=${st.flaky ?? 0} skipped=${st.skipped ?? 0}\n`);
if (!rows.length) { console.log('No failures.'); process.exit(0); }

// Group by test so "fails in all browsers" (likely app/shared-locator) is visible at a glance.
const byTest = new Map();
for (const r of rows) byTest.set(r.loc, [...(byTest.get(r.loc) ?? []), r]);
console.log('| test | location | status | browsers | first error lines | artifacts |\n|---|---|---|---|---|---|');
for (const [loc, rs] of byTest) {
  console.log(`| ${rs[0].title} | ${loc} | ${[...new Set(rs.map((r) => r.status))].join('/')} | ${rs.map((r) => r.project).join(', ')} | ${rs[0].msg.replace(/\|/g, '\\|')} | ${rs[0].dir} |`);
}
process.exit(1);
