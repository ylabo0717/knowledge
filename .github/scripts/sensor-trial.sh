#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ ${GITHUB_ACTIONS:-} == true && ${TRIAL_RUNNER:-} == github-hosted ]]
[[ $MODE == sensor || $MODE == control ]]

dir=$(mktemp -d "${RUNNER_TEMP:?}/sensor.XXXXXXXX")
socket="$dir/agent.sock"
sensor="$dir/cicd-sensor"
started=false
phase=prepare
cleanup() {
  local status=$?
  if $started; then sudo systemctl stop knowledge-sensor || status=1; fi
  # コマンドの引数やファイル名を含む生ログは VM の外に持ち出さず、失敗した場合も消す
  rm -rf "$dir"
  if ((status != 0)); then echo "::error::試験失敗 ($phase)"; fi
  exit "$status"
}
trap cleanup EXIT

# setup が作った node_modules と store を使わず、両方の VM で同じコミットの依存を取得する。
git clone --quiet --local --no-hardlinks . "$dir/repo"
cd "$dir/repo"
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" ]]

start_sensor() {
  phase=download
  # 公式 Action は展開前に本体を照合しないため、配布元の CPU ごとのハッシュをここに固定する
  case "$RUNNER_ARCH" in
    X64) arch=amd64; digest=686ecaf159ff9f81d9b10ca582b8745cf99b9fe868e581f1098f684b7a2c85cd ;;
    ARM64) arch=arm64; digest=363708e7cfd67fd124baa99eb34b64adca8cebe3557f55f04c19abced976e3e4 ;;
    *) exit 1 ;;
  esac
  curl --proto '=https' --fail --silent --location --max-time 90 -o "$dir/agent.tar.gz" \
    "https://github.com/cicd-sensor/cicd-sensor/releases/download/releases/v0.0.50/cicd-sensor_0.0.50_linux_$arch.tar.gz"
  phase=digest
  echo "$digest  $dir/agent.tar.gz" | sha256sum --check --status
  tar -xzf "$dir/agent.tar.gz" -C "$dir"
  mv "$dir/cicd-sensor-linux-$arch" "$sensor"
  chmod 700 "$sensor"

  phase=start
  # 配布元で変わる標準ルールは取得しない。両方の VM で同じ処理を最後まで測るため、遮断せずに記録する
  cat > "$dir/config.yaml" <<'YAML'
monitor_mode: true
disable_baseline_rules: true
default_max_alerts_per_rule: 1
YAML
  cat > "$dir/rules.yaml" <<'YAML'
rule_sets:
  - ruleset_id: knowledge/trial
    rules:
      - rule_id: fixture
        event_type: file_open
        condition: is_read && path.endsWith("/knowledge-sensor-fixture")
        action: detect
      - rule_id: loopback
        event_type: network_connect
        condition: remote_ip == "127.0.0.1" && remote_port == 17328
        action: detect
YAML
  # テストの通信はそのままにして、エージェントだけを外部のネットワークから切り離す
  sudo systemd-run --quiet --collect --unit=knowledge-sensor \
    -p NoNewPrivileges=yes -p PrivateNetwork=yes -p StandardOutput=null -p StandardError=null \
    "$sensor" agent start --provider github --runner machine --socket "$socket"
  started=true
  for _ in {1..100}; do
    if [[ -S $socket ]]; then break; fi
    sleep 0.1
  done
  [[ -S $socket ]]
  "$sensor" project start --socket "$socket" --config-file "$dir/config.yaml" \
    --rules-file "$dir/rules.yaml" >/dev/null 2>&1
}

counts() {
  "$sensor" project result --socket "$socket" --provider github --provider-host github.com \
    --project-path "$GITHUB_REPOSITORY" --github-run-id "$GITHUB_RUN_ID" \
    --github-job "$GITHUB_JOB" --github-run-attempt "$GITHUB_RUN_ATTEMPT" \
    --github-runner-tracking-id "$RUNNER_TRACKING_ID" --output-file "$1" >/dev/null 2>&1 || return 1
  jq -er '
    def hits($id): [.hits[] | select(.rule_id == $id and .action == "detect") | .hit_count] | add // 0;
    select(.rules_summary.rule_count == 2 and .rules_summary.warnings_count == 0)
    | [hits("fixture"), hits("loopback")] | select(all(.[]; type == "number")) | @tsv
  ' "$1" 2>/dev/null
}

start=$(date +%s%3N)
if [[ $MODE == sensor ]]; then start_sensor; fi
work=$(date +%s%3N)
phase=install
pnpm install --frozen-lockfile --store-dir "$dir/store" >/dev/null 2>&1
phase=test
TZ=Asia/Tokyo pnpm --filter @knowledge/logger run test >/dev/null 2>&1
end=$(date +%s%3N)

phase=normal
if $started; then read -r file net < <(counts "$dir/normal.json"); fi
phase=probe
printf 'dummy\n' > "$dir/knowledge-sensor-fixture"
cat "$dir/knowledge-sensor-fixture" > /dev/null
python3 - <<'PY'
import socket
with socket.create_server(("127.0.0.1", 17328)) as server:
    with socket.create_connection(server.getsockname(), timeout=3):
        server.accept()[0].close()
PY

result="arch=$RUNNER_ARCH sample=$SAMPLE mode=$MODE work_ms=$((end-work)) retention_days=$GITHUB_RETENTION_DAYS"
if $started; then
  phase=result
  for _ in {1..20}; do
    sleep 0.2
    read -r file_total net_total < <(counts "$dir/probe.json")
    if ((file_total > file && net_total > net)); then break; fi
  done
  result+=" normal_file=$file normal_net=$net probe_file=$((file_total-file)) probe_net=$((net_total-net))"
  result+=" result_bytes=$(stat -c %s "$dir/probe.json")"
  phase=stop
  sudo systemctl stop knowledge-sensor
  started=false
fi
result+=" total_ms=$(($(date +%s%3N)-start))"
echo "$result" | tee -a "$GITHUB_STEP_SUMMARY"
phase=detect
if [[ $MODE == sensor ]]; then ((file_total > file && net_total > net)); fi
