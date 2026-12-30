#!/usr/bin/env bash
# 空の環境で配布物（scripts/release-bundle.mjs が作成する knowledge-<version>.tar.gz）だけを使って knowledge を起動し、
# 暗号化したバックアップから復元できることを確認する。
# 80 番と 443 番のポートを使う。既存のデータに影響しないように別のプロジェクト名で起動し、終了後にデータごと削除する。
#
#   scripts/release-smoke.sh knowledge-<version>.tar.gz
set -euo pipefail

bundle="$(realpath "${1:?配布物の .tar.gz を渡してください}")"
work="$(mktemp -d)"
tar -xzf "$bundle" -C "$work" --strip-components=1
cd "$work"

# backup.sh と restore.sh の中の docker compose も、同じプロジェクトを見る
export COMPOSE_PROJECT_NAME=knowledge-release-smoke
finish() {
  status=$?
  if [ "$status" -ne 0 ]; then
    docker compose ps -a || true
    docker compose logs --tail 50 || true
  fi
  docker compose down -v --timeout 5 || true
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

docker compose up -d --quiet-pull

# get <パス> [curl の引数…]
get() { curl -fsS -m 10 --noproxy '*' --cacert certs/cert.pem --resolve knowledge.test:443:127.0.0.1 -b cookies -c cookies "${@:2}" "https://knowledge.test$1"; }

# /health/ready は、DB・ストレージ・ジョブ処理・イベントの配信がそろうと 200 を返す
until_ready() {
  for _ in $(seq 60); do
    if get /api/v1/health/ready >/dev/null 2>&1; then return; fi
    sleep 2
  done
  echo "2 分待っても使える状態にならない" >&2
  exit 1
}
until_ready
# grep -q は途中で読むのをやめ、curl を失敗させるので使わない
get /login | grep '<html' >/dev/null || { echo "ログインの画面が開かない" >&2; exit 1; }

# README.md の「メールを使わずにログインする」と同じ手順。リンクの # の後ろが、1 回限りの秘密の値
login() {
  local token
  token="$(docker compose exec -T api node --import tsx src/login-link.ts "$admin" | sed -n '1s/.*#//p')"
  get /api/v1/auth/login-link --json "{\"token\":\"$token\"}" >/dev/null || { echo "最初の管理者がログインできない" >&2; exit 1; }
}
login
get /api/v1/me | grep '"role":"admin"' >/dev/null || { echo "ログインした人が管理者になっていない" >&2; exit 1; }
echo "配布物だけで起動し、API・ジョブ処理・画面が動き、最初の管理者がログインできた"

# README.md の「バックアップ」「戻す」と同じ手順。鍵は、使い捨てのコンテナの中で作る。あとで消せるよう、持ち主を自分にする
mkdir -m 700 keys
echo '戻すファイル' >restore.txt
file="$(get /api/v1/attachments -H 'sec-fetch-site: same-origin' -F file=@restore.txt | sed -E 's/.*"url":"([^"]+)".*/\1/')"
# 中身を読むのは、環境変数も外のネットワークもない別のコンテナ（reader）
id="$(cut -d/ -f3 <<<"$file")"
for _ in $(seq 45); do
  if get "/api/v1/attachments/$id" | grep '"status":"read"' >/dev/null; then read_ok=1; break; fi
  sleep 2
done
[ "${read_ok:-}" = 1 ] || { echo "添付ファイルの中身が読まれない" >&2; exit 1; }
gpg() { docker run --rm -i --network none --user "$(id -u):$(id -g)" -v "$work/keys:/keys" --entrypoint gpg "$(docker inspect -f '{{.Image}}' "$(docker compose ps -q postgres)")" --homedir /keys --batch --quiet "$@"; }
gpg --passphrase '' --quick-generate-key 'knowledge backup' default default never
gpg --armor --export 'knowledge backup' >backup-key.asc
backup="$(./backup.sh "$work/backups")"
[ "$(ls "$backup")" = "$(printf 'db.dump.gpg\nobjects.tar.gpg')" ] || { echo "バックアップが暗号化されていない" >&2; exit 1; }
if ./restore.sh "$backup" 2>/dev/null; then echo "暗号化したままのバックアップを受け取った" >&2 && exit 1; fi
for name in db.dump objects.tar; do gpg --decrypt <"$backup/$name.gpg" >"$backup/$name"; done
./restore.sh "$backup"
# 同じサーバーに戻せたら、空のサーバーにも戻す
docker compose down -v --timeout 5
./restore.sh "$backup"
docker compose up -d
until_ready
[ "$(get /api/v1/me -o /dev/null -w '%{http_code}' 2>/dev/null)" = 401 ] || { echo "戻す前のログインが、まだ使える" >&2; exit 1; }
login
get "$file" | grep '戻すファイル' >/dev/null || { echo "戻した添付ファイルを読めない" >&2; exit 1; }
echo "暗号化したバックアップから、同じサーバーにも空のサーバーにも戻せた。前のログインは使えない"
