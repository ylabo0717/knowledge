// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { type AutosaveEvent, initialAutosave } from '../../lib/autosave';
import { note } from '../../lib/testing/autosave-scenario';
import { type PreviewResult, PublishControl } from './publish-dialog';

const get = vi.hoisted(() => vi.fn());
const linkPreviews = vi.hoisted(() => vi.fn());
const getDraftRelations = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('../usage-recorders', () => ({ PublishCheckUsage: () => null }));
vi.mock('../../lib/api', () => ({
  browserApi: { notes: { get, linkPreviews, getDraftRelations } },
}));

const id = '018f305a-5484-7ff4-8f03-7d27d846bb95';
const self = '018f305a-5484-7ff4-8f03-7d27d846bb96';
const markdown = `## 費用\n\n[[見積参照]] [別紙](/notes/${id}) [自身](/notes/${self})`;

const press = (name: string) =>
  act(async () => {
    const button = [...document.querySelectorAll('button')].find((b) => b.textContent === name);
    if (!button) throw new Error(name);
    button.click();
  });

oracleProperty({
  id: 'publish-link-check',
  owns: [
    'app/notes/publish-dialog.tsx#Confirming',
    'app/notes/publish-dialog.tsx#usePreview',
    'lib/use-check.ts#useCheck',
    'app/notes/publish-dialog.tsx#Settings',
  ],
  law: {
    statement:
      'いまの原稿の変換とリンク先の確認が済むまで送らない。失敗したら再試行でき、前の応答では確定できない。',
    authority: 'GitHub #350 P21',
    limits:
      '初回公開。本文なし、または同名の候補、別のノートと自分自身へのリンク。確認中に原稿の差し替えか再試行が1回、またはリンク照会中に非公開を経て全員に戻す。',
  },
  histories: [
    { stage: 'リンク', move: '公開先変更' },
    { stage: '本文なし', move: '完了' },
    ...['変換', 'リンク'].flatMap((stage) =>
      ['完了', '失敗', '期限切れ', '差し替え'].map((move) => ({ stage, move })),
    ),
  ],
  label: ({ stage, move }) => stage + move,
  model: ({ stage, move }) =>
    stage === '本文なし'
      ? {
          失敗の案内: null,
          変換数: 0,
          送信数: [1],
          原稿: '',
          言語: null,
          題の候補: false,
          空の案内: true,
          同名: false,
          開けない: false,
          やめられる: true,
          照会: [],
          確認中: [false],
          残ったタイマー数: 0,
        }
      : {
          失敗の案内:
            move === '失敗' && stage === '変換'
              ? '変換失敗'
              : move === '失敗' || move === '期限切れ'
                ? '本文とリンク先を確認できませんでした。'
                : null,
          変換数: move === '差し替え' || (stage === '変換' && move !== '完了') ? 2 : 1,
          照会: stage === 'リンク' && move !== '完了' ? [[id], [id]] : [[id]],
          確認中: move === '完了' ? [true, false] : [true, move === '差し替え', true, false],
          残ったタイマー数: 0,
          送信数: move === '完了' ? [0, 1] : [0, 0, 0, 1],
          原稿: move === '差し替え' ? `改訂 ${markdown}` : markdown,
          言語: 'ja',
          題の候補: move === '公開先変更',
          空の案内: false,
          同名: true,
          開けない: true,
          やめられる: true,
        },
  driver: async ({ stage, move }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    let result: unknown;
    try {
      const waiting: ((ok: boolean) => void)[] = [];
      const wait = () => new Promise<boolean>((resolve) => waiting.push(resolve));
      const answer = async (ok: boolean, index = 0) =>
        act(async () => {
          waiting.splice(index, 1)[0]?.(ok);
        });
      let conversions = 0;
      const renderPreview = async (body: string): Promise<PreviewResult> => {
        conversions++;
        if (stage === '変換' && !(await wait()))
          return { kind: 'failed', message: '変換失敗', tooComplex: false };
        const html =
          body.slice(0, body.indexOf('[')).replace('## 費用', '<h2>費用</h2>') +
          `<span class="wikilink-ambiguous">見積参照</span><a href="/notes/${id}">別紙</a><a href="/notes/${self}">自身</a>`;
        return { kind: 'shown', value: { html, converted: html, mentions: [] } };
      };
      linkPreviews.mockReset().mockImplementation(async () => {
        if (stage === 'リンク' && !(await wait())) throw new Error('offline');
        return { notes: [] };
      });
      const sent: string[] = [];
      const show = (body: string) =>
        act(async () =>
          root.render(
            <WithMessages>
              <PublishControl
                state={initialAutosave({
                  ...note(1, body),
                  id: self,
                  title: move === '公開先変更' ? '' : '題',
                })}
                coEditing={false}
                attachments={{ uploading: 0, failed: 0 }}
                onShowFailed={() => {}}
                onDescribe={() => null}
                renderPreview={renderPreview}
                fire={(event) => {
                  if (event.type === 'publish') sent.push(event.confirmed.draft.markdown);
                }}
              />
            </WithMessages>,
          ),
        );
      let failure: string | null = null;
      const counts: number[] = [];
      const pending: boolean[] = [];
      const confirm = async (privateOnly = false) => {
        pending.push(
          !!document.querySelector('[role=dialog]')?.textContent.includes('本文とリンク先を確認中'),
        );
        if (!privateOnly) await press('全員に公開');
        counts.push(sent.length);
      };
      await show(stage === '本文なし' ? '' : markdown);
      await press('公開設定へ');
      if (stage !== '本文なし') await confirm();
      if (move !== '完了') {
        if (move === '公開先変更') {
          for (const label of ['非公開', '公開']) {
            await act(async () => {
              const choice = [...document.querySelectorAll('[role=radio]')].find((item) =>
                item.closest('label')?.textContent?.startsWith(label),
              );
              choice?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            });
            if (label === '非公開') await confirm(true);
          }
          await answer(true);
        } else if (move === '差し替え') {
          await show(`改訂 ${markdown}`);
          await confirm();
          await press('最新の内容を確認');
        } else {
          if (move === '失敗') await answer(false);
          else
            await act(async () => {
              vi.advanceTimersByTime(30_000);
            });
          await confirm();
          failure = document.querySelector('[role=dialog] [role=alert] p')?.textContent ?? null;
          await press('本文を再確認');
        }
        if (move === '期限切れ') await answer(true);
        await confirm();
      }
      await answer(true, move === '差し替え' ? 1 : 0);
      if (move === '差し替え') await answer(true);
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      const text = document.querySelector('[role=dialog]')?.textContent;
      const cancelable = [...document.querySelectorAll('[role=dialog] button')].some(
        (b) => b.textContent === 'キャンセル',
      );
      await confirm();
      result = {
        失敗の案内: failure,
        変換数: conversions,
        送信数: counts,
        照会: linkPreviews.mock.calls.map(([request]) => request.ids),
        確認中: pending,
        残ったタイマー数: vi.getTimerCount(),
        原稿: sent[0],
        言語: document.querySelector('[role=dialog] .note-body')?.getAttribute('lang') ?? null,
        題の候補: text?.includes('「費用」をタイトルにする'),
        空の案内: text?.includes('本文は空です。'),
        同名: text?.includes('見積参照のリンク先を選んでください'),
        開けない: text?.includes('開けない人がいるリンクが 1 件'),
        やめられる: cancelable,
      };
    } catch (error) {
      result = { 例外: String(error) };
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
    observe('確認', result);
  },
  check: (_, trace, expected) => differs('確認', '公開の順番', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '古い応答で公開',
      history: { enumerated: 'リンク差し替え' },
      law: '公開の順番',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 送信数: [0, 0, 1, 2] } })),
    },
  ],
});

