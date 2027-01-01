#!/bin/sh
# Runs the checks of the definition of done (CONTRIBUTING.md), in order, and stops at the first
# that fails.
#
#   pnpm check        everything that needs no Docker
#   pnpm check:full   the same, then the storage adapters against Redis in Docker, the parity
#                     harness in wp-env, the e2e suite in a wp-env of its own, and astro add with
#                     the packages from a local registry
#
# Usage: sh scripts/check.sh [--full]
set -eu

cd "$(dirname "$0")/.."
PNPM=${PNPM:-pnpm}
export PNPM

FULL=no
case ${1:-} in
--full) FULL=yes ;;
'') ;;
*)
	printf 'usage: sh scripts/check.sh [--full]\n' >&2
	exit 2
	;;
esac

run() {
	name=$1
	shift
	printf '\n\033[1m>> %s\033[0m\n' "$name"
	if ! "$@"; then
		printf '\ncheck: FAIL: %s\n' "$name" >&2
		exit 1
	fi
}

run 'Leak check, working tree' sh scripts/leak-check.sh --tree
run 'Leak check, staged changes' sh scripts/leak-check.sh --staged
# The packages import each other through their builds, so typed linting and TypeScript need them.
run 'Build the packages' $PNPM build
run 'ESLint and Prettier' $PNPM lint
run 'TypeScript' $PNPM typecheck
run 'PHP_CodeSniffer on the parity harness and the e2e mu-plugin (WPCS, PHPCompatibilityWP)' $PNPM lint:php
run 'PHPStan on the parity harness and the e2e mu-plugin' $PNPM stan
run 'Vitest with coverage' $PNPM test
run 'Contract files' $PNPM contract:check
run 'Package build, publint and Are the Types Wrong' $PNPM check:packages
run 'Package smoke test' sh scripts/smoke-packages.sh
# Checks the matcher's answers on a small synthetic rule set; CI runs the full benchmark.
run 'Benchmark, quick run' node benchmark/run.mjs --quick

if [ "$FULL" = yes ]; then
	run 'Storage adapters against Redis and Upstash REST (Docker)' sh scripts/test-services.sh
	run 'Start wp-env' $PNPM wp-env start
	run 'Parity harness' $PNPM parity
	run 'e2e: examples/astro-node with WordPress (wp-env)' $PNPM e2e node
	run 'e2e: examples/astro-cloudflare with WordPress (wp-env, workerd)' $PNPM e2e cloudflare
	run 'astro add, from a local registry (Verdaccio in Docker)' sh scripts/astro-add.sh
fi

printf '\ncheck: OK\n'
