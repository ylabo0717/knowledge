// @vitest-environment jsdom
import { renderNote } from '@knowledge/markdown';
import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import type { AttachmentDetail } from './api';
import { readBodyText } from './body-quote';
import {
  FILE_CARD_MAX,
  fileCardIds,
  fillFileCards,
  formatBytes,
  hasNumberedFiles,
  viewerPages,
  withFileCards,
} from './file-cards';

const t = wordsIn('BodyCards');

const a = '0190c3a2-1111-7000-8000-00000000000a';
const b = '0190c3a2-1111-7000-8000-00000000000b';
const pathOf = (id: string, name = '%E8%B3%87%E6%96%99.pdf') => `/files/${id}/${name}`;
/** packages/markdown が公開時に書く、ファイルのカードの印 */
const slot = (id: string, text = '資料.pdf', name?: string) =>
  `<p class="file-card-slot"><a href="${pathOf(id, name)}">${text}</a></p>`;

/** packages/markdown が公開時に書く、本文の中に表示するファイルの印 */
const embed = (id: string, text = '資料.pdf', name?: string) =>
  `<p class="file-embed-slot"><a href="${pathOf(id, name)}">${text}</a></p>`;

const pdf = (id: string, overrides: Partial<AttachmentDetail> = {}): AttachmentDetail => ({
  id,
  filename: '資料 <案>.pdf',
  contentType: 'application/pdf',
  size: 1536 * 1024,
  url: pathOf(id),
  dimensions: null,
  content: {
    status: 'read',
    hasText: true,
    truncated: false,
    pdf: {
      pageCount: 12,
      coverUrl: `${pathOf(id)}?variant=cover`,
      coverWidth: 480,
      coverHeight: 679,
    },
  },
  preview: null,
  ...overrides,
});

describe('viewerPages', () => {
  const office = (preview: AttachmentDetail['preview']) =>
    pdf(a, { contentType: 'application/msword', url: pathOf(a, 'a.doc'), content: null, preview });

  it('PDF は元のファイルを、Word と PowerPoint は変換した PDF をビューアに渡す', () => {
    expect(viewerPages(pdf(a))).toMatchObject({ pageCount: 12, pdfUrl: pathOf(a) });
    const ready = {
      status: 'ready' as const,
      pageCount: 3,
      pdfUrl: `${pathOf(a, 'a.doc')}?variant=pdf`,
      coverUrl: `${pathOf(a, 'a.doc')}?variant=cover`,
      coverWidth: 480,
      coverHeight: 270,
    };
    expect(viewerPages(office(ready))).toMatchObject({ pageCount: 3, pdfUrl: ready.pdfUrl });
  });

  it('変換を待っているか、変換できなかったファイルは null にする', () => {
    expect(viewerPages(office({ status: 'pending' }))).toBeNull();
    expect(viewerPages(office({ status: 'unavailable' }))).toBeNull();
  });
});

describe('fileCardIds', () => {
  it('本文のカードの印のファイル ID を、重複なく出現順に返す。行内の添付はカードの後に数える', () => {
    const html = `<p><a href="${pathOf(a)}">文中</a></p>${slot(b)}${slot(a)}${slot(b)}`;
    expect(fileCardIds(html)).toEqual([b, a]);
  });

  it('埋め込みの印も、カードの印と合わせて出現順に数える', () => {
    expect(fileCardIds(`${embed(b)}${slot(a)}${slot(b)}`)).toEqual([b, a]);
  });

  it('属性や要素を持つリンクは印と見なさず、そのまま残す（属性の値に書いた印の終わりで切らない）', () => {
    const html =
      `<p class="file-card-slot"><a href="${pathOf(a)}" title="></a></p><img src=x onerror=alert(1)>">x</a></p>` +
      `<p class="file-card-slot"><a href="${pathOf(b)}"><em>draft</em>.pdf</a></p>`;
    expect(fileCardIds(html)).toEqual([]);
    expect(
      fillFileCards(
        html,
        new Map([
          [a, pdf(a)],
          [b, pdf(b)],
        ]),
        t,
        'ja',
      ),
    ).toBe(html);
  });
});