oracleProperty({
  id: 'publish-outdated',
  owns: ['app/notes/publish-dialog.tsx#Confirming', 'app/notes/publish-dialog.tsx#readPublication'],
  law: {
    statement:
      '公開を確定したとき、印を外すなら確認画面を開いたときの案内先を送り、印を残すなら送らない。失敗後は最新の案内を残す状態に戻す。',
    authority: '#461、公開の確定後に他の操作の案内先を消さない。',
    limits: '変更のある公開済みノート。保存先の照合は別に検査する。',
  },
  histories: [null, id].flatMap((successor) =>
    [false, true].map((clear) => ({ successor, clear })),
  ),
  label: ({ successor, clear }) => (successor ? 'あり' : 'なし') + (clear ? '解除' : '維持'),
  model: ({ successor, clear }) => [
    { clear, link: clear ? successor : null },
    'true',
    { clear: true, link: self },
  ],
  driver: async ({ successor, clear }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const sent: unknown[] = [];
    const fire = (event: AutosaveEvent) => {
      if (event.type === 'publish')
        sent.push({
          clear: event.clearOutdated,
          link: event.expectedSuccessorId ?? null,
        });
    };
    try {
      get.mockResolvedValue({
        ...note(1, '旧'),
        revision: 1,
        status: 'outdated',
        successor: successor ? { id: successor } : null,
      });
      const show = (failed = false) =>
        act(async () =>
          root.render(
            <WithMessages>
              <PublishControl
                state={{
                  ...initialAutosave({ ...note(2, '改訂'), publishedRevision: 1 }),
                  publishTrouble: failed ? { kind: 'failed', message: '案内が変わりました' } : null,
                }}
                coEditing={false}
                attachments={{ uploading: 0, failed: 0 }}
                onShowFailed={() => {}}
                onDescribe={() => null}
                renderPreview={async () => ({
                  kind: 'shown',
                  value: { html: '改訂', converted: '改訂', mentions: [] },
                })}
                fire={fire}
              />
            </WithMessages>,
          ),
        );
      await show();
      await press('変更を確認');
      if (clear)
        await act(async () =>
          document.querySelector<HTMLElement>('[role=dialog] [role=switch]')?.click(),
        );
      await press('全員に公開');
      get.mockResolvedValue({
        ...note(1, '旧'),
        revision: 1,
        status: 'outdated',
        successor: { id: self },
      });
      await show(true);
      const toggle = document.querySelector<HTMLElement>('[role=dialog] [role=switch]');
      sent.push(toggle?.getAttribute('aria-checked'));
      await act(async () => toggle?.click());
      await press('全員に公開');
    } catch (error) {
      sent.push(String(error));
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
    observe('公開', sent);
  },
  check: (_, trace, expected) =>
    differs('公開', '解除する案内先', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '案内先を送らず解除',
      history: { enumerated: 'あり解除' },
      law: '解除する案内先',
      corrupt: () => [
        {
          checkpoint: '公開',
          value: [{ clear: true, link: null }, 'true', { clear: true, link: self }],
        },
      ],
    },
  ],
});

