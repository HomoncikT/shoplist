import type { Page } from '@playwright/test';

/**
 * Collect console errors and uncaught page errors raised by the APP.
 *
 * Playwright's own injected script runs inside the page too. Under heavy load on WebKit its click
 * hit-target check (expectHitTarget -> elementsFromPoint) can throw "The provided value is
 * non-finite", which surfaces as a pageerror whose stack has no frame from the app's scripts. That
 * is not an app bug, so exactly that case is skipped; every other error, including one with no stack, is counted.
 */
export function collectAppErrors(page: Page): string[] {
  const errors: string[] = [];
  const appScript = (stack: string) => /\/assets\/[^/\s)]+\.js/.test(stack);
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const playwrightInternal = (stack = '') => !appScript(stack) && /\bexpectHitTarget\b/.test(stack);
  page.on('pageerror', (e) => playwrightInternal(e.stack) || errors.push(e.message));
  return errors;
}
