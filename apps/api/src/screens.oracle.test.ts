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
const EDITOR = `/notes/${ID}/edit`;

/** 対象のページではなく、決まった画面だけでできる操作。部品がどの画面にあるかは apps/web/app で確かめた */
const ONLY_ON: Record<string, string> = {
  'POST /notes': '/notes/new',
  'POST /preview': '/notes/new',
  'PATCH /notes/{id}': EDITOR,
  'DELETE /notes/{id}': EDITOR,
  'POST /notes/{id}/publish': EDITOR,
  'PUT /notes/{id}/visibility': EDITOR,
  'PUT /notes/{id}/status': EDITOR,
  'PUT /notes/{id}/readers/{handle}': EDITOR,
  'DELETE /notes/{id}/readers/{handle}': EDITOR,
  'PUT /notes/{id}/co-editors/{handle}': EDITOR,
  'DELETE /notes/{id}/co-editors/{handle}': EDITOR,
  'PATCH /notes/{id}/draft/section': EDITOR,
  'PATCH /notes/{id}/draft/relations': EDITOR,
  'POST /notes/{id}/revisions/{number}/restore': `/notes/${ID}/revisions/3`,
  'POST /notes/{id}/restore': '/trash',
  'PUT /notes/{id}/pin': '/me/notes',
  'DELETE /notes/{id}/pin': '/me/notes',
  'PUT /notes/{id}/bookmark/review': '/bookmarks',
  'POST /books': '/books/new',
  'PATCH /books/{id}': `/books/${ID}/edit`,
  'POST /notifications/read': '/notifications',
  'POST /notifications/seen': '/notifications',
};

oracleProperty({
  id: 'screens-for-refused-operations',
  owns: ['src/screens.ts#screenOf'],
  law: {
    statement:
      'トークンの権限が足りずに断ったどの書き込みでも、本人に伝える画面は本当にあり、操作の対象と同じノート・本・人・タグのページか、その操作を行う画面になる。読むだけの操作と、どのノートのものか分からないコメントへの操作では、関係のない画面を伝えない。',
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
    if (only !== undefined) return only;
    if (path.startsWith('/usage/')) return '/admin/usage';
    const [kind, key] = /^\/(notes|books|tags|users)\/\{(\w+)\}/.exec(path)?.slice(1) ?? [];
    return method === 'GET' || key === undefined
      ? undefined
      : `/${kind}/${encodeURIComponent(String(args[key]))}`;
  },
  driver: ({ operation, args }, observe) => {
    observe('画面', screenOf(operation, args));
  },
  check: (_, trace, expected) => {
    const screen = trace[0]?.value as string | undefined;
    if (screen !== undefined && !PAGES.some((page) => page.test(screen))) {
      return violation('画面', `ない画面を伝えた: ${screen}`, '本当にある');
    }
    return differs('画面', '同じ対象', screen, expected) ?? pass;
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
