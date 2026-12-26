import type { Words } from '../i18n/words';
import { endSentence } from './end-sentence';
import { latestOnly } from './latest-only';

/** 変換の結果。tooComplex は重すぎて変換を打ち切った（そのまま公開しても断られる） */
export type Rendered<T> =
  { kind: 'shown'; value: T } | { kind: 'failed'; message: string; tooComplex: boolean };

/** 変換できなかった結果。apiMessage は API が返したわけで、API に届かなければ null。message はそのまま出せる文にする */
export function previewFailure(
  failure: string,
  tooComplex: boolean,
  t: Words<'BodyEditor'>,
): Extract<Rendered<never>, { kind: 'failed' }> {
  // 重すぎるときの API の文は「公開できませんでした」と書くので、プレビューでは使わない
  const reason = tooComplex ? t('tooComplex') : endSentence(failure);
  return { kind: 'failed', message: t('previewFailed', { reason }), tooComplex };
}

/**
 * プレビューに出すもの。shown は最後に作れた結果で、作り直している間も失敗したあとも残す。
 * status は作り直しているか（updating）、最後の変換に失敗したか（failed）。outdated は shown が最新の原稿のものでないこと。
 * auto は入力のたびに作り直すか（false なら「更新」を押したときだけ）
 */
export interface PreviewView<T> {
  shown: T | null;
  status: 'idle' | 'updating' | 'failed';
  message: string | null;
  auto: boolean;
  outdated: boolean;
}

/**
 * 書く画面のプレビューを作り直す手順。変換は公開と同じスレッドを使い、送った変換は途中で取り消せないので、
 * 1 本ずつ送り、送っている間に頼まれた原稿は最後のものだけを前の変換が返ってから送る（lib/latest-only.ts）。
 * プレビューが見えている間だけ送る。重すぎて打ち切られたら手動の更新に切り替え、入力のたびに重い変換を積まない
 */
export function previewUpdates<T>(
  render: (markdown: string) => Promise<Rendered<T>>,
  onChange: (view: PreviewView<T>) => void,
) {
  const send = latestOnly(render);
  let latest = '';
  let shownFor: string | null = null;
  /** 最後に頼んだ（返るのを待っている）変換とその原稿。その変換が返ったら null。古い変換が返っても消さない */
  let pending: { markdown: string } | null = null;
  let shown: T | null = null;
  let status: PreviewView<T>['status'] = 'idle';
  let message: string | null = null;
  let auto = true;
  let visible = false;

  const publish = () =>
    onChange({ shown, status, message, auto, outdated: shown !== null && shownFor !== latest });

  const request = () => {
    const markdown = latest;
    status = 'updating';
    publish();
    const sent = send(markdown);
    const mine = { markdown };
    pending = mine;
    // この変換が返ったら（投げて終わっても）、次に開いたときに送り直せるようにする
    const settled = () => {
      if (pending === mine) pending = null;
    };
    void sent.then(settled, settled);
    void sent.then((result) => {
      // あとから頼まれた原稿があれば、その結果を待つ
      if (result === undefined) return;
      if (result.kind === 'shown') {
        shown = result.value;
        shownFor = markdown;
        status = 'idle';
        message = null;
      } else {
        status = 'failed';
        message = result.message;
        if (result.tooComplex) auto = false;
      }
      publish();
    });
  };

  return {
    /** 原稿が変わった */
    edited(markdown: string) {
      if (markdown === latest) return;
      latest = markdown;
      if (visible && auto) request();
      else publish();
    },
    /** プレビューが見えるようになった。まだ何も出していないか、自動の更新で古ければ作る。同じ原稿を待っていれば送り直さない */
    open() {
      visible = true;
      if (pending?.markdown === latest) return;
      if (shown === null || (auto && shownFor !== latest)) request();
    },
    /** プレビューが隠れた */
    close() {
      visible = false;
    },
    /** 「更新」「再試行」。いまの原稿で作り直す */
    refresh: request,
    /** 入力のたびに作り直すか。戻したときに古ければすぐ作り直す */
    setAuto(next: boolean) {
      auto = next;
      if (visible && auto && shownFor !== latest) request();
      else publish();
    },
  };
}
