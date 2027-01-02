import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * scripts/release-promote.sh を、docker の代わりの偽物で動かす。本物のレジストリーで付くかは、実機で確かめる（release-checklist.md の X6）。
 * 偽物は、レジストリーにあるタグとダイジェストを tags に「<タグ> <ダイジェスト>」の行で持ち、DENY を含むタグの問い合わせを断る
 */
const FAKE_DOCKER = `#!/usr/bin/env bash
case "$3" in
  inspect)
    if [ -n "\${DENY:-}" ] && [[ "$4" == *"$DENY"* ]]; then echo "ERROR: 403 denied" >&2; exit 1; fi
    grep "^$4 " "$TAGS" | tail -1 | cut -d' ' -f2 | grep . || { echo "ERROR: $4: not found" >&2; exit 1; } ;;
  create) echo "$5 \${6#*@}" >>"$TAGS" ;;
  *) exit 9 ;;
esac
`;

const API = 'ghcr.io/ylabo0717/knowledge-api:1.2.0';
const WEB = 'ghcr.io/ylabo0717/knowledge-web:1.2.0';
/** api は 2 か所で使う。ほかの製品のイメージには触れない */
const COMPOSE = `services:
  migrate:
    image: ${API}@sha256:a
  api:
    image: ${API}@sha256:a
  web:
    image: ${WEB}@sha256:b
  caddy:
    image: caddy:2@sha256:c
`;
const CANDIDATES = [`${API}@sha256:a`, `${WEB}@sha256:b`].join('\n');
const RELEASED = [`${API} sha256:a`, `${WEB} sha256:b`];

let work: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'knowledge-promote-'));
  mkdirSync(join(work, 'bin'));
  writeFileSync(join(work, 'bin/docker'), FAKE_DOCKER, { mode: 0o755 });
  mkdirSync(join(work, 'knowledge-1.2.0'));
  writeFileSync(join(work, 'knowledge-1.2.0/compose.yaml'), COMPOSE);
  execFileSync('tar', ['-czf', 'bundle.tar.gz', 'knowledge-1.2.0'], { cwd: work });
});

afterEach(() => rmSync(work, { recursive: true }));

/** existing のタグがあるレジストリーに対して動かし、終わったあとのタグを返す */
function promote(existing: string[], deny = '', candidates = CANDIDATES) {
  const tags = join(work, 'tags');
  writeFileSync(tags, existing.map((line) => `${line}\n`).join(''));
  const { status } = spawnSync(
    'bash',
    [join(import.meta.dirname, 'release-promote.sh'), join(work, 'bundle.tar.gz'), candidates],
    {
      env: { ...process.env, PATH: `${work}/bin:${process.env.PATH}`, TAGS: tags, DENY: deny },
    },
  );
  return { status, tags: [...new Set(readFileSync(tags, 'utf8').trim().split('\n'))].toSorted() };
}

it('配布物が指す knowledge のイメージに、同じダイジェストのまま正式な版を付ける', () => {
  expect(promote([])).toEqual({ status: 0, tags: RELEASED });
});

it.each([
  '',
  CANDIDATES.replace('sha256:b', 'sha256:other'),
  CANDIDATES.replaceAll('1.2.0', '1.3.0'),
  CANDIDATES.replace('knowledge-web', 'knowledge-worker'),
])(
  '登録した候補と配布物の版・対象・中身が揃わないときは、どれにもタグを付けない（%s）',
  (candidates) => {
    expect(promote(['ほかのタグ x'], '', candidates)).toEqual({
      status: 1,
      tags: ['ほかのタグ x'],
    });
  },
);

it('途中まで付いていても、走らせ直せば残りも付く', () => {
  expect(promote([`${API} sha256:a`])).toEqual({ status: 0, tags: RELEASED });
});

it('同じ版が 1 つでも違う中身で出ていれば、どれにも付けずに止まる', () => {
  const existing = [`${WEB} sha256:old`];
  expect(promote(existing)).toEqual({ status: 1, tags: existing });
});

it('もう出ているかを確かめられなければ、まだないとみなさず、どれにも付けずに止まる', () => {
  expect(promote(['ほかのタグ x'], 'knowledge-web')).toEqual({ status: 1, tags: ['ほかのタグ x'] });
});

const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
const job = (name: string) => {
  const [, block] = workflow.match(new RegExp(`^  ${name}:\\n((?:(?:    .*)?\\n)+)`, 'm')) ?? [];
  if (!block) throw new Error(`${name} がない`);
  return block;
};

