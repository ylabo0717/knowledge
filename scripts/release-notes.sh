#!/usr/bin/env bash
# RELEASE_NOTES.md から、リリースノートの先頭に載せる文（1 行目の見出しを除いたもの）を出す。
# 見出しが公開するバージョンと違えば止める。前のバージョンの文を載せたまま公開しないため。
# タグを省くと（予行演習）、見出しがまだリリースしていないバージョンかを確かめる。
#
#   scripts/release-notes.sh [v<version>]
set -euo pipefail

heading="$(head -n 1 RELEASE_NOTES.md)"
version="${heading#\# }"
fail() { echo "::error file=RELEASE_NOTES.md::RELEASE_NOTES.md $1" >&2; exit 1; }

[[ "$heading" =~ ^#\ v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "の 1 行目を「# v1.2.0」の形にしてください"
if [[ $# -gt 0 ]]; then
  [[ "$version" == "$1" ]] || fail "が $version のものなので、$1 のリリースノートに使えません"
elif [[ -n "$(git tag --list "$version")" ]]; then
  fail "がリリース済みの $version のままです。次のバージョンの内容に書き換えてください"
fi
body="$(tail -n +2 RELEASE_NOTES.md)"
[[ "$body" =~ [^[:space:]] ]] || fail "に $version の説明がありません"
printf '%s\n' "$body"
