import { tagKey, tagKeyText } from '@knowledge/contract';

/**
 * タグの名前の左に出すアイコンと、それを付けるタグ（小文字で、空白を除いて書く。「GitHub Actions」は githubactions）。
 * 足すのは、一般的な用語・製品名・ライブラリ名だけにする。意味が 1 つに決まらない語（SoC、MR など）は、違うアイコンが付くと紛らわしいので足さない。
 * ただし、実際に付いているタグでの使われ方から意味が決まる語（EDA、RTL など）は足してよい。
 * 製品のロゴは、権利者の公式の条件で使えると確かめたもの（components/ui/tag-icon.tsx の LOGOS）だけを使う。ほかの製品には、意味の近い線画を付ける。
 * ロゴを足すときは、権利者が公式に示す条件で、製品を指すために使ってよいかを確かめる（素材集の CC0 や MIT は、商標を使う許しではない）。
 * 決められた色を勝手に灰色などに変えず、CC BY なら出典を画面に出す。出典（app/tags/icon-credits.tsx）も足す
 *
 * 次のロゴは条件が合わないので使わない（2026-12 に確かめた）
 * - 許可が要る: Ubuntu、GitHub（Copilot を含む）、Raspberry Pi、Kubernetes、Obsidian と Blender（会社で使うとき）
 * - 札の大きさでは条件を守れない: Python（TM の表示が要る）、.NET（画面で 27px 以上）、Kotlin（印だけを切り離せない）
 * - 記事や広報での利用に限る: VS Code
 * - 営利の利用を認めていない: ROS、Julia
 */
