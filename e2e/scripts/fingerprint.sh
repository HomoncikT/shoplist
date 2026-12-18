#!/usr/bin/env bash
# Prints one hash of all application source (server + web). Compare before/after a fix run
# to prove the e2e fixer did not touch app code.
set -euo pipefail
cd "$(dirname "$0")/../.."
find server/src web/src web/index.html -type f | sort | xargs shasum | shasum | cut -d' ' -f1
