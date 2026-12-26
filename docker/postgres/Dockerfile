# PostgreSQL + pgvector（意味検索）+ pg_bigm（日本語全文検索）
# Amazon RDS for PostgreSQL でも同じ 2 つの拡張が使えるため、オンプレと AWS で構成を揃えられる。
FROM pgvector/pgvector:1.0.0-pg17-bookworm@sha256:0a878d7e36210c23fc5a08d526a399a0c27726ac33e739e3dbfc78f5dea106ba

ARG PG_MAJOR=17
# 版を上げるときは、pg_bigm.sha256 も新しい版のファイルのものに替える
ARG PG_BIGM_VERSION=1.2-20261118

# GitHub が作る .tar.gz は、中身が同じでもバイトが変わることがあるので、使うファイルを 1 つずつ取って照合する
COPY pg_bigm.sha256 /tmp/
# もとのイメージが作られたあとに出た、OS のパッケージのセキュリティ修正も入れる
RUN apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && apt-get install -y --no-install-recommends build-essential ca-certificates curl postgresql-server-dev-${PG_MAJOR} \
  && mkdir /tmp/pg_bigm && cd /tmp/pg_bigm \
  && sed "s|^.*  |https://raw.githubusercontent.com/pgbigm/pg_bigm/v${PG_BIGM_VERSION}/|" ../pg_bigm.sha256 | xargs curl -fsSL --retry 5 --remote-name-all \
  && sha256sum --check --strict ../pg_bigm.sha256 \
  && make USE_PGXS=1 \
  && make USE_PGXS=1 install \
  && install -D -m 644 LICENSE /usr/share/doc/pg_bigm/LICENSE \
  && cd / && rm -rf /tmp/pg_bigm /tmp/pg_bigm.sha256 \
  && apt-get purge -y build-essential postgresql-server-dev-${PG_MAJOR} curl \
  && apt-get autoremove -y \
  && rm -rf /var/lib/apt/lists/*

# 拡張機能はマイグレーション（packages/db/drizzle/0000_extensions.sql）で入れる
