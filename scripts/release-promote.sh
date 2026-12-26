#!/usr/bin/env bash
# 検査と起動の確認に通った候補のイメージに、正式な版のタグを付ける。作り直さず、同じダイジェストに名前を足すだけ。
# 途中で落ちて走らせ直しても、同じ候補なら同じ結果になる。
#
#   scripts/release-promote.sh <版> <メタデータ.json>   メタデータは docker buildx bake --metadata-file が書くもの
set -euo pipefail

version="${1:?版を渡してください}"
metadata="${2:?bake のメタデータを渡してください}"

digest_of() { docker buildx imagetools inspect "$1" --format '{{.Manifest.Digest}}'; }
candidates() { jq -r 'to_entries[] | select(.value["containerimage.digest"]) | [(.value["image.name"] | sub(":[^:/]+$"; "")), .value["containerimage.digest"]] | @tsv' "$metadata"; }

[ "$(candidates | wc -l)" -gt 0 ] || { echo "メタデータにイメージがない" >&2; exit 1; }

# 1 つでも食い違えば、どれにも付けない。出した版の中身は変えない
while IFS=$'\t' read -r image digest; do
  if current="$(digest_of "$image:$version" 2>&1)"; then
    [ "$current" = "$digest" ] || { echo "$image:$version は、違う中身ですでに公開されている。新しい版を付け直す" >&2; exit 1; }
  elif [[ "$current" != *"not found"* ]]; then
    echo "$image:$version があるかを確かめられない: $current" >&2
    exit 1
  fi
done < <(candidates)

while IFS=$'\t' read -r image digest; do
  docker buildx imagetools create --tag "$image:$version" "$image@$digest"
  [ "$(digest_of "$image:$version")" = "$digest" ] || { echo "$image:$version のダイジェストが候補と違う" >&2; exit 1; }
done < <(candidates)
