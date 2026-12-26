#!/usr/bin/env bash
# DB と添付ファイルを、動かしたまま 1 つのディレクトリに書き出す。使い方と戻し方は README.md の「バックアップ」。
#
#   ./backup.sh <置き場>   <置き場>/<日時>/ に db.dump と objects.tar を作り、その場所を表示する
set -euo pipefail

root="${1:?置き場のディレクトリを渡してください}"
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
