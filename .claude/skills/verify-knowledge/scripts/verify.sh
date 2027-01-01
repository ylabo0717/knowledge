#!/usr/bin/env bash
# knowledge を検証用に起動・点検・停止する。使い方は ../SKILL.md を参照。
#
#   verify.sh up        PostgreSQL・VersityGW・Gotenberg・偽物の TEI・API・ジョブ処理・画面を起動し、使える状態まで待つ
#   verify.sh web-prod  画面だけを本番のビルド（next build と next start）に入れ替える。応答の速さを測る前に使う
#   verify.sh doctor    起動したものが検証に使える状態かを読み取りだけで確かめる
#   verify.sh capture <名前> <curl の引数...>
#                       HTTP の要求と応答（ヘッダーと本文）を証拠の置き場に保存する
#   verify.sh page <名前> [パス]
#                       画面をブラウザーで開き、スクリーンショット・ARIA・ヘッダー・コンソールを証拠の置き場に保存する
#   verify.sh sql <SQL> 検証用の DB で SQL を実行して結果を表示する（証拠の取得用）
#   verify.sh token <ユーザー名> <スコープ...>
#                       検証用の DB にユーザー（なければ）と API トークンを作り、トークンの値を表示する
#   verify.sh login <ユーザー名>
#                       <ユーザー名>@example.com にコードを送り、Mailpit に届いたコードでログインして、セッションの値を表示する
#   verify.sh down      このスクリプトが起動したものだけを止め、DB とストレージの中身を消す。証拠は残す
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
SKILL_DIR="$REPO/.claude/skills/verify-knowledge"
STATE="$REPO/.verify"
RUN="$STATE/run"
EVIDENCE_ROOT="$STATE/evidence"

# 同じマシンで別のチェックアウトの検証を並べるときは VERIFY_PROJECT とポートを変える
PROJECT="${VERIFY_PROJECT:-knowledge-verify}"
PG_PORT="${VERIFY_PG_PORT:-15432}"
S3_PORT="${VERIFY_S3_PORT:-17070}"
API_PORT="${VERIFY_API_PORT:-18787}"
WEB_PORT="${VERIFY_WEB_PORT:-13000}"
SMTP_PORT="${VERIFY_SMTP_PORT:-11025}"
MAIL_PORT="${VERIFY_MAIL_PORT:-18025}"
OFFICE_PORT="${VERIFY_OFFICE_PORT:-13001}"
TEI_PORT="${VERIFY_TEI_PORT:-18080}"
IDP_PORT="${VERIFY_IDP_PORT:-18090}"
# true なら偽物の ID プロバイダー（scripts/fake-idp.mts）を起動し、SSO でもログインできるようにする
SSO="${VERIFY_SSO:-false}"
# 意味検索の埋め込み。既定は up が起動する偽物の TEI。本物の TEI（ruri-v3 など）で確かめるときは、その TEI を先に起動して
# VERIFY_EMBEDDING_URL と、TEI に読ませたモデルの VERIFY_EMBEDDING_MODEL・VERIFY_EMBEDDING_MODEL_REVISION、そのモデルの類似度の下限
# VERIFY_EMBEDDING_MIN_SIMILARITY（ruri-v3-130m は deploy/README.md の「意味検索」）を渡す（偽物は起動しない）
# 管理画面で設定するところを確かめるときは、空の VERIFY_EMBEDDING_URL= を付けて起動する（偽物は起動し、API とジョブ処理には渡さない）
REAL_TEI="${VERIFY_EMBEDDING_URL:-}"
TEI_URL="${REAL_TEI:-http://localhost:$TEI_PORT}"
EMBEDDING_URL="${VERIFY_EMBEDDING_URL-$TEI_URL}"
EMBEDDING_MODEL="${VERIFY_EMBEDDING_MODEL:-fake-bigram}"
EMBEDDING_MODEL_REVISION="${VERIFY_EMBEDDING_MODEL_REVISION:-1}"
# 偽物の TEI（文字の 2-gram）の下限は 0.3。同じ言い回しを多く含む節が超え、関係のない節が下回る
if [ -n "$REAL_TEI" ]; then EMBEDDING_MIN_SIMILARITY="${VERIFY_EMBEDDING_MIN_SIMILARITY:-}"
else EMBEDDING_MIN_SIMILARITY="${VERIFY_EMBEDDING_MIN_SIMILARITY:-0.3}"; fi
export VERIFY_PG_PORT="$PG_PORT" VERIFY_S3_PORT="$S3_PORT" \
  VERIFY_SMTP_PORT="$SMTP_PORT" VERIFY_MAIL_PORT="$MAIL_PORT" VERIFY_OFFICE_PORT="$OFFICE_PORT"

