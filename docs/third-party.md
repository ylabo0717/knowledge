# 同梱するソフトウェア

日本語 | [English](./third-party.en.md)

使っているソフトウェアの一覧（SBOM、CycloneDX）は `pnpm run sbom` で作れます。使ってよいライセンスと例外の理由は [license-policy.json](../license-policy.json) に書いています。

- 載せるもの: npm の依存（間接の依存と、ほかの OS・CPU 向けも含む。開発だけで使うものには印を付ける）、コンテナイメージ、npm の外から取り込むもの（draw.io、pg_bigm、gitleaks のルール、アイコンの線画、埋め込みモデル）
- 載せないもの: コンテナイメージの中の OS のパッケージ（イメージの名前・版・ダイジェストまでを載せる）、署名、供給者
- 画面の線画の形は [Lucide](https://lucide.dev)（ISC、一部は Feather 由来で MIT）から写しています。ライセンスの文書は [LICENSE.lucide](../apps/web/components/ui/LICENSE.lucide) です
- タグに出すロゴの作者とライセンスは、画面の「アイコンの出典」にあります

ビルド済みのイメージでは、使っている npm パッケージと、npm の外からソースに写したもののライセンスの文書を `/licenses/THIRD-PARTY-NOTICES.txt` に入れています。変更せずに含めている、ソースの公開が条件のソフトウェアは、次の場所からソースを入手できます。

- libvips とその依存（LGPL-3.0 など。画像の処理に使い、動的にリンクしています）: https://github.com/lovell/sharp-libvips
- 土台のイメージの Debian のパッケージ（GPL など）: https://snapshot.debian.org/ （版は、イメージの中の `dpkg -l` で分かります）

書く画面の図のエディターは [draw.io](https://github.com/jgraph/drawio)（Apache License 2.0）です。ビルドのときに公開ソースを取得し、ライセンスの文書（`LICENSE`）と一緒に配ります。付属の図形とアイコンは、Atlassian の製品とそのマーケットプレイス向けには使えません（描いた図は対象外です）。公開リポジトリの README は本番に有料版を勧めていますが、ライセンスに本番での利用を禁じる条件はありません（2026 年 12 月に確認。法務の判断ではありません）。
