#!/usr/bin/env bash
# DB と添付ファイルを、動かしたまま 1 つのディレクトリに書き出す。使い方と戻し方は README.md の「バックアップ」。
#
#   ./backup.sh <置き場> [残す日数]   <置き場>/<日時>/ に db.dump と objects.tar を作り、その場所を表示する。
#                                     残す日数を渡すと、それより古いバックアップを消す。渡さなければ消さない
set -euo pipefail

root="${1:?置き場のディレクトリを渡してください}"
days="${2-}"
if [ $# -ge 2 ] && ! [[ "$days" =~ ^[1-9][0-9]*$ ]]; then
  echo "残す日数は 1 以上の整数で渡してください" >&2
  exit 1
fi
mkdir -p "$root"
root="$(cd "$root" && pwd)"
cd "$(dirname "${BASH_SOURCE[0]}")"

# 非公開のノートも入るので、実行した人だけが読めるようにする
umask 077
name="$(date +%Y%m%d-%H%M%S)"
# 途中で失敗したものを、そろったバックアップと取り違えないよう、作り終えてから名前を付ける
partial="$root/$name.partial"
mkdir "$partial"
trap 'rm -rf "$partial"' EXIT

# 添付ファイルは本体を置いてから DB に記録するので、DB を先に写せば、DB にある添付ファイルの本体は必ず後の写しに入る。
# 写すあいだに差し替えた人のアイコンは、前の本体が消えて欠けることがある（戻すと頭文字の表示になる）
docker compose exec -T postgres pg_dump -U knowledge -Fc knowledge >"$partial/db.dump"

# VersityGW はファイルの種類などを拡張属性（user.*）に置くので、一緒に写す。写すあいだに増えたファイルがあっても失敗にしない（tar の 1）
storage="$(docker compose ps -q versitygw)"
image="$(docker inspect -f '{{.Image}}' "$(docker compose ps -q postgres)")"
docker run --rm --network none --volumes-from "${storage:?versitygw が動いていません}:ro" --entrypoint tar "$image" \
  --xattrs --xattrs-include='user.*' -C /data -cf - . >"$partial/objects.tar" || [ $? -eq 1 ]

mv "$partial" "$root/$name"
echo "$root/$name"

# 最後に取れた日時を DB に残す。ジョブ処理が計測に出し、取れていない日が続くと監視が知らせる
docker compose exec -T postgres psql -U knowledge -d knowledge -q -v ON_ERROR_STOP=1 \
  -c 'insert into last_backup (completed_at) values (now()) on conflict (id) do update set completed_at = excluded.completed_at' >/dev/null

# 新しいものが取れたあとにだけ消すので、失敗が続いても、最後に取れたものは残る。
# 置き場のほかのファイルを消さないよう、このスクリプトが付ける名前（強制終了で残った .partial も）だけを見て、名前の日時で比べる
if [ -n "$days" ]; then
  oldest="$(date -d "$days days ago" +%Y%m%d-%H%M%S)"
  for path in "$root"/*; do
    old="${path##*/}"
    if [[ "$old" =~ ^[0-9]{8}-[0-9]{6}(\.partial)?$ && "$old" < "$oldest" ]]; then rm -rf "$path"; fi
  done
fi