export const TAG_ICON_TAGS = {
  typescript: ['typescript', 'ts'],
  rust: ['rust'],
  git: ['git'],
  php: ['php'],
  cpp: ['c++', 'cpp'],
  html: ['html', 'html5'],
  css: ['css'],
  javascript: ['javascript', 'js'],
  ruby: ['ruby'],
  webassembly: ['webassembly'],
  markdown: ['markdown'],
  bash: ['bash'],
  linux: ['linux', 'linuxカーネル'],
  debian: ['debian'],
  jenkins: ['jenkins'],
  opencv: ['opencv'],
  godot: ['godot'],
  code: [
    ...['python', 'java', 'kotlin', 'go', 'golang', 'c', 'c#', '.net'],
    ...['rails', 'swift', 'dart', 'flutter', 'r', 'vba', 'tailwindcss'],
    ...['react', 'next.js', 'nextjs', 'vue', 'vue.js', 'angular', 'svelte', 'node.js', 'nodejs'],
    ...['プログラミング', '開発', 'フロントエンド', 'バックエンド', 'コードレビュー'],
    ...['vscode', 'visualstudio', 'アプリ開発', 'cmake', 'uv', 'blazor', 'pipenv', 'androidstudio'],
    ...['ソフトウェア開発環境', 'antdesign', 'imgui', 'std::vector', 'stl', 'streamlit'],
    ...['docstring', 'googlec++styleguide', 'jupyternotebook', 'lsp', 'numba'],
    ...['oss', 'コーディング規約', '排他制御', 'black', 'dll', 'flake8', 'gcc', 'isort', 'matlab'],
    ...['msbuild', 'mutex', 'pep8', 'typehints', 'マルチスレッドプログラミング'],
    ...['リファクタリング', '連想配列'],
    ...['c言語', 'lua', 'haskell', 'scala', 'perl', 'elixir', 'julia', 'zig', 'cobol'],
    ...['fortran', 'qt', 'wpf', 'winforms', 'asp.net', 'asp.netcore', 'django', 'flask', 'fastapi'],
    ...['springboot', 'laravel', 'nestjs', 'nuxt', 'nuxt.js', 'astro', 'jquery', 'electron'],
    ...['tauri', 'reactnative', 'vuejs', 'sass', 'vite', 'webpack', 'npm', 'pnpm', 'yarn', 'deno'],
    ...['pip', 'poetry', 'conda', 'anaconda', 'ruff', 'mypy', 'eslint', 'prettier', 'clang'],
    ...['llvm', 'makefile', 'bazel', 'gradle', 'maven', 'intellij', 'pycharm', 'eclipse', 'xcode'],
    ...['jupyter', 'jupyterlab', 'googlecolab', 'googlecolaboratory', 'googleappsscript'],
    ...['アルゴリズム', 'データ構造', '並列処理', 'マルチスレッド', '非同期処理', '正規表現'],
    ...['ライブラリ', 'フレームワーク', 'sdk', 'ide', 'コーディング', 'ソースコード'],
    ...['ソフトウェア開発', 'web開発', '開発環境', 'オブジェクト指向', '関数型プログラミング'],
  ],
  database: [
    ...['postgresql', 'postgres', 'mysql', 'sqlite', 'oracle', 'sqlserver', 'redis', 'mongodb'],
    ...['sql', 'db', 'データベース'],
    ...['db設計', 'graphdb', 'テーブル設計', 'クエリ'],
    ...['mariadb', 'dynamodb', 'bigquery', 'snowflake', 'elasticsearch', 'neo4j', 'duckdb'],
    ...['nosql', 'rdb', 'oracledatabase', 'supabase', 'er図', 'トランザクション', 'ベクトルdb'],
    ...['pgvector'],
  ],
  container: [
    ...['docker', 'kubernetes', 'k8s', 'コンテナ', 'devcontainers', 'dockercompose', 'dockerfile'],
    ...['podman', 'helm', 'devcontainer', 'openshift'],
  ],
  cloud: [
    ...['aws', 'azure', 'gcp', 'googlecloud', 'クラウド', 'azureiot', 'azurewebapps', 'cloud'],
    ...['microsoftazure', 'ec2', 's3', 'awslambda', 'azurefunctions', 'firebase', 'vercel'],
    ...['cloudflare', 'cloudformation', 'サーバーレス', 'saas'],
  ],
  'git-branch': [
    ...['github', 'gitlab', 'githubactions', 'gitbucket', 'svn', 'gerrit', 'bitbucket'],
    ...['subversion', 'sourcetree', 'tortoisegit', 'tortoisesvn', 'githubpages', 'githubcli'],
    ...['プルリクエスト', 'pullrequest', 'バージョン管理', 'ブランチ戦略'],
  ],
  terminal: [
    ...['ubuntu', 'shell', 'シェル', 'powershell', 'cli', 'コマンド', 'wsl'],
    ...['ssh', 'シェルスクリプト', 'バッチファイル', 'windowsterminal'],
    ...['teraterm', 'vi', 'jq', 'openssh', 'sshfs', 'winscp'],
    ...['zsh', 'centos', 'redhat', 'rhel', 'fedora', 'almalinux', 'rockylinux'],
    ...['archlinux', 'unix', 'wsl2', 'tmux', 'vim', 'neovim', 'emacs', 'コマンドライン'],
    ...['コマンドプロンプト', 'ターミナル', 'awk', 'sed', 'grep', 'curl', 'cron', 'systemd'],
    ...['homebrew', 'winget', 'putty'],
  ],
  monitor: [
    ...['windows', 'mac', 'macos', 'pc', 'リモートデスクトップ', 'virtualbox', 'windows10', 'rdp'],
    ...['windows11', 'powertoys', 'bios', 'uefi', 'xrdp', 'vm', 'windowssandbox', 'windowsserver'],
    ...['vmware', 'hyper-v', '仮想マシン', '仮想化', 'windowsupdate', 'ディスプレイ'],
    ...['キッティング'],
  ],
  smartphone: [
    ...['ios', 'android', 'iphone', 'モバイル', 'スマホ', 'androidアプリ', 'googlepixel', 'ipad'],
    ...['iosアプリ', 'スマートフォン', 'スマホアプリ', 'モバイルアプリ', 'タブレット'],
  ],
  sparkles: [
    ...['ai', '生成ai', 'llm', 'mcp', 'rag', 'chatgpt', 'openai', 'claude', 'claudecode'],
    ...['gemini', 'copilot', 'githubcopilot', '機械学習', 'プロンプト'],
    ...['generativeai', 'microsoft365copilot', 'aiエージェント', 'copilotstudio', 'agentskills'],
    ...['aiコーディング', 'gpt', 'deepresearch', 'agentplugin', 'githubcopilotcli'],
    ...['stablediffusion', 'notebooklm', 'vlm', 'cline', 'codex', 'gpt-oss', 'speckit'],
    ...['バイブコーディング', 'agenticworkflows', 'antigravity', 'bard', 'bedrock', 'deepwiki'],
    ...['devin', 'geminicodeassist', 'gpt-4v', 'gpts', 'midjourney', 'roocode', 'sdxl'],
    ...['ローカルllm', '画像生成ai'],
    ...['genai', 'aiagent', '人工知能', '大規模言語モデル', 'machinelearning'],
    ...['プロンプトエンジニアリング', 'コンテキストエンジニアリング', 'ファインチューニング'],
    ...['mcpサーバー', 'ollama', 'langchain', 'langgraph', 'llamaindex', 'dify', 'huggingface'],
    ...['perplexity', 'deepseek', 'llama', 'geminicli', 'azureopenai', 'vertexai', 'gpt-4'],
    ...['gpt-4o', 'gpt-5', 'comfyui', 'ベクトル検索'],
  ],
  layers: [
    ...['設計', 'アーキテクチャ', '設計書', '仕様', '仕様書', '要件定義', 'designpattern'],
    ...['仕様駆動開発', 'gof'],
    ...['デザインパターン', 'システム設計', 'ソフトウェアアーキテクチャ', '基本設計', '詳細設計'],
    ...['api設計', 'ドメイン駆動設計', 'ddd', 'クリーンアーキテクチャ', 'マイクロサービス', 'adr'],
  ],
  palette: [
    ...['デザイン', 'design', 'ui', 'ux', 'ui/ux', 'figma', 'uiux', 'font', 'ダークモード'],
    ...['uiデザイン', 'uxデザイン', 'webデザイン', 'デザインシステム', 'フォント', '配色'],
    ...['アクセシビリティ', 'ユーザビリティ', 'photoshop', 'illustrator', 'adobexd', 'canva'],
    ...['storybook'],
  ],
  network: [
    ...['ネットワーク', 'network', 'api', 'vpn', 'dns', 'proxy', 'grpc', 'webapi', 'ntp'],
    ...['microsoftgraph', 'ble', 'bluetooth', 'rest', 'udp', 'wifi'],
    ...['tcp', 'tcp/ip', 'websocket', 'restapi', 'graphql', 'openapi', 'swagger', 'postman'],
    ...['mqtt', 'webhook', 'lan', 'wi-fi', '無線lan', 'プロキシ', 'ロードバランサー'],
    ...['dhcp', 'ipv6', 'cdn', '5g', 'nfc', 'wireshark', 'ソケット通信'],
  ],
  server: [
    ...['運用', 'インフラ', 'サーバー', 'サーバ', 'sre', 'terraform', 'ansible', 'nginx'],
    ...['サーバー管理', 'tomcat', 'apache'],
    ...['iis', 'サーバ管理', 'サーバー構築', 'サーバ構築', 'インフラ構築', 'オンプレ'],
    ...['オンプレミス', 'バックアップ', '保守', 'iac', 'kafka', 'rabbitmq'],
  ],
  rocket: [
    ...['リリース', 'デプロイ', 'ci', 'cd', 'ci/cd', 'devops', 'cicd', 'circleci'],
    ...['argocd', 'gitlabci', 'azuredevops', 'azurepipelines'],
  ],
  shield: [
    ...['セキュリティ', 'security', '脆弱性', '認証', 'ldap', '証明書', 'セキュアコーディング'],
    ...['管理者権限', '2段階認証', 'keycloak', 'microsoftentraid', 'ssl'],
    ...['oauth', 'oauth2.0', 'oidc', 'openidconnect', 'saml', 'sso', 'シングルサインオン', 'jwt'],
    ...['tls', '暗号化', '認可', 'パスワード', 'パスキー', 'mfa', '多要素認証', '二要素認証'],
    ...['二段階認証', 'activedirectory', 'azuread', 'entraid', 'iam', 'アクセス制御'],
    ...['ファイアウォール', 'firewall', 'waf', 'マルウェア', 'ゼロトラスト', '情報セキュリティ'],
    ...['sbom'],
  ],
  siren: [
    ...['障害', '障害対応', 'インシデント', '監視', 'アラート', 'モニタリング'],
    ...['オブザーバビリティ', 'observability', 'opentelemetry', 'prometheus', 'grafana', 'datadog'],
    ...['zabbix', 'sentry', 'ポストモーテム'],
  ],
  bug: [
    ...['バグ', '不具合', 'デバッグ', 'トラブルシューティング', '不具合防止策', 'gdb'],
    ...['メモリリーク'],
    ...['debug', 'デバッガ', 'デバッガー', 'トラブルシュート', 'エラー', 'エラー対応'],
    ...['不具合対応', '不具合解析', 'クラッシュ', 'valgrind', 'windbg'],
  ],
  'flask-conical': [
    ...['テスト', 'test', 'qa', '品質', '検証', 'ソフトウェアテスト', 'ユニットテスト', 'swテスト'],
    ...['googletest', 'フィールドテスト', 'e2eテスト', 'playwright', '統合テスト', 'nunit'],
    ...['pytest'],
    ...['単体テスト', '結合テスト', 'システムテスト', '受け入れテスト', '回帰テスト', '負荷テスト'],
    ...['自動テスト', 'テスト自動化', 'テスト設計', 'テスト駆動開発', 'tdd', 'unittest', 'junit'],
    ...['xunit', 'mstest', 'jest', 'vitest', 'cypress', 'selenium', 'gtest', 'googlemock'],
    ...['カバレッジ', '静的解析', 'sonarqube', 'coverity', '品質保証', '品質管理'],
  ],
  search: ['検索', '調査', '検索エンジン', '全文検索', 'リサーチ', '市場調査', '技術調査'],
  wrench: [
    ...['ツール', '設定', '環境構築', '自動化', '効率化', '開発者体験', '作業効率', '生産性向上'],
    ...['業務効率化', '業務改善', '生産性', '便利ツール', '開発ツール', '開発環境構築'],
    ...['インストール', 'セットアップ', '初期設定', 'プラグイン', '拡張機能'],
  ],
  'chart-line': [
    ...['分析', 'データ分析', '統計', 'kpi', 'bi', 'powerbi', 'tableau', 'データサイエンティスト'],
    ...['統計学', '多変量解析', 'データサイエンス', 'データマネジメント', 'データエンジニアリング'],
    ...['pandas', 'numpy', 'scipy', 'matplotlib', 'plotly', 'databricks', 'lookerstudio'],
    ...['データ解析', 'データ可視化', 'データ活用', 'データ基盤', '可視化', 'ダッシュボード'],
    ...['ビッグデータ', '時系列分析', '時系列解析', '回帰分析', '主成分分析', '因果推論'],
    ...['異常検知', '実験計画法', 'etl'],
  ],
  sheet: [
    ...['excel', 'スプレッドシート', 'csv', 'tsv', 'googleスプレッドシート', 'googlesheets'],
    ...['excelvba', 'excel関数', 'powerquery', 'ピボットテーブル'],
  ],
  'book-open': [
    ...['ドキュメント', 'マニュアル', '手順', '手順書', 'ガイド', '読書', 'faq'],
    ...['技術文書', 'confluence', 'sphinx', 'pandoc', '書籍紹介'],
    ...['ナレッジ', 'ナレッジ共有', 'ナレッジマネジメント', 'wiki', '用語集', '用語'],
    ...['チュートリアル', '書籍', '技術書', '書評', '論文', '論文紹介', '論文読み', 'readme'],
    ...['latex', 'テクニカルライティング', 'doxygen', '使い方', '操作手順', '操作マニュアル'],
    ...['よくある質問'],
  ],
  'clipboard-list': [
    ...['議事録', '会議', 'ミーティング', '定例', '日報', '週報', '報告', '議事メモ', '報告書'],
    ...['月報', 'レポート', '出張報告', 'チェックリスト', 'todo', 'アンケート'],
  ],
  calendar: [
    ...['イベント', 'スケジュール', '予定', 'イベントレポート', 'ハッカソン', 'カレンダー'],
    ...['googleカレンダー', 'スケジュール管理', 'カンファレンス', '展示会', '学会', 'セミナー'],
    ...['ウェビナー', 'イベント参加', '参加レポート', 'アドベントカレンダー'],
  ],
  'message-square': [
    ...['slack', 'teams', 'チャット', 'コミュニケーション', '1on1', '情報共有', 'microsoftteams'],
    ...['zoom', 'discord', 'webex', 'googlemeet', 'googlechat', 'web会議', 'オンライン会議'],
    ...['雑談', '相談', 'お知らせ'],
  ],
  users: [
    ...['人事', '採用', '組織', 'チーム', 'マネジメント', 'オンボーディング', 'チームビルディング'],
    ...['リーダーシップ', '組織開発', 'ファシリテーション', '自己紹介', '働き方'],
    ...['リモートワーク', 'テレワーク', '在宅勤務', '勤怠', '福利厚生'],
  ],
  'graduation-cap': [
    ...['研修', '勉強会', '学習', '教育', '入門', '新人', '資格', '基礎知識', 'お勉強', 'jstqb'],
    ...['udemy', '資格試験'],
    ...['新人研修', '新人教育', '社内研修', '社内勉強会', '技術勉強会', '人材育成', 'スキルアップ'],
    ...['リスキリング', 'ハンズオン', 'eラーニング', '初心者', '初心者向け', '基礎', 'g検定'],
    ...['統計検定', '基本情報技術者', '応用情報技術者', 'aws認定', 'toeic'],
  ],
  lightbulb: [
    ...['アイデア', '改善', 'ノウハウ', 'tips', '提案', 'ふりかえり', '振り返り', '豆知識'],
    ...['便利機能'],
    ...['コツ', 'ヒント', '小技', '知見', 'ベストプラクティス', 'ブレインストーミング', 'ブレスト'],
    ...['企画', '新規事業', 'kpt', 'レトロスペクティブ'],
  ],
  scale: [
    ...['法務', '契約', 'ライセンス', 'コンプライアンス', '規程', '法律', '著作権', '商標', '特許'],
    ...['知財', '知的財産', '利用規約', '個人情報保護', 'gdpr', 'ガバナンス', '内部統制', '監査'],
    ...['ossライセンス'],
  ],
  calculator: [
    ...['経理', '会計', '経費', '精算', '経費精算', '予算', '原価', '見積', '見積もり', '請求書'],
    ...['決算', 'コスト', 'コスト削減', 'コスト管理', '購買', '調達', '数学', '線形代数'],
  ],
  brain: [
    ...['deeplearning', 'tensorflow', 'pytorch', 'lightgbm', 'transformer', 'openvino'],
    ...['tensorflowlite', 'unsupervisedlearning'],
    ...['ディープラーニング', '深層学習', '強化学習', '転移学習', '教師あり学習', '教師なし学習'],
    ...['ニューラルネットワーク', 'neuralnetwork', 'reinforcementlearning', 'cnn', 'rnn', 'lstm'],
    ...['拡散モデル', 'keras', 'jax', 'scikit-learn', 'xgboost', 'onnx', 'onnxruntime'],
    ...['tensorrt', 'kaggle', 'mlops', 'mlflow'],
  ],
  cpu: [
    ...['jetson', 'raspberrypi', 'cuda', 'rtl', 'edge-ai', 'jetsonnano', 'jetsontx2', 'fpga'],
    ...['systemverilog', 'raspberrypios', 'verilog', 'raspberrypi4', 'vivado', 'cpu', 'gpgpu'],
    ...['m5stickv', 'risc-v', 'verilator', 'レジスタ', '割り込み', '電子工作', 'amba', 'axi'],
    ...['cocotb', 'eda', 'freertos', 'gpu', 'gtkwave', 'nuttx', 'nvidia', 'openacc', 'opencl'],
    ...['rtos', 'verible', 'veryl'],
    ...['arduino', 'esp32', 'stm32', 'm5stack', 'raspberrypi3', 'raspberrypi5', 'raspberrypizero'],
    ...['raspberrypipico', 'jetsonorin', 'jetsonorinnano', 'jetsonxavier', 'マイコン', '組み込み'],
    ...['組込み', '組み込みlinux', '組込みlinux', '組み込みソフトウェア', '組込みソフトウェア'],
    ...['ファームウェア', 'firmware', 'デバイスドライバ', 'デバイスドライバー', 'iot', 'エッジai'],
    ...['エッジコンピューティング', 'yocto', 'zephyr', 'vhdl', '高位合成', 'vitis'],
    ...['quartus', 'zynq', 'asic', 'x86', 'npu', 'simd', 'avx', 'uart', 'i2c'],
    ...['gpio', 'pcie', '半導体', '電子回路', '論理回路', '回路設計', '基板設計', 'kicad'],
    ...['並列計算'],
  ],
  camera: [
    ...['depthsensing', 'realsense', 'lidar', 'dtof', 'azurekinectdk', 'tof', 'raw現像', 'dng'],
    ...['evs', 'oak', 'swir', 'hdr', 'itof', 'イメージング', 'カメラ', 'キャリブレーション'],
    ...['kinect', 'azurekinect', 'camera', 'イメージセンサ', 'イメージセンサー'],
    ...['センシング', '深度カメラ', '深度センサー', 'ステレオカメラ', 'イベントカメラ'],
    ...['webカメラ', 'カメラキャリブレーション', 'cameracalibration', '測距', '距離画像', '写真'],
    ...['撮影', '光学', 'レンズ', 'デモザイク'],
  ],
  image: [
    ...['画像処理', 'yolo', 'objectdetection', 'ディジタル画像処理', 'maskr-cnn', 'ocr'],
    ...['halide', 'heic', 'imagej', 'パターン認識', '画像認識'],
    ...['imageprocessing', 'computervision', 'コンピュータビジョン', 'コンピュータービジョン'],
    ...['物体検出', '物体認識', '画像分類', '画像解析', '画像圧縮', '画像検査', '外観検査'],
    ...['姿勢推定', '顔認識', '顔検出', '超解像'],
    ...['画質', '色空間', 'jpeg', 'png', 'webp', 'svg', 'gimp', 'yolov5', 'yolov8'],
    ...['mediapipe', '画像'],
  ],
  'rotate-3d': [
    ...['open3d', 'unity', 'ar', '3dscan', 'arkit', 'pcl', 'arcore', 'bodytracking', 'opengl'],
    ...['pointcloud', 'vtk', '3dscannerapp', '3dsimulation', 'cloudcompare', 'leapmotion'],
    ...['lumaai', 'photogrammetry', 'record3d', 'unrealengine', 'vuforia', '3dgaussiansplatting'],
    ...['blender', 'imageto3d', 'nerf'],
    ...['3d', '3dcg', '3dモデル', '3dモデリング', '3dスキャン', '3dプリンタ', '3dプリンター'],
    ...['cad', 'fusion360', 'solidworks', 'autocad', 'freecad', '点群', '点群処理', '点群データ'],
    ...['三次元計測', '3次元計測', '三次元復元', '3次元復元', 'slam', 'visualslam', 'vr'],
    ...['xr', '拡張現実', '仮想現実', 'メタバース', 'hololens', 'arfoundation', 'openxr', 'webgl'],
    ...['webgpu', 'three.js', 'directx', 'vulkan', 'シェーダー'],
    ...['レイトレーシング', 'フォトグラメトリ', 'colmap', 'meshlab', 'omniverse'],
    ...['デジタルツイン'],
  ],
  bot: [
    ...['ros', 'gazebo', 'autoware', 'etロボコン', 'ヒューマノイド', 'フィジカルai', 'ロボット'],
    ...['ros2', 'robot', 'robotics', 'ロボティクス', 'ロボットアーム', 'ロボコン', 'moveit'],
    ...['rviz', 'isaacsim', 'turtlebot', '自動運転', 'ドローン', 'drone', 'agv'],
    ...['チャットボット', 'chatbot'],
  ],
  presentation: [
    ...['powerpoint', '講演', 'marp', 'プレゼン', 'プレゼンテーション', 'パワーポイント', 'pptx'],
    ...['googleスライド', 'googleslides', 'keynote', 'slidev', 'スライド', '登壇', '発表'],
    ...['発表資料', '資料作成'],
  ],
  mail: [
    ...['outlook', 'smtp', 'メール', 'email', 'gmail', 'exchangeonline', 'thunderbird', 'imap'],
    ...['メーリングリスト'],
  ],
  'layout-grid': [
    ...['microsoft365', 'm365', 'office365', 'microsoftoffice', 'powerplatform', 'googleworkspace'],
    ...['kintone', 'グループウェア'],
  ],
  'folder-open': [
    ...['sharepoint', 'onedrive', '7-zip', 'nas', 'zip', 'ファイル', '圧縮', 'googledrive'],
    ...['googleドライブ', 'dropbox', 'ファイルサーバー', 'ファイルサーバ', 'ファイル共有'],
    ...['ファイル管理', '共有フォルダ', '共有フォルダー', 'フォルダ', 'フォルダー'],
    ...['エクスプローラー', 'ストレージ', 'samba', '7zip'],
  ],
  'file-text': [
    ...['word', 'adobeacrobatreader', 'pdf', 'docx', 'googleドキュメント', 'googledocs'],
    ...['adobeacrobat'],
  ],
  'notebook-pen': [
    ...['obsidian', 'onenote', 'notion', 'evernote', 'logseq', 'microsoftloop', 'メモ', 'ノート'],
    ...['日記'],
  ],
  workflow: [
    ...['powerautomate', 'mermaid', 'draw.io', 'plantuml', 'powerapps', 'powerautomatedesktop'],
    ...['uml', '作図'],
    ...['フローチャート', 'シーケンス図', 'クラス図', '状態遷移図', '図解', 'マインドマップ'],
    ...['業務フロー', 'ワークフロー', 'rpa', 'uipath', 'n8n', 'zapier', 'airflow', 'visio', 'miro'],
    ...['drawio'],
  ],
  globe: [
    ...['webアプリ', 'microsoftedge', 'strapi', 'bing', 'https', 'url', 'web', 'webサイト'],
    ...['webサービス', 'ブラウザ', 'ブラウザー', 'chrome', 'googlechrome', 'firefox', 'safari'],
    ...['chrome拡張', 'chrome拡張機能', 'http', 'cookie', 'cors', 'wordpress', 'cms', 'seo'],
    ...['スクレイピング', 'webスクレイピング', '翻訳', '国際化', '多言語対応', 'i18n'],
  ],
  braces: [
    ...['json', 'protocolbuffers', 'xml', 'yaml', 'toml', 'protobuf', 'jsonschema', 'flatbuffers'],
    ...['messagepack', 'シリアライズ'],
  ],
  keyboard: [
    ...['ショートカットキー', 'キーボード', 'ショートカット', 'キーボードショートカット'],
    ...['タイピング', '自作キーボード', 'ime', '日本語入力'],
  ],
  gauge: [
    ...['高速化', 'profiler', 'intelvtuneprofiler', 'nsight', 'パフォーマンス測定'],
    ...['パフォーマンス', 'パフォーマンスチューニング', 'performance', '性能', '性能改善'],
    ...['性能測定', '性能評価', 'チューニング', 'ベンチマーク', 'benchmark'],
    ...['プロファイリング', 'プロファイラ', 'プロファイラー', 'vtune', '処理速度'],
  ],
  'audio-lines': [
    ...['信号処理', '音声合成', 'openjtalk', '音声認識', '音声処理', '音声', '音響', 'オーディオ'],
    ...['audio', 'デジタル信号処理', 'dsp', 'fft', 'フーリエ変換', 'whisper', 'voicevox'],
    ...['文字起こし', '音楽'],
  ],
  'square-kanban': [
    ...['jira', 'アジャイル', 'agile', 'スクラム', 'scrum', 'かんばん', 'カンバン', 'kanban'],
    ...['プロジェクト管理', 'プロジェクトマネジメント', 'プロダクトマネジメント', 'タスク管理'],
    ...['進捗管理', '工数管理', 'redmine', 'backlog', 'trello', 'asana', 'wbs', 'ガントチャート'],
    ...['スプリント', 'pmbok'],
  ],
} as const satisfies Record<string, readonly string[]>;

/** 知らないタグのアイコン（丸に #） */
const UNKNOWN = 'hash';

export type TagIconName = keyof typeof TAG_ICON_TAGS | typeof UNKNOWN;

const icons = new Map<string, TagIconName>(
  (Object.keys(TAG_ICON_TAGS) as (keyof typeof TAG_ICON_TAGS)[]).flatMap((icon) =>
    TAG_ICON_TAGS[icon].map((tag) => [tag, icon] as const),
  ),
);

/** タグに付けるアイコン。タグは付けた人の表記のままなので、大文字と小文字、全角と半角、空白の有無の違いを除いて見分ける */
export function tagIcon(tag: string): TagIconName {
  return icons.get(tagKeyText(tagKey(tag)).replaceAll(' ', '')) ?? UNKNOWN;
}