describe('fillFileCards', () => {
  it('同じリンク名と表示サイズでもファイル名で区別できるカードには番号を付けない', () => {
    const html = fillFileCards(
      slot(a, '手順書', 'a.pdf') + slot(b, '手順書', 'b.pdf'),
      new Map([
        [a, pdf(a, { filename: 'a.pdf', size: 12485 })],
        [b, pdf(b, { filename: 'b.pdf', size: 12486 })],
      ]),
      t,
      'ja',
    );
    expect(hasNumberedFiles(html)).toBe(false);
    expect(html).not.toContain('添付');
  });

  it('カードになる CSV の埋め込みは空白だけの名前をファイル名として数え、別名のリンクも同じ番号にする', () => {
    const csv = (id: string) =>
      pdf(id, { filename: 'report.csv', contentType: 'text/csv', content: null, size: 18 });
    const body = document.createElement('div');
    body.innerHTML = fillFileCards(
      embed(a, '  ', 'report.csv') +
        slot(b, 'report.csv', 'report.csv') +
        `参照 <a href="${pathOf(a, 'report.csv')}">別名</a>`,
      new Map([
        [a, csv(a)],
        [b, csv(b)],
      ]),
      t,
      'ja',
    );
    const links = [...body.querySelectorAll('a[download]')];
    expect(links.map((link) => link.textContent.match(/添付\d+/)?.[0])).toEqual([
      '添付1',
      '添付2',
      '添付1',
    ]);
  });

  it('カードには実ファイル名に加えて別名も残し、同じ名前は繰り返さない', async () => {
    const filename = '検査&A.csv';
    const url = pathOf(a, encodeURIComponent(filename));
    const file = pdf(a, { filename, url, contentType: 'text/csv', content: null });
    const { html } = await renderNote(`[集計表 & 随時更新](${url})\n\n[${filename}](${url})`);
    const body = document.createElement('div');
    body.innerHTML = fillFileCards(html, new Map([[a, file]]), t, 'ja');
    const [named, original] = body.querySelectorAll('a');
    expect(named?.textContent).toContain('集計表 & 随時更新');
    expect(named?.textContent).toContain(filename);
    expect(original?.textContent.split(filename)).toHaveLength(2);
  });

  it('読み終えた PDF は、表紙・ファイル名・ページ数・大きさのカードにして、ビューアへ向ける。名前は逃がす', () => {
    expect(fillFileCards(slot(a), new Map([[a, pdf(a)]]), t, 'ja')).toBe(
      `<p class="file-card-slot"><a class="file-card" href="/attachments/${a}">` +
        `<img class="file-card-cover" src="${pathOf(a)}?variant=cover" alt="" width="480" height="679" loading="lazy">` +
        '<span class="file-card-text"><span class="file-card-name">資料 &lt;案&gt;.pdf</span><span class="file-card-label">資料.pdf</span>' +
        '<span class="file-card-meta" lang="ja">PDF · 12 ページ · 1.5 MB · 閲覧</span></span></a></p>',
    );
  });

  it('まだ読んでいない PDF と Office・テキストは、種類と大きさのカードにして、ダウンロードへ向ける', () => {
    const excel: AttachmentDetail = {
      ...pdf(b),
      filename: '予算.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: 900,
      url: pathOf(b, 'x.xlsx'),
      content: null,
    };
    const html = fillFileCards(
      `${slot(a)}${slot(b, '予算.xlsx', 'x.xlsx')}`,
      new Map([
        [a, pdf(a, { content: { status: 'pending' } })],
        [b, excel],
      ]),
      t,
      'ja',
    );
    expect(html).toBe(
      `<p class="file-card-slot"><a class="file-card" href="${pathOf(a)}" download>` +
        '<span class="file-card-text"><span class="file-card-name">資料 &lt;案&gt;.pdf</span><span class="file-card-label">資料.pdf</span>' +
        '<span class="file-card-meta" lang="ja">PDF · 1.5 MB · 文字を読み取り中 · ダウンロード</span></span></a></p>' +
        `<p class="file-card-slot"><a class="file-card" href="${pathOf(b, 'x.xlsx')}" download>` +
        '<span class="file-card-text"><span class="file-card-name">予算.xlsx</span>' +
        '<span class="file-card-meta" lang="ja">Excel · 900 B · ダウンロード</span></span></a></p>',
    );
  });

  it('Office・テキストのカードは、中身を読んでいるか・読めたかで変えない（PDF の「文字を読み取り中」などを出さない）', () => {
    const word = (content: AttachmentDetail['content']) =>
      fillFileCards(
        slot(b, '手順.docx', 'x.docx'),
        new Map([
          [
            b,
            {
              ...pdf(b),
              filename: '手順.docx',
              contentType:
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              size: 900,
              url: pathOf(b, 'x.docx'),
              content,
            },
          ],
        ]),
        t,
        'ja',
      );
    const plain = word({ status: 'pending' });
    expect(plain).toContain('lang="ja">Word · 900 B · ダウンロード</span>');
    expect(word({ status: 'unreadable' })).toBe(plain);
    const read = { status: 'read', hasText: false, truncated: false, pdf: null } as const;
    expect(word(read)).toBe(plain);
  });

  it('PDF に変換し終えた Word と PowerPoint は、表紙とページ数を出してビューアへ向け、まだか変換できなければ、わけを添えてダウンロードへ向ける', () => {
    const url = pathOf(a, 'x.pptx');
    const slides = (preview: AttachmentDetail['preview']): AttachmentDetail => ({
      ...pdf(a),
      filename: '発表.pptx',
      contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      url,
      content: null,
      preview,
    });
    const card = (preview: AttachmentDetail['preview']) =>
      fillFileCards(slot(a, '発表', 'x.pptx'), new Map([[a, slides(preview)]]), t, 'ja');
    expect(
      card({
        status: 'ready',
        pdfUrl: `${url}?variant=pdf`,
        pageCount: 3,
        coverUrl: `${url}?variant=cover`,
        coverWidth: 480,
        coverHeight: 270,
      }),
    ).toBe(
      `<p class="file-card-slot"><a class="file-card" href="/attachments/${a}">` +
        `<img class="file-card-cover" src="${url}?variant=cover" alt="" width="480" height="270" loading="lazy">` +
        '<span class="file-card-text"><span class="file-card-name">発表.pptx</span><span class="file-card-label">発表</span>' +
        '<span class="file-card-meta" lang="ja">PowerPoint · 3 ページ · 1.5 MB · 閲覧</span></span></a></p>',
    );
    for (const [status, why] of [
      ['pending', 'プレビューを準備中'],
      ['unavailable', 'プレビューできません'],
    ] as const) {
      expect(card({ status })).toBe(
        `<p class="file-card-slot"><a class="file-card" href="${url}" download>` +
          '<span class="file-card-text"><span class="file-card-name">発表.pptx</span><span class="file-card-label">発表</span>' +
          `<span class="file-card-meta" lang="ja">PowerPoint · 1.5 MB · ${why} · ダウンロード</span></span></a></p>`,
      );
    }
  });

  it('HTML は、このサービスのオリジンを持たせない枠でその場に表示し、大きく見るビューアとダウンロードへのリンクを添える', () => {
    const report: AttachmentDetail = {
      ...pdf(a),
      filename: '報告 "案".html',
      contentType: 'text/html',
      size: 2048,
      url: pathOf(a, 'report.html'),
      content: null,
    };
    const inline = document.createElement('div');
    inline.innerHTML = fillFileCards(
      `参照 <a href="${report.url}">報告</a>`,
      new Map([[a, report]]),
      t,
      'ja',
    );
    expect(inline.querySelector('a')?.getAttribute('href')).toBe(`/attachments/${a}`);
    expect(inline.querySelector('[download]')).toBeNull();
    expect(inline.textContent).toBe('参照 報告（2.0 KB · 閲覧）');
    expect(fillFileCards(slot(a, '報告', 'report.html'), new Map([[a, report]]), t, 'ja')).toBe(
      `<div class="file-embed html-embed"><iframe class="html-embed-frame" src="/html/${a}" ` +
        'sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" title="報告 · 報告 &quot;案&quot;.html" loading="lazy"></iframe>' +
        '<p class="embed-meta"><span class="embed-label">報告</span><span class="embed-name">報告 &quot;案&quot;.html</span><span lang="ja">HTML · 2.0 KB</span>' +
        `<a href="/attachments/${a}" lang="ja">大きく表示</a><a href="${pathOf(a, 'report.html')}" download lang="ja">ダウンロード</a></p></div>`,
    );
  });

  it('PDF のカードには、文字を検索できないわけ（文字なし・読み取れない・読み取り中）を添える', () => {
    const meta = (detail: AttachmentDetail) =>
      fillFileCards(slot(a), new Map([[a, detail]]), t, 'ja').match(
        /<span class="file-card-meta" lang="ja">([^<]*)<\/span>/,
      )?.[1];
    const read = pdf(a);
    if (read.content?.status !== 'read') throw new Error('読み終えた PDF のはず');
    expect(meta(pdf(a, { content: { ...read.content, hasText: false } }))).toBe(
      'PDF · 12 ページ · 1.5 MB · 文字なし（画像だけ） · 閲覧',
    );
    expect(meta(pdf(a, { content: { status: 'unreadable' } }))).toBe(
      'PDF · 1.5 MB · 文字を読み取れません · ダウンロード',
    );
    expect(meta(pdf(a, { content: { status: 'pending' } }))).toBe(
      'PDF · 1.5 MB · 文字を読み取り中 · ダウンロード',
    );
  });

  it('読めなかったファイルの印は、リンクのまま残す', () => {
    expect(fillFileCards(slot(a), new Map(), t, 'ja')).toBe(slot(a));
  });
});

