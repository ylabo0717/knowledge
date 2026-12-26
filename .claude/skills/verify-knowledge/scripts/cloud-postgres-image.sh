#!/usr/bin/env bash
# claude.ai のクラウド環境専用。docker/postgres/Dockerfile と同じ中身（pgvector:pg17 + pg_bigm）のイメージを、
# ネットワークの制限の中で作り、verify.sh up が使う名前 <プロジェクト名>-postgres（既定は knowledge-verify-postgres）で登録する。
#
# クラウド環境では Debian・PGDG の apt ミラーと GitHub のアーカイブ（codeload）に出られないため、
# pg_bigm のソースは raw.githubusercontent.com から 1 ファイルずつ取り、出られる archive.ubuntu.com の
# Ubuntu 25.04 で PostgreSQL 17 向けにビルドしてから、pgvector/pgvector:pg17 に写す。
# 手元の Mac や Linux では使わない（verify.sh up が docker/postgres/Dockerfile からビルドする）。
#
#   sudo dockerd &   # デーモンが動いていなければ先に起動する
#   .claude/skills/verify-knowledge/scripts/cloud-postgres-image.sh
set -euo pipefail

PG_BIGM_VERSION=$(sed -n 's/^ARG PG_BIGM_VERSION=//p' "$(dirname "$0")/../../../../docker/postgres/Dockerfile")
CA=/root/.ccr/ca-bundle.crt
PROXY="${HTTPS_PROXY:-${https_proxy:-}}"
[ -r "$CA" ] && [ -n "$PROXY" ] || { echo "クラウド環境のプロキシ（$CA と HTTPS_PROXY）が見つかりません" >&2; exit 1; }

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/src"
cp "$CA" "$WORK/ca.crt"
base="https://raw.githubusercontent.com/pgbigm/pg_bigm/v$PG_BIGM_VERSION"
for f in Makefile bigm.h bigm_op.c bigm_gin.c pg_bigm.control pg_bigm--1.2.sql pg_bigm--1.1--1.2.sql pg_bigm--1.0--1.1.sql; do
  curl -fsS -o "$WORK/src/$f" "$base/$f"
done

cat >"$WORK/Dockerfile" <<'DOCKERFILE'
FROM ubuntu:25.04 AS build
COPY ca.crt /usr/local/share/ca-certificates/ccr.crt
RUN sed -i 's|http://archive.ubuntu.com|https://archive.ubuntu.com|g; s|http://security.ubuntu.com|https://archive.ubuntu.com|g' /etc/apt/sources.list.d/ubuntu.sources \
  && echo 'Acquire::https::CAInfo "/usr/local/share/ca-certificates/ccr.crt";' > /etc/apt/apt.conf.d/99ccr \
  && apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends build-essential postgresql-server-dev-17 libicu-dev
COPY src /src
RUN make -C /src USE_PGXS=1 && mkdir -p /out/lib /out/ext \
  && cp /src/pg_bigm.so /out/lib/ && cp /src/pg_bigm.control /src/*.sql /out/ext/

FROM pgvector/pgvector:pg17
COPY --from=build /out/lib/ /usr/lib/postgresql/17/lib/
COPY --from=build /out/ext/ /usr/share/postgresql/17/extension/
DOCKERFILE

if docker info >/dev/null 2>&1; then DOCKER=(docker); else DOCKER=(sudo -n docker); fi
# verify.sh up は Compose のプロジェクト名（VERIFY_PROJECT、既定は knowledge-verify）の <名前>-postgres を使う
IMAGE="${VERIFY_PROJECT:-knowledge-verify}-postgres"
"${DOCKER[@]}" build --network host --build-arg "https_proxy=$PROXY" -t "$IMAGE" "$WORK"
echo "$IMAGE を作った（pg_bigm $PG_BIGM_VERSION）。verify.sh up はこれを使う"
