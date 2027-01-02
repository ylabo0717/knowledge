#!/usr/bin/env bash
# リリースノートの release-notes/<タグ>.md を読んで、ファイルに書き出す。ないか空なら失敗する。
# タグのコミットではなく main から読む。タグは付け直せないので、書き忘れても main に足して走らせ直せば公開できるようにする。
#
#   scripts/release-notes.sh <タグ> <出力先のファイル>
set -euo pipefail

path="release-notes/$1.md"
if ! gh api -H "Accept: application/vnd.github.raw+json" "repos/$GITHUB_REPOSITORY/contents/$path?ref=main" >"$2" || [ ! -s "$2" ]; then
  echo "::error::main の $path を読めないか、空なので、リリースしない。main に足してから、失敗したジョブを走らせ直す"
  exit 1
fi
