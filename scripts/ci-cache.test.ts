import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

const github = join(import.meta.dirname, '../.github');
const read = (path: string) => parse(readFileSync(join(github, path), 'utf8'));
const files = readdirSync(join(github, 'workflows')).filter((name) => /\.ya?ml$/.test(name));

it.each(files)('%s はキャッシュを閉じ、テストと専用の保存ジョブだけに許可する', (file) => {
  const workflow = read(`workflows/${file}`);
  expect(workflow['cache-mode']).toBe('none');
  const modes = new Map<string, string>();
  for (const [name, job] of Object.entries<{ 'cache-mode'?: string }>(workflow.jobs)) {
    if (job['cache-mode'] !== undefined) modes.set(name, job['cache-mode']);
  }
  if (file !== 'ci.yml') {
    expect(modes.size).toBe(0);
    return;
  }
  expect(Object.fromEntries(modes)).toEqual({
    test: 'read',
    e2e: 'read',
    cache: 'write',
    'cache-browsers': 'write',
  });
  expect(workflow.on.push.branches).toEqual(['main']);
  for (const name of ['cache', 'cache-browsers'])
    expect(workflow.jobs[name].if).toBe("github.event_name == 'push'");
});

type Step = { if?: string; uses?: string; with?: Record<string, unknown>; run?: string };

it.each([
  ['middleware', 'cache'],
  ['browser', 'cache-browsers'],
])('%s は復元だけ行い、%s で準備が終わった後に同じ場所を保存する', (action, job) => {
  const setup = read(`actions/${action}/action.yml`);
  const steps: Step[] = setup.runs.steps;
  expect(setup.outputs['save-key'].value).toBe(
    '$' +
      "{{ steps.restore.outputs.cache-hit != 'true' && steps.restore.outputs.cache-primary-key || '' }}",
  );
  const cache = steps.filter((step) => step.uses?.startsWith('actions/cache'));
  expect(cache.map((step) => step.uses?.split('@')[0])).toEqual(['actions/cache/restore']);
  const writer: Step[] = read('workflows/ci.yml').jobs[job].steps;
  const wait = writer.findIndex((step) => step.run?.endsWith(`wait ${action}`));
  const save = writer.findIndex((step) => step.uses?.startsWith('actions/cache/save@'));
  expect(wait).toBeGreaterThanOrEqual(0);
  expect(save).toBeGreaterThan(wait);
  expect(writer[save]?.if).toBe(`steps.${action}.outputs.save-key != ''`);
  expect(writer[save]?.with?.path).toBe(cache[0]?.with?.path);
  expect(writer[save]?.with?.key).toBe('$' + '{{ steps.' + action + '.outputs.save-key }}');
});

it('リリース時に Buildx がキャッシュを使ってバイナリを取得しない', () => {
  const steps: Step[] = read('workflows/release.yml').jobs.build.steps;
  const buildx = steps.find((step) => step.uses?.startsWith('docker/setup-buildx-action@'));
  expect(buildx?.with?.['cache-binary']).toBe(false);
});
