import {
  type Locale,
  type ManualEntry,
  type ManualPage,
  type ManualRepository,
  matchesSearch,
} from '@knowledge/core';

/** テスト用 */
export class MemoryManualRepository implements ManualRepository {
  private pages: ManualPage[] = [];

  async replaceAll(pages: ManualPage[]): Promise<void> {
    this.pages = structuredClone(pages);
  }

  async list(locale: Locale, terms: readonly string[] = []): Promise<ManualEntry[]> {
    const matches = ({ title, markdown }: ManualPage, target: 'any' | 'title') =>
      matchesSearch({ title, body: markdown, tags: [], attachments: [] }, { terms, target });
    return this.pages
      .filter((page) => page.locale === locale && matches(page, 'any'))
      .toSorted((a, b) => Number(matches(b, 'title')) - Number(matches(a, 'title')))
      .map(({ slug, section, title }) => ({ slug, section, title }));
  }

  async find(locale: Locale, slug: string): Promise<ManualPage | null> {
    return this.pages.find((page) => page.locale === locale && page.slug === slug) ?? null;
  }
}
