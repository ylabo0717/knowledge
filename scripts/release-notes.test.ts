import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { parse } from 'yaml';

/** Git フックから動くと GIT_DIR などを受け継ぎ、cwd より優先されて手元のリポジトリにコミットとタグを作ってしまうので外す */
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
);

/** scripts/release-notes.sh を、リリース済みのタグ v1.1.0 があるリポジトリで動かす */
let work: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'knowledge-notes-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: work,
      env,
    });
  git('init', '-q');
  git('-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'x');
  git('-c', 'tag.gpgsign=false', 'tag', 'v1.1.0');
});

afterAll(() => rmSync(work, { recursive: true }));

const run = (notes: string, ...args: string[]) => {
  writeFileSync(join(work, 'RELEASE_NOTES.md'), notes);
  const script = join(import.meta.dirname, 'release-notes.sh');
  const { status, stdout, stderr } = spawnSync(script, args, { cwd: work, env, encoding: 'utf8' });
  return { status, stdout, stderr };
};

const BODY = '\n## 主な変更\n\n- `$(id)` と "引用"\n';

it.each([
  ['タグでの公開', ['v1.2.0']],
  ['予行演習', ['']],
])('%s では、見出しを除いた文をそのまま出す', (_, args) => {
  expect(run(`# v1.2.0\n${BODY}`, ...args)).toEqual({ status: 0, stdout: BODY, stderr: '' });
});

it.each([
  ['前のバージョンのまま', `# v1.1.0\n${BODY}`, ['v1.2.0']],
  ['予行演習で、リリース済みのバージョンのまま', `# v1.1.0\n${BODY}`, ['']],
  ['見出しがない', BODY, []],
  ['見出しがバージョンの形でない', `# 次のバージョン\n${BODY}`, []],
  ['見出しのあとに文がない', '# v1.2.0\n\n \n', ['v1.2.0']],
])('%sなら、何も出さずに止める', (_, notes, args) => {
  const { status, stdout, stderr } = run(notes, ...args);
  expect({ status, stdout }).toEqual({ status: 1, stdout: '' });
  expect(stderr).toContain('RELEASE_NOTES.md');
});

it('ビルドの前に文を確かめ、公開のときに自動の変更一覧の前に載せる', () => {
  const { jobs } = parse(
    readFileSync(join(import.meta.dirname, '../.github/workflows/release.yml'), 'utf8'),
  );
  const commands = (job: string): string[] =>
    jobs[job].steps.map((step: { run?: string }) => step.run ?? '');
  const build = commands('build');
  const check = build.findIndex((command) => command.includes('scripts/release-notes.sh'));
  // 既定のシェルは pipefail がないので、パイプでつなぐと失敗が隠れる
  expect(build[check]).not.toContain('|');
  expect(check).toBeGreaterThan(-1);
  expect(check).toBeLessThan(build.findIndex((command) => command.includes('buildx bake')));

  const publish = commands('publish');
  const write = publish.findIndex((command) =>
    command.includes('scripts/release-notes.sh "$GITHUB_REF_NAME" > "$RUNNER_TEMP/notes.md"'),
  );
  // 公開したあとに文の誤りで止まると、イメージのタグだけが残る
  expect(write).toBeGreaterThan(-1);
  expect(write).toBeLessThan(
    publish.findIndex((command) => command.includes('release-promote.sh')),
  );
  expect(publish.at(-1)).toContain('--notes-file "$RUNNER_TEMP/notes.md" --generate-notes');
});
