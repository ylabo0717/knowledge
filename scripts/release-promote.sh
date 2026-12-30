#!/usr/bin/env bash
# 起動テストと脆弱性検査に合格したリリース候補に正式なバージョンのタグを付ける。
# イメージは再ビルドしない。同じ配布物で再実行しても結果は変わらない。
#
#   scripts/release-promote.sh knowledge-<version>.tar.gz "$CANDIDATES"
set -euo pipefail

bundle="${1:?配布物の .tar.gz を渡してください}"

# compose.yaml から knowledge のイメージ（<name>:<version>@<digest>）を抽出する。対象は release-scan.mjs の isOwn と同じ。api は 2 か所で使う。
images="$(tar -xOzf "$bundle" --wildcards '*/compose.yaml' | sed -n 's/^ *image: \(ghcr\.io\/ylabo0717\/.*@sha256:.*\)$/\1/p' | LC_ALL=C sort -u)"
if [[ -z "$images" || "$images" != "${2:-}" ]]; then
  echo "配布物のイメージが登録した候補と違う" >&2
  exit 1
fi

digest_of() { docker buildx imagetools inspect "$1" --format '{{.Manifest.Digest}}'; }

# 公開済みのイメージとダイジェストが 1 件でも異なれば、どのイメージにもタグを付けずに停止する。
while read -r image; do
  tag="${image%@*}" digest="${image#*@}"
  if current="$(digest_of "$tag" 2>&1)"; then
    [ "$current" = "$digest" ] || { echo "$tag はダイジェストが異なるイメージに使用済みです。新しいバージョン番号でリリースしてください。" >&2; exit 1; }
  elif [[ "$current" != *"not found"* ]]; then
    echo "$tag があるかを確かめられない: $current" >&2
    exit 1
  fi
done <<<"$images"

while read -r image; do
  tag="${image%@*}" digest="${image#*@}"
  docker buildx imagetools create --tag "$tag" "${tag%:*}@$digest"
  [ "$(digest_of "$tag")" = "$digest" ] || { echo "$tag のダイジェストが候補と違う" >&2; exit 1; }
done <<<"$images"
