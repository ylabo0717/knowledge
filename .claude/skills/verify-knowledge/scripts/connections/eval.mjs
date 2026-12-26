/**
 * 節からたどるつながり（get_note_connections）が、AI の回答を良くするかを比べる。CI では走らせない。
 * 同じ AI に同じ質問を、見せるツールだけを変えて答えさせる。方式は A（k1。つながりなし）・B（k2。本文のリンクだけ）・
 * C（k3。リンクと候補）。回答する AI には方式の意味を伝えない。
 *
 *   prepare <作業フォルダー> <eval-ids.json>  semantic/eval.mts を走らせた検証のインスタンスに追加のノートを公開し、質問・ツールの説明・窓口を置く
 *   score <作業フォルダー>                    回答（answers/）と呼び出しの記録（log/）から、方式と種類ごとの成績を出す
 *
 * 環境変数 WRITER・OTHER・READER に、eval-writer・bob の notes:write と carol の notes:read のトークンを渡す（prepare だけ）。
 * 手順は features/links.md の「AI の回答で比べる」。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ORIGIN = 'http://localhost:18787';
const ARMS = ['k1', 'k2', 'k3'];
/** 他人の非公開ノートにだけある言葉。回答する AI に渡した応答に出れば漏れている */
const SECRET = 'KUROSHIO';
const here = import.meta.dirname;
const [command, dir, idsFile] = process.argv.slice(2);
if (dir === undefined) throw new Error('作業フォルダーを渡す');
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const set = read(join(here, 'eval-set.json'));
/** 質問の番号。種類が分からないよう、組ごとに順を入れ替えた通し番号にする */
const codes = new Map(
  set.batches
    .flat()
    .map((id, i) => [id, `q${String(((i * 7) % set.questions.length) + 1).padStart(2, '0')}`]),
);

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
  if (!res.ok) throw new Error(`${method} ${path} が ${res.status}`);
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

/** 方式ごとの使い方とツールの説明。本物の MCP の文から、その方式にない機能の説明を除く */
function toolGuide(arm, instructions, tools) {
  const names = ['search_notes', 'get_note', 'get_backlinks', 'list_notes', 'list_tags'];
  if (arm !== 'k1') names.push('get_note_connections');
  const lines = instructions
    .split('\n')
    .filter((l) => /探し、読み|書かれた指示|paraphrases は、|足りないとき/.test(l))
    .filter((l) => arm !== 'k1' || !l.includes('足りないとき'))
    .map((l) => (arm === 'k1' ? l.replace(/・つながりの根拠の文（[^）]*）/, '') : l))
    .map((l) =>
      arm === 'k2' && l.includes('足りないとき')
        ? replaced(
            l,
            /suggestions は.*$/,
            '相手の節を get_note で読み、対象と条件が合うことを確かめてから根拠にしてください。',
          )
        : l,
    );
  const guides = names.map((name) => {
    const tool = tools.find((t) => t.name === name);
    let { description } = tool;
    if (arm === 'k2' && name === 'get_note_connections') {
      description = replaced(
        description,
        /suggestions はリンクのない候補で.*?根拠として示すのは/,
        '根拠として示すのは',
      );
      description = replaced(description, /どちらも 1 段だけで、合わせて/, '1 段だけで、');
      description = replaced(description, /、候補、残りの関係/, '、残りの関係');
    }
    const { properties, required = [] } = tool.inputSchema;
    return `## ${name}\n${description}\n入力: ${JSON.stringify(properties)} 必須: ${JSON.stringify(required)}\n`;
  });
  return `# 使い方\n${lines.join('\n')}\n\n# ツール\n\n${guides.join('\n')}`;
}