DATABASE_URL="postgres://knowledge:knowledge@localhost:$PG_PORT/knowledge"
API="http://localhost:$API_PORT/api/v1"
WEB="http://localhost:$WEB_PORT"

# Docker を sudo なしで使えなければ sudo を付ける（クラウドのコンテナなど）
if docker info >/dev/null 2>&1; then DOCKER=(docker)
elif sudo -n docker info >/dev/null 2>&1; then DOCKER=(sudo -n docker)
else DOCKER=(docker); fi
compose() { "${DOCKER[@]}" compose -p "$PROJECT" -f "$REPO/docker-compose.yml" -f "$SKILL_DIR/compose.verify.yml" "$@"; }

log() { printf '[verify] %s\n' "$*" >&2; }
die() { printf '[verify] 失敗: %s\n' "$*" >&2; exit 1; }

port_in_use() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# 新しいセッション（プロセスグループ）で起動し、グループの番号を記録する。止めるときはグループごと止める
start_bg() {
  local name=$1; shift
  log "$name を起動する（ログ: $RUN/$name.log）"
  # macOS には setsid コマンドがないので perl で代用する
  if command -v setsid >/dev/null; then setsid "$@" >"$RUN/$name.log" 2>&1 </dev/null &
  else perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' "$@" >"$RUN/$name.log" 2>&1 </dev/null &
  fi
  echo $! >"$RUN/$name.pid"
}

wait_for() {
  local what=$1 timeout=$2; shift 2
  local start=$SECONDS
  until "$@" >/dev/null 2>&1; do
    (( SECONDS - start > timeout )) && die "$what が ${timeout} 秒以内に使える状態になりませんでした"
    sleep 1
  done
  log "$what: 使える状態になった（$(( SECONDS - start )) 秒）"
}

pg_ready() {
  # TCP で knowledge DB に接続できること。初期化中の一時サーバーはソケットしか開かないので、
  # pg_isready（ヘルスチェック）が通っても初期化が終わったとは限らない
  compose exec -T postgres psql -h 127.0.0.1 -U knowledge -d knowledge -tAc 'select 1' | grep -qx 1
}
api_ready() { curl -fsS "$API/health" | grep -q '"status":"ok"'; }
worker_ready() {
  # 起動の最後に登録する 15 の定期実行が DB に入っていること
  [ "$(sql_q "select count(*) from pgboss.schedule where name in ('revisions.close-idle-sessions','search.embed-notes','search.embed-attachments','auth.purge-expired','notes.purge-trash','insights.rollup','notifications.send','notifications.send-weekly','attachments.read-contents','attachments.convert-office','attachments.shrink-images','attachments.delete-unused','storage.cleanup','usage.rollup','usage.purge','outbox.purge')")" = 16 ]
}
# grep -q は見つけたところで読むのをやめ、curl が書き込みの失敗で終わる（pipefail で NG になる）ので、最後まで読ませる
web_ready() { curl -fsS "$WEB/" | grep 'ナレッジ共有サービス' >/dev/null; }
idp_ready() { curl -fsS "http://127.0.0.1:$IDP_PORT/.well-known/openid-configuration" | grep -q '"issuer"'; }
tei_ready() { curl -fsS -H 'content-type: application/json' -d '{"inputs":["検索文書: 確認"]}' "$TEI_URL/embed" | grep -q '^\[\['; }

sql_q() { compose exec -T postgres psql -h 127.0.0.1 -U knowledge -d knowledge -tAc "$1"; }

alive() { [ -f "$RUN/$1.pid" ] && kill -0 "$(cat "$RUN/$1.pid")" 2>/dev/null; }

