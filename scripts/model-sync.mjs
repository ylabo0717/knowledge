/**
 * 検証のモデルに手で写した製品のコードが、写したあとに変わっていないかを確かめる。
 * 手で「同期したコミット」を進める決まりだったころは、だれも進めず、写しと本物が 3 日で 1,900 行ずれた。
 * 写した関数ごとに指紋を model-sync.json に置き、関数が変わると pnpm test:repo が落ちるようにする。
 * モデルが正しいかは機械では分からないので、突き合わせるのは人で、ここで見つけるのは突き合わせ忘れだけ。
 *
 *   node scripts/model-sync.mjs show <ファイル#関数>   写した関数の、いまのコードを出す
 *   node scripts/model-sync.mjs record <スキル>       突き合わせて、モデルを合わせたあとに記録する
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const LIST = join(import.meta.dirname, 'model-sync.json');

/**
 * 名前の付いた宣言（関数・定数・クラス・メソッド）。「外側.内側」で、宣言の中の宣言を指す。見つからないか 1 つに決まらなければ null。
 * Biome が字下げをそろえているので、宣言と同じ深さに次のものが始まる所までを 1 つの宣言とみなす
 */
export function declarationIn(source, name) {
  return name.split('.').reduce((outer, part) => outer && oneDeclaration(outer, part), source);
}

function oneDeclaration(source, name) {
  const lines = source.split('\n');
  const depthOf = (line) => line.search(/\S/);
  const declares = new RegExp(`^ *(?:export |async |private )*(function|const|class)? ?${name}\\b`);
  const starts = lines.flatMap((line, at) => {
    const found = declares.exec(line);
    // function などが付かないのはメソッドの宣言。行の終わりで、1 行で済む呼び出しと見分ける
    return found && (found[1] || /[({]$/.test(line)) ? [{ at, depth: depthOf(line) }] : [];
  });
  const depth = Math.min(...starts.map((start) => start.depth));
  const shallowest = starts.filter((start) => start.depth === depth);
  if (shallowest.length !== 1) return null;
  const [{ at }] = shallowest;
  const length = lines
    .slice(at + 1)
    .findIndex((line) => line !== '' && depthOf(line) <= depth && !/^ *[})\]>|]/.test(line));
  return lines
    .slice(at, length === -1 ? undefined : at + 1 + length)
    .join('\n')
    .trimEnd();
}

/** コメントだけを直しても変わらない指紋 */
export function fingerprint(declaration) {
  const code = declaration
    .replace(/^\s*\/\*[\s\S]*?\*\/\n/gm, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line));
  return createHash('sha256').update(code.join('\n')).digest('hex').slice(0, 12);
}

const read = (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : '');

/** 「ファイル#関数」の、いまのコード。なければ null */
const current = (mirrored) => {
  const [path, name] = mirrored.split('#');
  return declarationIn(read(path), name);
};

/** 写したあとに変わったか、なくなった関数 */
export const changedSince = (mirrors, codeOf = current) =>
  Object.entries(mirrors).flatMap(([mirrored, print]) => {
    const code = codeOf(mirrored);
    return code !== null && fingerprint(code) === print ? [] : [mirrored];
  });

if (import.meta.main) {
  const [command, target] = process.argv.slice(2);
  const list = JSON.parse(readFileSync(LIST, 'utf8'));
  if (command === 'show' && target?.includes('#')) {
    console.log(current(target) ?? `${target} が見つかりません`);
  } else if (command === 'record' && Object.hasOwn(list, target ?? '')) {
    const { mirrors } = list[target];
    for (const mirrored of Object.keys(mirrors)) {
      const code = current(mirrored);
      if (code === null) throw new Error(`${mirrored} が見つかりません。名前を直してください`);
      mirrors[mirrored] = fingerprint(code);
    }
    writeFileSync(LIST, `${JSON.stringify(list, null, 2)}\n`);
  } else {
    console.error('使い方: node scripts/model-sync.mjs <show <ファイル#関数>|record <スキル>>');
    process.exitCode = 2;
  }
}