describe('埋め込みの印', () => {
  const fill = (html: string, ...files: AttachmentDetail[]) =>
    fillFileCards(html, new Map(files.map((file) => [file.id, file])), t, 'ja');

  it('1 ページの資料にはほかのページを印刷する案内を出さない', () => {
    const file = pdf(a);
    if (file.content?.status !== 'read' || !file.content.pdf) throw new Error('PDF が必要');
    const html = fill(embed(a), {
      ...file,
      content: { ...file.content, pdf: { ...file.content.pdf, pageCount: 1 } },
    });
    expect(html).toContain('1 ページ');
    expect(html).not.toContain('ほかのページを印刷');
  });

  it('読み終えた PDF は、1 ページ目の縦横で場所を空けたスライドの枠にする。名前は逃がす', () => {
    expect(fill(embed(a, '資料 &#x3C;案>.pdf'), pdf(a))).toBe(
      `<div class="file-embed slides" data-src="${pathOf(a)}" role="group" aria-label="資料 &lt;案&gt;.pdf" data-pdf="${pathOf(a)}" data-pages="12">` +
        '<div class="slides-stage" style="aspect-ratio:480/679" tabindex="-1">' +
        `<img class="slides-cover" src="${pathOf(a)}?variant=cover" alt="" width="480" height="679" loading="lazy"></div>` +
        '<div class="slides-controls"></div>' +
        '<p class="embed-meta"><span class="embed-name">資料 &lt;案&gt;.pdf</span><span lang="ja">PDF · 12 ページ · 1.5 MB</span>' +
        `<a href="/attachments/${a}" lang="ja">大きく表示</a><a href="${pathOf(a)}" download lang="ja">ダウンロード</a></p>` +
        '<p class="embed-meta print:hidden" lang="ja">ノートを印刷すると、資料の表紙だけが載ります。ほかのページを印刷するには、資料をダウンロードしてページを指定してください。</p></div>',
    );
  });

  it('同名資料の表示名を読み上げ名にも含め、引用符を属性として解釈しない', () => {
    const place = document.createElement('div');
    place.innerHTML = fill(embed(a, '青版" title="別名') + embed(b, '水色版'), pdf(a), pdf(b));
    expect(
      [...place.querySelectorAll('.slides')].map((el) => [
        el.getAttribute('aria-label'),
        el.querySelector('.embed-label')?.textContent,
        el.querySelector('.embed-name')?.textContent,
      ]),
    ).toEqual(
      ['青版" title="別名', '水色版'].map((name) => [
        `${name} · 資料 <案>.pdf`,
        name,
        '資料 <案>.pdf',
      ]),
    );
    expect(place.querySelector('[title]')).toBeNull();
  });

  it('変換し終えた Word と PowerPoint は、変換した PDF をめくり、ダウンロードは元のファイルへ向ける', () => {
    const url = pathOf(a, 'x.pptx');
    const html = fill(
      embed(a, '発表', 'x.pptx'),
      pdf(a, {
        filename: '発表.pptx',
        contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        url,
        content: null,
        preview: {
          status: 'ready',
          pdfUrl: `${url}?variant=pdf`,
          pageCount: 3,
          coverUrl: `${url}?variant=cover`,
          coverWidth: 480,
          coverHeight: 270,
        },
      }),
    );
    expect(html).toContain(`data-pdf="${url}?variant=pdf" data-pages="3"`);
    expect(html).toContain('PowerPoint · 3 ページ · 1.5 MB');
    expect(html).toContain(`<a href="${url}" download`);
  });

  it('まだ読んでいない・読み取れない PDF と、埋め込めない種類は、同じファイルのカードと同じに出す', () => {
    for (const file of [
      pdf(a, { content: { status: 'pending' } }),
      pdf(a, { content: { status: 'unreadable' } }),
      pdf(a, { contentType: 'application/msword', content: null, preview: { status: 'pending' } }),
      pdf(a, {
        contentType: 'application/msword',
        content: null,
        preview: { status: 'unavailable' },
      }),
      pdf(a, { contentType: 'application/zip', content: null }),
    ]) {
      const card = fill(slot(a), file);
      expect(card).toContain('class="file-card"');
      expect(fill(embed(a), file)).toBe(card);
    }
  });

  it('HTML は、カードの書き方と同じくその場に表示し、画像の書き方で書いたことだけを残す', () => {
    const file = pdf(a, { contentType: 'text/html', content: null });
    expect(fill(embed(a), file)).toContain('<iframe class="html-embed-frame"');
    expect(fill(embed(a), file).replace(` data-src="${pathOf(a)}"`, '')).toBe(fill(slot(a), file));
  });

  it('動画は、画像の書き方なら、縦横で場所を空けて自動では再生しない動画に、リンクだけの行ならカードにする', () => {
    const name = '%E6%93%8D%E4%BD%9C.mp4';
    const file = pdf(a, {
      filename: '操作 <"1">.mp4',
      contentType: 'video/mp4',
      content: null,
      url: pathOf(a, name),
      dimensions: { width: 1080, height: 1920 },
    });
    const place = document.createElement('div');
    place.innerHTML = fill(embed(a, '操作', name), file);
    const video = place.querySelector('video');
    expect(video?.getAttribute('src')).toBe(pathOf(a, name));
    expect(video?.getAttribute('aria-label')).toBe('操作 · 操作 <"1">.mp4');
    expect(video?.controls).toBe(true);
    expect(video?.autoplay).toBe(false);
    expect(video?.style.aspectRatio).toBe('1080 / 1920');
    expect(place.querySelector('.embed-meta')?.textContent).toBe(
      '操作操作 <"1">.mp4動画 · 1.5 MBダウンロード',
    );
    // 再生できないときに替えるカードは、替えるまで出さない
    expect(place.querySelector('a.file-card')).toBeNull();
    const card = place.querySelector('template')?.content.querySelector('a.file-card');
    expect(card?.textContent).toBe('操作 <"1">.mp4操作動画 · 1.5 MB · ダウンロード');
    expect(fill(slot(a, '操作', name), file)).toContain('class="file-card"');

    const unknown = fill(embed(a, '操作', name), { ...file, dimensions: null });
    expect(unknown).toContain('aspect-ratio:1280/720');
  });

  it('画像でない名前を付けて書いた、ほかの人の画像は、画像として出す。説明の " で属性を足せない', async () => {
    const file = pdf(a, { contentType: 'image/png', content: null, url: pathOf(a, 'x.png') });
    // 印は、公開時の変換が実際に書くもので確かめる（文字の中の " は逃がさずに書く）
    const { html } = await renderNote(`![x" onload="alert(1) <b> &](${pathOf(a, 'x.dat')})`);
    expect(html).toContain('x" onload="alert(1)');
    const place = document.createElement('div');
    place.innerHTML = fill(html, file);
    const image = place.querySelector('img');
    expect(image?.getAttributeNames()).toEqual(['src', 'alt']);
    expect(image?.getAttribute('src')).toBe(pathOf(a, 'x.dat'));
    expect(image?.alt).toBe('x" onload="alert(1) <b> &');
  });

  it('読めなかったファイルの印は、リンクのまま残す', () => {
    expect(fill(embed(a))).toBe(embed(a));
  });
});

