import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluate, MAX_ALLOW_DAYS, validateAllowlist, type AllowEntry, type AuditReport } from '../../security/audit-gate.js';

const NOW = new Date('2026-12-18T00:00:00Z');
const inDays = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString().slice(0, 10);

// Real-looking ids on purpose: GitHub advisory ids only use the alphabet 23456789cfghjmpqrvwx.
const report = (severity: 'moderate' | 'high' | 'critical', id = 'GHSA-5gmw-xhrv-c9v3'): AuditReport => ({
  vulnerabilities: { somepkg: { severity, via: [{ url: `https://github.com/advisories/${id}`, title: 'Bad thing', severity }, 'otherpkg'] } },
});
const entry = (over: Partial<AllowEntry> = {}): AllowEntry => ({
  advisory: 'GHSA-5gmw-xhrv-c9v3',
  package: 'somepkg',
  reason: 'Dev-only tool, never reachable from user input; upstream fix pending.',
  expires: inDays(30),
  ...over,
});

describe('audit gate policy', () => {
  it('passes a clean report', () => {
    expect(evaluate({ vulnerabilities: {} }, [], NOW).ok).toBe(true);
  });

  it('fails on high and critical advisories that are not allow-listed', () => {
    for (const sev of ['high', 'critical'] as const) {
      const r = evaluate(report(sev), [], NOW);
      expect(r.ok, sev).toBe(false);
      expect(r.violations[0]).toContain('not allow-listed');
    }
  });

  it('ignores moderate advisories (below the threshold)', () => {
    expect(evaluate(report('moderate'), [], NOW).ok).toBe(true);
  });

  it('accepts an advisory with a valid, unexpired allow-list entry and says why', () => {
    const r = evaluate(report('critical'), [entry()], NOW);
    expect(r.ok).toBe(true);
    expect(r.accepted[0]).toContain('accepted until');
  });

  it('fails when the allow-list entry has expired', () => {
    const r = evaluate(report('critical'), [entry({ expires: inDays(-1) })], NOW);
    expect(r.ok).toBe(false);
    expect(r.violations.join()).toContain('EXPIRED');
  });

  it('fails on a STALE entry that matches nothing (suppressions must not rot)', () => {
    const r = evaluate({ vulnerabilities: {} }, [entry()], NOW);
    expect(r.ok).toBe(false);
    expect(r.violations[0]).toContain('matches nothing');
  });

  it('an allow-list entry for one advisory does not cover another', () => {
    const r = evaluate(report('critical', 'GHSA-85c8-ppgw-ccpr'), [entry()], NOW);
    expect(r.ok).toBe(false);
  });

  it('fails closed when npm audit itself could not run (offline, registry down)', () => {
    const r = evaluate({ error: { code: 'ENOTFOUND' } }, [], NOW);
    expect(r.ok).toBe(false);
    expect(r.violations[0]).toContain('could not run');
  });

  it('string `via` entries (pointers to other packages) are not double counted', () => {
    const r = evaluate({ vulnerabilities: { a: { severity: 'critical', via: ['b'] } } }, [], NOW);
    expect(r.ok).toBe(true); // reported under package b's own object entry
  });
});

describe('allow-list validation', () => {
  it('requires a plausible advisory id, a package, a real reason and a date', () => {
    const bad = validateAllowlist([{ advisory: 'CVE-1', package: '', reason: 'meh', expires: 'soon' }], NOW);
    expect(bad).toHaveLength(4);
  });

  it(`refuses indefinite acceptances (expiry more than ${MAX_ALLOW_DAYS} days out)`, () => {
    expect(validateAllowlist([entry({ expires: inDays(MAX_ALLOW_DAYS + 1) })], NOW).join()).toContain('days away');
    expect(validateAllowlist([entry({ expires: inDays(MAX_ALLOW_DAYS - 1) })], NOW)).toEqual([]);
  });

  it('rejects duplicates', () => {
    expect(validateAllowlist([entry(), entry()], NOW).join()).toContain('duplicated');
  });

  it('the committed allow-list file is itself valid (config tested against its own artefact)', () => {
    const file = JSON.parse(readFileSync(new URL('../../security/audit-allowlist.json', import.meta.url), 'utf8'));
    expect(Array.isArray(file.entries)).toBe(true);
    expect(validateAllowlist(file.entries, new Date())).toEqual([]);
  });
});
