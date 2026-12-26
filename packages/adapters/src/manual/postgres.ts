import type { Locale, ManualEntry, ManualPage, ManualRepository } from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, asc, eq, sql } from 'drizzle-orm';

const { manualPages } = schema;

export class PostgresManualRepository implements ManualRepository {
  constructor(private readonly db: Db) {}

  async replaceAll(pages: ManualPage[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      // 同時に起動した API が入れ替えると、消した行をもう一方が先に入れて主キーが重なる。表ごと順番を待たせる（読む人は待たない）
      await tx.execute(sql`lock table ${manualPages} in share row exclusive mode`);
      await tx.delete(manualPages);
      if (pages.length === 0) return;
      await tx.insert(manualPages).values(pages.map((page, position) => ({ ...page, position })));
    });
  }

  async list(locale: Locale): Promise<ManualEntry[]> {
    return this.db
      .select({
        slug: manualPages.slug,
        section: manualPages.section,
        title: manualPages.title,
      })
      .from(manualPages)
      .where(eq(manualPages.locale, locale))
      .orderBy(asc(manualPages.position));
  }

  async find(locale: Locale, slug: string): Promise<ManualPage | null> {
    const [row] = await this.db
      .select({
        locale: manualPages.locale,
        slug: manualPages.slug,
        section: manualPages.section,
        title: manualPages.title,
        html: manualPages.html,
      })
      .from(manualPages)
      .where(and(eq(manualPages.locale, locale), eq(manualPages.slug, slug)));
    return row ?? null;
  }
}
