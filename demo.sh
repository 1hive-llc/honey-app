#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
if [[ "${1:-}" == capture ]]; then
  shift
  exec node demo/walkthrough.mjs "$@"
fi
exec node bin/honey-demo.mjs "$@"
