#!/usr/bin/env bash
# Tests for deploy/install.sh. macOS ships bash 3.2, so run them with it too:
# /bin/bash scripts/install.test.sh. Runs scratch copies with
# docker and curl stubbed through PATH, so no container or network is touched.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/install-test.XXXXXX")
trap 'rm -rf "$WORK"' EXIT
BIN=$WORK/bin
PASS=0
FAIL=0

mkdir -p "$BIN"
cat >"$BIN/docker" <<'STUB'
#!/usr/bin/env bash
case "$*" in
"compose version --short") echo 2.30.0 ;;
*"run --rm -T backup once") grep -q '^REDIS_PASSWORD=.' .env || exit 1 ;;
version*) echo 27.0.0 ;;
"volume ls"*) [[ ${STUB_DB_VOLUME:-1} != 1 ]] || echo vol ;;
*"logs --no-log-prefix web"*) echo "[boot] created initial admin user" ;;
esac
STUB
cat >"$BIN/curl" <<'STUB'
#!/usr/bin/env bash
echo "curl $*" >>"$CURL_LOG"
exit "${STUB_CURL_STATUS:-0}"
STUB
chmod +x "$BIN"/*
export PATH="$BIN:$PATH" CURL_LOG=$WORK/curl.log
unset COMPOSE_PROJECT_NAME COMPOSE_FILE MINIO_IMAGE MINIO_MC_IMAGE
for name in $(compgen -v REELTOR_ || true); do unset "$name"; done
export REELTOR_PROBE_ATTEMPTS=1

check() {
	local msg=$1
	shift
	if "$@"; then
		PASS=$((PASS + 1))
		printf '  PASS  %s\n' "$msg"
	else
		FAIL=$((FAIL + 1))
		printf '  FAIL  %s\n' "$msg"
	fi
}

has() { grep -qxF -- "$1" "$DIR/.env"; }
lacks() { ! grep -q -- "$1" "$DIR/.env"; }
value() { sed -n "s/^$1=//p" "$DIR/.env" | tail -n 1; }
is() { [[ $(value "$1") == "$2" ]]; }
present() { [[ -n $(value "$1") ]]; }
copies() { [[ $(find "$DIR" -maxdepth 1 -name '.env.bak-*' | wc -l | tr -d ' ') == "$1" ]]; }
mode_600() { [[ -n $(find "$DIR/.env" -perm 600) ]]; }
no_download() { ! grep -qF /download/ "$CURL_LOG"; }
output_has() { grep -qF -- "$1" "$WORK/out"; }

# An installed bundle: the deploy files without the application sources.
new_install() {
	printf '\n== %s ==\n' "$1"
	DIR=$WORK/$2
	mkdir -p "$DIR"
	tar -C "$ROOT/deploy" --exclude=./.env --exclude='./.env.bak-*' --exclude=./backups --exclude=./rclone -cf - . |
		tar -C "$DIR" -xf -
	cat >"$DIR/.env" <<'ENV'
DOMAIN=homes.example.com
ADMIN_EMAIL=owner@example.com
ADMIN_PASSWORD=
POSTGRES_PASSWORD=pg-old
REDIS_PASSWORD=redis-old
AUTH_SECRET=auth-old
MARKETING_RETENTION_HMAC_KEY=hmac-old
REELTOR_VERSION=1.0.0
COMPOSE_PROFILES=backup
APP_ENCRYPTION_KEY=enc-old
POSTGRES_USER=custom
SMTP_HOST=smtp.example.com
ENV
	chmod 600 "$DIR/.env"
	: >"$CURL_LOG"
}

# The stub cannot serve a bundle, so installed copies build from local files.
use_local_images() {
	printf 'COMPOSE_FILE=docker-compose.yml:docker-compose.build.yml\n' >>"$DIR/.env"
}

install() {
	STATUS=0
	"$BASH" "$DIR/install.sh" --yes "$@" >"$WORK/out" 2>&1 || STATUS=$?
}
succeeded() { [[ $STATUS == 0 ]]; }

new_install "--force keeps every setting" force
use_local_images
sed -i.orig 's/^REDIS_PASSWORD=.*/REDIS_PASSWORD=/' "$DIR/.env" && rm "$DIR/.env.orig"
install --force
check "exits 0" succeeded
for line in APP_ENCRYPTION_KEY=enc-old POSTGRES_USER=custom SMTP_HOST=smtp.example.com \
	POSTGRES_PASSWORD=pg-old AUTH_SECRET=auth-old DOMAIN=homes.example.com; do
	check "keeps ${line%%=*}" has "$line"
done
check "fills in a missing secret" present REDIS_PASSWORD
check "saves one copy" copies 1
check ".env stays private" mode_600

new_install "a build install re-runs from its own directory" build
use_local_images
install
check "exits 0" succeeded
check "does not look for a release" no_download
check "leaves .env without a copy" copies 0

new_install "flags are applied to an existing .env" flags
use_local_images
install --domain new.example.com --admin-email new@example.com --acme-email tls@example.com \
	--https-port 8443 --profile local-tts --profile whatsapp-qr
