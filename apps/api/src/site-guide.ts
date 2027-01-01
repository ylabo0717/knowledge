import { siteGuideReader, startHereFor } from '@knowledge/core';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';

/** 「このサイトについて」 */
export const siteGuideRouter = (deps: AppDeps) => {
  const read = siteGuideReader(deps);
  return os.siteGuide
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ context, input }) => {
      const [page, startHere] = await Promise.all([
        read(input.locale),
        startHereFor(deps, context.viewer),
      ]);
      return { ...page, startHere };
    });
};
