#!/usr/bin/env bash
# 配布物（scripts/release-bundle.mjs が作る knowledge-<版>.tar.gz）だけで knowledge が起動することを、空のデータから確かめる。
# 80 番と 443 番のポートを使う。使っているデータに触れないよう、別のプロジェクト名で起動し、終わったらデータごと消す。
#
#   scripts/release-smoke.sh <knowledge-<版>.tar.gz>
set -euo pipefail

bundle="$(realpath "${1:?配布物の .tar.gz を渡してください}")"
work="$(mktemp -d)"
tar -xzf "$bundle" -C "$work" --strip-components=1
cd "$work"

compose() { docker compose -p knowledge-release-smoke "$@"; }
finish() {
  status=$?
  if [ "$status" -ne 0 ]; then
    compose ps -a || true
    compose logs --tail 50 || true
  fi
  compose down -v --timeout 5 || true
  rm -rf "$work"
  exit "$status"
}
trap finish EXIT

# README.md の「初めて起動する」と同じ手順。秘密の値・証明書・最初の管理者は、この場限りのもの
admin=admin@example.com
sed -E -e 's/^(POSTGRES_PASSWORD|API_DB_PASSWORD|WORKER_DB_PASSWORD|S3_ADMIN_SECRET_ACCESS_KEY|S3_SECRET_ACCESS_KEY|WEB_READER_SECRET|SETTINGS_SECRET)=$/\1='"$(openssl rand -hex 32)"'/' \
  -e 's/^SITE_ADDRESS=.*/SITE_ADDRESS=knowledge.test/' -e "s/^ADMIN_EMAILS=$/ADMIN_EMAILS=$admin/" .env.example >.env
mkdir -p certs ca
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=knowledge.test \
  -addext subjectAltName=DNS:knowledge.test -keyout certs/key.pem -out certs/cert.pem 2>/dev/null
chmod 644 certs/key.pem

compose up -d --quiet-pull

# get <パス> [curl の引数…]
get() { curl -fsS -m 10 --noproxy '*' --cacert certs/cert.pem --resolve knowledge.test:443:127.0.0.1 -b cookies -c cookies "${@:2}" "https://knowledge.test$1"; }

# /health/ready は、DB・ストレージ・ジョブ処理・イベントの配信がそろうと 200 を返す
for _ in $(seq 60); do
  if get /api/v1/health/ready >/dev/null 2>&1; then ready=true && break; fi
  sleep 2
done
[ "${ready:-}" = true ] || { echo "2 分待っても使える状態にならない" >&2; exit 1; }
# grep -q は途中で読むのをやめ、curl を失敗させるので使わない
get /login | grep '<html' >/dev/null || { echo "ログインの画面が開かない" >&2; exit 1; }

# README.md の「メールを使わずにログインする」と同じ手順。リンクの # の後ろが、1 回限りの秘密の値
token="$(compose exec -T api node --import tsx src/login-link.ts "$admin" | sed -n '1s/.*#//p')"
get /api/v1/auth/login-link --json "{\"token\":\"$token\"}" >/dev/null || { echo "最初の管理者がログインできない" >&2; exit 1; }
get /api/v1/me | grep '"role":"admin"' >/dev/null || { echo "ログインした人が管理者になっていない" >&2; exit 1; }
echo "配布物だけで起動し、API・ジョブ処理・画面が動き、最初の管理者がログインできた"
