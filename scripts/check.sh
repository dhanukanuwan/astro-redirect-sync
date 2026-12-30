#!/bin/sh
# Runs the checks of the definition of done (CONTRIBUTING.md), in order, and stops at the first
# that fails.
#
#   pnpm check        everything that needs no Docker
#   pnpm check:full   the same, then starts wp-env and runs the PHPUnit integration suite, the
#                     plugin smoke test and the parity harness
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
run 'ESLint and Prettier' $PNPM lint
run 'TypeScript' $PNPM typecheck
run 'PHP_CodeSniffer (WPCS, PHPCompatibilityWP)' $PNPM lint:php
run 'PHPStan' $PNPM stan
run 'Vitest with coverage' $PNPM test
run 'PHPUnit, unit suite' $PNPM test:php
run 'Package build, publint and Are the Types Wrong' $PNPM check:packages
run 'Package smoke test' sh scripts/smoke-packages.sh

if [ "$FULL" = yes ]; then
	run 'Start wp-env' $PNPM wp-env start
	run 'PHPUnit, integration suite' $PNPM test:php:integration
	run 'Plugin smoke test' sh scripts/smoke-plugin.sh
	run 'Parity harness' $PNPM parity
fi

printf '\ncheck: OK\n'
