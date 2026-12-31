/**
 * つながりの評価（eval.mjs）で、回答する AI が MCP のツールを呼ぶ窓口。方式ごとに見せるツールと応答を絞り、呼び出しを記録し、
 * 1 問 10 回で止める。eval.mjs prepare が作業フォルダーに写す（回答する AI に、正解のあるこのフォルダーを見せないため）。
 *
 *   node <作業フォルダー>/ask.mjs <k1|k2|k3> <質問の番号> <ツール> '<JSON の引数>'
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const LIMIT = 10;
const TOOLS = ['search_notes', 'get_note', 'get_backlinks', 'list_notes', 'list_tags'];
const dir = import.meta.dirname;
const [label, question, tool, args = '{}'] = process.argv.slice(2);
/** くり返すときの回の番号（k1-2 の 2）は、記録だけに使う */
const arm = label?.replace(/-\d$/, '');

function stop(message) {
  console.log(message);
  process.exit(1);
}

if (!['k1', 'k2', 'k3'].includes(arm) || !/^[qgu]\d\d$/.test(question)) {
  stop('方式か質問の番号が違う');
}
const tools = arm === 'k1' ? TOOLS : [...TOOLS, 'get_note_connections'];
if (!tools.includes(tool)) stop(`ツール ${tool} はない。使えるのは ${tools.join(', ')}`);
const log = join(dir, 'log', `${label}-${question}.jsonl`);
const used = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0;
if (used >= LIMIT) stop(`この質問で使える ${LIMIT} 回を使い切った。ここまでに読んだもので答える`);
let input;
try {
  input = JSON.parse(args);
} catch {
  stop('引数は JSON で渡す');
}

// 方式 B（k2）は、候補に枠を取られないよう 20 件で頼んでから、参照だけを求めた件数（既定 5）に切る
const relationsOnly = arm === 'k2' && tool === 'get_note_connections';
const startedAt = performance.now();
const res = await fetch('http://localhost:18787/mcp', {
  method: 'POST',
  headers: {
    authorization: `Bearer ${readFileSync(join(dir, 'reader-token'), 'utf8').trim()}`,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  },
  body: JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: tool, arguments: relationsOnly ? { ...input, limit: 20 } : input },
  }),
});
const raw = await res.text();
const event = raw.split('\n').find((line) => line.startsWith('data:'));
const message = JSON.parse(event ? event.slice('data:'.length) : raw);
const result = message.result;
let out =
  result?.structuredContent ?? result?.content?.map((c) => c.text).join('\n') ?? message.error;
if (relationsOnly && out?.relations) {
  const limit = input.limit ?? 5;
  out = {
    source: out.source,
    relations: out.relations.slice(0, limit),
    // 候補がサーバーの枠を埋めて参照が落ちることもあるので、サーバーの値も見る
    truncated: out.truncated || out.relations.length > limit,
  };
}
const text = typeof out === 'string' ? out : JSON.stringify(out);
appendFileSync(
  log,
  `${JSON.stringify({ tool, input, ms: Math.round(performance.now() - startedAt), chars: text.length, out })}\n`,
);
console.log(text);
