#!/bin/sh
# Publishes the packages to npm and tags them, as the Release workflow does once the "Version
# packages" pull request is merged. For each package, dependencies first:
#
#   - if its version isn't on npm yet: packed with pnpm, which turns `workspace:` ranges into the
#     versions being released, then published with npm, with provenance, through npm trusted
#     publishing (the workflow's OIDC token, so no npm token is stored anywhere)
#   - if the tag <name>@<version> doesn't exist yet: the tag, on the commit being released
#
# No GitHub release: the plugin repository's releases stay the only ones users see. A version
# already published and tagged is left alone, and so is 0.0.0, so the workflow can run on every
# push to main and a failed run can be retried. Build the packages first (pnpm build).
#
# A real release happens only in GitHub Actions, on main. With --dry-run, from any branch, it runs
# `npm publish --dry-run`, which lists each tarball's contents, and prints the tags it would push.
#
# Usage: sh scripts/release-packages.sh [--dry-run]
# Environment: GITHUB_REF and GITHUB_SHA as Actions sets them (outside Actions: the branch and
# HEAD). NODE, NPM and PNPM (default node, npm and pnpm).
set -eu

cd "$(dirname "$0")/.."

NODE=${NODE:-node}
NPM=${NPM:-npm}
PNPM=${PNPM:-pnpm}

# Every package in packages/, dependencies first.
PACKAGES='astro-redirect-sync-core astro-redirect-sync'
# The npm version that publishes with an OIDC token from GitHub Actions.
TRUSTED_PUBLISHING_NPM=11.5.1

fail() {
	printf 'release: FAIL: %s\n' "$1" >&2
	exit 1
}

DRY_RUN=no
case ${1:-} in
--dry-run) DRY_RUN=yes ;;
'') ;;
*)
	printf 'usage: sh scripts/release-packages.sh [--dry-run]\n' >&2
	exit 2
	;;
esac

REF=${GITHUB_REF:-refs/heads/$(git rev-parse --abbrev-ref HEAD)}
SHA=${GITHUB_SHA:-$(git rev-parse HEAD)}

if [ "$DRY_RUN" = no ] && { [ "${GITHUB_ACTIONS:-}" != true ] || [ "$REF" != refs/heads/main ]; }; then
	fail "a real release is made only by the Release workflow on main, not from $REF here; --dry-run makes a dry run"
fi

# A field of a package.json, or an empty line when it has none.
field() {
	"$NODE" -e 'const value = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]]; console.log(value ?? "")' "$1" "$2"
}

for manifest in packages/*/package.json; do
	dir=${manifest%/package.json}
	case " $PACKAGES " in
	*" ${dir#packages/} "*) ;;
	*) fail "$dir isn't in PACKAGES in scripts/release-packages.sh, which lists the packages in the order they're published" ;;
	esac
done

if [ "$DRY_RUN" = no ]; then
	npm_version=$("$NPM" --version)
	"$NODE" -e '
		const [have, need] = process.argv.slice(1).map((v) => v.split(".").map(Number));
		const older = have.findIndex((part, i) => part !== need[i]);
		process.exit(older !== -1 && have[older] < need[older] ? 1 : 0);
	' "$npm_version" "$TRUSTED_PUBLISHING_NPM" ||
		fail "npm $npm_version can't publish through trusted publishing; it needs $TRUSTED_PUBLISHING_NPM or later"
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
trap 'exit 130' INT TERM

for package in $PACKAGES; do
	dir=packages/$package
	name=$(field "$dir/package.json" name)
	version=$(field "$dir/package.json" version)
	tag=$name@$version

	if [ "$(field "$dir/package.json" private)" = true ]; then
		fail "$name is private, so it can't be released to npm"
	fi
	if [ "$version" = 0.0.0 ]; then
		printf 'release: %s is at 0.0.0, nothing to release yet\n' "$name"
		continue
	fi

	# npm answers E404 for a version it doesn't have; anything else stops the release.
	if answer=$("$NPM" view "$tag" version 2>&1); then
		published=yes
	elif printf '%s' "$answer" | grep -q E404; then
		published=no
	else
		printf '%s\n' "$answer" >&2
		fail "npm couldn't say whether $tag is published"
	fi

	if git ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null; then
		tagged=yes
	else
		tagged=no
	fi

	if [ "$published" = yes ] && [ "$tagged" = yes ]; then
		printf 'release: %s is already released\n' "$tag"
		continue
	fi

	if [ "$published" = no ]; then
		"$PNPM" --dir "$dir" pack --pack-destination "$TMP" >/dev/null
		tarball=$TMP/$(printf '%s' "$name" | sed 's|^@||; s|/|-|')-$version.tgz
		[ -f "$tarball" ] || fail "pnpm pack made no $tarball"

		# What the tarball says it depends on, with the workspace ranges replaced.
		tar -xzOf "$tarball" package/package.json | "$NODE" -e '
			const { name, version, dependencies = {} } = JSON.parse(require("fs").readFileSync(0, "utf8"));
			const list = Object.entries(dependencies).map(([dep, range]) => `${dep} ${range}`);
			console.log(`release: ${name}@${version} depends on ${list.length > 0 ? list.join(", ") : "nothing"}`);
		'

		if [ "$DRY_RUN" = yes ]; then
			"$NPM" publish "$tarball" --dry-run --access public --tag latest
		else
			"$NPM" publish "$tarball" --access public --tag latest --provenance
			printf 'release: published %s\n' "$tag"
		fi
	fi

	if [ "$tagged" = no ]; then
		if [ "$DRY_RUN" = yes ]; then
			printf 'release: would tag %s on %s\n' "$tag" "$SHA"
		else
			git tag "$tag" "$SHA"
			git push origin "refs/tags/$tag"
			printf 'release: tagged %s on %s\n' "$tag" "$SHA"
		fi
	fi
done
