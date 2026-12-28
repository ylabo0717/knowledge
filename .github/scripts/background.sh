#!/usr/bin/env bash
# 時間のかかる準備を裏で始め、あとのステップで終わりを待つ。待つと、ログを出し、始めたコマンドの終了コードで終わる。
#   background.sh start <名前> <コマンド…>
#   background.sh wait <名前…>
# GitHub Actions の background と wait は使わない。複合アクションを並べて走らせていたとき、ランナー（2.338.2）が
# 「Collection was modified; enumeration operation may not execute」で、関係のないステップをまれに落とした。
# 使うと、これらを知らない actionlint が落ちる
set -euo pipefail

directory="${RUNNER_TEMP:?}/background"

case "$1" in
  start)
    name=$2
    shift 2
    mkdir -p "$directory"
    (
      status=0
      "$@" || status=$?
      echo "$status" > "$directory/$name.status"
    ) < /dev/null > "$directory/$name.log" 2>&1 &
    echo $! > "$directory/$name.pid"
    ;;
  wait)
    shift
    for name in "$@"; do
      echo "::group::$name"
      pid=$(< "$directory/$name.pid")
      # コンテナの PID 1 が終了した子を回収しないと、ゾンビでも kill -0 が成功し続ける
      while state=$(ps -p "$pid" -o stat=) && [[ "$state" != Z* ]]; do sleep 0.1; done
      cat "$directory/$name.log"
      echo '::endgroup::'
      status=$(< "$directory/$name.status")
      if [[ "$status" -ne 0 ]]; then
        echo "::error::裏で進めた準備「${name}」が失敗した（終了コード ${status}）"
        exit "$status"
      fi
    done
    ;;
esac
