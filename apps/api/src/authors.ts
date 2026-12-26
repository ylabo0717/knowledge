import { listAuthors } from '@knowledge/core';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';

/** 書いた人の候補の手続き */
export function authorsRouter(deps: AppDeps) {
  return {
    list: os.authors.list
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input }) => {
        const authors = await listAuthors(deps, context.viewer, {
          q: input.q,
          limit: input.limit,
          exact: input.match === 'exact',
        });
        return {
          authors: authors.map(({ id, handle, displayName, disabled, count }) => ({
            id,
            handle,
            displayName,
            disabled,
            count,
          })),
        };
      }),
  };
}
