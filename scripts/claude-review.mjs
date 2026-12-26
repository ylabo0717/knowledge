/**
 * プルリクエストの自動レビュー（.github/workflows/claude-review.yml）の、Claude の前と後の仕事。
 *
 *   node scripts/claude-review.mjs collect   Claude に読ませるもの（.review/）を集める
 *   node scripts/claude-review.mjs publish   Claude が返した結果を、行ごとのコメント・スレッドへの返信・まとめとして書く
 *
 * リポジトリは公開で、プルリクエストにはだれでもコメントできる。コメントに混ぜた指示に Claude が従っても何もできないように、
 * 読ませるのは共同作業者とこのレビュー自身のコメントだけにし、GitHub への書き込みは Claude にさせずにここで行う。
 */
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';

/** Claude に読ませるものの置き場。作業ディレクトリの外は読ませないので、中に置く */
const INPUT_DIR = '.review';

const SEVERITIES = ['🔴', '🟡', '🟣'];

/** Claude が返す結果の形。アクションの --json-schema に渡す（シェルの引用符で囲むので、' を入れない） */
const RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['findings', 'resolved', 'replies', 'omitted'],
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['severity', 'path', 'line', 'title', 'body'],
        properties: {
          severity: { enum: SEVERITIES },
          path: { type: 'string' },
          startLine: { type: 'integer', minimum: 1 },
          line: { type: 'integer', minimum: 1 },
          title: { type: 'string' },
          body: { type: 'string' },
        },
      },
    },
    resolved: { type: 'array', items: { type: 'string' } },
    replies: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['thread', 'body'],
        properties: { thread: { type: 'string' }, body: { type: 'string' } },
      },
    },
    omitted: { type: 'integer', minimum: 0 },
  },
};

const COLLABORATORS = ['OWNER', 'MEMBER', 'COLLABORATOR'];

/** このレビューが書いたコメントか。同じ名前の人と取り違えないよう、種類も見る */
const isReviewer = ({ author }) =>
  author?.__typename === 'Bot' && author.login === 'github-actions';

const isTrusted = (comment) =>
  isReviewer(comment) || COLLABORATORS.includes(comment.authorAssociation);

/** 指摘の場所にスレッドを置けなかったときに、本文の最後に書く、ほんとうの場所 */
const placeNote = (path, line) => `\n\n場所: \`${path}:${line}\``;
const PLACE_NOTE = new RegExp(`${placeNote('(.+)', '(\\d+)')}$`);

/** スレッドの指摘の場所。本文に書いてあれば、スレッドを置いた場所より優先する */
const placeOf = ({ path, line, comments }) => {
  const [, notedPath, notedLine] = PLACE_NOTE.exec(comments.nodes[0].body) ?? [];
  return notedPath === undefined ? { path, line } : { path: notedPath, line: Number(notedLine) };
};

/** このレビューが始めた未解決のスレッド。ほかの人の返信は除く */
const openThreads = (threads) =>
  threads
    .filter(({ isResolved, comments }) => {
      const [first] = comments.nodes;
      return !isResolved && first !== undefined && isReviewer(first);
    })
    .map((thread) => ({
      id: thread.id,
      ...placeOf(thread),
      commentId: thread.comments.nodes[0].databaseId,
      comments: thread.comments.nodes
        .filter(isTrusted)
        .map(({ author, body }) => ({ author: author?.login ?? null, body })),
    }));

