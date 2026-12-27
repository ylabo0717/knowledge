import { siteGuideReader } from '@knowledge/core';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';

/** 「このサイトについて」 */
export const siteGuideRouter = (deps: AppDeps) => {
  const read = siteGuideReader(deps.markdown);
  return os.siteGuide
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ input }) => ({ html: await read(input.locale) }));
};
