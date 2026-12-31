#!/bin/sh
# Runs the storage tests that need real services (vitest.services.config.ts) against throwaway
# containers: Redis, and serverless-redis-http in front of it for Upstash's REST client. The
# containers are removed when the tests end, pass or fail. CI starts the same images as service
# containers and runs `pnpm test:services` itself.
#
# Usage: sh scripts/test-services.sh
set -eu

cd "$(dirname "$0")/.."
PNPM=${PNPM:-pnpm}

REDIS_IMAGE=redis:8-alpine
SRH_IMAGE=hiett/serverless-redis-http:0.0.10
NETWORK=ahb-storage-$$
REDIS=ahb-redis-$$
SRH=ahb-srh-$$
REDIS_PORT=${REDIS_PORT:-6390}
SRH_PORT=${SRH_PORT:-8079}
TOKEN=storage-services-token

cleanup() {
	docker rm -f "$REDIS" "$SRH" >/dev/null 2>&1 || true
	docker network rm "$NETWORK" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

docker network create "$NETWORK" >/dev/null
docker run -d --name "$REDIS" --network "$NETWORK" -p "127.0.0.1:$REDIS_PORT:6379" "$REDIS_IMAGE" >/dev/null
docker run -d --name "$SRH" --network "$NETWORK" -p "127.0.0.1:$SRH_PORT:80" \
	-e SRH_MODE=env -e SRH_TOKEN="$TOKEN" -e SRH_CONNECTION_STRING="redis://$REDIS:6379" \
	"$SRH_IMAGE" >/dev/null

# Wait for both to answer, up to 30 seconds.
tries=0
until docker exec "$REDIS" redis-cli ping >/dev/null 2>&1 &&
	curl -fsS -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
		-d '["PING"]' "http://127.0.0.1:$SRH_PORT/" >/dev/null 2>&1; do
	tries=$((tries + 1))
	if [ "$tries" -ge 30 ]; then
		printf 'test-services: Redis or serverless-redis-http did not start\n' >&2
		docker logs "$SRH" >&2 || true
		exit 1
	fi
	sleep 1
done

REDIS_URL="redis://127.0.0.1:$REDIS_PORT" \
	UPSTASH_URL="http://127.0.0.1:$SRH_PORT" \
	UPSTASH_TOKEN="$TOKEN" \
	$PNPM test:services
