#!/usr/bin/env bash
# テストで使う PostgreSQL・VersityGW・Mailpit を docker compose で起動する。
# ~/postgres-image.tar があれば PostgreSQL のイメージをそこから読み、なければビルドして保存する
set -euo pipefail

# 取るのに失敗しても、下の up が取り直す
docker compose pull --quiet versitygw mailpit &

# knowledge-dev-postgres は、docker compose が postgres サービスに付ける名前（プロジェクト名-サービス名）。
# 起動は --no-build なので、名前が食い違えば、ビルドし直さずに失敗する
if [[ -f ~/postgres-image.tar ]]; then
  docker load --input ~/postgres-image.tar
else
  docker compose build postgres
  docker save --output ~/postgres-image.tar knowledge-dev-postgres
fi

# compose のヘルスチェックは 5 秒おきなので、--wait を使わずに自分で細かく確かめる。初期化の間だけ動く一時サーバーは
# TCP で待ち受けないので、TCP で確かめれば取り違えない
wait
docker compose up -d --no-build postgres versitygw mailpit
timeout 60 bash -c 'until docker compose exec -T postgres pg_isready -q -h 127.0.0.1 -U knowledge; do sleep 0.2; done'

# バケットは、AWS CLI のイメージ（deploy/create-bucket.sh）を取らずに curl で作る
source .env.example
curl --fail --silent --show-error --retry 10 --retry-all-errors --retry-delay 1 \
  --aws-sigv4 aws:amz:us-east-1:s3 --user "$S3_ACCESS_KEY_ID:$S3_SECRET_ACCESS_KEY" \
  --request PUT "$S3_ENDPOINT/$S3_BUCKET"

# テストの DB は使い捨てで、電源が落ちても守るものがないので、ディスクへの書き込みの完了を待たせない
docker compose exec -T postgres psql -U knowledge -v ON_ERROR_STOP=1 \
  -c 'ALTER SYSTEM SET fsync = off' \
  -c 'ALTER SYSTEM SET synchronous_commit = off' \
  -c 'ALTER SYSTEM SET full_page_writes = off' \
  -c 'SELECT pg_reload_conf()'
