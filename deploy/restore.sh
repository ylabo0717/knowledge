#!/usr/bin/env bash
# backup.sh が書き出したバックアップの中身に戻す。使い方は README.md の「戻す」。
#
#   ./restore.sh <バックアップ> [比べる DB]   <バックアップ>/db.dump と objects.tar の中身に戻し、画面・API・ジョブ処理を止めたまま終わる
#
# バックアップのあとの失効や無効化は、比べる DB から写す。省くといまの DB（knowledge）、none なら比べない
# 新しい DB に戻して安全な状態にしてから（after-restore.sql）、いまの DB と入れ替える。途中で失敗しても、いまの DB はそのまま残る
set -euo pipefail

backup="$(cd "${1:?バックアップのディレクトリを渡してください}" && pwd)"
for name in db.dump objects.tar; do
  if [ -f "$backup/$name.gpg" ] && [ ! -f "$backup/$name" ]; then
    echo "暗号化されています。README.md の「戻す」の手順で、先に復号してください: $backup/$name.gpg" >&2
    exit 1
  fi
  [ -s "$backup/$name" ] || { echo "ないか、空です: $backup/$name" >&2; exit 1; }
done
cd "$(dirname "${BASH_SOURCE[0]}")"

sql() { docker compose exec -T postgres psql -U knowledge -qAt -v ON_ERROR_STOP=1 "$@"; }

docker compose up -d --wait postgres versitygw
previous="${2:-knowledge}"
# 読めないのに黙って進むと、止めた人やトークンがまた使えるようになるので、読めなければここで止まる。
# 初めて起動した直後など、まだ中身のない DB は比べる相手にしない
if [ "$previous" = none ]; then
  previous=
else
  previous="$(sql -d "$previous" -c "select current_database() where to_regclass('public.users') is not null")"
fi
# 戻しているあいだの書き込みは失われるので止める。前段（caddy）は、止まっていることを案内するために残す
docker compose stop web api worker

sql -d postgres -c 'drop database if exists knowledge_restoring with (force)' -c 'create database knowledge_restoring'
# pgboss はジョブ処理が自分で作り直す。ジョブ処理が乗っ取られていると、その中に仕込まれた関数が、戻すときに DB の管理者として動いてしまう
docker compose exec -T postgres pg_restore -U knowledge -d knowledge_restoring \
  --no-owner --no-privileges --exclude-schema=pgboss --exit-on-error <"$backup/db.dump"
# 前の版で取ったバックアップも、いまの版の形にする。パスワードをここで扱わないよう、コンテナの中で DB の名前だけを替える
docker compose run --rm -T migrate \
  sh -c 'DATABASE_URL="${DATABASE_URL%/*}/knowledge_restoring" exec node --import tsx src/migrate.ts'

storage="$(docker compose ps -q versitygw)"
image="$(docker inspect -f '{{.Image}}' "$(docker compose ps -q postgres)")"
docker run --rm -i --network none --volumes-from "${storage:?versitygw が動いていません}" --entrypoint tar "$image" \
  --xattrs --xattrs-include='user.*' -C /data -xf - <"$backup/objects.tar"

point="$(sql -d knowledge_restoring -c 'select max(updated_at) from notes')"
summary="$(sql -d knowledge_restoring -F ': ' --single-transaction -c "set restore.previous = '$previous'" -f - <after-restore.sql)" || {
  echo "戻した DB を安全な状態にできなかったので、入れ替えていません。README.md の「戻す前の DB と比べられないとき」を見てください" >&2
  exit 1
}

kept="knowledge_before_$(date +%Y%m%d_%H%M%S)"
# 2 つの改名を 1 つのトランザクションにして、knowledge という DB がない間を作らない
sql -d postgres <<SQL
select pg_terminate_backend(pid) from pg_stat_activity where datname in ('knowledge', 'knowledge_restoring') \g /dev/null
begin;
alter database knowledge rename to $kept;
alter database knowledge_restoring rename to knowledge;
commit;
SQL
./record-backup.sh

echo "$summary"
echo "戻した時点（最後にノートが変わった日時）: ${point:-ノートなし}"
echo "かかった時間: $SECONDS 秒"
echo "戻す前の DB: $kept"
echo "確かめたら、docker compose up -d で使い始めてください"
