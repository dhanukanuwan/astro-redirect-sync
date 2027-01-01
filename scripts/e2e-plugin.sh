#!/bin/sh
# Gets the WordPress plugin for the e2e suite (e2e/run.mjs) and unpacks it into
# e2e/.plugin/wpdoctor-redirection-sync-for-astro/, which .wp-env.e2e.json installs.
#
# The plugin comes from its own repository: the zip of its latest release, or, while it has none,
# a zip built from its main branch with the repository's own scripts/build-plugin-zip.sh. That
# build needs Node, Composer and git. gh reads the repository, with GH_TOKEN when set (in CI, a
# token that can read it while the repositories are private).
#
# A change to the contract needs both repositories at once: each checks the other's side. So when
# E2E_PLUGIN_BRANCH names a branch the plugin's repository has, the zip is built from that branch
# instead. CI sets it to a pull request's branch: give the plugin's side of a contract change a
# branch of the same name, and this repository's e2e runs against it.
#
# Usage: sh scripts/e2e-plugin.sh
# Environment:
#   E2E_PLUGIN_REPO    the plugin's repository (default dhanukanuwan/wpdoctor-redirection-sync-for-astro)
#   E2E_PLUGIN_ZIP     use this zip instead, for example one built from a branch
#   E2E_PLUGIN_SOURCE  build the zip from this checkout instead
#   E2E_PLUGIN_BRANCH  build the zip from this branch of the repository, if it has one
set -eu

cd "$(dirname "$0")/.."

SLUG=wpdoctor-redirection-sync-for-astro
REPO=${E2E_PLUGIN_REPO:-dhanukanuwan/wpdoctor-redirection-sync-for-astro}
OUT=$(pwd)/e2e/.plugin
ZIP=$OUT/$SLUG.zip

fail() {
	printf 'e2e-plugin: FAIL: %s\n' "$1" >&2
	exit 1
}

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
trap 'exit 130' INT TERM

mkdir -p "$OUT"
rm -f "$ZIP"

# Clones one branch of the repository and builds the zip from it.
build_branch() {
	gh repo clone "$REPO" "$TMP/source" -- --quiet --depth 1 --branch "$1" ||
		fail "could not clone branch $1 of $REPO"
	sh "$TMP/source/scripts/build-plugin-zip.sh" --out="$OUT" >"$TMP/build.log" 2>&1 || {
		cat "$TMP/build.log" >&2
		fail "the zip could not be built from $REPO's $1 branch"
	}
}

if [ -n "${E2E_PLUGIN_ZIP:-}" ]; then
	cp "$E2E_PLUGIN_ZIP" "$ZIP"
	printf 'e2e-plugin: the zip %s\n' "$E2E_PLUGIN_ZIP"
elif [ -n "${E2E_PLUGIN_SOURCE:-}" ]; then
	sh "$E2E_PLUGIN_SOURCE/scripts/build-plugin-zip.sh" --out="$OUT" >"$TMP/build.log" 2>&1 || {
		cat "$TMP/build.log" >&2
		fail "the zip could not be built from $E2E_PLUGIN_SOURCE"
	}
	printf 'e2e-plugin: built from %s\n' "$E2E_PLUGIN_SOURCE"
elif [ -n "${E2E_PLUGIN_BRANCH:-}" ] && [ "$E2E_PLUGIN_BRANCH" != main ] &&
	gh api "repos/$REPO/branches/$E2E_PLUGIN_BRANCH" --silent >/dev/null 2>&1; then
	build_branch "$E2E_PLUGIN_BRANCH"
	printf 'e2e-plugin: built from branch %s of %s at %s\n' "$E2E_PLUGIN_BRANCH" "$REPO" "$(git -C "$TMP/source" rev-parse --short HEAD)"
else
	# A failure here is access, not "no release": gh lists nothing, successfully, for none.
	release=$(gh release list --repo "$REPO" --limit 1 --exclude-drafts --exclude-pre-releases --json tagName --jq '.[0].tagName // ""') ||
		fail "could not list the releases of $REPO (does GH_TOKEN, or gh's login, have read access?)"
	if [ -n "$release" ]; then
		gh release download "$release" --repo "$REPO" --pattern "$SLUG.zip" --dir "$OUT" ||
			fail "could not download $SLUG.zip from release $release of $REPO"
		printf 'e2e-plugin: release %s of %s\n' "$release" "$REPO"
	else
		build_branch main
		printf 'e2e-plugin: %s has no release yet: built from main at %s\n' "$REPO" "$(git -C "$TMP/source" rev-parse --short HEAD)"
	fi
fi

[ -f "$ZIP" ] || fail "no $SLUG.zip"
rm -rf "${OUT:?}/$SLUG"
unzip -q "$ZIP" -d "$OUT"
[ -f "$OUT/$SLUG/$SLUG.php" ] || fail "the zip has no $SLUG/$SLUG.php"
version=$(sed -n 's/^[ *]*Version:[[:space:]]*//p' "$OUT/$SLUG/$SLUG.php" | head -n 1)
printf 'e2e-plugin: version %s in e2e/.plugin/%s\n' "$version" "$SLUG"
