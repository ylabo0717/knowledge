/**
 * HTML が使う手元の画像・CSS・スクリプト・フォントを data: の URL にして、1 つのファイルで表示できる写しを作る。
 *
 *   node inline-html.mjs input.html output.html [<allowed-dir>]
 *
 * スクリプトと CSS も、タグの中身に移さず data: の URL にする。defer・type="module"・media がそのまま効き、
 * 中身の </script> でタグが切れないため。
 * 人からもらった HTML が手元の関係のないファイルを指していても公開しないよう、読むのは HTML のあるフォルダーの中だけにする。
 * 文字コードを変えないよう、HTML と CSS は 1 バイトを 1 文字として読み書きする。
 */
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TYPES = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.css': 'text/css',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/** 埋め込む先のタグと属性。link は rel が stylesheet のものだけ */
const EMBEDDED = {
  audio: ['src'],
  image: ['href', 'xlink:href'],
  img: ['src', 'srcset'],
  input: ['src'],
  link: ['href'],
  script: ['src'],
  source: ['src', 'srcset'],
  video: ['src', 'poster'],
};

/** data: の URL にしてもノートの中で表示されないタグと属性 */
const UNSUPPORTED = {
  embed: ['src'],
  iframe: ['src'],
  object: ['data'],
  track: ['src'],
  use: ['href', 'xlink:href'],
};

const [input, output, allowed] = process.argv.slice(2);
if (!output) throw new Error('使い方: node inline-html.mjs input.html output.html [<allowed-dir>]');
const source = statSync(input);
const existing = statSync(output, { throwIfNoEntry: false });
if (existing?.ino === source.ino && existing.dev === source.dev) {
  throw new Error('出力は、入力と別のファイルにする');
}

const root = realpathSync(allowed ?? dirname(input));
const left = new Set();
let count = 0;

const leave = (reference, reason) => {
  left.add(`${Buffer.from(reference, 'latin1')}（${reason}）`);
  return undefined;
};