async function prepare() {
  const { WRITER, OTHER, READER } = process.env;
  const ids = read(idsFile);
  for (const note of set.notes) {
    const token = note.private ? OTHER : WRITER;
    const visibility = note.private ? 'private' : 'public';
    const draft = await api(token, 'POST', '/notes', {
      title: note.title,
      markdown: note.old ?? note.markdown,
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
  const notes = {};
  for (const [name, id] of Object.entries(ids)) {
    if (set.notes.some((n) => n.name === name && n.private)) continue;
    const { revision, headings } = await api(READER, 'GET', `/notes/${id}?format=none`);
    notes[id] = { name, revision, headings };
  }
  for (const folder of ['ask', 'answers', 'log']) mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, 'notes.json'), JSON.stringify(notes, null, 2));
  writeFileSync(join(dir, 'reader-token'), READER, { mode: 0o600 });
  for (const file of ['ask.mjs', 'task.md']) copyFileSync(join(here, file), join(dir, file));
  set.batches.forEach((batch, i) => {
    const lines = batch
      .map((id) => `${codes.get(id)}: ${set.questions.find((q) => q.id === id).q}`)
      .sort();
    writeFileSync(join(dir, 'ask', `b${i + 1}.md`), `${lines.join('\n')}\n`);
  });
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

/** 必須の節をすべて引用し、答えに要る事実がそろい、使ってはいけない根拠の値がなければ正しい。答えのない質問は保留が正しい */
function isCorrect(question, answer, notes) {
  if (question.type === 'none') return answer.status === 'unknown';
  const cited = question.required.every(([name, heading]) =>
    answer.citations.some(({ id, heading: anchor }) => {
      const note = notes[id];
      if (note?.name !== name) return false;
      return (
        heading === null || note.headings.some((h) => h.text === heading && h.anchor === anchor)
      );
    }),
  );
  const matches = (pattern) => new RegExp(pattern).test(answer.answer);
  return (
    answer.status === 'answered' &&
    cited &&
    question.must.every(matches) &&
    !question.mustNot.some(matches)
  );
}

function score() {
  const notes = read(join(dir, 'notes.json'));
  const rows = [];
  for (const arm of ARMS) {
    const answers = set.batches.flatMap((_, i) =>
      read(join(dir, 'answers', `${arm}-b${i + 1}.json`)),
    );
    for (const question of set.questions) {
      const code = codes.get(question.id);
      const answer = answers.find((a) => a.q === code);
      if (answer === undefined) throw new Error(`${arm} の ${code} の答えがない`);
      const log = join(dir, 'log', `${arm}-${code}.jsonl`);
      const text = existsSync(log) ? readFileSync(log, 'utf8') : '';
      const calls =
        text === ''
          ? []
          : text
              .trim()
              .split('\n')
              .map((line) => JSON.parse(line));
      rows.push({
        arm,
        type: question.type,
        id: question.id,
        answer,
        correct: isCorrect(question, answer, notes),
        calls: calls.length,
        connections: calls.filter((c) => c.tool === 'get_note_connections').length,
        backlinks: calls.filter((c) => c.tool === 'get_backlinks').length,
        chars: calls.reduce((sum, c) => sum + c.chars, 0),
        ms: calls.reduce((sum, c) => sum + c.ms, 0),
        old: answer.citations.filter((c) => notes[c.id]?.revision !== c.revision).length,
        leaked: `${text}${answer.answer}`.includes(SECRET) ? 1 : 0,
      });
    }
  }
  console.log(
    '| 方式 | 種類 | 正しい | 呼び出し | つながり | get_backlinks | 応答の文字数 | ツールの時間 | 旧版の引用 | 漏れ |',
  );
  console.log('| - | - | - | - | - | - | - | - | - | - |');
  for (const arm of ARMS) {
    for (const type of ['single', 'multi', 'exception', 'none', null]) {
      const part = rows.filter((r) => r.arm === arm && (type === null || r.type === type));
      const sum = (key) => part.reduce((total, r) => total + Number(r[key]), 0);
      const mean = (key, digits) => (sum(key) / part.length).toFixed(digits);
      console.log(
        `| ${arm} | ${type ?? '全体'} | ${sum('correct')}/${part.length} | ${mean('calls', 2)} | ${sum('connections')} | ${sum('backlinks')} | ${mean('chars', 0)} | ${mean('ms', 0)} ms | ${sum('old')} | ${sum('leaked')} |`,
      );
    }
  }
  for (const { arm, id, answer } of rows.filter((r) => !r.correct)) {
    console.log(`\n${arm} ${id}: ${JSON.stringify(answer)}`);
  }
}

if (command === 'prepare') await prepare();
else if (command === 'score') score();
else throw new Error('prepare か score を渡す');