# 画面を起動する。mode は next の dev か start。node_modules/.bin/next を直接動かし、記録したグループで止められるようにする
start_web() {
  # 負荷で接続の完了通知が遅れても、Node が localhost の別のアドレスに切り替えないよう、API の待ち受け先を直接指定する。
  WEB_ORIGIN="$WEB" start_bg web bash -c 'cd "$1/apps/web" && WEB_READER_SECRET="$(sed -n "s/^WEB_READER_SECRET=//p" "$1/.env.example")" API_URL="$3" exec "$1/apps/web/node_modules/.bin/next" "$4" --hostname localhost --port "$2"' _ "$REPO" "$WEB_PORT" "http://127.0.0.1:$API_PORT" "$1"
}

cmd_up() {
  [ -d "$REPO/node_modules" ] || die "依存が入っていません。先に pnpm install を実行してください"
  if alive tei || alive idp || alive api || alive worker || alive web; then
    die "前回の検証のプロセスが動いています。verify.sh doctor で確かめるか、verify.sh down で止めてください"
  fi
  # 画面は apps/web/.next をほかの next dev と共有してしまうので、同じチェックアウトで pnpm dev が動いていたら断る
  if pgrep -f "$REPO/apps/web/node_modules" >/dev/null; then
    die "このチェックアウトで next dev が動いています（pnpm dev など）。止めるか、git worktree で別のチェックアウトを作って検証してください"
  fi
  for p in "$PG_PORT" "$S3_PORT" "$SMTP_PORT" "$MAIL_PORT" "$OFFICE_PORT" "$TEI_PORT" "$API_PORT" "$WEB_PORT"; do
    if port_in_use "$p" && ! compose ps -q 2>/dev/null | grep -q .; then
      die "ポート $p はほかのプロセスが使っています。VERIFY_*_PORT で別のポートを指定してください"
    fi
  done
  mkdir -p "$RUN" "$EVIDENCE_ROOT"
  log "証拠の置き場: $(evidence_dir)"

  log "PostgreSQL・VersityGW・Mailpit・Gotenberg を起動する（プロジェクト ${PROJECT}、ポート $PG_PORT / $S3_PORT / $SMTP_PORT / ${OFFICE_PORT}）"
  compose up -d --wait postgres versitygw mailpit gotenberg
  wait_for PostgreSQL 120 pg_ready
  compose run --rm create-bucket >/dev/null 2>&1 || die "バケット knowledge を作れませんでした"

  log "マイグレーションを当てる"
  (cd "$REPO" && DATABASE_URL="$DATABASE_URL" pnpm --filter @knowledge/db db:migrate) >"$RUN/migrate.log" 2>&1 \
    || { cat "$RUN/migrate.log" >&2; die "マイグレーションに失敗しました"; }

  # API とジョブ処理は本番と同じ 1 行 1 件の JSON でログを書く（NODE_ENV=production）。画面は next dev のまま
  # S3 とメールの設定は .env.example の値を使い、接続先だけ検証用のポートにする。ログインコードは Mailpit が受け取る
  [ -n "$EMBEDDING_MIN_SIMILARITY" ] || die "本物の TEI では、そのモデルの類似度の下限を VERIFY_EMBEDDING_MIN_SIMILARITY で渡してください"
  export API_PORT DATABASE_URL S3_PORT SMTP_PORT OFFICE_PORT TEI_PORT WEB_PORT EMBEDDING_URL EMBEDDING_MODEL EMBEDDING_MODEL_REVISION EMBEDDING_MIN_SIMILARITY
  if [ -z "$REAL_TEI" ]; then
    # 意味検索の埋め込みは、本物のモデルの代わりに偽物の TEI（scripts/fake-tei.mts。文字の 2-gram で決まるベクトル）で作る
    start_bg tei "$REPO/apps/worker/node_modules/.bin/tsx" "$SKILL_DIR/scripts/fake-tei.mts" "$TEI_PORT"
    wait_for '偽物の TEI' 60 tei_ready
  else
    log "意味検索の埋め込みは $REAL_TEI の TEI（$EMBEDDING_MODEL@$EMBEDDING_MODEL_REVISION）で作る"
    wait_for TEI 60 tei_ready
  fi
  if [ "$SSO" = true ]; then
    start_bg idp "$REPO/apps/worker/node_modules/.bin/tsx" "$SKILL_DIR/scripts/fake-idp.mts" "$IDP_PORT" "$WEB"
    wait_for '偽物の ID プロバイダー' 60 idp_ready
    # 管理画面で設定するところを確かめるときは、VERIFY_OIDC_ISSUER= も付けて起動する。
    # 偽物の ID プロバイダーは Entra ID と同じく、アドレスを確かめてあるかを知らせないので、信用する設定にする
    export VERIFY_OIDC_ISSUER="${VERIFY_OIDC_ISSUER-http://127.0.0.1:$IDP_PORT}" VERIFY_OIDC_CLIENT_ID=knowledge VERIFY_OIDC_CLIENT_SECRET=fake-idp-secret VERIFY_OIDC_TRUST_EMAIL=true
  fi
  # 初回の承認を確かめるときは VERIFY_LOGIN_REQUIRE_APPROVAL=true で起動する（.env.example では空で、管理画面で決める）。
  # おすすめの検索（match=hybrid）の検索語は、ジョブ処理と同じ TEI とモデルで埋め込む（同じ世代の索引を探す）
  start_bg api bash -c 'db=$DATABASE_URL port=$API_PORT && set -a && . "$1/.env.example" && set +a && export LOGIN_REQUIRE_APPROVAL="${VERIFY_LOGIN_REQUIRE_APPROVAL:-$LOGIN_REQUIRE_APPROVAL}" DATABASE_URL="$db" API_HOST=127.0.0.1 API_PORT="$port" S3_ENDPOINT="http://localhost:$S3_PORT" SMTP_URL="${VERIFY_SMTP_URL-smtp://localhost:$SMTP_PORT}" WEB_ORIGIN="http://localhost:$WEB_PORT" OIDC_ISSUER="${VERIFY_OIDC_ISSUER:-}" OIDC_CLIENT_ID="${VERIFY_OIDC_CLIENT_ID:-}" OIDC_CLIENT_SECRET="${VERIFY_OIDC_CLIENT_SECRET:-}" OIDC_TRUST_EMAIL="${VERIFY_OIDC_TRUST_EMAIL:-false}" LOGIN_EMAIL_DOMAINS="${VERIFY_LOGIN_EMAIL_DOMAINS-$LOGIN_EMAIL_DOMAINS}" && cd "$1/apps/api" && NODE_ENV=production exec "$1/apps/api/node_modules/.bin/tsx" src/server.ts' _ "$REPO"
  # 通知のメールは Mailpit が受け取る（http://localhost:$MAIL_PORT で読める。どこにも送らない）
  # 添付ファイルの中身は、ジョブ処理が自分のプロセスの中で読む。本番のように別のコンテナに読ませるときは VERIFY_CONTENT_READER_URL を渡す。
  # 添付ファイルの中身を読み、Word・PowerPoint を変換して、PDF と表紙を置くので、S3 の設定も API と同じく .env.example の値で、接続先だけ検証用のポートにする
  start_bg worker bash -c 'db=$DATABASE_URL && set -a && . "$1/.env.example" && set +a && export DATABASE_URL="$db" S3_ENDPOINT="http://localhost:$S3_PORT" OFFICE_CONVERTER_URL="http://localhost:$OFFICE_PORT" CONTENT_READER_URL="${VERIFY_CONTENT_READER_URL:-}" SMTP_URL="${VERIFY_SMTP_URL-smtp://localhost:$SMTP_PORT}" MAIL_FROM="Knowledge <knowledge@example.com>" WEB_ORIGIN="http://localhost:$WEB_PORT" && cd "$1/apps/worker" && NODE_ENV=production exec "$1/apps/worker/node_modules/.bin/tsx" src/main.ts' _ "$REPO"
  # 画面はブラウザーからの /api/v1 を API_URL へ中継し、サーバー側の描画からもそこを呼ぶ。
  # 公開ノートの本文を共有のキャッシュに載せるときは、API と同じ .env.example の WEB_READER_SECRET で読む
  (cd "$REPO/apps/web" && pnpm assets) || die "PDF のビューアと図のエディターのファイルを用意できませんでした"
  start_web dev

  wait_for API 60 api_ready
  wait_for ジョブ処理 60 worker_ready
  wait_for 画面 180 web_ready
  log "起動した。API: $API / 画面: $WEB / DB: $DATABASE_URL"
}