const THREADS_QUERY = `
query($owner: String!, $name: String!, $pr: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $pr) {
      reviewThreads(first: 50, after: $after) {
        nodes {
          id isResolved path line
          comments(first: 100) {
            nodes { databaseId body authorAssociation author { __typename login } }
          }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

/** まとめの最後の行に置く印。次の回が、どこまで読んだかを知るのに使う。指摘の文章に同じ形があっても取り違えないよう、末尾だけを読む */
const markerOf = (diff, head) => `<!-- claude-review diff=${diff} head=${head} -->`;
const MARKER = new RegExp(`${markerOf('([0-9a-f]{64})', '([0-9a-f]{40})')}$`);

/** 差分の指紋。行番号と blob の ID を除くので、ベースブランチを取り込んだだけでは変わらない */
const fingerprint = (diff) =>
  createHash('sha256')
    .update(
      diff
        .split('\n')
        .filter((line) => !/^(index |@@)/.test(line))
        .join('\n'),
    )
    .digest('hex');

const env = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`環境変数 ${name} がない`);
  return value;
};

const request = async (method, path, { body, accept = 'application/vnd.github+json' } = {}) => {
  const response = await fetch(`${env('GITHUB_API_URL')}${path}`, {
    method,
    headers: { authorization: `Bearer ${env('GH_TOKEN')}`, accept },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`${method} ${path} が ${response.status} を返した: ${text}`);
    error.status = response.status;
    throw error;
  }
  return accept.endsWith('json') ? JSON.parse(text) : text;
};

const graphql = async (query, variables) => {
  const { data, errors } = await request('POST', '/graphql', { body: { query, variables } });
  if (errors) throw new Error(`GraphQL が失敗した: ${JSON.stringify(errors)}`);
  return data;
};

const repo = () => `/repos/${env('REPO')}`;
const pull = () => `${repo()}/pulls/${env('PR')}`;
const DIFF = { accept: 'application/vnd.github.diff' };

const fetchOpenThreads = async () => {
  const [owner, name] = env('REPO').split('/');
  const threads = [];
  let after = null;
  do {
    const data = await graphql(THREADS_QUERY, { owner, name, pr: Number(env('PR')), after });
    const { nodes, pageInfo } = data.repository.pullRequest.reviewThreads;
    threads.push(...nodes);
    after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  } while (after !== null);
  return openThreads(threads);
};

/** 前回のまとめのコメント。ほかの人が印をまねて書いたものは使わない */
const fetchLastSummary = async () => {
  let last;
  for (let page = 1; ; page++) {
    const path = `${repo()}/issues/${env('PR')}/comments?per_page=100&page=${page}`;
    const comments = await request('GET', path);
    for (const { id, user, body } of comments) {
      const marker = user?.login === 'github-actions[bot]' && MARKER.exec(body);
      if (marker) last = { id, diff: marker[1], head: marker[2] };
    }
    if (comments.length < 100) return last;
  }
};

/** 前回のレビューからの差分。前回のコミットがない（404）か、main を大きく取り込んで差分が大きすぎる（406）なら undefined */
const fetchDiffSince = async (head) => {
  try {
    return await request('GET', `${repo()}/compare/${head}...${env('HEAD_SHA')}`, DIFF);
  } catch (error) {
    if (error.status === 404 || error.status === 406) return undefined;
    throw error;
  }
};

const collect = async () => {
  const diff = await request('GET', pull(), DIFF);
  const last = await fetchLastSummary();
  const diffHash = fingerprint(diff);
  const unchanged = last?.diff === diffHash;
  appendFileSync(
    env('GITHUB_OUTPUT'),
    `unchanged=${unchanged}\ndiff_hash=${diffHash}\nschema=${JSON.stringify(RESULT_SCHEMA)}\n`,
  );
  if (unchanged) return;
  const { title, body } = await request('GET', pull());
  const since = last && (await fetchDiffSince(last.head));
  // プルリクエストが同じ名前のファイルを持っていても、読ませない
  rmSync(INPUT_DIR, { recursive: true, force: true });
  mkdirSync(INPUT_DIR);
  const write = (name, content) => writeFileSync(`${INPUT_DIR}/${name}`, content);
  write('pull.md', `# ${title}\n\n${body ?? ''}\n`);
  write('diff.patch', diff);
  if (since !== undefined) write('since-last.patch', since);
  write('threads.json', JSON.stringify(await fetchOpenThreads(), null, 2));
};

/**
 * 指摘をスレッドとして書く。未解決のスレッドの数で CI を止め、次の回にも渡すので、必ずスレッドにする。
 * 行が差分になければファイルへのコメントに、ファイルも差分になければ、差分の最初のファイルへのコメントにする
 */
