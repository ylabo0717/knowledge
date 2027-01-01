import { expect, it, vi } from 'vitest';
import { jaBodyWords } from '../../i18n/testing';
import { renderPreview } from './render-preview';

const url = 'https://a.example.com/';
const slot = `<p class="link-card-slot"><a href="${url}">${url}</a></p>`;
const linkCards = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({
  browserApi: {
    preview: async () => ({ html: slot, mentions: [] }),
    notes: { linkCards },
  },
}));

const shownIn = async (sourceId?: string) => {
  const t = Object.assign(() => '', {}) as unknown as Parameters<typeof renderPreview>[2];
  const result = await renderPreview(url, jaBodyWords, t, () => '', { sourceId });
  return result.kind === 'shown' ? result.value.html : result.message;
};

it('外のサイトのリンクは、書いているノートで読んであるものだけをカードにする。まだ公開していないノートでは取りに行かない', async () => {
  linkCards.mockResolvedValue({
    cards: [{ url, title: 'A の題', description: null, image: null }],
  });
  expect(await shownIn()).toBe(slot);
  expect(linkCards).not.toHaveBeenCalled();

  expect(await shownIn('n-1')).toContain('A の題');
  expect(linkCards).toHaveBeenCalledWith({ id: 'n-1' });
});