const UNSEEN = '根拠の文を確認できないため、公開しても読者には表示されません';
const relationsOf = (ids: string[], found: boolean) =>
  ids.map((relation) => ({
    id: relation,
    kind: 'supplements',
    condition: null,
    note: { id, title: relation },
    source: { found },
    target: { found: true },
  }));

oracleProperty({
  id: 'publish-relations',
  owns: [
    'app/notes/publish-dialog.tsx#Confirming',
    'app/notes/publish-dialog.tsx#useDraftRelations',
    'app/notes/publish-dialog.tsx#Changes',
    'app/notes/draft-relations.tsx',
    'lib/publish-confirm.ts#reviewReady',
  ],
  law: {
    statement:
      'ほかのノートとの関係が変わる公開は、いま付いている関係を読んで見せるまで送らず、見せた関係と一緒に送る。変わらない公開でも、読者に見えなくなる関係があれば知らせるが、知らせられなくても公開は止めない。関係がなければ読まない。',
    authority:
      'knowledge の issue #247。だれかが下書きに付けた関係を、見ないまま公開しない。根拠がなくなった関係は、書き手が確かめ直せる。',
    limits:
      '全員に公開中のノートの改訂。関係と本文がそれぞれ変わるかと、変わらない関係の根拠の文が残っているかと、読んでいる間に、終わる・失敗する・関係が付け替わる・下書きの保存が済むのどれかが 1 回起きるか。',
  },
  histories: [
    { relations: 'なし', body: true, move: '完了', found: true },
    ...[true, false].flatMap((found) =>
      ['完了', '失敗', '保存'].map((move) => ({ relations: 'そのまま', body: true, move, found })),
    ),
    ...[false, true].flatMap((body) =>
      ['完了', '失敗', '付け替え', '全部外す', '保存'].map((move) => ({
        relations: '変更',
        body,
        move,
        found: true,
      })),
    ),
  ],
  label: ({ relations, body, move, found }) =>
    relations === 'そのまま'
      ? `${found ? '付いたままの' : '根拠のなくなった'}関係と本文の変更で${move}`
      : `${relations === '変更' ? '関係' : ''}${body ? '本文' : ''}の変更で${move}`,
  model: ({ relations, body, move, found }) => {
    const seen = { 読み込み中: false, 失敗の案内: false, なしと出す: false, 違いの見出し: body };
    // 知らせるだけなので、読み終わるのを待たずに公開できる
    if (relations !== '変更') {
      const read = relations === 'そのまま' ? (move === '保存' ? 2 : 1) : 0;
      return {
        ...seen,
        送信数: move === '完了' ? [1, 2] : [1, 2, 3],
        読んだ数: read,
        見せた関係: found || move === '失敗' ? [] : [`「r1」の補足${UNSEEN}`],
        送った関係: read > 0 ? ['r1'] : [],
      };
    }
    const left = move === '付け替え' ? ['r2'] : move === '全部外す' ? [] : ['r1'];
    return {
      ...seen,
      送信数: move === '完了' ? [0, 1] : move === '全部外す' ? [0, 1, 2] : [0, 0, 1],
      読んだ数: move === '完了' || move === '全部外す' ? 1 : 2,
      読み込み中: true,
      失敗の案内: move === '失敗',
      見せた関係: left.map((id) => `「${id}」の補足`),
      なしと出す: left.length === 0,
      送った関係: left,
    };
  },
  driver: async ({ relations, body, move, found }, observe) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    let result: unknown;
    try {
      const waiting: ((ids: string[] | null) => void)[] = [];
      getDraftRelations.mockReset().mockImplementation(async () => {
        const ids = await new Promise<string[] | null>((resolve) => waiting.push(resolve));
        if (ids === null) throw new Error('offline');
        return { relations: relationsOf(ids, found) };
      });
      const answer = (ids: string[] | null) => act(async () => waiting.shift()?.(ids));
      get.mockResolvedValue({ ...note(1, '旧'), revision: 1, status: 'current', successor: null });
      const sent: string[][] = [];
      const show = (relationIds: string[], version = 2) =>
        act(async () =>
          root.render(
            <WithMessages>
              <PublishControl
                state={initialAutosave({
                  ...note(version, body ? '改訂' : '旧'),
                  publishedRevision: 1,
                  relationIds,
                  relationsChanged: relations === '変更',
                })}
                coEditing={false}
                attachments={{ uploading: 0, failed: 0 }}
                onShowFailed={() => {}}
                onDescribe={() => null}
                renderPreview={async () => ({
                  kind: 'shown',
                  value: { html: '改訂', converted: '改訂', mentions: [] },
                })}
                fire={(event) => {
                  if (event.type === 'publish') sent.push(event.confirmed.target.relationIds);
                }}
              />
            </WithMessages>,
          ),
        );
      const counts: number[] = [];
      const confirm = async () => {
        await press('全員に公開');
        counts.push(sent.length);
      };
      const text = () => document.querySelector('[role=dialog]')?.textContent ?? '';
      await show(relations === 'なし' ? [] : ['r1']);
      await press('変更を確認');
      const loading = text().includes('ほかのノートとの関係を確認中');
      await confirm();
      let last = ['r1'];
      let failed = false;
      if (move === '失敗') {
        await answer(null);
        failed = text().includes('ほかのノートとの関係を確認できませんでした。');
        if (failed) await press('関係を再確認');
        await confirm();
      } else if (move !== '完了') {
        if (move !== '保存') last = move === '付け替え' ? ['r2'] : [];
        await show(last, move === '保存' ? 3 : 2);
        // 変わる前の下書きの応答が、あとから届く
        await answer(['r1']);
        await confirm();
      }
      await answer(last);
      const section = document.querySelector('[role=dialog] [aria-label="ほかのノートとの関係"]');
      result = {
        読んだ数: getDraftRelations.mock.calls.length,
        読み込み中: loading,
        失敗の案内: failed,
        見せた関係: [...(section?.querySelectorAll('li') ?? [])].map((row) => row.textContent),
        なしと出す: section?.textContent?.includes('なし') ?? false,
        違いの見出し: text().includes('との違い'),
      };
      await confirm();
      result = { ...(result as object), 送信数: counts, 送った関係: sent.at(-1) };
    } catch (error) {
      result = { 例外: String(error) };
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
    observe('確認', result);
  },
  check: (_, trace, expected) => differs('確認', '見せた関係', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '読む前に公開',
      history: { enumerated: '関係の変更で完了' },
      law: '見せた関係',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 送信数: [1, 2] } })),
    },
    {
      name: '根拠のなくなった関係を知らせない',
      history: { enumerated: '根拠のなくなった関係と本文の変更で完了' },
      law: '見せた関係',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 見せた関係: [] } })),
    },
  ],
});
