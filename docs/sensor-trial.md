# CI でファイルの読み取りと通信を検知できるか

[調査 #328](https://github.com/ylabo0717/knowledge/issues/328) では通常の CI への採用を見送る。センサーは VM 上で root 権限を使い、配布元を新たに信頼する必要がある。今回の 2 ルールで模擬操作を見つけても、未知の通信や実際の攻撃にどこまで気づけるかは分からない。通常の PR、必須の検査、配布の条件は変えない。

- `ubuntu-latest` と `ubuntu-26.04-arm` は試験対象。導入時点ではどちらも未測定。初回以降の実測値と判断は #328 に実行へのリンクを付けて記録する。
- `ubuntu-slim` は共有 VM のコンテナで、[センサーの対象外](https://github.com/cicd-sensor/cicd-sensor/blob/03bed79abb9a64bcb619fa74ff8fb00e2af024b0/docs/user-guide/github-hosted.md)。権限を足して試さない。

当面は actionlint と zizmor でワークフローの変更を、Gitleaks で機密値の混入を調べる。実行時の通信はこれらでは分からない。異常を疑ったら実行 ID と SHA、ジョブ、失敗したステップを控え、同じジョブの正常時と依存の差分や SBOM を照合する。秘密情報を持つジョブで再現しない。

## 比較する手順

オーナーが Actions の [cicd-sensor の比較](../.github/workflows/sensor-trial.yml) を main で手動実行する。1 回で各 VM に対照と測定を 5 組ずつ、最大 4 ジョブずつ割り当てる。どちらも同じ SHA を別のディレクトリに複製し、空の store で依存を入れる。[CI のテスト「ほか」](../.github/workflows/ci.yml) から日本時間でのロガーのテストを選んだ。DB や配布用の認証情報は要らない。

[試験スクリプト](../.github/scripts/sensor-trial.sh) は通常の処理の後、ダミーファイルを読み、同じ VM の `127.0.0.1:17328` に TCP 接続する。両方の処理を対照でも実行する。センサーは検知だけを行う。次の値を実行概要で比較する。

| 値                          | 読み方                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `normal_file`、`normal_net` | 模擬操作の直前までの検知件数。0 以外なら誤検知の候補                                 |
| `probe_file`、`probe_net`   | 模擬操作後に増えた件数。片方でも増えなければ試験失敗                                 |
| `work_ms`、`total_ms`       | 依存の取得とテストの時間、センサー取得から模擬操作と停止までを含む時間。単位はミリ秒 |
| `result_bytes`              | VM 内で集計した最後の JSON のバイト数。保存するのは集計値だけ                        |

同じランナーとイメージの組ごとに成功数、中央値、最小値と最大値、対照との差を残す。ジョブ全体の時間は Actions で別に見る。失敗は段階別に数え、失敗した組を短縮とみなさない。公開リポジトリの[標準ランナーは無料](https://docs.github.com/en/billing/concepts/product-billing/github-actions)で、課金時間の増分は 0 分。VM の実行時間は消費する。

## 権限と記録

[公式 Action v0.0.42](https://github.com/cicd-sensor/cicd-sensor-action/blob/a3012dd223e148a4d941e5fe456d275c9127746c/src/main.js) は版指定で取得したアーカイブをそのまま展開する。設定の取得に失敗すると標準ルールに戻り、Docker ソケットも切り替える。今回は [本体 v0.0.50](https://github.com/cicd-sensor/cicd-sensor/releases/tag/releases/v0.0.50) の Linux 用アーカイブを直接取得し、GitHub Releases に記載された CPU ごとの SHA-256 と照合してから展開する。これで配布物の差し替えは検知できる。配布元自体の安全性は保証できない。

- ジョブは `contents: read` だけを使い、checkout の認証情報を残さない。センサーの起動は checkout とツールの準備の後。eBPF を使うエージェントだけを systemd の隔離したネットワークで起動する。Manager、OIDC、HTTP の本文収集、レポートのアップロードは使わない。
- [標準ルール](https://github.com/cicd-sensor/cicd-sensor/blob/03bed79abb9a64bcb619fa74ff8fb00e2af024b0/internal/rule/baseline/baseline.go) は取得先が可変で、署名を確認できなくても使う。この試験ではローカルの 2 ルールに限定し、`monitor_mode` を有効にする。標準ルールの遮断や誤検知は未評価。
- コマンドの引数、ファイル名、接続先を含みうる生の JSON は VM 内の一時ディレクトリに置き、終了時に消す。公開される集計値と失敗段階は Actions の対象ジョブで読める。ログの保存日数は [GITHUB_RETENTION_DAYS](https://docs.github.com/en/actions/reference/workflows-and-actions/variables) を `retention_days` に表示する。生ログは後から取り出せない。
- 取得、照合、起動、集計、停止の失敗は試験だけを失敗させる。再試行は原因を調べてから行う。中止するときは Actions で実行をキャンセルし、このワークフローを無効にする。
