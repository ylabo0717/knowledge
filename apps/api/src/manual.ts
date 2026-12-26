import { searchTerms } from '@knowledge/contract';
import { listManual } from '@knowledge/core';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';

/** 「使い方」の手続き。ページは起動のときに入れ替える（server.ts） */
export const manualRouter = (deps: AppDeps) => ({
  list: os.manual.list
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ context, input }) => ({
      pages: await listManual(
        deps,
        context.viewer,
        input.locale,
        input.q === undefined ? undefined : searchTerms(input.q, input.match),
      ),
    })),
  get: os.manual.get
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ input, errors }) => {
      const page = await deps.manual.find(input.locale, input.slug);
      if (page === null) throw errors.MANUAL_PAGE_NOT_FOUND();
      return page;
    }),
});
