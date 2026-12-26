import type {
  Locale,
  ManualEntry,
  ManualPage,
  ManualRepository,
  SearchableManualPage,
  TextSearch,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { containsTerm } from '../search/contains-term.js';

const { manualPages } = schema;

/** 一覧の 1 行の列 */
const entry = {
  slug: manualPages.slug,
  section: manualPages.section,
  title: manualPages.title,
};

export class PostgresManualRepository implements ManualRepository {
  constructor(private readonly db: Db) {}

  async replaceAll(pages: SearchableManualPage[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      // 同時に起動した API が入れ替えると、消した行をもう一方が先に入れて主キーが重なる。表ごと順番を待たせる（読む人は待たない）
      await tx.execute(sql`lock table ${manualPages} in share row exclusive mode`);
      await tx.delete(manualPages);
      if (pages.length === 0) return;
      await tx.insert(manualPages).values(pages.map((page, position) => ({ ...page, position })));
    });
  }

  async list(
    locale: Locale,
    { terms = [], wholeIdentifiers }: TextSearch = {},
  ): Promise<ManualEntry[]> {
    const inTitle = terms.map((term) => containsTerm([manualPages.title], term, wholeIdentifiers));
    return this.db
      .select(entry)
      .from(manualPages)
      .where(
        and(
          eq(manualPages.locale, locale),
          ...terms.map((term) =>
            containsTerm([manualPages.title, manualPages.searchText], term, wholeIdentifiers),
          ),
        ),
      )
      .orderBy(
        ...(inTitle.length > 0 ? [desc(sql`${and(...inTitle)}`)] : []),
        asc(manualPages.position),
      );
  }

  async find(locale: Locale, slug: string): Promise<ManualPage | null> {
    const [row] = await this.db
      .select({
        locale: manualPages.locale,
        ...entry,
        html: manualPages.html,
        markdown: manualPages.markdown,
      })
      .from(manualPages)
      .where(and(eq(manualPages.locale, locale), eq(manualPages.slug, slug)));
    return row ?? null;
  }
}
