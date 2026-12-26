import { readFileSync } from 'node:fs';
import { parentPort } from 'node:worker_threads';
import type { SecretFinding } from '@knowledge/core';
import { RE2JS } from 're2js';
import { parse } from 'smol-toml';

/**
 * worker スレッドで動く、秘密情報の検査の本体。GitleaksSecretScanner（gitleaks.ts）が起動し、本文を送ると見つけたものを返す。
 * 本文によっては数十秒かかるので、API のイベントループを止めないよう別のスレッドで動かす。
 * Node が型を取り除いてそのまま読むので、TypeScript だけの書き方（enum など）と、相対パスの import は使わない。
 *
 * Gitleaks の既定のルール（gitleaks.toml、v8.30.0 をそのまま写したもの。MIT。LICENSE.gitleaks）で本文を調べる。
 * ルールの正規表現は Go の RE2 の書き方なので、同じ書き方を読める re2js で動かす。
 * ルールを新しくするときは、使っている gitleaks と同じ版の config/gitleaks.toml で置き換える。
 *
 * Gitleaks の判定のうち、ノートの本文に当てはまるものだけを写している:
 * キーワードでの絞り込み、secretGroup（なければ最初の空でないグループ）、エントロピーの下限、
 * generic で始まるルールは数字を含む値だけ、許可リストの regexes（regexTarget）・stopwords・condition。
 * ファイルのパスで決めるルールと許可リストの paths は、本文にパスがないので当たらない
 */

interface Allowlist {
  regexes: RE2JS[];
  regexTarget: 'secret' | 'match' | 'line';
  stopwords: string[];
  /** paths があれば、本文には当たらない条件として数える */
  hasPaths: boolean;
  condition: 'OR' | 'AND';
}

interface Rule {
  id: string;
  description: string;
  regex: RE2JS;
  keywords: string[];
  secretGroup: number;
  entropy: number;
  allowlists: Allowlist[];
}

interface TomlAllowlist {
  regexes?: string[];
  regexTarget?: 'match' | 'line';
  stopwords?: string[];
  paths?: string[];
  condition?: 'OR' | 'AND';
}

interface TomlRule {
  id: string;
  description: string;
  regex?: string;
  path?: string;
  keywords?: string[];
  secretGroup?: number;
  entropy?: number;
  allowlists?: TomlAllowlist[];
}

const toAllowlist = (a: TomlAllowlist): Allowlist => ({
  regexes: (a.regexes ?? []).map((r) => RE2JS.compile(r)),
  regexTarget: a.regexTarget ?? 'secret',
  stopwords: (a.stopwords ?? []).map((w) => w.toLowerCase()),
  hasPaths: (a.paths ?? []).length > 0,
  condition: a.condition ?? 'OR',
});

function loadRules(): { rules: Rule[]; global: Allowlist } {
  const config = parse(
    readFileSync(new URL('./gitleaks.toml', import.meta.url), 'utf8'),
  ) as unknown as {
    allowlist: TomlAllowlist;
    rules: TomlRule[];
  };
  const rules = config.rules.flatMap((r): Rule[] =>
    // パスで決めるルールは、本文には当たらない
    r.regex === undefined || r.path !== undefined
      ? []
      : [
          {
            id: r.id,
            description: r.description,
            regex: RE2JS.compile(r.regex),
            keywords: (r.keywords ?? []).map((k) => k.toLowerCase()),
            secretGroup: r.secretGroup ?? 0,
            entropy: r.entropy ?? 0,
            allowlists: (r.allowlists ?? []).map(toAllowlist),
          },
        ],
  );
  return { rules, global: toAllowlist(config.allowlist) };
}

