import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { quoteHtml } from './revisions.js';

const links = {
  解決済み:
    '<a class="wikilink wikilink-title" href="/notes/hidden">控え</a><span class="link-preview-slot" data-note-id="hidden"></span>',
  未作成: '<a class="wikilink wikilink-missing" href="/notes/new?title=控え">控え</a>',
  読めない: '<span class="wikilink-unavailable">控え</span>',
  曖昧: '<span class="wikilink-ambiguous">控え</span>',
  文字: '控え',
};
oracleProperty({
  id: 'quote-html',
  owns: ['src/revisions.ts#quoteHtml'],
  law: {
    statement:
      '引用用のHTMLは公開時の見出し、表と取り消した値を残し、内部リンクの解決先や解決できたかどうかを示さない。',
    authority: 'GitHub #352 Q04・Q05 と SECURITY.md の非公開ノートの保護',
    limits:
      '公開時に題のリンクを解決できた場合とできなかった場合、同じ題が複数ある場合、下見の印、脚注、添付、列の結合を比較。',
  },
  histories: Object.entries(links).flatMap(([kind, content]) =>
    [true, false].flatMap((merged) =>
      [true, false].map((deleted) => ({ kind, content, merged, deleted })),
    ),
  ),
  label: ({ kind, merged, deleted }) =>
    [kind, merged ? '結合' : '単独', deleted ? '取消' : '通常'].join('・'),
  model: ({ merged, deleted }) =>
    `<h2>控え</h2><table><thead><tr><th>単価</th></tr></thead><tbody><tr><td${merged ? ' colspan="2" rowspan="2"' : ''}>${deleted ? '<del>123</del>' : '123'}</td></tr></tbody></table><img>`,
  driver: ({ content, merged, deleted }, observe) => {
    const value = deleted ? '<del>123</del>' : '123';
    const span = merged ? 'colspan="2" rowspan="2"' : '';
    const html = `<h2 id="hidden">${content}</h2><table><thead><tr><th>単価</th></tr></thead><tbody><tr><td ${span}>${value}<a data-footnote-ref href="#hidden">1</a></td></tr></tbody></table><img src="/files/hidden" alt="hidden">`;
    let result: string;
    try {
      result = quoteHtml(html);
    } catch (error) {
      result = String(error);
    }
    observe('引用', result);
  },
  check: (_, trace, expected) => differs('引用', '文字と構造', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'リンクの解決先が残る',
      history: { enumerated: '解決済み・単独・取消' },
      law: '文字と構造',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: String(o.value).replace('控え', '<a href="/notes/hidden">控え</a>'),
        })),
    },
  ],
});
