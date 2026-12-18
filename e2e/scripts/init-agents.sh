#!/usr/bin/env bash
# (Re)generate Playwright's agents and re-apply ShopList customisations.
# Run after upgrading @playwright/test: init-agents overwrites its generated files.
set -euo pipefail
cd "$(dirname "$0")/../.."

seed_backup="$(mktemp)"
cp e2e/specs/seed.spec.ts "$seed_backup"            # init-agents would overwrite our seed

npx playwright init-agents --loop=claude -c e2e/playwright.config.ts

cp "$seed_backup" e2e/specs/seed.spec.ts && rm -f "$seed_backup"

python3 - <<'PY'
import json, pathlib
# 1) MCP server must find the config that lives in e2e/
mcp = pathlib.Path('.mcp.json'); d = json.loads(mcp.read_text())
args = d['mcpServers']['playwright-test']['args']
if '-c' not in args: args += ['-c', 'e2e/playwright.config.ts']
mcp.write_text(json.dumps(d, indent=2) + '\n')
# 2) healer guardrails (idempotent)
healer = pathlib.Path('.claude/agents/playwright-test-healer.md'); t = healer.read_text()
if 'shoplist-guardrails:start' not in t:
    healer.write_text(t.rstrip('\n') + '\n' + pathlib.Path('e2e/agents/healer-guardrails.md').read_text())
PY
echo "agents ready: .claude/agents/*  .mcp.json  (restart Claude Code to load them)"
