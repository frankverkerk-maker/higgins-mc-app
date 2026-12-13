#!/usr/bin/env bash
# Existing project only. Vitest's default suite isolates all external side effects.
set -uo pipefail
cd "$(dirname "$0")/.."
source_hash() {
  python3 - <<'PY'
from pathlib import Path
import hashlib
root=Path.cwd(); digest=hashlib.sha256()
for folder in ['app','components','constants','hooks','lib','server','shared','tests','scripts']:
    for p in sorted((root/folder).rglob('*')):
        if p.is_file() and p.suffix in {'.ts','.tsx','.js','.mjs','.py','.sh'} and '__pycache__' not in p.parts:
            digest.update(p.relative_to(root).as_posix().encode()+b'\0'+p.read_bytes()+b'\0')
# Explicit nonsecret build/test inputs: no root dotfile, env or credential glob.
for name in ['README.md','package.json','pnpm-lock.yaml','package-lock.json','tsconfig.json',
             'vitest.config.ts','vitest.client.config.ts','tests/core-safety.vitest.config.ts',
             'app.config.ts','babel.config.js','metro.config.js','tailwind.config.js',
             'theme.config.js','theme.config.d.ts','global.css','eas.json',
             'eslint.config.js','nativewind-env.d.ts','expo-env.d.ts',
             'tests/helpers/browser-runner-versions.json','tests/helpers/browser-runner-requirements.txt']:
    p=root/name
    digest.update(name.encode()+b'\0'+(p.read_bytes() if p.is_file() else b'<absent>')+b'\0')
print(digest.hexdigest())
PY
}
# Inspection only: no directories/logs, tests, builds or services are started.
if [[ "${1:-}" == "--source-hash" ]]; then
  source_hash
  exit $?
fi
OUT="${1:-/tmp/higgins-integration-final}"
mkdir -p "$OUT"
source_hash > "$OUT/source-before.sha256"
: > "$OUT/commands.tsv"
run_check() {
  local name="$1" limit="$2"; shift 2
  local begin end result
  begin="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf 'START %s %s\n' "$name" "$begin"
  timeout --signal=TERM --kill-after=10s "$limit" "$@" > "$OUT/$name.log" 2>&1
  result=$?
  end="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf '%s\t%s\t%s\t%s\t' "$name" "$begin" "$end" "$result" >> "$OUT/commands.tsv"
  printf '%q ' "$@" >> "$OUT/commands.tsv"; printf '\n' >> "$OUT/commands.tsv"
  tail -n 12 "$OUT/$name.log"
  printf 'END %s exit=%s\n' "$name" "$result"
  return "$result"
}
failed=0
run_check browser-prerequisites 15 python3 tests/helpers/browser-runner-prerequisites.py || exit 1
run_check full-suite-1 180 pnpm run test --reporter=default --reporter=json --outputFile="$OUT/full-suite-1.json" || failed=1
run_check full-suite-2 180 pnpm run test --reporter=default --reporter=json --outputFile="$OUT/full-suite-2.json" || failed=1
run_check typescript 120 pnpm check || failed=1
run_check web-build 180 pnpm build:web || failed=1
run_check server-build 90 pnpm build:server || failed=1
source_hash > "$OUT/source-after.sha256"
if ! cmp -s "$OUT/source-before.sha256" "$OUT/source-after.sha256"; then
  echo 'SOURCE CHANGED DURING VALIDATION; not a frozen-source acceptance result.'
  failed=1
fi
printf 'VALIDATION_EXIT=%s\nEVIDENCE=%s\n' "$failed" "$OUT"
exit "$failed"