# next dev は先読みをせず、ページを開いたときにコンパイルもするので、応答の速さは本番のビルドで測る。
# API・ジョブ処理・データはそのまま使う。コードを変えたら、もう一度呼んで作り直す
cmd_web_prod() {
  alive api || die "起動していません。先に verify.sh up を実行してください"
  stop_group web
  # 止めた画面のログは、このあと起動する画面のログ（down で web.log として写す）に上書きされないよう、別の名前で残す
  local dir; dir=$(evidence_dir)
  [ -f "$dir/web.log" ] && mv "$dir/web.log" "$dir/web-until-$(date +%H%M%S).log"
  log "画面を本番のビルドで作る（ログ: $RUN/web-build.log）"
  (cd "$REPO/apps/web" && pnpm build) >"$RUN/web-build.log" 2>&1 \
    || { tail -n 30 "$RUN/web-build.log" >&2; die "画面のビルドに失敗しました"; }
  start_web start
  wait_for 画面 60 web_ready
}

check() {
  local label=$1; shift
  if "$@" >/dev/null 2>&1; then printf '  ok   %s\n' "$label"; else printf '  NG   %s\n' "$label"; FAILED=1; fi
}

owns_port() {
  # そのポートで待ち受けているのが、記録したプロセスグループの一員であること
  local name=$1 port=$2 pgid pid
  pgid=$(cat "$RUN/$name.pid" 2>/dev/null) || return 1
  for pid in $(listener_pids "$port" 2>/dev/null || true); do
    [ "$(ps -o pgid= -p "$pid" | tr -d ' ')" = "$pgid" ] && return 0
  done
  return 1
}

