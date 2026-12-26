#!/usr/bin/env bash
# Playwright の Chromium と、画面の文字の幅に関わるフォントなどのパッケージを入れる。
# apt の取得は、ふだんは 20 秒ほどで、取得先が遅いと 5 分かかる。取ったフォントのパッケージを ~/browser-packages に残し、次からはそのまま入れ直す。
# Chromium が使うライブラリはランナーのイメージに入っているので、残さない（イメージのものより古い版に戻さないため）
set -euo pipefail

if [[ -d ~/browser-packages ]]; then
  # 使い捨てのランナーなので、1 ファイルごとにディスクへの書き込みの完了を待たせない
  sudo dpkg --force-unsafe-io --install ~/browser-packages/*.deb
else
  sudo apt-get clean
  echo 'APT::Keep-Downloaded-Packages "true";' | sudo tee /etc/apt/apt.conf.d/99keep-packages
  pnpm --filter @knowledge/e2e exec playwright install --with-deps --only-shell chromium
  mkdir ~/browser-packages
  cp /var/cache/apt/archives/{fonts,xfonts}-*.deb ~/browser-packages
fi
