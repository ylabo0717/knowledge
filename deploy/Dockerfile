# 本番のイメージ。リポジトリの直下をビルドの文脈にして、ターゲットで作るものを選ぶ（deploy/compose.yaml）。
#   api     API サーバー（REST /api/v1 と /mcp）。migrate もこのイメージで動かす
#   worker  ジョブ処理（pg-boss）
#   web     画面（Next.js の standalone）
# API とジョブ処理は TypeScript のまま tsx で動かす。パッケージが src の .ts を直接出し、
# Markdown の変換と秘密情報の検査が .ts のファイルを Worker で読むため、ひとつに束ねずに開発と同じ形で動かす

FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS base
ENV NODE_ENV=production

FROM base AS build
# Node.js 25 から corepack が同梱されないので、package.json の packageManager と同じ版を入れる。
# lockfile の外から取るものなので、ここで中身を照合する。版を上げるときは、新しい .tgz の sha256 に替える
ARG PNPM_VERSION=10.34.9
ARG PNPM_SHA256=7e8a946108e7baab119e51d27c24d6178b46545422643dbc91e34e2f1ee32e0f
RUN npm pack --silent --pack-destination /tmp "pnpm@${PNPM_VERSION}" \
  && echo "${PNPM_SHA256}  /tmp/pnpm-${PNPM_VERSION}.tgz" | sha256sum --check --strict \
  && npm install --global "/tmp/pnpm-${PNPM_VERSION}.tgz"
WORKDIR /repo
COPY . .
# Git のない場所なので、lefthook を入れる prepare などの install のスクリプトは動かさない
RUN pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm --filter @knowledge/web build
# 自分のライセンスと、使っているパッケージのライセンスの文書。画面のイメージにはパッケージの LICENSE が残らないので、まとめて入れる
RUN mkdir /licenses && cp LICENSE NOTICE /licenses/ \
  && node scripts/third-party-notices.mjs > /licenses/THIRD-PARTY-NOTICES.txt
# 本番の依存だけを、ワークスペースのパッケージごと 1 つのフォルダーに集める
RUN pnpm --filter @knowledge/api deploy --legacy --prod --ignore-scripts /out/api \
  && pnpm --filter @knowledge/worker deploy --legacy --prod --ignore-scripts /out/worker

# 動かすときのもと。npm はビルドにしか使わず、中のパッケージ（tar など）に脆弱性がよく見つかるので消す。
# もとのイメージが作られたあとに出た、OS のパッケージのセキュリティ修正も入れる
FROM base AS runtime
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
  && apt-get update && apt-get upgrade -y --no-install-recommends && rm -rf /var/lib/apt/lists/*

FROM runtime AS api
WORKDIR /app
COPY --from=build /out/api ./
COPY --from=build /licenses /licenses
# 管理画面に出すバージョン。リリースでは docker-bake.hcl が渡す
ARG VERSION=dev
ENV KNOWLEDGE_VERSION=$VERSION API_HOST=0.0.0.0
USER node
EXPOSE 8787
CMD ["node", "--import", "tsx", "src/server.ts"]

FROM runtime AS worker
WORKDIR /app
COPY --from=build /out/worker ./
COPY --from=build /licenses /licenses
USER node
CMD ["node", "--import", "tsx", "src/main.ts"]

FROM runtime AS web
WORKDIR /app
ENV HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
# standalone は public/ を含まないので写す（PDF のビューアが読む pdfjs-dist のファイル・図のエディター draw.io・使い方の画像）
COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public
COPY --from=build /licenses /licenses
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
