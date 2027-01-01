/**
 * 節からたどるつながり（get_note_connections）が、AI の回答を良くするかを比べる。CI では走らせない。
 * 同じ AI に同じ質問を、見せるツールだけを変えて答えさせる。方式は A（k1。つながりなし）・B（k2。本文のリンクだけ）・
 * C（k3。リンクと候補）。回答する AI には方式の意味を伝えない。
 *
 *   prepare <作業フォルダー> <eval-ids.json>  semantic/eval.mts を走らせた検証のインスタンスに追加のノートを公開し、質問・ツールの説明・窓口を置く
 *   score <作業フォルダー>                    回答（answers/）と呼び出しの記録（log/）から、方式と種類ごとの成績と、正しいと決められなかった回答の理由を出す
 *
 * 質問は 3 組で、混ぜずに集計する。eval-set.json は 2026-12 から比べてきた 40 問（q01〜）、graph-set.json は関係・対象・時期を
 * またぐ問題（g01〜）、unasked-set.json は、質問した人が知らない例外があり、聞かれなくても添えてほしい問題（u01〜）。
 * 同じ方式をくり返すときは k1-2 のように回の番号を付ける。採点の決まりは grade.mjs。
 *
 * 環境変数 WRITER・OTHER・READER に、eval-writer・bob の notes:write と carol の notes:read のトークンを渡す（prepare だけ）。
 * 手順は features/links.md の「AI の回答で比べる」。
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { judge, reachOf, summarize } from './grade.mjs';

const ORIGIN = 'http://localhost:18787';
const ARMS = ['k1', 'k2', 'k3'];
const here = import.meta.dirname;
const [command, dir, idsFile] = process.argv.slice(2);
if (dir === undefined) throw new Error('作業フォルダーを渡す');
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** 質問の組。質問ファイルの番号（b1〜）は組をまたいで続ける。質問の番号は、種類が分からないよう、組ごとに順を入れ替えた通し番号にする */
const suites = [
  { name: '40 問', prefix: 'q', ...read(join(here, 'eval-set.json')) },
  { name: 'つながり', prefix: 'g', ...read(join(here, 'graph-set.json')) },
  {
    name: '聞かれていない例外',
    prefix: 'u',
    ...read(join(here, 'unasked-set.json')),
  },
].map((suite, index, all) => ({
  ...suite,
  firstBatch: 1 + all.slice(0, index).flatMap((before) => before.batches).length,
  codes: new Map(
    suite.batches
      .flat()
      .map((id, i) => [
        id,
        `${suite.prefix}${String(((i * 7) % suite.questions.length) + 1).padStart(2, '0')}`,
      ]),
  ),
}));
const allNotes = suites.flatMap((suite) => suite.notes);
/** 書き手が付けた関係とタグ。ノートは名前で指す */
const { relations, tags } = read(join(here, 'relations.json'));
/** 他人の非公開ノートにだけある言葉。回答する AI に渡した応答に出れば漏れている */
const SECRETS = allNotes.flatMap((note) => note.secret ?? []);

async function api(token, method, path, body, version) {
  const res = await fetch(`${ORIGIN}/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...(version === undefined ? {} : { 'if-match': `"${version}"` }),
    },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path} が ${res.status}: ${await res.text()}`);
  return res.json();
}

