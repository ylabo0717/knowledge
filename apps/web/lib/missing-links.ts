import { LINK_PREVIEW_MAX, NOTE_TITLE_MAX_LENGTH } from '@knowledge/contract';
import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import type { ApiClient } from './api';
import { escapeHtml } from './file-cards';
import { newSearchPath } from './note-display';

const MISSING =
  /<a href="\/notes\/new\?title=([^"]*)" class="wikilink wikilink-missing">([^<]*)<\/a>/g;
const titleOf = (value: string) =>
  new URLSearchParams(`title=${value.replaceAll('&#x27;', "'")}`).get('title') ?? '';

export async function refreshMissingLinks(
  html: string,
  api: Pick<ApiClient['notes'], 'titleCandidates'>,
  t: Words<'BodyCards'>,
  locale: Locale,
) {
  if (!html.includes('wikilink-missing')) return html;
  const titles = new Set<string>();
  for (const match of html.matchAll(MISSING)) {
    const title = titleOf(match[1] ?? '');
    if (title && title.length <= NOTE_TITLE_MAX_LENGTH) titles.add(title);
    if (titles.size === LINK_PREVIEW_MAX) break;
  }
  const result = titles.size
    ? await api.titleCandidates({ titles: [...titles] }).catch(() => null)
    : null;
  const byTitle = new Map<string, NonNullable<typeof result>['notes']>();
  for (const note of result?.notes ?? []) {
    const group = byTitle.get(note.title);
    if (group) group.push(note);
    else byTitle.set(note.title, [note]);
  }
  return html.replace(MISSING, (_, value: string, label: string) => {
    const title = titleOf(value);
    const search = `<a class="link-check" lang="${locale}" href="${escapeHtml(newSearchPath(title))}">${escapeHtml(t('searchTitle', { name: title }))}</a>`;
    if (!title || title.length > NOTE_TITLE_MAX_LENGTH) return label + search;
    if (!result || !titles.has(title)) {
      // サーバーから届いた直後の操作を取りこぼさないよう、ReadingBody がクリックを受け取れるまで無効にする。
      const check = `<button type="button" class="check-title" disabled data-title="${escapeHtml(title)}" aria-label="${escapeHtml(t('checkTitle', { name: title }))}">${escapeHtml(t('check'))}</button>`;
      return `${label}<span class="link-check" lang="${locale}">${check}${search}</span>`;
    }
    const notes = byTitle.get(title) ?? [];
    const first = notes[0];
    if (!first)
      return `<a href="/notes/new?title=${encodeURIComponent(title)}" class="wikilink wikilink-missing">${label}<span class="link-check" lang="${locale}">${escapeHtml(t('createNote'))}</span></a>`;
    if (notes.length === 1)
      return `<a href="/notes/${escapeHtml(first.id)}" class="wikilink">${label}</a>`;
    const choices = notes
      .slice(0, LINK_PREVIEW_MAX)
      .map(
        (note) =>
          `<a href="/notes/${escapeHtml(note.id)}" aria-label="${escapeHtml(title)} #${note.number}">#${note.number}</a>`,
      );
    return `${label}<span class="link-check" lang="${locale}">${escapeHtml(t('matchingTitles'))} ${choices.join(' ')} ${search}</span>`;
  });
}
