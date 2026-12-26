import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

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
function promote(existing: string[], deny = '') {
  const tags = join(work, 'tags');
  writeFileSync(tags, existing.map((line) => `${line}\n`).join(''));
  const { status } = spawnSync(
    'bash',
    [join(import.meta.dirname, 'release-promote.sh'), join(work, 'bundle.tar.gz')],
    {
      env: { ...process.env, PATH: `${work}/bin:${process.env.PATH}`, TAGS: tags, DENY: deny },
    },
  );
  return { status, tags: [...new Set(readFileSync(tags, 'utf8').trim().split('\n'))].toSorted() };
}

it('配布物が指す knowledge のイメージに、同じダイジェストのまま正式な版を付ける', () => {
  expect(promote([])).toEqual({ status: 0, tags: RELEASED });
});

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