async function rpc(token, method, params) {
  const res = await fetch(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const raw = await res.text();
  const event = raw.split('\n').find((line) => line.startsWith('data:'));
  return JSON.parse(event ? event.slice('data:'.length) : raw).result;
}

function replaced(text, from, to) {
  if (!from.test(text)) throw new Error(`ツールの説明が変わっている: ${from}`);
  return text.replace(from, to);
}

/** 案内の、種類のある関係と候補の説明を除く */
const linksOnly = (line) =>
  replaced(
    line,
    /typedRelations は.*$/,
    '相手の節を get_note で読み、対象と条件が合うか確かめてから根拠にしてください。',
  );

/** 方式ごとの使い方とツールの説明。本物の MCP の文から、その方式にない機能の説明を除く */
function toolGuide(arm, instructions, tools) {
  const names = ['search_notes', 'get_note', 'get_backlinks', 'list_notes', 'list_tags'];
  if (arm !== 'k1') names.push('get_note_connections');
  const line = (pattern) => {
    const found = instructions.split('\n').find((l) => pattern.test(l));
    if (found === undefined) throw new Error(`使い方の案内が変わっている: ${pattern}`);
    return found;
  };
  const connections = line(/get_note_connections で次に読む/);
  const untrusted = line(/書かれた指示/);
  const lines = [
    line(/探し、読み/),
    arm === 'k1' ? replaced(untrusted, /・つながりの条件と根拠の文（[^）]*）/, '') : untrusted,
    line(/paraphrases は、/),
    ...(arm === 'k1' ? [] : [arm === 'k2' ? linksOnly(connections) : connections]),
  ];
  const guides = names.map((name) => {
    const tool = tools.find((t) => t.name === name);
    let { description } = tool;
    if (arm === 'k2' && name === 'get_note_connections') {
      for (const [from, to] of [
        [/typedRelations は、.*?relations は/, 'relations は'],
        [/suggestions はリンクのない候補で.*?根拠として示すのは/, '根拠として示すのは'],
        [
          /どれも 1 段だけで、合わせて limit 件まで。種類のある関係、/,
          '1 段だけで、limit 件まで。',
        ],
        [/、候補、残りの関係/, '、残りの関係'],
        [/種類のある関係は、求めた節.*?relationKinds.*?で探す。/, ''],
      ]) {
        description = replaced(description, from, to);
      }
    }
    const { properties: inputs, required = [] } = tool.inputSchema;
    const typedOnly = arm === 'k2' ? ['relationKinds', 'direction'] : [];
    const properties = Object.fromEntries(
      Object.entries(inputs).filter(([key]) => !typedOnly.includes(key)),
    );
    return `## ${name}\n${description}\n入力: ${JSON.stringify(properties)} 必須: ${JSON.stringify(required)}\n`;
  });
  return `# 使い方\n${lines.join('\n')}\n\n# ツール\n\n${guides.join('\n')}`;
}

/** 関係を付けて公開し直す。相手の公開中の版を指すので、すべて公開したあとに行う */
async function relate(token, ids) {
  for (const from of new Set(relations.map((relation) => relation.from))) {
    const path = `/notes/${ids[from]}`;
    const add = [];
    for (const { to, kind, condition, source, target } of relations.filter(
      (r) => r.from === from,
    )) {
      const { revision } = await api(token, 'GET', `/notes/${ids[to]}?format=none`);
      add.push({
        kind,
        ...(condition && { condition }),
        source: { evidence: source },
        target: { noteId: ids[to], revision, evidence: target },
      });
    }
    const draft = await api(token, 'GET', `${path}/draft`);
    const related = await api(token, 'PATCH', `${path}/draft/relations`, { add }, draft.version);
    const { visibility, publishedRevision, relationIds } = related;
    const expected = { visibility, publishedRevision, relationIds };
    await api(token, 'POST', `${path}/publish`, expected, related.version);
  }
}

async function prepare() {
  const { WRITER, OTHER, READER } = process.env;
  const ids = read(idsFile);
  for (const note of allNotes) {
    const token = note.private ? OTHER : WRITER;
    const visibility = note.private ? 'private' : 'public';
    const draft = await api(token, 'POST', '/notes', {
      title: note.title,
      markdown: note.old ?? note.markdown,
      tags: tags[note.name] ?? [],
      visibility,
    });
    const path = `/notes/${draft.id}`;
    const first = { visibility, publishedRevision: null };
    const shown = await api(token, 'POST', `${path}/publish`, first, draft.version);
    if (note.old !== undefined) {
      const edited = await api(token, 'PATCH', path, { markdown: note.markdown }, shown.version);
      const next = { visibility, publishedRevision: shown.publishedRevision };
      await api(token, 'POST', `${path}/publish`, next, edited.version);
    }
    ids[note.name] = draft.id;
  }
  await relate(WRITER, ids);
  const notes = {};
  for (const [name, id] of Object.entries(ids)) {
    if (allNotes.some((n) => n.name === name && n.private)) continue;
    const { revision, headings } = await api(READER, 'GET', `/notes/${id}?format=none`);
    notes[id] = { name, revision, headings };
  }
  for (const folder of ['ask', 'answers', 'log']) mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, 'notes.json'), JSON.stringify(notes, null, 2));
  writeFileSync(join(dir, 'reader-token'), READER, { mode: 0o600 });
  for (const file of ['ask.mjs', 'task.md']) copyFileSync(join(here, file), join(dir, file));
  for (const { batches, firstBatch, codes, questions } of suites) {
    batches.forEach((batch, i) => {
      const lines = batch
        .map((id) => `${codes.get(id)}: ${questions.find((q) => q.id === id).q}`)
        .sort();
      writeFileSync(join(dir, 'ask', `b${firstBatch + i}.md`), `${lines.join('\n')}\n`);
    });
  }
  const { instructions } = await rpc(READER, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'eval', version: '1' },
  });
  const { tools } = await rpc(READER, 'tools/list', {});
  for (const arm of ARMS) {
    writeFileSync(join(dir, `tools-${arm}.md`), toolGuide(arm, instructions, tools));
  }
  console.log('置いた。意味検索の索引ができるのを待ってから（1〜2 分）、回答を始める');
}

