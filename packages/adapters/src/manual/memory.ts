import {
  type Locale,
  type ManualEntry,
  type ManualPage,
  type ManualRepository,
  matchesSearch,
  type SearchableManualPage,
  type TextSearch,
} from '@knowledge/core';

/** テスト用 */
export class MemoryManualRepository implements ManualRepository {
  private pages: SearchableManualPage[] = [];

  async replaceAll(pages: SearchableManualPage[]): Promise<void> {
    this.pages = structuredClone(pages);
  }

  async list(
    locale: Locale,
    { terms = [], wholeIdentifiers }: TextSearch = {},
  ): Promise<ManualEntry[]> {
    const matches = ({ title, searchText }: SearchableManualPage, target: 'any' | 'title') =>
      matchesSearch(
        { title, body: searchText, tags: [], attachments: [] },
        { terms, target, wholeIdentifiers },
      );
    return this.pages
      .filter((page) => page.locale === locale && matches(page, 'any'))
      .toSorted((a, b) => Number(matches(b, 'title')) - Number(matches(a, 'title')))
      .map(({ slug, section, title }) => ({ slug, section, title }));
  }

  async find(locale: Locale, slug: string): Promise<ManualPage | null> {
    const found = this.pages.find((page) => page.locale === locale && page.slug === slug);
    if (found === undefined) return null;
    const { searchText: _, ...page } = found;
    return page;
  }
}
