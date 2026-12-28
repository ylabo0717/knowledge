#!/usr/bin/env bash
# Playwright のブラウザー 1 つと、それが使うライブラリ・フォントのパッケージを入れる。
#   install-browser.sh <chromium・firefox・webkit>
# apt の取得は、ふだんは 20 秒ほどで、取得先が遅いと 15 分近くかかり、E2E のジョブが時間切れで落ちる。
# 取ったパッケージを ~/browser-packages に残し、次からはそのまま入れ直す
set -euo pipefail

browser=$1

if [[ -d ~/browser-packages ]]; then
  # ランナーのイメージのほうが新しいパッケージは飛ばし、古い版に戻さない。
  # 使い捨てのランナーなので、1 ファイルごとにディスクへの書き込みの完了を待たせない
  if ! sudo dpkg --force-unsafe-io --refuse-downgrade --skip-same-version --install ~/browser-packages/*.deb; then
    echo 'イメージのパッケージと版がそろわないので、足りないものを apt で取り直す'
    sudo apt-get update
    sudo apt-get install --fix-broken --yes
    pnpm --filter @knowledge/e2e exec playwright install-deps "$browser"
  fi
else
  sudo apt-get clean
  echo 'APT::Keep-Downloaded-Packages "true";' | sudo tee /etc/apt/apt.conf.d/99keep-packages
  pnpm --filter @knowledge/e2e exec playwright install --with-deps --only-shell "$browser"
  mkdir ~/browser-packages
  cp /var/cache/apt/archives/*.deb ~/browser-packages
fi