/** シャノンのエントロピー（1 文字あたりのビット数）。Gitleaks と同じく文字ごとに数える */
function entropy(text: string): number {
  const counts = new Map<string, number>();
  for (const c of text) counts.set(c, (counts.get(c) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / text.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

interface Candidate {
  secret: string;
  match: string;
  line: string;
}

/** 許可リストに当たるか。条件ごとに当たったかを数え、OR ならどれか、AND ならすべて */
function allowed(a: Allowlist, c: Candidate): boolean {
  const checks: boolean[] = [];
  if (a.regexes.length > 0) {
    const target =
      a.regexTarget === 'match' ? c.match : a.regexTarget === 'line' ? c.line : c.secret;
    checks.push(a.regexes.some((r) => r.matcher(target).find()));
  }
  if (a.stopwords.length > 0) {
    const secret = c.secret.toLowerCase();
    checks.push(a.stopwords.some((w) => secret.includes(w)));
  }
  if (a.hasPaths) checks.push(false);
  return a.condition === 'AND' ? checks.length > 0 && checks.every(Boolean) : checks.some(Boolean);
}

/** 値の先頭の 4 文字だけを残して伏せる */
const mask = (secret: string) => `${secret.slice(0, 4)}****`;

const config = loadRules();

function scan(text: string): SecretFinding[] {
  const lower = text.toLowerCase();
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1);
  const lineAt = (offset: number) => {
    let n = 0;
    while (n + 1 < lineStarts.length && (lineStarts[n + 1] ?? Infinity) <= offset) n++;
    return n;
  };
  const lines = text.split('\n');

  const findings: (Omit<SecretFinding, 'excerpt'> & { offset: number; secret: string })[] = [];
  for (const rule of config.rules) {
    if (rule.keywords.length > 0 && !rule.keywords.some((k) => lower.includes(k))) continue;
    const m = rule.regex.matcher(text);
    while (m.find()) {
      const match = m.group() ?? '';
      let secret = match;
      if (rule.secretGroup > 0) secret = m.group(rule.secretGroup) ?? '';
      else {
        for (let g = 1; g <= m.groupCount(); g++) {
          const value = m.group(g);
          if (value) {
            secret = value;
            break;
          }
        }
      }
      if (secret === '') continue;
      if (rule.entropy > 0 && entropy(secret) < rule.entropy) continue;
      if (rule.id.startsWith('generic') && !/[0-9]/.test(secret)) continue;

      const secretOffset = m.start() + Math.max(0, match.indexOf(secret));
      const lineIndex = lineAt(secretOffset);
      const line = lines[lineIndex] ?? '';
      const candidate = { secret, match, line };
      if (allowed(config.global, candidate)) continue;
      if (rule.allowlists.some((a) => allowed(a, candidate))) continue;

      findings.push({
        ruleId: rule.id,
        description: rule.description,
        line: lineIndex + 1,
        offset: secretOffset,
        secret,
      });
    }
  }
  // 同じ値を複数のルールが見つけたら 1 つにする。Gitleaks と同じく、generic のルールより個別のルールを残す。並びは本文の順
  const generic = (f: { ruleId: string }) => f.ruleId.startsWith('generic');
  const sorted = findings.sort(
    (a, b) => a.offset - b.offset || Number(generic(a)) - Number(generic(b)),
  );
  const unique = sorted.filter((f, i) => i === 0 || sorted[i - 1]?.offset !== f.offset);
  // 抜粋は、その行にかかる値をすべて伏せてから作る。1 行に値が 2 つあっても、もう一方を出さない。
  // 重なる値（値の中に別の値がある、重複として除いた値の方が長い）は、除く前のすべての値の範囲をまとめて伏せる。
  // 前の行から続く値（秘密鍵など）は、行の頭から伏せ、先頭の文字も残さない
  const excerptOf = (lineNumber: number) => {
    const start = lineStarts[lineNumber - 1] ?? 0;
    const line = lines[lineNumber - 1] ?? '';
    const ranges: { from: number; to: number; continued: boolean }[] = [];
    for (const f of sorted) {
      const from = f.offset - start;
      const to = Math.min(from + f.secret.length, line.length);
      if (to <= 0 || from >= line.length) continue;
      const last = ranges.at(-1);
      if (last !== undefined && from <= last.to) last.to = Math.max(last.to, to);
      else ranges.push({ from: Math.max(from, 0), to, continued: from < 0 });
    }
    let excerpt = '';
    let at = 0;
    for (const { from, to, continued } of ranges) {
      excerpt += line.slice(at, from) + (continued ? '****' : mask(line.slice(from, to)));
      at = to;
    }
    // 上限の位置が絵文字などのサロゲートペアの間なら、残った片方も落とす
    return (excerpt + line.slice(at)).slice(0, 200).replace(/[\uD800-\uDBFF]$/, '');
  };
  return unique.map(({ offset: _, secret: __, ...f }) => ({ ...f, excerpt: excerptOf(f.line) }));
}

parentPort?.on('message', (text: string) => parentPort?.postMessage(scan(text)));
// ルールを読み込み終えたことを知らせる。読み込み終えるまでは、時間切れでもスレッドを止めない
parentPort?.postMessage('ready');
