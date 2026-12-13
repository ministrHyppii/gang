#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
: "${APP_ORIGIN:?Укажите APP_ORIGIN}" "${OWNER_DISCORD_ID:?Укажите OWNER_DISCORD_ID}"
: "${DISCORD_CLIENT_ID:?Укажите DISCORD_CLIENT_ID}" "${DISCORD_CLIENT_SECRET:?Укажите DISCORD_CLIENT_SECRET}"
: "${TURNSTILE_SITE_KEY:?Укажите TURNSTILE_SITE_KEY}" "${TURNSTILE_SECRET_KEY:?Укажите TURNSTILE_SECRET_KEY}"
options=()
if [[ "${1:-}" == --dry-run && "$#" == 1 ]]; then
  options=(--dry-run)
elif [[ "$#" != 0 ]]; then
  echo 'Использование: bash infrastructure/deploy.sh [--dry-run]' >&2
  exit 1
fi
umask 077
work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT
secret_file="$work_dir/secrets.json"
pause="${PUBLIC_DISABLED:-false}"
if [[ "$pause" != true && "$pause" != false ]]; then
  echo 'PUBLIC_DISABLED должен быть true или false' >&2
  exit 1
fi
node --input-type=module - "$secret_file" <<'JS'
import { writeFileSync } from 'node:fs';
const env = process.env;
if (new URL(env.APP_ORIGIN).origin !== env.APP_ORIGIN || !env.APP_ORIGIN.startsWith('https://')) {
  throw new Error('APP_ORIGIN должен быть HTTPS-origin без завершающего слеша');
}
if (!/^\d{16,22}$/.test(env.OWNER_DISCORD_ID)) throw new Error('Укажите числовой Discord ID владельца');
if (env.MAINTENANCE_TOKEN && env.MAINTENANCE_TOKEN.length < 32) throw new Error('MAINTENANCE_TOKEN короче 32 символов');
const names = ['OWNER_DISCORD_ID', 'DISCORD_CLIENT_SECRET', 'TURNSTILE_SECRET_KEY', 'MAINTENANCE_TOKEN'];
writeFileSync(process.argv[2], JSON.stringify(Object.fromEntries(names.filter(name => env[name]).map(name => [name, env[name]]))));
JS
npm run build
deploy_config=wrangler.jsonc
if [[ "$pause" == true ]]; then
  deploy_config="$work_dir/wrangler.json"
  node --input-type=module - "$deploy_config" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
config.$schema = resolve(config.$schema);
config.main = resolve(config.main);
config.assets.directory = resolve(config.assets.directory);
config.assets.run_worker_first = true;
writeFileSync(process.argv[2], JSON.stringify(config));
JS
fi
npx wrangler deploy "${options[@]}" --config "$deploy_config" --secrets-file "$secret_file" \
  --var "APP_ORIGIN:$APP_ORIGIN" --var "DISCORD_CLIENT_ID:$DISCORD_CLIENT_ID" \
  --var "TURNSTILE_SITE_KEY:$TURNSTILE_SITE_KEY" --var "PUBLIC_DISABLED:$pause"
