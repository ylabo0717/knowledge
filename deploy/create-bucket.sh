# API とジョブ処理が使うアカウントとバケットを、VersityGW に用意する（docker-compose.yml と deploy/compose.yaml の create-bucket、CI）。
# 起動のたびに走り、いまの設定にそろえる。アカウントには、バケットの中のオブジェクトの読み書きと削除だけを許す。
# AWS_ACCESS_KEY_ID と AWS_SECRET_ACCESS_KEY は、VersityGW の管理者の鍵
set -eu

# 別の名前でないと、アカウントを作れず、API とジョブ処理が管理者のまま動く
[ "$S3_ACCESS_KEY_ID" != "$AWS_ACCESS_KEY_ID" ] || { echo "S3_ACCESS_KEY_ID を $AWS_ACCESS_KEY_ID 以外にしてください" >&2; exit 1; }

quote() { printf %s "$1" | sed 's/[\\"]/\\&/g'; }
xml() { printf %s "$1" | sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g'; }

# call <成功とみなす状態コード> <メソッド> <パス> [本文]。秘密の値がプロセスの一覧に出ないよう、curl には標準入力で渡す
call() {
  response="$(curl --silent --show-error --write-out '\n%{http_code}' --aws-sigv4 aws:amz:us-east-1:s3 --config - <<EOF
user = "$(quote "$AWS_ACCESS_KEY_ID:$AWS_SECRET_ACCESS_KEY")"
request = "$2"
url = "$(quote "$S3_ENDPOINT/$3")"
data = "$(quote "${4:-}")"
EOF
  )"
  case " $1 " in
    *" $(printf %s "$response" | tail -n 1) "*) ;;
    *) printf 'ストレージの用意に失敗: %s %s\n%s\n' "$2" "$3" "$response" >&2; exit 1 ;;
  esac
}

# 起動を待つ。応答があればよいので、鍵なしで断られても成功とみなす
curl --silent --show-error --output /dev/null --retry 30 --retry-all-errors --retry-delay 1 "$S3_ENDPOINT/"

id="$(xml "$S3_ACCESS_KEY_ID")" secret="$(xml "$S3_SECRET_ACCESS_KEY")"
call "201 409" PATCH create-user "<Account><Access>$id</Access><Secret>$secret</Secret><Role>user</Role></Account>"
call 200 PATCH "update-user?access=$S3_ACCESS_KEY_ID" "<MutableProps><Secret>$secret</Secret><Role>user</Role></MutableProps>"
call "200 409" PUT "$S3_BUCKET"
# 管理者の鍵を分ける前に作ったバケットは、いまのアカウントが持ち主で、バケットごと消せるので、管理者に移す
call 200 PATCH "change-bucket-owner?bucket=$S3_BUCKET&owner=$AWS_ACCESS_KEY_ID"
call "200 204" PUT "$S3_BUCKET?policy" '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"AWS":["'"$S3_ACCESS_KEY_ID"'"]},"Action":["s3:GetObject","s3:PutObject","s3:DeleteObject"],"Resource":["arn:aws:s3:::'"$S3_BUCKET"'/*"]}]}'