/** モジュールの相対の import は、data: の URL や投稿した HTML の中からは読み込めない */
function reportImports(script, name) {
  for (const [, part] of script.matchAll(
    /\b(?:import|from)\s*\(?\s*["'](\.{0,2}\/(?!\/)[^"']+)["']/g,
  )) {
    leave(part, `${name}が読み込む別のスクリプト`);
  }
}

/** 参照の指す手元のファイルを data: の URL にする。できなければ理由を控えて undefined。chain は、いま読んでいる CSS の重なり */
function embed(reference, from, chain = []) {
  const text = reference.trim().replaceAll('&amp;', '&');
  if (text === '' || /^(#|data:|blob:)/i.test(text)) return undefined;
  // C:\a.png の C: は、URL の種類ではなくドライブの名前
  if (/^(\/\/|(?!file:)[a-z][\w+.-]+:)/i.test(text)) return leave(text, '外部の URL');
  const base = pathToFileURL(from);
  let url;
  let path;
  try {
    url = new URL(Buffer.from(text, 'latin1').toString(), base);
    // Windows では file://host/ が共有フォルダーになり、開くだけで相手に認証の情報を送ってしまう
    if (url.host !== base.host) return leave(text, '外部の URL');
    path = realpathSync(fileURLToPath(url));
  } catch {
    return leave(text, 'ファイルがない');
  }
  // Windows で別のドライブにあると、relative は絶対パスを返す
  const inside = relative(root, path);
  if (inside.split(sep)[0] === '..' || isAbsolute(inside)) {
    return leave(text, '読んでよいフォルダーの外');
  }
  const type = TYPES[extname(path).toLowerCase()];
  if (!type) return leave(text, '埋め込めない種類のファイル');
  if (chain.includes(path)) return leave(text, 'CSS が互いに読み込んでいる');
  let content = readFileSync(path);
  if (type === 'text/css') {
    content = Buffer.from(embedCss(content.toString('latin1'), path, [...chain, path]), 'latin1');
  }
  if (type === 'text/javascript') reportImports(content.toString('latin1'), `${basename(path)} `);
  count += 1;
  return `data:${type};base64,${content.toString('base64')}${url.hash}`;
}

/** 順に、コメント、@import の文字列、image-set() の文字列（大きさか種類が続く）、url() */
const CSS_REFERENCE =
  /\/\*[\s\S]*?\*\/|@import\s*(["'])(.*?)\1|(["'])([^"']*)\3(?=\s+(?:[\d.]+(?:x|dppx|dpi|dpcm)\b|type\())|url\(\s*(?:(["'])(.*?)\5|([^"')\s\\]*(?:\\.[^"')\s\\]*)*))\s*\)/gi;

function embedCss(css, from, chain) {
  return css.replace(CSS_REFERENCE, (whole, _q1, imported, _q2, image, _q3, quoted, bare) => {
    const reference = (imported ?? image ?? quoted ?? bare)?.replace(/\\([^\da-f])/gi, '$1');
    const url = reference && embed(reference, from, chain);
    if (!url) return whole;
    if (imported) return `@import "${url}"`;
    return image ? `"${url}"` : `url("${url}")`;
  });
}

/** srcset は「URL 大きさ」をカンマで並べたもの */
const embedSrcset = (value) =>
  value.replace(
    /([^\s,]\S*[^\s,])(\s+[\d.]+[wxh])?(?=\s*(?:,|$))/g,
    (whole, reference, size = '') => {
      const url = embed(reference, input);
      return url ? `${url}${size}` : whole;
    },
  );

const ATTRIBUTE = /(\s)([^\s"'<>/=]+)(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

function embedTag(tag, name) {
  const values = Object.fromEntries(
    [...tag.matchAll(ATTRIBUTE)].map(([, , key, , double, single, bare]) => [
      key.toLowerCase(),
      double ?? single ?? bare,
    ]),
  );
  for (const key of UNSUPPORTED[name] ?? []) {
    const reference = values[key];
    if (reference && !/^(#|data:)/i.test(reference)) leave(reference, `${name} は埋め込めない`);
  }
  const isOtherLink = name === 'link' && !/\bstylesheet\b/i.test(values.rel ?? '');
  const attributes = isOtherLink ? [] : (EMBEDDED[name] ?? []);
  const next = tag.replace(ATTRIBUTE, (whole, space, key, equal, double, single, bare) => {
    const value = double ?? single ?? bare;
    const lower = key.toLowerCase();
    let embedded;
    if (lower === 'style') {
      const css = value.replaceAll('&quot;', '"');
      const next = embedCss(css, input);
      if (next !== css) embedded = next.replaceAll('"', '&quot;');
    } else if (attributes.includes(lower)) {
      embedded = lower === 'srcset' ? embedSrcset(value) : embed(value, input);
    }
    if (embedded === undefined || embedded === value) return whole;
    return `${space}${key}${equal}"${embedded}"`;
  });
  // 中の url() を書き換えた CSS は integrity のハッシュと合わなくなり、読み込まれない
  return next === tag
    ? tag
    : next.replace(ATTRIBUTE, (whole, _space, key) =>
        key.toLowerCase() === 'integrity' ? '' : whole,
      );
}

const ATTRIBUTES = `(?:"[^"]*"|'[^']*'|[^"'>])*`;
/** コメントと、スクリプト・入力欄・題の中身は、タグに見えるものがあっても変えない */
const PARTS = new RegExp(
  `<!--[\\s\\S]*?-->|(<(script|style|textarea|title)(?=[\\s/>])${ATTRIBUTES}>)([\\s\\S]*?)(?=</\\2[\\s/>])|<([a-z][\\w:-]*)${ATTRIBUTES}>`,
  'gi',
);
const html = readFileSync(input, 'latin1').replace(PARTS, (whole, open, raw, content, name) => {
  if (name) return embedTag(whole, name.toLowerCase());
  if (!raw) return whole;
  const tag = raw.toLowerCase();
  if (tag === 'style') return open + embedCss(content, input);
  if (tag === 'script') reportImports(content, 'HTML の中のスクリプト');
  return embedTag(open, tag) + content;
});

writeFileSync(output, html, 'latin1');
const size = (html.length / 1024 / 1024).toFixed(1);
console.log(`${count} か所にファイルを埋め込み、${output} に書いた（${size} MiB）`);
if (left.size > 0) {
  console.log(['埋め込めなかったもの:', ...[...left].map((one) => `- ${one}`)].join('\n'));
}
