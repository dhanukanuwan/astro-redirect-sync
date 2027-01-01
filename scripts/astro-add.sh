#!/bin/sh
# `astro add @wpdoctor/astro-redirect-sync` in a fresh Astro site, with the packages from a local
# registry, as users will get them from npm.
#
#   1. Starts Verdaccio in a throwaway container (scripts/astro-add/verdaccio.yaml): it holds our
#      packages, and passes every other request on to npm.
#   2. Packs both packages and publishes them there.
#   3. Makes a fresh Astro site with npm, from that registry, and runs
#      `astro add node @wpdoctor/astro-redirect-sync --yes` in it.
#   4. Checks what astro add did: both packages installed, and astro.config.mjs with the Node
#      adapter and the integration, called with no options.
#   5. Builds the site and checks it (scripts/astro-add/check.mjs): without WPDOCTOR_WORDPRESS_URL
#      the sync route says to set it; with it, a notify pulls the rules and the site redirects.
#
# The container and the site are removed afterwards, pass or fail.
#
# Usage: sh scripts/astro-add.sh
# Environment: PNPM (default pnpm), ASTRO_ADD_PORT (default 4873).
set -eu

cd "$(dirname "$0")/.."
ROOT=$(pwd)
PNPM=${PNPM:-pnpm}
PORT=${ASTRO_ADD_PORT:-4873}
REGISTRY=http://127.0.0.1:$PORT/
IMAGE=verdaccio/verdaccio:6
CONTAINER=ahb-verdaccio-$$

TMP=$(mktemp -d)
cleanup() {
	status=$?
	docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
	rm -rf "$TMP"
	exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

fail() {
	printf 'astro-add: FAIL: %s\n' "$1" >&2
	exit 1
}

step() {
	printf '\n== %s\n' "$1"
}

step 'Verdaccio'
docker run -d --name "$CONTAINER" -p "127.0.0.1:$PORT:4873" \
	-v "$ROOT/scripts/astro-add/verdaccio.yaml:/verdaccio/conf/config.yaml:ro" "$IMAGE" >/dev/null
tries=0
until curl -fsS "${REGISTRY}-/ping" >/dev/null 2>&1; do
	tries=$((tries + 1))
	if [ "$tries" -ge 30 ]; then
		docker logs "$CONTAINER" >&2 || true
		fail 'Verdaccio did not start'
	fi
	sleep 1
done
# A user to publish as: Verdaccio gives the token when the user is made.
token=$(curl -fsS -X PUT -H 'Content-Type: application/json' \
	-d '{"name":"astro-add","password":"astro-add-password"}' \
	"${REGISTRY}-/user/org.couchdb.user:astro-add" | node -e 'process.stdin.on("data", (data) => process.stdout.write(JSON.parse(data).token))') ||
	fail 'could not make a Verdaccio user'
NPMRC=$TMP/npmrc
printf 'registry=%s\n//127.0.0.1:%s/:_authToken=%s\n' "$REGISTRY" "$PORT" "$token" >"$NPMRC"
printf '  %s\n' "$REGISTRY"

step 'Pack and publish the packages'
$PNPM build >"$TMP/build.log" 2>&1 || {
	cat "$TMP/build.log" >&2
	fail 'the package build failed'
}
mkdir "$TMP/packs"
for dir in packages/*/; do
	(cd "$dir" && $PNPM pack --pack-destination "$TMP/packs" >/dev/null)
done
for pack in "$TMP"/packs/*.tgz; do
	# Provenance needs CI's identity token: not for a local registry.
	npm publish "$pack" --userconfig "$NPMRC" --provenance=false --loglevel=error >/dev/null ||
		fail "could not publish $(basename "$pack")"
	printf '  %s\n' "$(basename "$pack")"
done

step 'A fresh Astro site'
SITE=$TMP/site
mkdir -p "$SITE/src/pages"
cp "$NPMRC" "$SITE/.npmrc"
astro=$(node -p 'require("./packages/astro-redirect-sync/package.json").devDependencies.astro')
cat >"$SITE/package.json" <<EOF
{
  "name": "astro-add-site",
  "private": true,
  "type": "module",
  "scripts": { "build": "astro build" },
  "dependencies": { "astro": "$astro" }
}
EOF
printf "import { defineConfig } from 'astro/config';\n\nexport default defineConfig({});\n" >"$SITE/astro.config.mjs"
printf '<h1>A fresh site</h1>\n' >"$SITE/src/pages/index.astro"
cd "$SITE"
npm install --no-audit --no-fund --loglevel=error >"$TMP/install.log" 2>&1 || {
	cat "$TMP/install.log" >&2
	fail 'npm could not install Astro through Verdaccio'
}
printf '  astro %s\n' "$(node -p 'require("astro/package.json").version')"

step 'astro add node @wpdoctor/astro-redirect-sync --yes'
ASTRO_TELEMETRY_DISABLED=1 npx --no-install astro add node @wpdoctor/astro-redirect-sync --yes >"$TMP/add.log" 2>&1 || {
	cat "$TMP/add.log" >&2
	fail 'astro add failed'
}
node -e '
const { dependencies } = require("./package.json");
for (const name of ["@wpdoctor/astro-redirect-sync", "@astrojs/node"]) {
	if (!dependencies[name]) throw new Error(`package.json has no ${name}`);
}
for (const name of ["@wpdoctor/astro-redirect-sync", "@wpdoctor/astro-redirect-sync-core"]) {
	const { version } = JSON.parse(require("node:fs").readFileSync(`node_modules/${name}/package.json`, "utf8"));
	console.log(`  installed ${name} ${version}`);
}
' || fail 'astro add did not install the packages'
config=$(cat astro.config.mjs)
for expected in "import wpdoctorredirectSync from '@wpdoctor/astro-redirect-sync';" 'integrations: [wpdoctorredirectSync()]' 'adapter: node('; do
	case $config in
	*"$expected"*) ;;
	*)
		printf '%s\n' "$config" >&2
		fail "astro.config.mjs has no: $expected"
		;;
	esac
done
printf '  astro.config.mjs:\n'
sed 's/^/    /' astro.config.mjs

step 'Build and check the site'
ASTRO_TELEMETRY_DISABLED=1 npx --no-install astro build >"$TMP/site-build.log" 2>&1 || {
	cat "$TMP/site-build.log" >&2
	fail 'the site astro add configured did not build'
}
node "$ROOT/scripts/astro-add/check.mjs" "$ROOT/contract/payload.json"

printf '\nastro-add: OK\n'
