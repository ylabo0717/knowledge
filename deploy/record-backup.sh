#!/usr/bin/env bash
# バックアップが取れたことを DB に残す。ジョブ処理がその日時を計測に出し、取れていない日が続くと監視が知らせる。
# backup.sh が最後に呼ぶ。ほかの仕組みでバックアップを取るなら、取れたあとにこれを呼ぶ（README.md の「バックアップ」）
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
docker compose exec -T postgres psql -U knowledge -d knowledge -q -v ON_ERROR_STOP=1 \
  -c 'insert into last_backup (completed_at) values (now()) on conflict (id) do update set completed_at = excluded.completed_at' >/dev/null