it('依存の取得・ビルド・起動確認・外部ツールによる検査は書き込めないジョブで動かす', () => {
  expect(job('build')).toContain('docker buildx bake');
  expect(job('smoke')).toContain('scripts/release-smoke.sh');
  expect(job('scan')).toContain('scripts/release-scan.mjs');
  for (const name of ['build', 'smoke', 'scan']) {
    expect(job(name)).toContain('permissions:');
    expect(job(name)).not.toContain(': write');
  }
  const candidate = job('candidate');
  expect(candidate.match(/\S+: write/g)).toEqual(['packages: write']);
  expect(candidate).not.toContain('actions/checkout');
  expect(candidate).toContain('skopeo copy --all --preserve-digests');
  for (const name of ['candidate', 'publish']) {
    expect(job(name)).not.toMatch(/pnpm|docker (run|compose)|scripts\/release-(?:smoke|scan)/);
  }
});

it('候補を起動・検査できたタグだけを正式に公開する。手動試行は公開しない', () => {
  expect(job('candidate')).toContain('needs: build');
  for (const name of ['smoke', 'scan', 'publish']) {
    expect(job(name)).toContain('needs.build.outputs.release');
  }
  expect(job('publish')).toContain('needs: [build, candidate, smoke, scan]');
  expect(job('publish')).toContain("if: github.event_name == 'push' && github.ref_type == 'tag'");
});

it('リリースの実行と書き込みの再試行はオーナーに限り、公開だけをタグ用の環境に結び付ける', () => {
  expect(workflow).toContain('tags: ["v[0-9]+.[0-9]+.[0-9]+"]');
  const build = job('build').split('    runs-on:')[0];
  expect(build).toContain('github.actor == github.repository_owner');
  expect(build).toContain(
    "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'",
  );
  for (const name of ['build', 'candidate', 'publish'])
    expect(job(name).split('    runs-on:')[0]).toContain(
      'github.triggering_actor == github.repository_owner',
    );
  expect(job('publish')).toContain('environment: release');
  expect(workflow.match(/^ {4}environment:/gm)).toHaveLength(1);
});

/**
 * 本物の API の代わり。NOTES を main にある v1.2.0 のリリースノートとして返し、公開のときは渡された引数と文を残す。
 * 本物と同じく、ないファイルには、エラーの JSON を標準出力に書いて失敗する
 */
const FAKE_GH = `#!/usr/bin/env bash
if [ "$1" = api ]; then
  if [[ -n "\${NOTES+x}" && "$*" == *"repos/o/r/contents/release-notes/v1.2.0.md?ref=main"* ]]; then printf %s "$NOTES"; exit; fi
  echo '{"message":"Not Found"}'; exit 1
fi
echo "$*" >"$PUBLISHED"
while [ $# -gt 0 ]; do [ "$1" = --notes-file ] && cat "$2" >>"$PUBLISHED"; shift; done
`;

/** リリースノートを読むステップを、Actions と同じ bash -e で動かし、公開した内容を返す */
function runNotesStep(jobName: string, notes?: string) {
  const steps: { run?: string }[] = parse(workflow).jobs[jobName].steps;
  const [step, ...others] = steps.filter(({ run }) => run?.includes('scripts/release-notes.sh'));
  expect(others).toEqual([]);
  writeFileSync(join(work, 'bin/gh'), FAKE_GH, { mode: 0o755 });
  const published = join(work, 'published');
  writeFileSync(published, '');
  const { status } = spawnSync('bash', ['-e', '-c', step?.run ?? 'exit 9'], {
    cwd: join(import.meta.dirname, '..'),
    env: {
      PATH: `${work}/bin:${process.env.PATH}`,
      PUBLISHED: published,
      RUNNER_TEMP: work,
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_REF_NAME: 'v1.2.0',
      ...(notes !== undefined && { NOTES: notes }),
    },
  });
  return { ok: status === 0, published: readFileSync(published, 'utf8') };
}

it('main にあるそのバージョンのリリースノートを、自動で作る変更の一覧に添えて公開する', () => {
  const notes = '## 主な変更\n\n- `$HOME` と "引用" をそのまま載せる\n';
  expect(runNotesStep('build', notes).ok).toBe(true);
  const { ok, published } = runNotesStep('publish', notes);
  expect(ok).toBe(true);
  expect(published).toMatch(/^release create v1\.2\.0 .*--generate-notes/);
  expect(published.endsWith(`\n${notes}`)).toBe(true);
});

it.each([undefined, ''])(
  'リリースノートがないか空なら、ビルドの前に止め、公開もしない（%j）',
  (notes) => {
    expect(runNotesStep('build', notes).ok).toBe(false);
    expect(runNotesStep('publish', notes)).toEqual({ ok: false, published: '' });
    const names = [...job('build').matchAll(/^ {6}- (?:name|uses): (.*)$/gm)].map(
      ([, name]) => name,
    );
    const check = names.indexOf('リリースノートがあることの確認');
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(names.findIndex((name) => name?.includes('actions/setup')));
  },
);
