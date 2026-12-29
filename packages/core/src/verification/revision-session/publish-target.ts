/**
 * 「公開する」の公開先（公開範囲と、比べた公開中の版）のモデル。
 *
 * 同じ人の 2 つの書く画面（タブ）と、読む画面での公開範囲の変更が、あらゆる順番で動いたときに、
 * 公開した内容が、押した人の確かめた公開先にだけ届くかを explore() ですべての順番について確かめる。
 * 編集セッション・版の区切り・AI は model.ts が確かめるので、ここでは本文・バージョン番号・公開範囲・公開中の版だけを持つ
 * （公開範囲を足すと model.ts の状態数が上限を大きく超えるため、分けている）。
 *
 * 1 つの遷移は、実装では 1 つの DB トランザクションに当たる（notes の行を FOR NO KEY UPDATE で押さえる）。
 */

import type { Spec, Step } from '../explore.js';

/**
 * だれに見せるか。「指定した人だけ」と指定した人は持たない。公開範囲と指定した人は、同じトランザクションでまとめて照合する
 * 1 つの値なので、値が 2 つあれば、食い違いのあらゆる順番を試せる
 */
type Visibility = 'public' | 'private';

/** 本文を書き換える回数の上限 */
export const MAX_WRITES = 3;
/** 読む画面で公開範囲を変える回数の上限。2 回で、狭める向きと広げる向きの両方を試す */
export const MAX_VISIBILITY_CHANGES = 2;

/** 実装が守るべき決まり。true が正しい実装。false にした壊れた版で、性質が実際に破れることをテストで確かめる */
export interface PublishTargetRules {
  /** 「公開する」は If-Match のバージョン番号を照合し、食い違えば 409 にする */
  publishChecksVersion: boolean;
  /**
   * 「公開する」は押した人が確かめた公開先（公開範囲と、比べた公開中の版）も同じトランザクションで照合し、食い違えば 409 にする。
   * まだ公開していなくても同じに照合する（publishNote の targetChanged）。初めての公開で選んだ公開範囲は、照合が通ったときだけ、
   * 公開と同じトランザクションで書く
   */
  publishChecksTarget: boolean;
  /**
   * 読む画面の「変更を反映」（PUT /notes/{id}/visibility）は、選んだ人が見ていた公開範囲と公開中の版を、
   * 同じトランザクションで照合し、食い違えば 409 にする（changeVisibility の targetChanged）
   */
  visibilityChangeChecksTarget: boolean;
}

export const correctPublishTargetRules: PublishTargetRules = {
  publishChecksVersion: true,
  publishChecksTarget: true,
  visibilityChangeChecksTarget: true,
};

type Tab = 'tab1' | 'tab2';
const TABS: Tab[] = ['tab1', 'tab2'];

/**
 * 書く画面に出している、本人が確かめる公開先。公開範囲と、比べる公開中の版（公開中の本文の番号。未公開なら null）。
 * 開いたときの値で始め、保存や読み直しでは変えない。変えるのは、自分の公開が通ったときと、公開先の食い違いで止められて
 * 確かめ直したときだけ（apps/web/lib/autosave.ts の target）。初めての公開で選んだだけの公開範囲は、公開が通るまで入らない
 */
interface Target {
  visibility: Visibility;
  published: number | null;
}

const sameTarget = (a: Target, b: Target) =>
  a.visibility === b.visibility && a.published === b.published;

/** 書く画面が読んだ下書き（本文の番号とバージョン番号）と、確かめる公開先 */
interface TabView {
  baseVersion: number;
  baseBody: number;
  target: Target;
}

export interface PublishTargetState {
  note: { body: number; version: number; visibility: Visibility };
  /** 公開中の本文の番号。まだ公開していなければ null。ほかの人に見えるのはこれだけ */
  published: number | null;
  tabs: { tab1: TabView | null; tab2: TabView | null };
  /** 読む画面に出している公開先。開いていなければ null */
  reading: Target | null;
  writes: number;
  visibilityChanges: number;
}

const initial: PublishTargetState = {
  // POST /notes で公開範囲を選ばずに作った（既定の公開）、空のノート
  note: { body: 0, version: 0, visibility: 'public' },
  published: null,
  tabs: { tab1: null, tab2: null },
  reading: null,
  writes: 0,
  visibilityChanges: 0,
};

const other = (v: Visibility): Visibility => (v === 'public' ? 'private' : 'public');
const label = (v: Visibility) => (v === 'public' ? '公開' : '非公開');

type PublishStep = Step<PublishTargetState> & {
  publish?: {
    view: TabView;
    audience: Visibility;
    result: 'conflict' | 'target_changed' | 'published';
  };
};