check "exits 0" succeeded
check "domain" is DOMAIN new.example.com
check "admin email" is ADMIN_EMAIL new@example.com
check "says the existing sign-in stays" output_has "does not rename an existing account"
check "ACME email" is ACME_EMAIL tls@example.com
check "public URL follows domain and port" is APP_URL https://new.example.com:8443
check "profiles are added" is COMPOSE_PROFILES backup,local-tts,whatsapp-qr
check "local voices are configured" is TTS_BASE_URL http://kokoro-tts:8880/v1
check "WhatsApp sidecar gets a key" present EVOLUTION_API_KEY
check "other settings stay" is SMTP_HOST smtp.example.com
check "saves one copy" copies 1
install --domain new.example.com --https-port 8443 --profile local-tts
check "a repeat changes nothing" copies 1

new_install "a local trial moves to a public name" public
use_local_images
sed -i.orig 's/^DOMAIN=.*/DOMAIN=localhost/' "$DIR/.env" && rm "$DIR/.env.orig"
printf 'HTTP_PORT=127.0.0.1:80\nHTTPS_PORT=127.0.0.1:443\nHSTS_POLICY=max-age=0\n' >>"$DIR/.env"
install --domain homes.example.com
check "HTTP listens publicly" is HTTP_PORT 80
check "HTTPS listens publicly" is HTTPS_PORT 443
check "HSTS returns to the default" has HSTS_POLICY=

new_install "a proxied trial moves to a public name" proxied
use_local_images
sed -i.orig 's/^DOMAIN=.*/DOMAIN=localhost/' "$DIR/.env" && rm "$DIR/.env.orig"
printf 'TLS_TERMINATION=proxy\nHTTP_PORT=127.0.0.1:8080\nHTTPS_PORT=127.0.0.1:8443\n' >>"$DIR/.env"
install --domain homes.example.com
check "exits 0" succeeded
check "HTTP stays behind the proxy" is HTTP_PORT 127.0.0.1:8080
check "HTTPS stays behind the proxy" is HTTPS_PORT 127.0.0.1:8443
check "public URL has no port" lacks '^APP_URL='

new_install "a domain change does not guess a public port" forwarded
use_local_images
printf 'HTTPS_PORT=8443\n' >>"$DIR/.env"
install --domain new.example.com
check "the default public URL is kept" lacks '^APP_URL='
printf 'APP_URL=https://new.example.com:8443\n' >>"$DIR/.env"
install --domain third.example.com
check "a port that was there stays" is APP_URL https://third.example.com:8443
sed -i.orig 's/^APP_URL=.*/APP_URL=https:\/\/third.example.com/' "$DIR/.env" && rm "$DIR/.env.orig"
install --domain fourth.example.com
check "a URL without a port gets none" is APP_URL https://fourth.example.com

new_install "values are read the way Compose reads them" comments
use_local_images
sed -i.orig 's/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES="backup" # daily/; s/^DOMAIN=.*/& # home/' "$DIR/.env" && rm "$DIR/.env.orig"
install --profile local-tts
check "a comment does not swallow the new profile" is COMPOSE_PROFILES backup,local-tts
check "a comment is not part of the domain" output_has "https://homes.example.com"

new_install "--force does not invent a password for an existing database" nopg
use_local_images
sed -i.orig 's/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=/' "$DIR/.env" && rm "$DIR/.env.orig"
install --force
check "stops" test "$STATUS" != 0
check "explains why" output_has "POSTGRES_PASSWORD is missing"

new_install "adding MinIO does not hide local uploads" minio
use_local_images
MINIO_IMAGE=registry.example/minio:1 MINIO_MC_IMAGE=registry.example/mc:1 install --profile minio
check "exits 0" succeeded
check "storage driver is not switched" lacks '^STORAGE_DRIVER=s3'
check "says so" output_has "STORAGE_DRIVER stays local"

new_install "--version returns a build install to release images" release
use_local_images
install --version 1.2.3 --dry-run
check "dry run exits 0" succeeded
check "would download that release" output_has "/download/v1.2.3/"
check "would drop the build override" output_has "setting COMPOSE_FILE=docker-compose.yml"
check "dry run changes nothing" is REELTOR_VERSION 1.0.0

printf '\n== dry run of a new install ==\n'
DIR=$WORK/fresh
mkdir -p "$DIR"
cp "$ROOT/deploy/install.sh" "$DIR/install.sh"
release=$(sed -n 's/^REELTOR_VERSION=//p' "$ROOT/deploy/.env.example")
STUB_DB_VOLUME=0 install --dry-run --dir "$DIR/target" --domain example.com --admin-email a@example.com
check "exits 0" succeeded
check "names the current release" output_has "/download/v$release/"

printf '\n== a new install ==\n'
mkdir -p "$WORK/checkout/apps/web" "$WORK/checkout/apps/worker"
touch "$WORK/checkout/apps/web/Dockerfile" "$WORK/checkout/apps/worker/Dockerfile"
DIR=$WORK/checkout/deploy
mkdir -p "$DIR"
tar -C "$ROOT/deploy" --exclude=./.env --exclude='./.env.bak-*' --exclude=./backups --exclude=./rclone -cf - . |
	tar -C "$DIR" -xf -
STUB_DB_VOLUME=0 install --domain localhost --admin-email a@example.com
check "exits 0" succeeded
check "daily backups are on" is COMPOSE_PROFILES backup
check "secrets are generated" present AUTH_SECRET
check "the admin password is removed after the first start" has ADMIN_PASSWORD=
check "nothing is unbound" test -z "$(grep 'unbound variable' "$WORK/out")"

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[[ $FAIL == 0 ]]
