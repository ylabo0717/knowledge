import { siteGuideReader } from '@knowledge/core';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';

/** 「このサイトについて」 */
export const siteGuideRouter = (deps: AppDeps) => {
  const read = siteGuideReader(deps);
  return os.siteGuide
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ input }) => read(input.locale));
};
