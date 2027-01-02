import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { DRAIN_LIMIT_MS } from '../apps/api/src/drain.ts';
import { STOP_LIMIT_MS } from '../apps/worker/src/register-job.ts';
import { OFFICE_CONVERT_TIMEOUT_MS } from '../packages/adapters/src/office/gotenberg.ts';
import { INITIAL_SEMANTIC_SEARCH_SETTINGS } from '../packages/core/src/usecases/semantic-search-settings.ts';

/**
 * 設定ファイルは動かさないと誤りに気づきにくいので、コードの定数との大小など、読めば分かる約束だけをここで確かめる
 */
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// 日本語版で検査する権限、再起動するサービス、モデルやイメージの固定値を英語版でも同じにする。
it('デプロイ手順の日英のコード例はコメントを除いて一致する', () => {
  const examples = (path: string) =>
    Array.from(
      read(path).matchAll(/^ *```([^\n]*)\n([\s\S]*?)^ *``` *$/gm),
      ([, language, body]) => [
        language,
        body
          .split('\n')
          .map((line) => line.replace(/(^| +)# .*/, '').trimEnd())
          .filter(Boolean),
      ],
    );
  const japanese = examples('deploy/README.md');
  expect(japanese.length).toBeGreaterThan(0);
  expect(examples('deploy/README.en.md')).toEqual(japanese);
});

/** compose のファイルの、サービス 1 つの設定 */
function service(path: string, name: string): string {
  const [, block] = read(path).match(new RegExp(`^  ${name}:\\n((?:(?:    .*)?\\n)+)`, 'm')) ?? [];
  if (block === undefined) throw new Error(`${path} に ${name} がない`);
  return block;
}

const compose = read('deploy/compose.yaml');
const composeOf = (name: string) => service('deploy/compose.yaml', name);
const [, services = ''] = compose.split(/^(?:services|networks):$/m);
const serviceNames = [...services.matchAll(/^ {2}([a-z-]+):$/gm)].map(([, name = '']) => name);

/** 外へ出られないネットワークにつながるサービスの名前（compose.yaml に書いた順） */
function membersOfInternal(network: string): string[] {
  expect(compose).toMatch(
    new RegExp(`^networks:\\n(?: .*\\n)*? {2}${network}:\\n {4}internal: true$`, 'm'),
  );
  const joins = new RegExp(`^ +(?:networks:.*|- )\\b${network}\\b`, 'm');
  return serviceNames.filter((service) => joins.test(composeOf(service)));
}

/** サービスの設定にある、秒で書いた時間（ミリ秒） */
function milliseconds(block: string, key: string): number {
  const [, seconds] = block.match(new RegExp(`^ +${key}: (\\d+)s$`, 'm')) ?? [];
  if (seconds === undefined) throw new Error(`${key} がないか、秒で書いていない`);
  return Number(seconds) * 1000;
}

describe('本番の compose.yaml', () => {
  it.each([
    { name: 'api', limitMs: DRAIN_LIMIT_MS },
    { name: 'worker', limitMs: STOP_LIMIT_MS },
  ])('$name が自分で止まるのを待つ上限より先に、強制終了しない', ({ name, limitMs }) => {
    const grace = milliseconds(composeOf(name), 'stop_grace_period');
    expect(grace).toBeGreaterThan(limitMs);
  });

  it('送信先を限る設定は、決める API と送るジョブ処理の両方に渡す（片方だけだと、もう片方は限られない）', () => {
    for (const name of ['api', 'worker']) {
      expect(composeOf(name)).toMatch(
        /^ +OUTBOUND_ALLOWED_HOSTS: \$\{OUTBOUND_ALLOWED_HOSTS:-\}$/m,
      );
    }
  });

  it('添付した HTML のスクリプトを止める設定を、HTML を返す API に渡す', () => {
    expect(composeOf('api')).toMatch(
      /^ +HTML_ATTACHMENT_SCRIPTS: \$\{HTML_ATTACHMENT_SCRIPTS:-\}$/m,
    );
  });

  it('ログには、どのサービスでも大きさの上限がある（なければディスクを使い切り、DB ごと止まる）', () => {
    expect(serviceNames).toContain('postgres');
    expect(serviceNames.filter((name) => !/^ +logging: \*logging$/m.test(composeOf(name)))).toEqual(
      [],
    );
    expect(compose).toMatch(/^x-logging: &logging\n(?: .*\n)*? +max-size: \d+m$/m);
  });

  it('PostgreSQL のログに、本文や検索語を残さない', () => {
    const command = composeOf('postgres');
    expect(command).toContain('"log_error_verbosity=terse"');
    // 遅い SQL は値ごとログに出る。pg_stat_statements は値を印に替えて残す
    expect(command).not.toMatch(/log_min_duration|log_statement|log_parameter|auto_explain/);
  });

  it('外へ出られるのは、メールや Webhook を送る api と worker と、外から開く caddy だけ。ほかのサービスは、外へ出られないネットワークだけにつながる', () => {
    const { services, networks } = parse(compose, { merge: true });
    // networks を書かないサービスは、外へ出られる default につながる
    const open = serviceNames.filter((name) =>
      (services[name].networks ?? ['default']).some(
        (network: string) => networks[network]?.internal !== true,
      ),
    );
    expect(open).toEqual(['api', 'worker', 'caddy']);
  });

  it.each([
    ['変換のサーバー', 'gotenberg', 'converter'],
    ['添付ファイルの中身を読むサーバー', 'reader', 'reader'],
  ])(
    '信用できないファイルを開く%sは、秘密の値を持たず、外へ出られず、ジョブ処理からだけつながる',
    (_, name, network) => {
      const block = composeOf(name);
      expect(block).toMatch(new RegExp(`^ {4}networks: \\[${network}\\]$`, 'm'));
      expect(membersOfInternal(network)).toEqual([name, 'worker']);
      expect(block).not.toMatch(/\$\{|<<:|^ {4}(ports|env_file|secrets):/m);
      expect(block).toMatch(/^ {4}read_only: true$/m);
      expect(block).toMatch(/^ {4}cap_drop: \[ALL\]$/m);
      expect(block).toMatch(/^ {4}security_opt: \["no-new-privileges:true"\]$/m);
      expect(block).toMatch(/^ {4}mem_limit: /m);
    },
  );

  it('サーバーのファイルを読む計測の収集は、外へ出られず、計測を送る側と読み出す前段とだけつながる', () => {
    const block = composeOf('otel-collector');
    expect(block).toMatch(/^ {4}networks: \[metrics\]$/m);
    expect(block).toMatch(/^ {4}read_only: true$/m);
    expect(block).toMatch(/^ {4}cap_drop: \[ALL\]$/m);
    expect(block).toMatch(/^ {4}security_opt: \["no-new-privileges:true"\]$/m);
    expect(block).toMatch(/^ {6}- \/:\/hostfs:ro$/m);
    expect(block).not.toMatch(
      /\$\{|<<:|^ {4}(ports|environment|env_file|secrets|user|privileged):/m,
    );
    expect(membersOfInternal('metrics')).toEqual(['api', 'worker', 'caddy', 'otel-collector']);
  });

  it('手順どおりに置いた秘密の値と証明書の鍵を、ほかの利用者にも計測の収集にも読ませない', () => {
    const readme = read('deploy/README.md');
    expect(readme.match(/^ *(?:cp|install) .*\.env\.example \.env\b/gm)).toEqual([
      'install -m 600 .env.example .env',
      '   install -m 600 .env.example .env',
    ]);
    expect(readme).toMatch(/^mkdir -p -m 700 certs /m);
  });

  it('変換のサーバーに、URL を渡して取りに行かせる機能を使わせない', () => {
    const gotenberg = composeOf('gotenberg');
    expect(gotenberg).toContain('API_DISABLE_DOWNLOAD_FROM: "true"');
    expect(gotenberg).toContain('WEBHOOK_DISABLE: "true"');
  });

  it('添付ファイルの中身を読むサーバーに、環境変数もボリュームも渡さない', () => {
    expect(composeOf('reader')).not.toMatch(/^ {4}(environment|volumes):/m);
    expect(composeOf('worker')).toContain('CONTENT_READER_URL: http://reader:3000');
  });

  // API かジョブ処理が乗っ取られても、DB とストレージの管理者にはなれないようにする
  it.each([
    ['POSTGRES_PASSWORD', ['postgres', 'migrate']],
    ['S3_ADMIN_SECRET_ACCESS_KEY', ['versitygw', 'create-bucket']],
  ])('管理者の秘密の値 %s は、使うサービスだけに渡す', (key, services) => {
    expect(serviceNames.filter((name) => composeOf(name).includes(key))).toEqual(services);
  });

  it('外に開くのは前段だけ', () => {
    expect(serviceNames.filter((name) => /^ {4}ports:/m.test(composeOf(name)))).toEqual(['caddy']);
  });
});

describe('Compose のプロジェクト名', () => {
  // ボリュームの名前はプロジェクト名で決まる。同じだと、同じ Docker で試したときに本番の DB につながり、README の `down -v` で本番のデータが消える。
  // 書かなければフォルダーの名前になり、リポジトリの名前は本番の構成と同じ
  it('手元・本番・監視で違い、互いのデータに触れない', () => {
    const names = [
      'docker-compose.yml',
      'deploy/compose.yaml',
      'deploy/monitoring/compose.yaml',
    ].map((path) => read(path).match(/^name: (\S+)$/m)?.[1]);
    // 本番の名前を変えると、すでに動いているサーバーが空のデータで起動する
    expect(names).toEqual(['knowledge-dev', 'knowledge', 'knowledge-monitoring']);
  });
});

describe('イメージのビルド', () => {
  it('pnpm は、開発と同じ版を入れる', () => {
    const [, version] = JSON.parse(read('package.json')).packageManager.split('@');
    expect(read('deploy/Dockerfile')).toContain(`\nARG PNPM_VERSION=${version}\n`);
  });

  it('どのフォルダーにある秘密の値も、ビルドに渡さない', () => {
    const ignored = read('.dockerignore').split('\n');
    expect(ignored).toEqual(
      expect.arrayContaining(['**/.env', '**/.env.*', '**/*.pem', '**/*.key', 'deploy']),
    );
    // ! で戻すと、上の行が効かなくなることがある
    expect(ignored.filter((line) => line.startsWith('!'))).toEqual([]);
  });
});

describe('deploy/.env.example', () => {
  // 見本の値を書くと、埋め忘れたまま起動し、公開されている値で入れてしまう
  it.each([
    'POSTGRES_PASSWORD',
    'API_DB_PASSWORD',
    'WORKER_DB_PASSWORD',
    'S3_ADMIN_SECRET_ACCESS_KEY',
    'S3_SECRET_ACCESS_KEY',
    'WEB_READER_SECRET',
    'SETTINGS_SECRET',
    'ADMIN_EMAILS',
  ])('%s は空で、埋めるまで起動しない', (key) => {
    expect(read('deploy/.env.example')).toMatch(new RegExp(`^${key}=$`, 'm'));
  });
});

// 秘密の値が公開してあるので、ほかの機械から届くと、だれでも管理者になれる
describe.each(['docker-compose.yml', '.claude/skills/verify-knowledge/compose.verify.yml'])(
  '手元で動かす %s',
  (path) => {
    it('ポートは、その機械の中だけに開く', () => {
      const compose = read(path);
      const blocks = [...compose.matchAll(/^ {4}ports:(?: !override)?\n((?: {6}.*\n|\n)+)/gm)];
      // 1 行の書き方や字下げの違いで読み落とさないよう、読めた塊と ports の数も比べる
      expect(blocks).not.toEqual([]);
      expect(blocks).toHaveLength(compose.match(/\bports["']?:/g)?.length ?? 0);
      const lines = blocks.flatMap(([, block = '']) => block.split('\n').filter((l) => l !== ''));
      expect(lines.filter((line) => !line.startsWith('      - "127.0.0.1:'))).toEqual([]);
      expect(compose).not.toContain('network_mode');
    });
  },
);

describe('手元でメールを受け取る Mailpit', () => {
  it('最新の版を GitHub へ黙って問い合わせさせない', () => {
    expect(service('docker-compose.yml', 'mailpit')).toMatch(
      /^ {6}MP_DISABLE_VERSION_CHECK: "true"$/m,
    );
  });
});

describe('手元で直に動かす画面と API', () => {
  it('pnpm dev・pnpm start・検証のスクリプトは、その機械の中だけで待ち受ける', () => {
    const { dev, start } = JSON.parse(read('apps/web/package.json')).scripts;
    const verify = read('.claude/skills/verify-knowledge/scripts/verify.sh');
    for (const command of [dev, start]) expect(command).toContain('--hostname localhost');
    expect(verify).toMatch(/\.bin\/next.* --hostname localhost /);
    expect(read('apps/api/src/server.ts')).toContain("process.env.API_HOST || 'localhost'");
  });

  it('検証の画面サーバーは API が待ち受けるアドレスに直接つなぐ', () => {
    const verify = read('.claude/skills/verify-knowledge/scripts/verify.sh');
    expect(verify).toMatch(/start_bg api .* API_HOST=127\.0\.0\.1 /);
    expect(verify).toMatch(/start_bg web .* API_URL="\$3".*"http:\/\/127\.0\.0\.1:\$API_PORT"/);
  });

  it('コンテナの中では、ほかのコンテナからつながる', () => {
    const dockerfile = read('deploy/Dockerfile');
    expect(dockerfile).toMatch(/^ENV .*\bAPI_HOST=0\.0\.0\.0$/m);
    expect(dockerfile).toMatch(/^ENV HOSTNAME=0\.0\.0\.0 /m);
  });
});

describe('deploy/backup.sh', () => {
  const script = read('deploy/backup.sh');
  const at = (part: string) => {
    const index = script.indexOf(part);
    if (index === -1) throw new Error(`${part} がない`);
    return index;
  };

  it('DB を先に写す。後に写すと、DB にある添付ファイルの本体が欠けることがある', () => {
    expect(at('pg_dump')).toBeLessThan(at('--volumes-from'));
  });

  it('書き出す前に、実行した人だけが読める権限にする', () => {
    expect(at('\numask 077\n')).toBeLessThan(at('mkdir "$partial"'));
  });
});

describe('新しい版に上げる手順', () => {
  // 配布物を重ねて展開しても、compose.yaml の中身が変わらないサービスは起動し直されず、前の設定ファイルのまま動き続ける
  it('配布物の設定ファイルを読んで動き続けるサービスを、すべて起動し直す', () => {
    const mounting = serviceNames.filter((name) => {
      const block = composeOf(name);
      return /^ +- \.\/(?!certs:|ca:)/m.test(block) && block.includes('restart: unless-stopped');
    });
    expect(mounting).toEqual(['gotenberg', 'caddy', 'otel-collector']);
    const [, restarted] =
      read('deploy/README.md').match(/^docker compose restart (.+?) +# Caddyfile/m) ?? [];
    expect(restarted?.split(' ').toSorted()).toEqual(mounting.toSorted());
  });
});

describe('意味検索の推論サーバーの起動', () => {
  // 違うと、手順どおりに起動しても、管理画面の初期値のままではモデルが違うと断られる
  it('手順に書いたモデルとリビジョンが、管理画面の初期値と同じ', () => {
    const [, model, revision] =
      read('deploy/README.md').match(/--model-id (\S+) --revision (\S+)/) ?? [];
    expect({ model, revision }).toEqual({
      model: INITIAL_SEMANTIC_SEARCH_SETTINGS.model,
      revision: INITIAL_SEMANTIC_SEARCH_SETTINGS.revision,
    });
  });
});

describe('deploy/Caddyfile', () => {
  const caddyfile = read('deploy/Caddyfile');

  it('ログに要求の URL とヘッダーを残さない（検索語・ファイルを送受信する一時 URL・SSO のコードが入る）', () => {
    const [, filter] = caddyfile.match(/^\{\n\tlog \{\n\t\tformat filter \{\n([^}]*)\}/m) ?? [];
    expect(filter?.trim().split(/\s*\n\s*/)).toEqual([
      'request>uri delete',
      'request>headers delete',
    ]);
  });

  it('計測は、トークンを設定していて、同じトークンを付けた要求にだけ返す', () => {
    const [, block] = caddyfile.match(/^\thandle \/metrics \{\n([\s\S]*?)^\t\}/m) ?? [];
    expect(block?.trim().split(/\s*\n\s*/)).toEqual([
      '@denied expression `{env.METRICS_TOKEN} == "" || {http.request.header.Authorization} != "Bearer " + {env.METRICS_TOKEN}`',
      'respond @denied 404',
      'reverse_proxy otel-collector:9464',
    ]);
  });

  it('画面に渡す本文に上限がある（画面はログインの確認より先に本文をメモリーに溜める）', () => {
    expect(caddyfile).toMatch(
      /^\thandle \{\n\t\trequest_body \{\n\t\t\tmax_size 2MiB\n\t\t\}\n\t\treverse_proxy web:/m,
    );
    expect(caddyfile).toMatch(/^\t@api path .*\/api\/v1\/attachments\/uploads\/\*$/m);
  });

  it('メンテナンス中は、計測のほかのどの要求も画面と API に渡さず 503 にする（起動し直したサービスに、確かめる前に書き込ませない）', () => {
    const [, matcher, handler] =
      caddyfile.match(
        /^\t@maintenance \{\n([\s\S]*?)^\t\}\n\thandle @maintenance \{\n([\s\S]*?)^\t\}/m,
      ) ?? [];
    expect(matcher?.trim().split(/\s*\n\s*/)).toEqual([
      'not path /metrics',
      'file {',
      'root /maintenance',
      'try_files on.txt',
      '}',
    ]);
    expect(handler?.trim()).toBe('error 503');
    // 条件の付いた handle は、書いた順に 1 つだけが動く
    expect(caddyfile.match(/^\thandle .*(?= \{$)/m)?.[0]).toBe('\thandle @maintenance');
    expect(composeOf('caddy')).toMatch(/^ +- \.\/maintenance:\/maintenance:ro$/m);
  });

  it('案内は、フォームの送信でも条件の付いた再読み込みでも空にならず、やり直すまでの時間も伝える', () => {
    const [, block = ''] =
      caddyfile.match(/^\thandle_errors 502 503 504 \{\n([\s\S]*?)^\t\}/m) ?? [];
    expect(block).toMatch(/^\t\theader Retry-After 60$/m);
    const [, page] = block.match(/^\t\thandle @page \{\n([\s\S]*?)^\t\t\}/m) ?? [];
    expect(
      page
        ?.trim()
        .split(/\s*\n\s*/)
        .filter((line) => !line.startsWith('#')),
    ).toEqual([
      'root * /maintenance',
      'method GET',
      'request_header -If-*',
      'request_header -Range',
      'rewrite * /page.html',
      'templates',
      'file_server {',
      'status {err.status_code}',
      '}',
    ]);
  });

  it('次から HTTP でつながせず、検索エンジンにも載せない', () => {
    expect(caddyfile).toMatch(/^\theader >Strict-Transport-Security max-age=31536000$/m);
    expect(caddyfile).toMatch(/^\theader X-Robots-Tag noindex$/m);
  });

  it('画面と API への使わない接続を、Node.js が閉じる（既定の 5 秒）より先に使うのをやめる', () => {
    expect(
      Number(/\(reuse\) \{\s*transport http \{\s*keepalive (\d+)s/.exec(caddyfile)?.[1]),
    ).toBeLessThan(5);
    const proxies = [...caddyfile.matchAll(/reverse_proxy (api|web):\d+(.*\n.*)/g)];
    expect(proxies.map(([, name]) => name)).toEqual(['api', 'web']);
    for (const [, , options] of proxies) expect(options).toContain('import reuse');
  });
});

describe('止まっている間の案内（deploy/maintenance/page.html）', () => {
  const page = read('deploy/maintenance/page.html');

  it('ほかのサービスが止まっていても表示できるよう、外のファイルを読み込まない', () => {
    expect(page).not.toMatch(/<(script|link|img|iframe)\b|\bsrc=|url\(|@import/);
  });

  it('アイコンは、画面のものと同じ', () => {
    expect(page).toContain(read('apps/web/app/icon.svg').trim());
  });

  it('管理者が書いた知らせは、HTML として解釈させない', () => {
    expect(page.match(/\{\{[^}]*readFile[^}]*\}\}/g)).toEqual([
      '{{with readFile "on.txt" | trim | html}}',
    ]);
  });

  // 前段を止めると、案内も出せない
  it.each(['deploy/restore.sh', 'deploy/README.md'])('%s は、前段を止めない', (path) => {
    expect(read(path)).toMatch(/^ *docker compose stop web api worker$/m);
    expect(read(path)).not.toMatch(/^ *docker compose stop .*\bcaddy\b/m);
  });
});

it.each(['deploy/compose.yaml', 'docker-compose.yml'])(
  '%s の DB のヘルスチェックは、時間切れで子プロセスを残さないよう pg_isready を直接起動する',
  (path) => {
    expect(service(path, 'postgres')).toMatch(
      /^ +test: \["CMD", "pg_isready", "-U", "knowledge"\]$/m,
    );
  },
);

describe.each(['deploy/compose.yaml', 'docker-compose.yml'])('%s の変換のサーバー', (path) => {
  it('ジョブ処理が待つ時間より先に、変換を時間切れにしない', () => {
    expect(milliseconds(service(path, 'gotenberg'), 'API_TIMEOUT')).toBeGreaterThan(
      OFFICE_CONVERT_TIMEOUT_MS,
    );
  });

  it('1 件ごとに LibreOffice を起こし直し、終わらない変換で後ろのファイルを詰まらせない', () => {
    expect(service(path, 'gotenberg')).toContain('LIBREOFFICE_RESTART_AFTER: "1"');
  });
});

describe('監視の式', () => {
  const dashboard = JSON.parse(read('deploy/monitoring/grafana/dashboards/knowledge.json'));
  type Panel = { title: string; targets?: { expr: string }[]; panels?: Panel[] };
  const targets = (panels: Panel[]): { title: string; expr: string }[] =>
    panels.flatMap((panel) => [
      ...(panel.targets ?? []).map(({ expr }) => ({ title: panel.title, expr })),
      ...targets(panel.panels ?? []),
    ]);
  // 引用符は、式の中に " があるかどうかで Biome が決めるので、どちらでも読む
  const alerts = [
    ...read('deploy/monitoring/grafana/provisioning/alerting/knowledge.yaml').matchAll(
      /^ {8}title: (.+)$|^ +expr: (['"])(.+)\2$|evaluator: .+params: \[([\d.]+)\]/gm,
    ),
  ].reduce<{ title: string; expr: string; threshold: number }[]>(
    (found, [, title, , expr, limit]) => {
      if (title !== undefined) found.push({ title, expr: '', threshold: Number.NaN });
      const last = found.at(-1);
      if (expr !== undefined && last !== undefined) last.expr = expr;
      if (limit !== undefined && last !== undefined) last.threshold = Number(limit);
      return found;
    },
    [],
  );
  const increases = [...alerts, ...targets(dashboard.panels)].filter(({ expr }) =>
    expr.includes('increase('),
  );

  it('どの知らせの式も読み取れる（読み取れない書き方の式が、下の検査から漏れない）', () => {
    expect(alerts.filter(({ expr }) => expr === '')).toEqual([]);
  });

  it('増えた数を数える式を、知らせとグラフから見つけられる', () => {
    expect(increases.map(({ title }) => title)).toEqual([
      'API の失敗が続いている',
      'AI エージェントの操作の失敗が続いている',
      'ジョブの失敗が続いている',
      '通知のメールを送れない',
      'ログインの失敗が増えた',
      '1 回限りのリンクでログインした',
      '500 番台の応答',
      '遅い API（表示中の期間）',
      'ジョブの失敗（1 時間あたり）',
      '送れなかったメール（1 時間あたり）',
      'AI エージェントの操作（表示中の期間）',
      'AI エージェントの操作（表示中の期間）',
    ]);
  });

  // increase は計測の間を埋めて期間の端まで延ばすので、5 回が 5.3 のように少し大きくなる。整数で区切ると、ちょうどその回数でも知らせる
  it('増えた数で決める知らせは、回数と回数の間（.5）で区切る', () => {
    const counted = alerts.filter(({ expr }) => expr.includes('increase('));
    expect(counted.map(({ title, threshold }) => [title, threshold])).toEqual([
      ['API の失敗が続いている', 5.5],
      ['AI エージェントの操作の失敗が続いている', 5.5],
      ['ジョブの失敗が続いている', 2.5],
      ['通知のメールを送れない', 2.5],
      ['ログインの失敗が増えた', 20.5],
      ['1 回限りのリンクでログインした', 0.5],
    ]);
  });

  // increase だけでは、現れたばかりの系列の最初の値を数えない。API を入れ替えた直後の失敗は、30 回でも 0 になる。
  // 期間の始まりに計測を読めていて系列がなければ、値がそのまま増えた数になる。読めていなければ、前からの累計かもしれないので increase に任せる
  it.each(increases)('$title は、現れたばかりの系列の最初の値も数える', ({ expr }) => {
    const [increase, series, range] = expr.match(/increase\(([^[]+)\[([^\]]+)\]\)/) ?? [];
    expect(expr).toContain(
      `((${increase} and ${series} offset ${range})` +
        ` or (max_over_time(${series}[${range}]) and on() (up{job="knowledge-metrics"} offset ${range} == 1))` +
        ` or ${increase})`,
    );
  });
});
