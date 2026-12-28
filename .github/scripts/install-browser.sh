#!/usr/bin/env bash
# Playwright のブラウザー 1 つと、それが使うライブラリ・フォントのパッケージを入れる。
#   install-browser.sh <chromium・firefox・webkit>
# apt の取得は、ふだんは 20 秒ほどで、取得先が遅いと 15 分近くかかり、E2E のジョブが時間切れで落ちる。
# 取ったパッケージを ~/browser-packages に残し、次からはそのまま入れ直す
set -euo pipefail

browser=$1
packages=~/browser-packages

# キャッシュにあるのは、作ったときのイメージに足りなかったパッケージだけ。イメージからライブラリが消えることもあるので、起動するまで確かめる
launches() {
  pnpm --filter @knowledge/e2e exec node --input-type=module --eval \
    "import playwright from '@playwright/test'; await (await playwright['$browser'].launch()).close();"
}

# ランナーのイメージのほうが新しいパッケージは飛ばし、古い版に戻さない。
# 使い捨てのランナーなので、1 ファイルごとにディスクへの書き込みの完了を待たせない
if [[ -d $packages ]] &&
  sudo dpkg --force-unsafe-io --refuse-downgrade --skip-same-version --install "$packages"/*.deb &&
  launches; then
  exit
fi

sudo apt-get clean
echo 'APT::Keep-Downloaded-Packages "true";' | sudo tee /etc/apt/apt.conf.d/99keep-packages
if [[ -d $packages ]]; then
  echo 'キャッシュのパッケージだけではイメージに足りないので、取り直す'
  sudo apt-get update
  sudo apt-get install --fix-broken --yes
fi
pnpm --filter @knowledge/e2e exec playwright install --with-deps --only-shell "$browser"
mkdir -p "$packages"
# 取りかけを置く partial は読めないので、中に入らない
find /var/cache/apt/archives -maxdepth 1 -name '*.deb' -exec cp -t "$packages" {} +
