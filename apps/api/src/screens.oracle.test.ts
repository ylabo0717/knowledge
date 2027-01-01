import { globSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { OperationAuth } from '@knowledge/contract';
import { traverseContractProcedures } from '@orpc/server';
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles';
import { documented } from './openapi.js';
import { screenOf } from './screens.js';

/** 本物の画面のパス。/notes/[id]/edit を正規表現にして照合する。中身のある段だけを受け付ける */
const PAGES = globSync('**/page.tsx', {
  cwd: fileURLToPath(new URL('../../web/app', import.meta.url)),
}).map((file) => {
  const path = file.replace(/\/?page\.tsx$/, '');
  return new RegExp(`^/${path.replace(/\[\w+\]/g, '[^/]+')}$`);
});

/** トークンで呼べる操作。権限が足りずに断ることがあるのは、権限を求めるものだけ */
const operations: { method: string; path: string }[] = [];
traverseContractProcedures({ path: [], router: documented }, ({ contract: procedure }) => {
  const { meta, route } = procedure['~orpc'];
  const { auth } = meta as { auth: OperationAuth };
  if ('scope' in auth && auth.scope !== null) {
    operations.push({ method: route.method ?? '', path: route.path ?? '' });
  }
});

const ID = '01936f0e-0000-7000-8000-000000000001';
const ARGUMENTS: Record<string, unknown>[] = [
  { id: ID, number: 3, handle: 'bob', tag: '手順' },
  // パスの区切りになる文字を含むタグ
  { id: ID, number: 3, handle: 'bob', tag: 'CI/CD?#' },
];

/** ノートのページではなく、一覧で行う操作 */
const ON_LISTS: Record<string, string> = {
  'POST /notes/{id}/restore': '/trash',
  'PUT /notes/{id}/pin': '/me/notes',
  'DELETE /notes/{id}/pin': '/me/notes',
  'PUT /notes/{id}/bookmark/review': '/bookmarks',
};

/** 下書きを書く画面でだけできる操作 */
const IN_EDITOR = [
  'PATCH /notes/{id}',
  'POST /notes/{id}/publish',
  'PATCH /notes/{id}/draft/section',
  'PATCH /notes/{id}/draft/relations',
];

oracleProperty({
  id: 'screens-for-refused-operations',
  owns: ['src/screens.ts#screenOf'],
  law: {
    statement:
      'トークンの権限が足りずに断ったどの操作でも、本人に伝える画面は本当にあり、操作の対象と同じノート・人・タグのページか、その操作を行う一覧になる。',
    authority: 'issue #560（W06）',
    limits:
      '契約のうちトークンの権限を求めるすべての操作と、2 通りの引数。画面で本人がその操作を行えるかは見ない。',
  },
  histories: operations.flatMap((operation) =>
    ARGUMENTS.map((args) => ({ operation, args: { ...args } })),
  ),
  label: ({ operation: { method, path }, args }) => `${method} ${path} ${args.tag}`,
  model: ({ operation: { method, path }, args }) => {
    const name = `${method} ${path}`;
    const list = ON_LISTS[name];
    if (list !== undefined) return { exact: list, within: list };
    if (IN_EDITOR.includes(name)) return { exact: `/notes/${ID}/edit`, within: '' };
    const [kind, key] = /^\/(notes|books|tags|users)\/\{(\w+)\}/.exec(path)?.slice(1) ?? [];
    return {
      exact: null,
      within: key === undefined ? '/' : `/${kind}/${encodeURIComponent(String(args[key]))}`,
    };
  },
  driver: ({ operation, args }, observe) => {
    observe('画面', screenOf(operation, args));
  },
  check: (_, trace, { exact, within }) => {
    const screen = trace[0]?.value as string;
    if (!PAGES.some((page) => page.test(screen)) || /undefined|[{}]/.test(screen)) {
      return violation('画面', `ない画面を伝えた: ${screen}`, '本当にある');
    }
    if (exact !== null) return differs('画面', '同じ対象', screen, exact) ?? pass;
    return screen.startsWith(within)
      ? pass
      : violation('画面', `${within} の中ではない: ${screen}`, '同じ対象');
  },
  calibrations: [
    {
      name: '画面のない、API のパスをそのまま伝える',
      history: { enumerated: 'POST /notes/{id}/publish 手順' },
      law: '本当にある',
      corrupt: () => [{ checkpoint: '画面', value: `/notes/${ID}/publish` }],
    },
    {
      name: 'ほかのノートを伝える',
      history: { enumerated: 'PUT /notes/{id}/like 手順' },
      law: '同じ対象',
      corrupt: () => [{ checkpoint: '画面', value: '/notes/other' }],
    },
  ],
});
