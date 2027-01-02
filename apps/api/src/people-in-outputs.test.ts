import { contract } from '@knowledge/contract';
import { traverseContractProcedures } from '@orpc/server';
import { expect, it } from 'vitest';
import { z } from 'zod';

/**
 * 利用を終了した人の名前は、どの画面でも「利用を終了したユーザー」に替えて出す。
 * 応答に表示名（displayName）だけがあると、画面は替えるべきかを知れないので、同じ所に disabled も必ず返す
 */
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** スキーマの中の、displayName を返す形のある所と、そこで disabled も必ず返すか */
function peopleIn(schema: unknown, path: string): { path: string; disabled: boolean }[] {
  if (!isObject(schema)) return [];
  const { properties, required } = schema;
  const named = isObject(properties) && 'displayName' in properties;
  return [
    ...(named
      ? [{ path, disabled: Array.isArray(required) && required.includes('disabled') }]
      : []),
    ...Object.entries(schema).flatMap(([key, value]) => peopleIn(value, `${path}/${key}`)),
  ];
}

it('応答とエラーの中身のどこでも、表示名を返すなら、その人が利用を終了したか（disabled）も必ず返す', () => {
  const people: ReturnType<typeof peopleIn> = [];
  traverseContractProcedures({ path: [], router: contract }, ({ contract: procedure, path }) => {
    const { outputSchema, errorMap } = procedure['~orpc'];
    const errors = Object.entries(errorMap).map(
      ([code, error]) => [code, (error as { data?: unknown } | undefined)?.data] as const,
    );
    for (const [name, schema] of [['output', outputSchema] as const, ...errors]) {
      if (schema === undefined) continue;
      const json = z.toJSONSchema(schema as z.ZodType, { io: 'output', unrepresentable: 'any' });
      people.push(...peopleIn(json, `${path.join('.')} ${name}`));
    }
  });
  // たどり方が壊れて 1 か所も見つからなくなったら、落とす
  expect(people.map(({ path }) => path)).toContain('notes.get output/properties/author');
  expect(people.filter(({ disabled }) => !disabled).map(({ path }) => path)).toEqual([]);
});
