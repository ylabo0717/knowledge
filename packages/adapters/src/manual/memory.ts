import type { Locale, ManualEntry, ManualPage, ManualRepository } from '@knowledge/core';

/** テスト用 */
export class MemoryManualRepository implements ManualRepository {
  private pages: ManualPage[] = [];

  async replaceAll(pages: ManualPage[]): Promise<void> {
    this.pages = structuredClone(pages);
  }

  async list(locale: Locale): Promise<ManualEntry[]> {
    return this.pages
      .filter((page) => page.locale === locale)
      .map(({ slug, section, title }) => ({ slug, section, title }));
  }

  async find(locale: Locale, slug: string): Promise<ManualPage | null> {
    return this.pages.find((page) => page.locale === locale && page.slug === slug) ?? null;
  }
}
