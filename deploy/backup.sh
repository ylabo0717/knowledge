#!/usr/bin/env bash
# DB と添付ファイルを、動かしたまま 1 つのディレクトリに書き出す。使い方と戻し方は README.md の「バックアップ」。
#
#   ./backup.sh <置き場> [残す日数]   <置き場>/<日時>/ に db.dump と objects.tar を作り、その場所を表示する。
#                                     残す日数を渡すと、それより古いバックアップを消す。渡さなければ消さない
#
# このスクリプトの隣に公開鍵（backup-key.asc）があれば、それで暗号化して db.dump.gpg と objects.tar.gpg にする。
# すぐに入れ直すときなど、その 1 回だけ暗号化しないなら PLAINTEXT=1 を付ける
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

image="$(docker inspect -f '{{.Image}}' "$(docker compose ps -q postgres)")"
# 標準入力を、バックアップの <名前> に書く。公開鍵で暗号化するので、このサーバーにも置き場にも、読むための鍵を置かなくてよい。
# 平文はディスクに書かない。gpg は PostgreSQL のイメージに入っている
store() {
  if [ -e backup-key.asc ] && [ -z "${PLAINTEXT:-}" ]; then
    docker run --rm -i --network none -v "$PWD/backup-key.asc:/backup-key.asc:ro" --entrypoint gpg "$image" \
      --batch --quiet --trust-model always --recipient-file /backup-key.asc --compress-algo none --encrypt >"$partial/$1.gpg"
  else
    cat >"$partial/$1"
  fi
}

# 添付ファイルは本体を置いてから DB に記録するので、DB を先に写せば、DB にある添付ファイルの本体は必ず後の写しに入る。
# 写すあいだに差し替えた人のアイコンは、前の本体が消えて欠けることがある（戻すと頭文字の表示になる）
docker compose exec -T postgres pg_dump -U knowledge -Fc knowledge | store db.dump

# VersityGW はファイルの種類などを拡張属性（user.*）に置くので、一緒に写す。写すあいだに増えたファイルがあっても失敗にしない（tar の 1）
storage="$(docker compose ps -q versitygw)"
{
  docker run --rm --network none --volumes-from "${storage:?versitygw が動いていません}:ro" --entrypoint tar "$image" \
    --xattrs --xattrs-include='user.*' -C /data -cf - . || [ $? -eq 1 ]
} | store objects.tar

mv "$partial" "$root/$name"
echo "$root/$name"

# 新しいものが取れたあとにだけ消すので、失敗が続いても、最後に取れたものは残る。
# 置き場のほかのファイルを消さないよう、このスクリプトが付ける名前（強制終了で残った .partial も）だけを見て、名前の日時で比べる
if [ -n "$days" ]; then
  oldest="$(date -d "$days days ago" +%Y%m%d-%H%M%S)"
  for path in "$root"/*; do
    old="${path##*/}"
    if [[ "$old" =~ ^[0-9]{8}-[0-9]{6}(\.partial)?$ && "$old" < "$oldest" ]]; then rm -rf "$path"; fi
  done
fi

# 記録できなくても古いものは消えるよう、最後に行う
./record-backup.sh
