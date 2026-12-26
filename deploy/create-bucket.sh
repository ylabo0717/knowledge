# バケットがなければ作る。VersityGW の起動を待つあいだは繰り返す（docker-compose.yml と deploy/compose.yaml の create-bucket）
for i in $(seq 30); do
  aws --endpoint-url http://versitygw:7070 s3api head-bucket --bucket knowledge >/dev/null 2>&1 && exit 0
  aws --endpoint-url http://versitygw:7070 s3 mb s3://knowledge && exit 0
  sleep 1
done
exit 1
