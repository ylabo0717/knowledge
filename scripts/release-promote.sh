#!/usr/bin/env bash
# 検査と起動の確認に通った配布物が指している候補のイメージに、正式な版のタグを付ける。作り直さず、同じダイジェストに名前を足すだけ。
# 途中で落ちて走らせ直しても、同じ配布物なら同じ結果になる。
#
#   scripts/release-promote.sh <knowledge-<版>.tar.gz> <登録した候補の一覧>
set -euo pipefail

bundle="${1:?配布物の .tar.gz を渡してください}"

# compose.yaml の knowledge のイメージ（<名前>:<版>@<ダイジェスト>。release-scan.mjs の isOwn と同じもの）。api は 2 か所で使う
images="$(tar -xOzf "$bundle" --wildcards '*/compose.yaml' | sed -n 's/^ *image: \(ghcr\.io\/ylabo0717\/.*@sha256:.*\)$/\1/p' | LC_ALL=C sort -u)"
if [[ -z "$images" || "$images" != "${2:-}" ]]; then
  echo "配布物のイメージが登録した候補と違う" >&2
  exit 1
fi

digest_of() { docker buildx imagetools inspect "$1" --format '{{.Manifest.Digest}}'; }

# 1 つでも食い違えば、どれにも付けない。出した版の中身は変えない
while read -r image; do
  tag="${image%@*}" digest="${image#*@}"
  if current="$(digest_of "$tag" 2>&1)"; then
    [ "$current" = "$digest" ] || { echo "$tag は、違う中身ですでに公開されている。新しい版を付け直す" >&2; exit 1; }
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