migrations_applied() {
  local want got
  want=$(find "$REPO/packages/db/drizzle" -maxdepth 1 -name '*.sql' | wc -l | tr -d ' ')
  got=$(sql_q 'select count(*) from drizzle.__drizzle_migrations')
  [ "$want" = "$got" ]
}

extensions_present() {
  [ "$(sql_q "select count(*) from pg_extension where extname in ('pg_bigm','vector')")" = 2 ]
}

containers_up() { [ "$(compose ps --status running -q | wc -l | tr -d ' ')" -ge 3 ]; }

# そのポートで待ち受けているプロセスの番号。Linux は /proc から引く（ss や lsof が無い・見落とす環境がある）
listener_pids() {
  if [ -r /proc/net/tcp ]; then
    local hex inodes
    hex=$(printf '%04X' "$1")
    inodes=$(cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | awk -v p=":$hex" '$4=="0A" && substr($2, length($2)-4)==p {print $10}')
    [ -n "$inodes" ] || return 0
    for fd in /proc/[0-9]*/fd/*; do
      local link; link=$(readlink "$fd" 2>/dev/null) || continue
      for i in $inodes; do [ "$link" = "socket:[$i]" ] && echo "$fd" | cut -d/ -f3; done
    done | sort -u
  else
    lsof -nP -iTCP:"$1" -sTCP:LISTEN -t
  fi
}

cmd_doctor() {
  FAILED=0
  echo "knowledge 検証インスタンス（${PROJECT}）"
  check "PostgreSQL・VersityGW・Mailpit のコンテナが動いている" containers_up
  check "PostgreSQL に TCP で接続できる（ポート ${PG_PORT}）" pg_ready
  check "マイグレーションがすべて当たっている" migrations_applied
  check "拡張 pg_bigm と vector が入っている" extensions_present
  if [ -z "$REAL_TEI" ]; then
    check "偽物の TEI のプロセスが動いている" alive tei
    check "ポート $TEI_PORT は検証の偽物の TEI が持っている" owns_port tei "$TEI_PORT"
    check "偽物の TEI が POST /embed にベクトルを返す" tei_ready
  else
    check "TEI（$REAL_TEI）が POST /embed にベクトルを返す" tei_ready
  fi
  if [ -f "$RUN/idp.pid" ]; then
    check "偽物の ID プロバイダーのプロセスが動いている" alive idp
    check "ポート $IDP_PORT は検証の偽物の ID プロバイダーが持っている" owns_port idp "$IDP_PORT"
  fi
  check "API のプロセスが動いている" alive api
  check "ポート $API_PORT は検証の API が持っている" owns_port api "$API_PORT"
  check "GET /api/v1/health が ok を返す" api_ready
  check "ジョブ処理のプロセスが動いている" alive worker
  check "ジョブ処理が定期実行を登録している" worker_ready
  check "画面のプロセスが動いている" alive web
  check "ポート $WEB_PORT は検証の画面が持っている" owns_port web "$WEB_PORT"
  check "画面のトップが表示できる" web_ready
  echo "  commit: $(git -C "$REPO" rev-parse --short HEAD)$(git -C "$REPO" diff --quiet HEAD -- . ':!.verify' || echo ' （未コミットの変更あり）')"
  # 読み取りだけにするため、証拠の置き場はここでは作らない
  if [ -f "$RUN/evidence-id" ]; then echo "  証拠の置き場: $EVIDENCE_ROOT/$(cat "$RUN/evidence-id")"
  else echo "  証拠の置き場: まだない（up していない）"; fi
  return "$FAILED"
}

evidence_dir() {
  # 1 回の検証（up から down まで）で 1 つのフォルダーにまとめる
  local id
  if [ -f "$RUN/evidence-id" ]; then id=$(cat "$RUN/evidence-id")
  else id=$(date +%Y%m%d-%H%M%S); mkdir -p "$RUN"; echo "$id" >"$RUN/evidence-id"; fi
  mkdir -p "$EVIDENCE_ROOT/$id"
  echo "$EVIDENCE_ROOT/$id"
}

cmd_capture() {
  [ $# -ge 2 ] || die "使い方: verify.sh capture <名前> <curl の引数...>"
  local name=$1; shift
  local dir out code
  dir=$(evidence_dir); out="$dir/$name"
  {
    printf '$ curl'; printf ' %q' "$@"; printf '\n'
    printf '# commit %s, %s\n' "$(git -C "$REPO" rev-parse --short HEAD)" "$(date -Iseconds)"
  } >"$out.request.txt"
  code=$(curl -sS -D "$out.headers.txt" -o "$out.body" -w '%{http_code} %{time_total}' "$@") || true
  echo "${code% *}" >"$out.status.txt"
  echo "status ${code% *}（${code#* } 秒） -> $out.{request.txt,headers.txt,body,status.txt}"
  cat "$out.body"; echo
}

cmd_page() {
  [ $# -ge 1 ] || die "使い方: verify.sh page <名前> [パス]"
  node "$SKILL_DIR/scripts/page.mjs" "$WEB${2:-/}" "$(evidence_dir)/$1"
}

cmd_sql() {
  [ $# -eq 1 ] || die "使い方: verify.sh sql '<SQL>'"
  compose exec -T postgres psql -h 127.0.0.1 -U knowledge -d knowledge -c "$1"
}

# 発行の API（/me/tokens）はログインのセッションからだけ使えるので、DB に直接書く。
# 保存するのは値の SHA-256（小文字の 16 進）だけ。API の PostgresApiTokenRepository と同じ形
cmd_token() {
  [ $# -ge 2 ] || die "使い方: verify.sh token <ユーザー名> <スコープ（notes:read / notes:suggest / notes:draft / notes:write）...>"
  local handle=$1; shift
  [[ "$handle" =~ ^[a-z0-9-]+$ ]] || die "ユーザー名は英小文字・数字・ハイフンだけにしてください"
  local scope scopes=""
  for scope in "$@"; do
    [[ "$scope" =~ ^(notes:(read|suggest|draft|write)|usage:read)$ ]] || die "知らないスコープです: $scope"
    scopes+="${scopes:+,}'$scope'"
  done
  local secret
  secret="knw_$(openssl rand -hex 32)"
  compose exec -T postgres psql -h 127.0.0.1 -U knowledge -d knowledge -v ON_ERROR_STOP=1 -q >/dev/null <<SQL
insert into users (id, email, handle, display_name)
  values (gen_random_uuid(), '$handle@example.com', '$handle', '検証 $handle')
  on conflict (handle) do nothing;
insert into api_tokens (id, user_id, name, token_hash, scopes)
  select gen_random_uuid(), id, '検証用', encode(sha256('$secret'::bytea), 'hex'), array[$scopes]
  from users where handle = '$handle';
SQL
  echo "$secret"
}

# 画面と同じ手順でログインする。コードを頼み、Mailpit の API でそのアドレスに届いた最新のメールからコードを読んで、
# コードを頼んだときの Cookie と一緒に送る。同じアドレスに送れるのは 15 分に 5 回まで
cmd_login() {
  [ $# -eq 1 ] || die "使い方: verify.sh login <ユーザー名>（<ユーザー名>@example.com でログインする）"
  local email="$1@example.com" jar mail="http://localhost:$MAIL_PORT/api/v1" id code
  jar=$(mktemp)
  curl -fsS -c "$jar" -H 'content-type: application/json' -d "{\"email\":\"$email\"}" "$API/auth/code" \
    || { rm -f "$jar"; die "$email にコードを送れませんでした"; }
  id=$(curl -fsS "$mail/search?limit=1&query=$(jq -rn --arg q "to:$email subject:ログインコード" '$q|@uri')" | jq -r '.messages[0].ID // empty')
  [ -n "$id" ] || { rm -f "$jar"; die "$email へのメールが Mailpit にありません"; }
  code=$(curl -fsS "$mail/message/$id" | jq -r '.Text' | sed -n 's/^ログインコードは \([0-9]\{6\}\) です。$/\1/p')
  [ -n "$code" ] || { rm -f "$jar"; die "メールからコードを読めませんでした"; }
  curl -fsS -b "$jar" -c "$jar" -o /dev/null -H 'content-type: application/json' -d "{\"code\":\"$code\"}" "$API/auth/login" \
    || { rm -f "$jar"; die "コード $code でログインできませんでした"; }
  awk '$6 == "__Host-knowledge-session" { print $7 }' "$jar"
  rm -f "$jar"
}

stop_group() {
  local name=$1 pgid
  [ -f "$RUN/$name.pid" ] || return 0
  pgid=$(cat "$RUN/$name.pid")
  if kill -0 "$pgid" 2>/dev/null; then
    log "${name}（プロセスグループ ${pgid}）を止める"
    kill -TERM -- "-$pgid" 2>/dev/null || true
    for _ in $(seq 1 20); do kill -0 "$pgid" 2>/dev/null || break; sleep 0.5; done
    kill -KILL -- "-$pgid" 2>/dev/null || true
  fi
  [ -f "$RUN/$name.log" ] && cp "$RUN/$name.log" "$(evidence_dir)/$name.log"
  rm -f "$RUN/$name.pid"
}

cmd_down() {
  # 証拠の置き場を先に確定させ、ログを証拠として残してから消す
  local dir; dir=$(evidence_dir)
  stop_group web; stop_group worker; stop_group api; stop_group tei; stop_group idp
  log "コンテナとボリュームを消す（プロジェクト $PROJECT だけ）"
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  [ -f "$RUN/migrate.log" ] && cp "$RUN/migrate.log" "$dir/migrate.log"
  rm -rf "$RUN"
  log "止めた。証拠は残してある: $dir"
}

case "${1:-}" in
  up) cmd_up ;;
  web-prod) cmd_web_prod ;;
  doctor) cmd_doctor ;;
  capture) shift; cmd_capture "$@" ;;
  page) shift; cmd_page "$@" ;;
  sql) shift; cmd_sql "$@" ;;
  token) shift; cmd_token "$@" ;;
  login) shift; cmd_login "$@" ;;
  down) cmd_down ;;
  *) sed -n '2,16p' "$0"; exit 2 ;;
esac
