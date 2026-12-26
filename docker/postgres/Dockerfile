# PostgreSQL + pgvector（意味検索）+ pg_bigm（日本語全文検索）
# Amazon RDS for PostgreSQL でも同じ 2 つの拡張が使えるため、オンプレと AWS で構成を揃えられる。
FROM pgvector/pgvector:1.0.0-pg17-bookworm@sha256:0a878d7e36210c23fc5a08d526a399a0c27726ac33e739e3dbfc78f5dea106ba

ARG PG_MAJOR=17
ARG PG_BIGM_VERSION=1.2-20261118

RUN apt-get update \
  && apt-get install -y --no-install-recommends build-essential ca-certificates curl postgresql-server-dev-${PG_MAJOR} \
  && curl -fsSL "https://github.com/pgbigm/pg_bigm/archive/refs/tags/v${PG_BIGM_VERSION}.tar.gz" | tar xz -C /tmp \
  && make -C "/tmp/pg_bigm-${PG_BIGM_VERSION}" USE_PGXS=1 \
  && make -C "/tmp/pg_bigm-${PG_BIGM_VERSION}" USE_PGXS=1 install \
  && install -D -m 644 "/tmp/pg_bigm-${PG_BIGM_VERSION}/LICENSE" /usr/share/doc/pg_bigm/LICENSE \
  && rm -rf "/tmp/pg_bigm-${PG_BIGM_VERSION}" \
  && apt-get purge -y build-essential postgresql-server-dev-${PG_MAJOR} curl \
  && apt-get autoremove -y \
  && rm -rf /var/lib/apt/lists/*

# 拡張機能はマイグレーション（packages/db/drizzle/0000_extensions.sql）で入れる
