/**
 * Dependency-vulnerability gate.
 *
 *   npm run audit:deps            fail on high/critical in ANY dependency (runtime + dev)
 *   npm run audit:deps -- --runtime-only
 *
 * Policy lives in `evaluate()` (pure, unit-tested in server/test/audit-gate.test.ts).
 * Exceptions go in security/audit-allowlist.json and must carry a reason and an expiry; an entry
 * that expired, or that no longer matches any reported advisory, fails the gate too.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export type Severity = 'info' | 'low' | 'moderate' | 'high' | 'critical';
const ORDER: Severity[] = ['info', 'low', 'moderate', 'high', 'critical'];

export interface AllowEntry {
  advisory: string; // GHSA-xxxx-xxxx-xxxx
  package: string;
  reason: string;
  expires: string; // YYYY-MM-DD
}
export interface AuditReport {
  vulnerabilities?: Record<string, { severity: Severity; via: Array<string | { url?: string; title?: string; severity?: Severity }> }>;
  error?: unknown;
}
export interface GateResult {
  ok: boolean;
  violations: string[];
  accepted: string[];
}

export const MAX_ALLOW_DAYS = 90;
const GHSA = /^GHSA-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4}-[2-9cfghjmpqrvwx]{4}$/;
const DAY = 86_400_000;

export function validateAllowlist(entries: AllowEntry[], now: Date): string[] {
  const problems: string[] = [];
  for (const e of entries) {
    const who = `allow-list entry ${e.advisory ?? '(no advisory)'}`;
    if (!GHSA.test(e.advisory ?? '')) problems.push(`${who}: advisory must look like GHSA-xxxx-xxxx-xxxx`);
    if (!e.package) problems.push(`${who}: missing package`);
    if ((e.reason ?? '').trim().length < 20) problems.push(`${who}: reason must explain the risk acceptance (20+ chars)`);
    const t = Date.parse(e.expires ?? '');
    if (Number.isNaN(t)) problems.push(`${who}: expires must be a YYYY-MM-DD date`);
    else if (t - now.getTime() > MAX_ALLOW_DAYS * DAY) problems.push(`${who}: expires more than ${MAX_ALLOW_DAYS} days away; re-review sooner`);
  }
  const dupes = entries.map((e) => e.advisory).filter((a, i, all) => all.indexOf(a) !== i);
  for (const d of new Set(dupes)) problems.push(`allow-list entry ${d}: duplicated`);
  return problems;
}

export function evaluate(report: AuditReport, entries: AllowEntry[], now = new Date(), failOn: Severity = 'high'): GateResult {
  if (report.error) return { ok: false, violations: [`npm audit could not run: ${JSON.stringify(report.error)}`], accepted: [] };

  const violations = validateAllowlist(entries, now);
  const accepted: string[] = [];
  const seen = new Set<string>();
  const threshold = ORDER.indexOf(failOn);

  for (const [pkg, vuln] of Object.entries(report.vulnerabilities ?? {})) {
    for (const via of vuln.via) {
      if (typeof via === 'string') continue; // points at another vulnerable package, reported under its own name
      const id = via.url?.split('/').pop() ?? '(unknown advisory)';
      seen.add(id);
      const severity = via.severity ?? vuln.severity;
      if (ORDER.indexOf(severity) < threshold) continue;
      const entry = entries.find((e) => e.advisory === id);
      const label = `${severity.toUpperCase()} ${id} in ${pkg}: ${via.title ?? ''}`.trim();
      if (!entry) violations.push(`${label} (not allow-listed)`);
      else if (Date.parse(entry.expires) < now.getTime()) violations.push(`${label} (allow-list entry EXPIRED ${entry.expires})`);
      else accepted.push(`${label} (accepted until ${entry.expires}: ${entry.reason})`);
    }
  }
  for (const e of entries) {
    if (!seen.has(e.advisory)) violations.push(`allow-list entry ${e.advisory} matches nothing in the audit: remove it`);
  }
  return { ok: violations.length === 0, violations, accepted };
}

function runAudit(runtimeOnly: boolean): AuditReport {
  const args = ['audit', '--json', ...(runtimeOnly ? ['--omit=dev'] : [])];
  try {
    return JSON.parse(execFileSync('npm', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch (err) {
    // npm exits non-zero when it finds vulnerabilities but still prints the JSON report.
    const out = (err as { stdout?: string }).stdout;
    if (out) return JSON.parse(out);
    return { error: String(err) };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const allowFile = fileURLToPath(new URL('./audit-allowlist.json', import.meta.url));
  const entries = (JSON.parse(readFileSync(allowFile, 'utf8')).entries ?? []) as AllowEntry[];
  const result = evaluate(runAudit(process.argv.includes('--runtime-only')), entries);
  for (const a of result.accepted) console.log(`accepted: ${a}`);
  for (const v of result.violations) console.error(`FAIL: ${v}`);
  console.log(result.ok ? 'audit gate: OK (no unaccepted high/critical advisories)' : `audit gate: FAILED (${result.violations.length})`);
  process.exit(result.ok ? 0 : 1);
}
