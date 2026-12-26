import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * deploy/backup.sh を、docker の代わりの偽物で動かす。本物の DB とストレージで戻せるかは、実機で確かめる（release-checklist.md の R9）。
 * 偽物は渡された引数を calls に書き、FAIL に書いた言葉を含む呼び出しを失敗させる
 */
const FAKE_DOCKER = `#!/usr/bin/env bash
echo "$*" >>"$CALLS"
if [ -n "\${FAIL:-}" ] && [[ "$*" == *"$FAIL"* ]]; then exit 2; fi
# 読まずに終わると、書く側が先に終わったかどうかで結果が変わる
if [[ "$*" == *--encrypt* ]]; then cat >/dev/null; fi
echo fake
`;

/** いまの時刻に関係なく、残す日数より古いものと新しいもの */
const OLD = '20000101-030000';
const NEW = '29990101-030000';

let work: string;
let root: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'knowledge-backup-'));
  root = join(work, 'backups');
  mkdirSync(join(work, 'bin'));
  // 公開鍵を隣に置けるよう、スクリプトも写す
  for (const name of ['backup.sh', 'record-backup.sh'])
    cpSync(join(import.meta.dirname, '../deploy', name), join(work, name));
  writeFileSync(join(work, 'bin/docker'), FAKE_DOCKER, { mode: 0o755 });
  for (const name of [OLD, `${OLD}.partial`, NEW, 'other', '20000101']) {
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, 'db.dump'), '');
  }
});

afterEach(() => rmSync(work, { recursive: true }));

function backup(args: string[], fail = '', env = {}) {
  const calls = join(work, 'calls');
  const { status, stdout } = spawnSync('bash', [join(work, 'backup.sh'), ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${work}/bin:${process.env.PATH}`,
      CALLS: calls,
      FAIL: fail,
      ...env,
    },
  });
  const recorded = () => readFileSync(calls, 'utf8').includes('last_backup');
  return { status, created: stdout.trim().replace(`${root}/`, ''), recorded };
}

const kept = () => readdirSync(root).toSorted();

it('残す日数を渡すと、書き出したあとで、それより古いバックアップと、途中で残ったものを消す。ほかのファイルには触れない', () => {
  const { status, created, recorded } = backup([root, '14']);
  expect(status).toBe(0);
  expect(created).toMatch(/^\d{8}-\d{6}$/);
  expect(kept()).toEqual(['20000101', created, NEW, 'other'].toSorted());
  expect(readdirSync(join(root, created)).toSorted()).toEqual(['db.dump', 'objects.tar']);
  expect(recorded()).toBe(true);
});

it('残す日数を渡さなければ、何も消さない', () => {
  const { status, created } = backup([root]);
  expect(status).toBe(0);
  expect(kept()).toEqual(['20000101', OLD, `${OLD}.partial`, created, NEW, 'other'].toSorted());
});

it.each(['pg_dump', 'run --rm'])(
  '%s に失敗したら、古いバックアップを消さず、取れたことも記録しない',
  (fail) => {
    const before = kept();
    const { status, recorded } = backup([root, '14'], fail);
    expect(status).not.toBe(0);
    expect(kept()).toEqual(before);
    expect(recorded()).toBe(false);
  },
);

describe('公開鍵を隣に置いたとき', () => {
  beforeEach(() => writeFileSync(join(work, 'backup-key.asc'), ''));

  it('暗号化したものだけを書き出す', () => {
    const { status, created } = backup([root]);
    expect(status).toBe(0);
    expect(readdirSync(join(root, created)).toSorted()).toEqual(['db.dump.gpg', 'objects.tar.gpg']);
  });

  it('PLAINTEXT=1 を付けた 1 回だけは暗号化しない', () => {
    const { created } = backup([root], '', { PLAINTEXT: '1' });
    expect(readdirSync(join(root, created)).toSorted()).toEqual(['db.dump', 'objects.tar']);
  });

  it('暗号化に失敗したら、暗号化しないで書き出すことはせず、古いバックアップも消さない', () => {
    const before = kept();
    const { status, recorded } = backup([root, '14'], '--encrypt');
    expect(status).not.toBe(0);
    expect(kept()).toEqual(before);
    expect(recorded()).toBe(false);
  });
});

it.each(['0', '-1', '14d', ''])('残す日数が %j なら、何もせずに失敗する', (days) => {
  const before = kept();
  expect(backup([root, days]).status).not.toBe(0);
  expect(kept()).toEqual(before);
});

it('取れたことを記録できなければ失敗で終わる。取れたバックアップは残し、古いものは消す', () => {
  const { status, created } = backup([root, '14'], 'last_backup');
  expect(status).not.toBe(0);
  expect(kept()).toEqual(['20000101', created, NEW, 'other'].toSorted());
});
