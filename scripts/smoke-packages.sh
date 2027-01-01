#!/bin/sh
# Smoke test for the npm packages, as users get them.
#
# Packs every package in packages/ with `pnpm pack`, installs the tarballs with npm into a copy of
# fixtures/astro-smoke (a minimal Astro 7 site with the Node adapter and the integration, outside
# the workspace), builds the site, serves it with `astro preview`, and checks:
# - the page: the matcher's result, a signature the core's verify() finds valid, a store made by a
#   storage module, and the runtime module's isRedirected();
# - a redirect from the site's own middleware, with redirectMiddleware() from the runtime module;
# - the sync route, which answers 503 without WPDOCTOR_SECRET.
# Then it stops the server.
#
# Usage: sh scripts/smoke-packages.sh
# Environment: PNPM (default: pnpm), SMOKE_PORT (default: 4329).
set -eu

cd "$(dirname "$0")/.."
ROOT=$(pwd)
PNPM=${PNPM:-pnpm}
PORT=${SMOKE_PORT:-4329}
EXPECTED='301 /new-page/'
EXPECTED_SIGNATURE='valid'
EXPECTED_STORAGE='memory abc'
EXPECTED_REDIRECTED='true'

TMP=$(mktemp -d)
PREVIEW_STARTED=

cleanup() {
	status=$?
	if [ -n "$PREVIEW_STARTED" ]; then
		(cd "$TMP/site" && npx --no-install astro preview stop >/dev/null 2>&1) || true
	fi
	rm -rf "$TMP"
	exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

fail() {
	printf 'smoke-packages: FAIL: %s\n' "$1" >&2
	exit 1
}

step() {
	printf '\n== %s\n' "$1"
}

step "Build and pack, on Node $(node --version)"
$PNPM build >"$TMP/build-packages.log" 2>&1 || {
	cat "$TMP/build-packages.log" >&2
	fail 'the package build failed'
}
mkdir "$TMP/packs"
for dir in packages/*/; do
	(cd "$dir" && $PNPM pack --pack-destination "$TMP/packs" >/dev/null)
done
ls "$TMP/packs" | sed 's/^/  /'

step 'Install into the fixture'
cp -R fixtures/astro-smoke "$TMP/site"
cd "$TMP/site"
# The packages depend on each other with workspace ranges, which pack turns into version ranges
# that npm can't fetch before they are published: overrides point those at the tarballs too.
node - "$TMP/packs" <<'JS'
const { readdirSync, readFileSync, writeFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const packs = process.argv[2];
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
pkg.overrides = {};
for (const file of readdirSync(packs)) {
	const tarball = `${packs}/${file}`;
	const manifest = JSON.parse(execFileSync('tar', ['-xOzf', tarball, 'package/package.json'], { encoding: 'utf8' }));
	pkg.dependencies[manifest.name] = `file:${tarball}`;
	pkg.overrides[manifest.name] = `file:${tarball}`;
}
writeFileSync('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
JS
npm install --no-audit --no-fund --loglevel=error >/dev/null
npm ls astro @wpdoctor/astro-redirect-sync-core @wpdoctor/astro-redirect-sync | sed -n '2,$p' | sed 's/^/  /'

step 'Build the site'
npx --no-install astro build >"$TMP/build.log" 2>&1 || {
	cat "$TMP/build.log" >&2
	fail 'astro build failed'
}
printf '  built\n'

step 'Serve and request the page'
url="http://localhost:$PORT/"
# Astro picks another port when this one is taken, and the request would then miss it.
if curl -s -o /dev/null "$url"; then
	fail "port $PORT is already in use; set SMOKE_PORT to a free one"
fi
# --background, because Astro backgrounds the server by itself in some terminals and not in
# others. The cleanup stops it with `astro preview stop`.
PREVIEW_STARTED=1
env -u WPDOCTOR_SECRET npx --no-install astro preview --background --port "$PORT" >"$TMP/preview.log" 2>&1 || {
	cat "$TMP/preview.log" >&2
	fail 'astro preview did not start'
}
tries=0
until curl -sf -o "$TMP/page.html" "$url"; do
	tries=$((tries + 1))
	if [ "$tries" -ge 60 ]; then
		cat "$TMP/preview.log" >&2
		npx --no-install astro preview logs >&2 || true
		fail "no answer from $url"
	fi
	sleep 0.5
done
grep -q "<p id=\"result\">$EXPECTED</p>" "$TMP/page.html" || {
	cat "$TMP/page.html" >&2
	fail "the page doesn't show \"$EXPECTED\""
}
grep -q "<p id=\"signature\">$EXPECTED_SIGNATURE</p>" "$TMP/page.html" || {
	cat "$TMP/page.html" >&2
	fail "the page doesn't show the signature as \"$EXPECTED_SIGNATURE\""
}
grep -q "<p id=\"storage\">$EXPECTED_STORAGE</p>" "$TMP/page.html" || {
	cat "$TMP/page.html" >&2
	fail "the page doesn't show the store as \"$EXPECTED_STORAGE\""
}
grep -q "<p id=\"redirected\">$EXPECTED_REDIRECTED</p>" "$TMP/page.html" || {
	cat "$TMP/page.html" >&2
	fail "the page doesn't show isRedirected() as \"$EXPECTED_REDIRECTED\""
}
printf '  200  %s  %s, signature %s, storage %s, redirected %s\n' "$url" "$EXPECTED" "$EXPECTED_SIGNATURE" \
	"$EXPECTED_STORAGE" "$EXPECTED_REDIRECTED"

step 'Request a redirect and the sync route'
curl -s -D "$TMP/redirect.headers" -o /dev/null "${url}old-page/"
tr -d '\r' <"$TMP/redirect.headers" >"$TMP/redirect.txt"
head -1 "$TMP/redirect.txt" | grep -q ' 301' && grep -qi '^location: /new-page/$' "$TMP/redirect.txt" &&
	grep -qi '^x-redirect-by: smoke$' "$TMP/redirect.txt" || {
	cat "$TMP/redirect.txt" >&2
	fail "${url}old-page/ isn't a 301 to /new-page/ with X-Redirect-By: smoke"
}
printf '  301  %sold-page/  Location: /new-page/, X-Redirect-By: smoke\n' "$url"
sync_status=$(curl -s -o "$TMP/sync.json" -w '%{http_code}' -X POST -H 'content-type: application/json' \
	-d '{"event":"redirects.changed","id":"0123456789abcdef0123456789abcdef"}' "${url}_wpdoctor/redirect-sync")
[ "$sync_status" = 503 ] && grep -q '"error":"no-secret"' "$TMP/sync.json" || {
	cat "$TMP/sync.json" >&2
	fail "the sync route answered $sync_status, not 503 no-secret"
}
printf '  503  %s_wpdoctor/redirect-sync  no-secret\n' "$url"

cd "$ROOT"
printf '\nsmoke-packages: OK\n'
