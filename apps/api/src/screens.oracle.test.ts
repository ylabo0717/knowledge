import { globSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { OperationAuth } from '@knowledge/contract';
import { traverseContractProcedures } from '@orpc/server';
import { oracleProperty, pass, violation } from '@tanstack/oracles';
import { documented } from './openapi.js';
import { screenOf } from './screens.js';

/** 本物の画面のパス。/notes/[id]/edit を正規表現にして照合する。中身のある段だけを受け付ける */
const PAGES = globSync('**/page.tsx', {
  cwd: fileURLToPath(new URL('../../web/app', import.meta.url)),
}).map((file) => {
  const path = file.replace(/\/?page\.tsx$/, '');
  return new RegExp(`^/${path.replace(/\[\w+\]/g, '[^/]+')}$`);
});

/** 画面でも、権限のあるトークンでもできる操作 */
const operations: { method: string; path: string }[] = [];
traverseContractProcedures({ path: [], router: documented }, ({ contract: procedure }) => {
  const { meta, route } = procedure['~orpc'];
  const { auth } = meta as { auth: OperationAuth };
  if ('scope' in auth && auth.scope !== null && auth.kind !== 'token') {
    operations.push({ method: route.method ?? '', path: route.path ?? '' });
  }
});

const ID = '01936f0e-0000-7000-8000-000000000001';
/** 画面が 1 つに決まる操作 */
const ONLY_ON: Record<string, string> = {
  'PATCH /notes/{id}': `/notes/${ID}/edit`,
  'POST /notes/{id}/publish': `/notes/${ID}/edit`,
  'PATCH /notes/{id}/draft/section': `/notes/${ID}/edit`,
  'PATCH /notes/{id}/draft/relations': `/notes/${ID}/edit`,
  'POST /notes/{id}/revisions/{number}/restore': `/notes/${ID}/revisions/3`,
  'POST /notes/{id}/restore': '/trash',
  'PUT /notes/{id}/pin': '/me/notes',
  'DELETE /notes/{id}/pin': '/me/notes',
  'PUT /notes/{id}/bookmark/review': '/bookmarks',
};

oracleProperty({
  id: 'screens-for-refused-operations',
  owns: ['src/screens.ts#screenOf'],
  law: {
    statement:
      'トークンの権限が足りずに断ったどの操作でも、本人に伝える画面は本当にあり、操作の対象と同じノート・人・タグのページか、その操作を行う一覧になる。',
    authority: 'issue #560（W06）',
    limits:
      '契約のうち、画面でもトークンでもできるすべての操作と、2 通りの引数。画面で本人がその操作を行えるかは見ない。',
  },
  histories: operations.flatMap((operation) =>
    // 2 つ目は、パスの区切りになる文字を含むタグ
    ['手順', 'CI/CD?#'].map((tag) => ({
      operation,
      args: { id: ID, number: 3, handle: 'bob', tag } as Record<string, unknown>,
    })),
  ),
  label: ({ operation: { method, path }, args }) => `${method} ${path} ${args.tag}`,
  model: ({ operation: { method, path }, args }) => {
    const only = ONLY_ON[`${method} ${path}`];
    if (only !== undefined) return { screen: only, exact: true };
    const [kind, key] = /^\/(notes|books|tags|users)\/\{(\w+)\}/.exec(path)?.slice(1) ?? [];
    return {
      screen: key === undefined ? '/' : `/${kind}/${encodeURIComponent(String(args[key]))}`,
      exact: false,
    };
  },
  driver: ({ operation, args }, observe) => {
    observe('画面', screenOf(operation, args));
  },
  check: (_, trace, expected) => {
    const screen = trace[0]?.value as string;
    if (!PAGES.some((page) => page.test(screen)) || /undefined|[{}]/.test(screen)) {
      return violation('画面', `ない画面を伝えた: ${screen}`, '本当にある');
    }
    return (expected.exact ? screen === expected.screen : screen.startsWith(expected.screen))
      ? pass
      : violation('画面', `${expected.screen} ではない: ${screen}`, '同じ対象');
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
