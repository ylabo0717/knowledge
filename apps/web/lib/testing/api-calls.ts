import { globSync, readFileSync } from 'node:fs';
import { contract } from '@knowledge/contract';
import { getContractRouter, isContractProcedure } from '@orpc/contract';

/** 画面のコード。検査に使うので、テストとテストの道具は除く */
export const sources = globSync('{app,components,lib}/**/*.{ts,tsx}')
  .filter((path) => !/\.test\.|\/testing\//.test(path))
  .map((path) => ({ path, source: readFileSync(path, 'utf8') }));

/**
 * ファイルが使う、API の手続き。browserApi をそのまま渡すか、手続きをまとめて変数に入れていて
 * どれを呼ぶか分からないときは、そこまでの名前を返し、route は undefined になる
 */
export function apiCallsIn(source: string) {
  const code = source.replaceAll(/^import [\s\S]*?;$|\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const names = [...code.matchAll(/\bbrowserApi\b(?:\s*\.\s*\w+)*/g)].map(([chain]) =>
    chain.replaceAll(/\s/g, '').replace('browserApi.', ''),
  );
  return [...new Set(names)].toSorted().map((name) => {
    const procedure = getContractRouter(contract, name.split('.'));
    return { name, route: isContractProcedure(procedure) ? procedure['~orpc'].route : undefined };
  });
}