describe('withFileCards', () => {
  it('行内とカードで同名の PDF の表示サイズが丸めで重なると、同じリンク先には同じ番号を添える', async () => {
    const { html } = await renderNote(
      `参照 [資料.pdf](${pathOf(a)})\n\n[資料.pdf](${pathOf(b)})\n\n[資料.pdf](${pathOf(a)})`,
    );
    const body = document.createElement('div');
    body.innerHTML = await withFileCards(
      html,
      async (id) => pdf(id, { filename: '資料.pdf', size: id === a ? 12485 : 12486 }),
      t,
      'ja',
    );
    expect(hasNumberedFiles(body.innerHTML)).toBe(true);
    const links = [...body.querySelectorAll('a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      `/attachments/${a}`,
      `/attachments/${b}`,
      `/attachments/${a}`,
    ]);
    expect(links.map((link) => link.textContent.match(/添付\d+/)?.[0])).toEqual([
      '添付1',
      '添付2',
      '添付1',
    ]);
    for (const link of links) expect(link.textContent).toContain('12.2 KB · 閲覧');
  });

  it('同じ大きさの CSV はリンク名が重なるときだけ番号を添え、ダウンロード先を保つ', async () => {
    const report = (id: string) => pathOf(id, 'report.csv');
    const links = async (second: string, label: string) => {
      const { html } = await renderNote(`[報告](${report(a)}) と [${label}](${report(second)})`);
      const body = document.createElement('div');
      body.innerHTML = await withFileCards(
        html,
        async (id) =>
          pdf(id, { filename: 'report.csv', contentType: 'text/csv', content: null, size: 18 }),
        t,
        'ja',
      );
      return [...body.querySelectorAll('a[download]')].map((link) => [
        link.getAttribute('href'),
        link.textContent,
      ]);
    };
    expect(await links(b, '報告')).toEqual([
      [report(a), '報告（添付1 · 18 B · ダウンロード）'],
      [report(b), '報告（添付2 · 18 B · ダウンロード）'],
    ]);
    expect(await links(b, '改訂版')).toEqual([
      [report(a), '報告（18 B · ダウンロード）'],
      [report(b), '改訂版（18 B · ダウンロード）'],
    ]);
    expect(await links(a, '報告')).toEqual(
      Array(2).fill([report(a), '報告（18 B · ダウンロード）']),
    );
  });

  it('行内の同名の資料を大きさで見分け、単独のカードと同じく閲覧できる。引用には補足を含めない', async () => {
    const { html } = await renderNote(
      `比較 [資料.pdf](${pathOf(a)})\n[資料.pdf](${pathOf(b)})\n\n[資料.pdf](${pathOf(a)})`,
    );
    const body = document.createElement('div');
    body.innerHTML = html;
    const original = readBodyText(body).text;
    body.innerHTML = await withFileCards(
      html,
      async (id) => pdf(id, { size: id === a ? 16384 : 14131 }),
      t,
      'ja',
    );
    expect(hasNumberedFiles(body.innerHTML)).toBe(false);
    const links = [...body.querySelectorAll('a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      `/attachments/${a}`,
      `/attachments/${b}`,
      `/attachments/${a}`,
    ]);
    expect(links[0]?.textContent).toContain('資料.pdf（16.0 KB · 閲覧）');
    expect(links[1]?.textContent).toContain('資料.pdf（13.8 KB · 閲覧）');
    expect(links[2]?.textContent).toContain('閲覧');
    expect(body.querySelector('[download]')).toBeNull();
    expect(readBodyText(body).text).toBe(original);
  });

  it('行内で閲覧できない資料はダウンロードと明示し、取得できない資料は元のリンクを残す', async () => {
    const { html } = await renderNote(`[案 & 控え](${pathOf(a)}) と [別紙](${pathOf(b)})`);
    const body = document.createElement('div');
    body.innerHTML = await withFileCards(
      html,
      async (id) => (id === a ? pdf(a, { content: null }) : null),
      t,
      'ja',
    );
    expect(body.querySelector('a[download]')?.getAttribute('href')).toBe(pathOf(a));
    expect(body.textContent).toBe('案 & 控え（1.5 MB · ダウンロード） と 別紙');
  });

  it(`先頭の ${FILE_CARD_MAX} 件だけを取り、取れなかったものと失敗したものはリンクのまま残す`, async () => {
    const ids = Array.from(
      { length: FILE_CARD_MAX + 1 },
      (_, i) => `0190c3a2-1111-7000-8000-${String(i).padStart(12, '0')}`,
    );
    const asked: string[] = [];
    const html = await withFileCards(
      ids.map((id) => slot(id)).join(''),
      async (id) => {
        asked.push(id);
        if (id === ids[0]) throw new Error('通信の失敗');
        return id === ids[1] ? pdf(id) : null;
      },
      t,
      'ja',
    );
    expect(asked).toEqual(ids.slice(0, FILE_CARD_MAX));
    expect(html.match(/class="file-card"/g)).toHaveLength(1);
    expect(html).toContain(slot(ids[0] ?? ''));
  });
});

describe('formatBytes', () => {
  it('1024 ごとに単位を上げ、小数 1 桁で書く', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(100 * 1024 * 1024)).toBe('100.0 MB');
    expect(formatBytes(1048575)).toBe('1.0 MB');
    expect(formatBytes(1048524)).toBe('1023.9 KB');
  });
});

it('本文の埋め込み、カード、行内リンクはどれも資料を開いたノートを保つ', () => {
  const html = `${embed(a) + slot(a)}<p>参照 <a href="${pathOf(a)}">資料</a></p>`;
  for (const source of [a, b]) {
    document.body.innerHTML = fillFileCards(html, new Map([[a, pdf(a)]]), t, 'ja', source);
    const links = [...document.querySelectorAll('a[href^="/attachments/"]')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual(
      Array(3).fill(`/attachments/${a}?source=${source}`),
    );
    expect(document.querySelector('a[download]')?.getAttribute('href')).toBe(pathOf(a));
  }
});
