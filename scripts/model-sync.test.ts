import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { changedSince, declarationIn, fingerprint } from './model-sync.mjs';

const list: Record<string, { model: string; mirrors: Record<string, string> }> = JSON.parse(
  readFileSync(join(import.meta.dirname, 'model-sync.json'), 'utf8'),
);

test.each(Object.entries(list))(
  '%s のモデルに写したコードが、写したあとに変わっていない',
  (skill, { model, mirrors }) => {
    expect(
      changedSince(mirrors),
      [
        `次の関数が変わったので、${model} と突き合わせる（.claude/skills/${skill}/SKILL.md の「モデルを合わせる」）。`,
        '答えや順番が変わっていれば、モデルを先に直して検査を走らせる。',
        `合っていることを確かめたら node scripts/model-sync.mjs record ${skill} で記録する`,
      ].join('\n'),
    ).toEqual([]);
  },
);

describe('写した関数を取り出す', () => {
  const source = `
/** 説明 */
export async function save(
  note: Note,
): Promise<void> {
  // 途中の説明
  await send(note);
}

const limit = { max: 1 };
export function Screen() {
  async function load() {
    return save(
      note,
    );
  }
  return load();
}
class Notes {
  async load(
    id: string,
  ) {
    return id;
  }
}
`;
  const print = (code: string, name: string) => fingerprint(declarationIn(code, name) ?? '');

  test('宣言の終わりまでを取り出し、次の宣言を含めない', () => {
    expect(declarationIn(source, 'save')?.split('\n').at(-1)).toBe('}');
    expect(declarationIn(source, 'limit')).toBe('const limit = { max: 1 };');
    expect(declarationIn(source, 'Screen.load')).toContain('return save(');
    expect(declarationIn(source, 'Notes.load')).toContain('return id;');
  });

  test('見つからないか、1 つに決まらなければ取り出さない', () => {
    expect(declarationIn(source, 'remove')).toBeNull();
    expect(declarationIn(source, 'Notes.remove')).toBeNull();
    expect(declarationIn(source, 'load')).toBeNull();
  });

  test('コメントを直しても変わらず、コードを直すと変わる', () => {
    expect(print(source.replace('途中の説明', '直した説明'), 'save')).toBe(print(source, 'save'));
    expect(print(source.replace('send(note)', 'send(note, 1)'), 'save')).not.toBe(
      print(source, 'save'),
    );
  });

  test('変わった関数と、なくなった関数を挙げる', () => {
    const mirrors = {
      same: print(source, 'save'),
      changed: print(source, 'limit'),
      gone: print(source, 'limit'),
    };
    const now: Record<string, string | null> = {
      same: declarationIn(source, 'save'),
      changed: 'const limit = { max: 2 };',
      gone: null,
    };
    expect(changedSince(mirrors, (name: string) => now[name] ?? null)).toEqual(['changed', 'gone']);
  });
});
