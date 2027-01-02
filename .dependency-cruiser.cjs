/**
 * 依存の向きを CI で強制する。
 * - 中核（packages/core）は外部の製品もほかのパッケージも読み込まない
 * - 契約（packages/contract）は実装を読み込まない
 * - 画面（apps/web）は API の契約だけを使い、DB やアダプターを直接触らない
 * - UI SDK を読み込むのは apps/web/components/ui/ だけ
 */
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'core-is-pure',
      comment: '中核は自分自身以外に依存しない（テストとベンチマークの vitest だけは許可）',
      severity: 'error',
      from: { path: '^packages/core/src', pathNot: '\\.(test|bench)\\.ts$' },
      to: { pathNot: '^packages/core/src' },
    },
    {
      name: 'contract-has-no-implementation',
      comment: '契約は zod と oRPC の契約定義だけに依存する',
      severity: 'error',
      from: { path: '^packages/contract/src' },
      to: {
        path: '^((packages/(core|db|adapters|markdown)|apps)/|@knowledge/(core|db|adapters|markdown|api|web|worker)$)',
      },
    },
    {
      name: 'web-is-display-only',
      comment: '画面は API を呼ぶだけ。DB・アダプター・中核を直接読み込まない',
      severity: 'error',
      from: { path: '^apps/web' },
      to: { path: '^(packages/(core|db|adapters)/|@knowledge/(core|db|adapters)$)' },
    },
    {
      name: 'web-does-not-convert',
      comment:
        '公開の変換は API が行うので、画面は読み込まない（画面が作る Markdown が、公開したときに同じ構造に戻ることを確かめるテストだけは許可）',
      severity: 'error',
      from: { path: '^apps/web', pathNot: '\\.test\\.tsx?$' },
      to: { path: '^(packages/markdown/|@knowledge/markdown$)' },
    },
    {
      name: 'ui-sdk-only-in-components-ui',
      comment:
        'UI SDK はベータなので、読み込むのは apps/web/components/ui/ だけにし、画面はそこから部品を使う',
      severity: 'error',
      from: { pathNot: '^apps/web/components/ui/' },
      to: { path: '(^|/)@ui-sdk/' },
    },
    {
      name: 'no-auto-instrumentation',
      comment:
        '計測の自動計装は、要求の URL や SQL を属性に付ける。検索語や本文が計測に残る。ESM と tsx では HTTP の GET しか記録されない。そのため使わず、送る属性は packages/metrics に 1 つずつ書く',
      severity: 'error',
      from: {},
      to: { path: '(^|/)@opentelemetry/(auto-)?instrumentation' },
    },
    {
      name: 'outbound-entry-points',
      comment:
        '外へつなぐ所を、読める数に保つ。利用者の書いた URL へ送るときは packages/adapters/src/outbound/request.ts の guardedRequest を使う。つなぐ相手が増えるなら SCOPE.md で判定し、SECURITY.md の「外部との通信」に相手・内容・止め方を足してから、ここに入口を足す。組み込みの fetch は biome.json の noRestrictedGlobals が見る',
      severity: 'error',
      from: {
        path: '^(apps/(api|worker)|packages/[^/]+)/src/',
        pathNot: [
          '\\.(test|bench)\\.ts$',
          '/src/testing/',
          '^packages/adapters/src/outbound/request\\.ts$',
          '^packages/adapters/src/mail/smtp\\.ts$',
          '^packages/adapters/src/sso/oidc\\.ts$',
          '^packages/adapters/src/storage/s3\\.ts$',
          '^packages/metrics/src/index\\.ts$',
          // 待ち受けるだけ
          '^packages/adapters/src/pdf/reader-server\\.ts$',
          // IP アドレスを見分けるだけ
          '^packages/adapters/src/(env|(webhooks|link-cards)/address)\\.ts$',
        ],
      },
      to: {
        path: '^(node:)?(https?|http2|net|tls|dgram)$|(^|/)(undici|nodemailer|openid-client|@aws-sdk/[^/]+|@opentelemetry/exporter-[^/]+)(/|$)',
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'no-analytics',
      comment:
        '利用者の情報を開発側や解析の会社へ送る部品は、匿名でも入れない（SCOPE.md の「絶対に入れないもの」）。失敗を調べるにはログと計測を使う',
      severity: 'error',
      from: {},
      to: {
        path: '(^|/)(@sentry/|posthog-|@posthog/|mixpanel|@amplitude/|amplitude-js|@segment/|analytics-node|@vercel/(analytics|speed-insights)|@datadog/browser-|dd-trace|@bugsnag/|rollbar|logrocket|@fullstory/|@hotjar/|react-ga|@google-analytics/|plausible-tracker|newrelic|applicationinsights|@microsoft/applicationinsights-)',
      },
    },
    {
      name: 'packages-do-not-depend-on-apps',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^(apps/|@knowledge/(api|web|worker)$)' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    // 自分たちのビルドの出力だけを除く。node_modules や、その中の dist/（多くのパッケージの入口）まで除くと、
    // 外部のパッケージの読み込みがグラフから消えて core-is-pure が見逃す
    exclude: { path: '^(apps|packages)/[^/]+/(\\.next|dist)/' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json'],
    },
  },
};