export function publishTargetSpec(
  rules: PublishTargetRules = correctPublishTargetRules,
): Spec<PublishTargetState, PublishStep> {
  function next(s: PublishTargetState): PublishStep[] {
    const steps: PublishStep[] = [];
    const current: Target = { visibility: s.note.visibility, published: s.published };
    const withTab = (tab: Tab, view: TabView | null, state = s): PublishTargetState => ({
      ...state,
      tabs: { ...state.tabs, [tab]: view },
    });

    for (const tab of TABS) {
      const view = s.tabs[tab];

      // GET /notes/{id}/draft: 書く画面を開く。公開先は開いたときの値
      if (view === null) {
        steps.push({
          label: `${tab} で書く画面を開く（${label(s.note.visibility)}、公開中 ${s.published ?? 'なし'}）`,
          state: withTab(tab, {
            baseVersion: s.note.version,
            baseBody: s.note.body,
            target: current,
          }),
        });
        continue;
      }
      /** 下書きを読み直す（409 のあと）。確かめた公開先は変えない */
      const reread: TabView = { ...view, baseVersion: s.note.version, baseBody: s.note.body };

      // PATCH /notes/{id}（自動保存）。応答で公開先は変えない
      if (s.writes < MAX_WRITES) {
        if (view.baseVersion !== s.note.version) {
          steps.push({
            label: `${tab} の自動保存が 409 になり、読み直す`,
            state: withTab(tab, reread),
          });
        } else {
          const body = s.writes + 1;
          const note = { ...s.note, body, version: s.note.version + 1 };
          steps.push({
            label: `${tab} が自動保存する（本文 ${body}）`,
            state: withTab(
              tab,
              { ...view, baseVersion: note.version, baseBody: body },
              { ...s, note, writes: body },
            ),
          });
        }
      }

      // POST /notes/{id}/publish（「公開する」）。バージョン番号のあとに公開先を照合する（下書きが公開中の版と同じでも、
      // まだ公開していなくても）。初めての公開では、確認で選んだ公開範囲も一緒に送れる（送るまでは画面の中だけの選択）
      const targetChanged = !sameTarget(view.target, current);
      if (rules.publishChecksVersion && view.baseVersion !== s.note.version) {
        steps.push({
          publish: { view, audience: view.target.visibility, result: 'conflict' },
          label: `${tab} の「公開する」が 409 になり、読み直す`,
          state: withTab(tab, reread),
        });
      } else if (rules.publishChecksTarget && targetChanged) {
        steps.push({
          publish: { view, audience: view.target.visibility, result: 'target_changed' },
          label: `${tab} の「公開する」が公開先の食い違いで 409 になり、いまの公開先を確かめ直す`,
          state: withTab(tab, { ...view, target: current }),
        });
      } else if (s.note.body !== (s.published ?? 0)) {
        const broken: string[] = [];
        if (view.baseBody !== s.note.body) broken.push('NoUnseenPublish');
        if (targetChanged) broken.push('NoUnconfirmedTarget');
        const published = s.note.body;
        const { visibility } = view.target;
        for (const audience of view.target.published === null
          ? [visibility, other(visibility)]
          : [s.note.visibility]) {
          steps.push({
            publish: { view, audience, result: 'published' },
            label: `${tab} で「公開する」を押す（本文 ${published} を${label(audience)}で公開）`,
            state: withTab(
              tab,
              { ...view, target: { visibility: audience, published } },
              { ...s, note: { ...s.note, visibility: audience }, published },
            ),
            broken,
          });
        }
      }

      // 書く画面を閉じる（開き直すと、そのときの公開先で始まる）
      steps.push({ label: `${tab} を閉じる`, state: withTab(tab, null) });
    }

    // GET /notes/{id}: 読む画面を開く
    if (s.reading === null) {
      steps.push({
        label: `読む画面を開く（${label(current.visibility)}、公開中 ${current.published ?? 'なし'}）`,
        state: { ...s, reading: current },
      });
      return steps;
    }
    // PUT /notes/{id}/visibility（読む画面で公開範囲を選んで「変更を反映」を押す）。本文もバージョン番号も変えず、
    // 見ていた公開先を照合する。食い違えば変えずに、いまの公開先を出す
    const seenChanged = !sameTarget(s.reading, current);
    if (rules.visibilityChangeChecksTarget && seenChanged) {
      steps.push({
        label: '読む画面の「変更を反映」が公開先の食い違いで 409 になり、いまの公開先を出す',
        state: { ...s, reading: current },
      });
    } else if (s.visibilityChanges < MAX_VISIBILITY_CHANGES) {
      const visibility = other(s.reading.visibility);
      steps.push({
        label: `読む画面で公開範囲に${label(visibility)}を選んで反映する`,
        state: {
          ...s,
          note: { ...s.note, visibility },
          reading: { ...current, visibility },
          visibilityChanges: s.visibilityChanges + 1,
        },
        broken: seenChanged ? ['NoUnconfirmedTarget'] : [],
      });
    }

    return steps;
  }

  return { init: initial, next, invariants: {} };
}