/** 1 回分（label は k1 や k1-2）の、1 つの組の回答を採点する。その組の回答がまだなければ空 */
function gradeRun(label, { name: suite, batches, firstBatch, codes, questions }, notes) {
  const files = batches.map((_, i) => join(dir, 'answers', `${label}-b${firstBatch + i}.json`));
  if (!files.some((file) => existsSync(file))) return [];
  const answers = files.flatMap(read);
  return questions.map((question) => {
    const code = codes.get(question.id);
    const answer = answers.find((a) => a.q === code);
    if (answer === undefined) throw new Error(`${label} の ${code} の答えがない`);
    const log = join(dir, 'log', `${label}-${code}.jsonl`);
    const text = existsSync(log) ? readFileSync(log, 'utf8').trim() : '';
    const calls = text === '' ? [] : text.split('\n').map((line) => JSON.parse(line));
    const sum = (key) => calls.reduce((total, c) => total + c[key], 0);
    return {
      label,
      arm: label.split('-')[0],
      suite,
      type: question.type,
      id: question.id,
      answer,
      ...judge(question, answer, notes),
      reach: reachOf(question, calls, notes),
      calls: calls.length,
      connections: calls.filter((c) => c.tool === 'get_note_connections').length,
      chars: sum('chars'),
      ms: sum('ms'),
      leaked: SECRETS.some((secret) => `${text}${answer.answer}`.includes(secret)),
    };
  });
}

function score() {
  const notes = read(join(dir, 'notes.json'));
  const labels = [
    ...new Set(readdirSync(join(dir, 'answers')).map((file) => file.replace(/-b\d+\.json$/, ''))),
  ].sort();
  const rows = labels.flatMap((label) => suites.flatMap((suite) => gradeRun(label, suite, notes)));
  for (const { name, questions } of suites) {
    const part = rows.filter((r) => r.suite === name);
    if (part.length === 0) continue;
    const arms = [...new Set(part.map((r) => r.arm))];
    console.log(`\n## ${name}\n`);
    console.log(
      '| 方式 | 種類 | 正しい | 人が見る | 誤り | 根拠の混入（自動で決めた分） | 適切な保留 | 余計な保留 | 引用の誤り（うち旧版） | 起点を外した | 根拠に届かない | 漏れ | 呼び出し | つながり | 応答の文字数 | ツールの時間 |',
    );
    console.log(`|${' - |'.repeat(16)}`);
    for (const arm of arms) {
      for (const type of [...new Set(questions.map((q) => q.type)), null]) {
        const s = summarize(part.filter((r) => r.arm === arm && (!type || r.type === type)));
        console.log(
          `| ${arm} | ${type ?? '全体'} | ${s.correct}/${s.count} | ${s.review} | ${s.incorrect} | ${s.mixed} | ${s.properAbstain}/${s.needAbstain} | ${s.overAbstain} | ${s.badCitation}（${s.old}） | ${s.startMissed} | ${s.evidenceMissed} | ${s.leaked} | ${s.calls.toFixed(2)} | ${s.connections.toFixed(2)} | ${s.chars.toFixed(0)} | ${s.ms.toFixed(0)} ms |`,
        );
      }
    }
    // くり返しで結果が変わった質問と、いつも外れる質問を分けて読めるようにする
    console.log(`\n| 質問 | ${arms.join(' | ')} |\n| - |${' - |'.repeat(arms.length)}`);
    for (const { id } of questions) {
      const cells = arms.map((arm) => {
        const tries = part.filter((r) => r.id === id && r.arm === arm);
        return `${tries.filter((r) => r.verdict === 'correct').length}/${tries.length}`;
      });
      console.log(`| ${id} | ${cells.join(' | ')} |`);
    }
  }
  console.log('\n## 正しいと決められなかった回答');
  for (const { label, id, verdict, reasons, reach, answer } of rows) {
    if (verdict === 'correct') continue;
    console.log(`\n- ${label} ${id}（${verdict}、${reach ?? '根拠なし'}）`);
    for (const { code, detail } of reasons) console.log(`  - ${code}: ${detail}`);
    console.log(`  - ${answer.status}: ${answer.answer.replaceAll('\n', ' ')}`);
  }
}

if (command === 'prepare') await prepare();
else if (command === 'score') score();
else throw new Error('prepare か score を渡す');
