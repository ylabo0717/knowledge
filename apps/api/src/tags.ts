import { listTags } from '@knowledge/core';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';

/** タグの手続き */
export function tagsRouter(deps: AppDeps) {
  return {
    list: os.tags.list
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input }) => {
        const tags = await listTags(deps, context.viewer, input.author);
        return { tags };
      }),
  };
}