const comment = async ({ path, line, startLine }, body) => {
  const onLine = { path, line, side: 'RIGHT' };
  const onLines = { ...onLine, start_line: startLine, start_side: 'RIGHT' };
  const [first] = await request('GET', `${pull()}/files?per_page=1`);
  const places = [
    startLine < line ? onLines : onLine,
    { path, subject_type: 'file' },
    { path: first.filename, subject_type: 'file' },
  ];
  for (const place of places) {
    const text = 'line' in place ? body : body + placeNote(path, line);
    try {
      return await request('POST', `${pull()}/comments`, {
        body: { body: text, commit_id: env('HEAD_SHA'), ...place },
      });
    } catch (error) {
      if (error.status !== 422 || place === places.at(-1)) throw error;
    }
  }
};

/** 書いた指摘の 1 行目を、重さと題に分ける */
const headlineOf = (body) => {
  const severity = SEVERITIES.find((mark) => body.startsWith(mark)) ?? '🟡';
  return { severity, title: body.split('\n')[0].replace(severity, '').trim() };
};

const summary = ({ open, settledCount, omitted }) => {
  const count = (mark) => `${mark} ${open.filter(({ severity }) => severity === mark).length}`;
  const cell = (text) => text.replaceAll('|', '\\|').replaceAll('\n', ' ');
  const rows = open.map(
    ({ severity, path, line, title }) =>
      `| ${severity} | \`${path}${line ? `:${line}` : ''}\` | ${cell(title)} |`,
  );
  return [
    '## Claude review',
    '',
    ...(open.length === 0
      ? ['問題は見つからなかった。']
      : [
          `未解決の指摘: ${SEVERITIES.map(count).join(' / ')}`,
          '',
          '| 重さ | 場所 | 問題 |',
          '| --- | --- | --- |',
          ...rows,
        ]),
    '',
    `片付いたので解決してよいスレッド: ${settledCount} 件 / 範囲の外で出さなかった指摘: ${omitted} 件`,
    '',
    markerOf(env('DIFF_HASH'), env('HEAD_SHA')),
  ].join('\n');
};

/**
 * 片付いた指摘のスレッドへの返信。GITHUB_TOKEN でスレッドを解決するには contents の書き込み（コードの push）の権限も要るので、
 * ここでは解決せず、直した人に任せる
 */
const SETTLED = '✅ この指摘は片付いた。スレッドを解決してよい。';

const publish = async () => {
  const result = JSON.parse(env('RESULT'));
  // Claude が返した ID はそのまま使わず、いま未解決の、このレビューのスレッドだけを動かす
  const threads = await fetchOpenThreads();
  const settled = threads.filter(({ id }) => result.resolved.includes(id));
  const left = threads.filter((thread) => !settled.includes(thread));
  const replies = [
    ...settled.map((target) => ({ target, body: SETTLED })),
    ...result.replies.map(({ thread, body }) => ({
      target: left.find(({ id }) => id === thread),
      body,
    })),
  ];
  for (const { target, body } of replies) {
    // 送り直したときや、解決されないまま次の回になったときに、同じ返信を重ねない
    if (target === undefined || target.comments.some((c) => c.body === body)) continue;
    await request('POST', `${pull()}/comments/${target.commentId}/replies`, { body: { body } });
  }
  const added = [];
  for (const finding of result.findings) {
    const body = `${finding.severity} **${finding.title}**\n\n${finding.body}`;
    // 途中で失敗してやり直したときに、書いてある指摘を重ねない
    if (left.some(({ comments }) => comments[0].body.startsWith(body))) continue;
    added.push(finding);
    await comment(finding, body);
  }
  const open = [
    ...left.map(({ path, line, comments: [{ body }] }) => ({ path, line, ...headlineOf(body) })),
    ...added,
  ];
  const text = summary({ open, settledCount: settled.length, omitted: result.omitted });
  const last = await fetchLastSummary();
  await (last
    ? request('PATCH', `${repo()}/issues/comments/${last.id}`, { body: { body: text } })
    : request('POST', `${repo()}/issues/${env('PR')}/comments`, { body: { body: text } }));
};

const commands = { collect, publish };
const [name] = process.argv.slice(2);
if (!Object.hasOwn(commands, name ?? '')) {
  console.error(`使い方: node scripts/claude-review.mjs <${Object.keys(commands).join('|')}>`);
  process.exit(2);
}
await commands[name]();
