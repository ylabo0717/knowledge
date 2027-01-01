import { type ClientPromiseResult, isDefinedError, ORPCError, type SafeResult } from '@orpc/client';
import type { Words } from '../i18n/words';
import type { browserApi } from './api';
import { type ApiErrorText, apiErrorMessage } from './api-error-message';
import type { AutosaveEvent, Draft, RelationChange } from './autosave';
import { requestFailure } from './request-failure';

/** API の呼び出しを safe で包んだ結果 */
type Settled<P> = P extends ClientPromiseResult<infer O, infer E> ? SafeResult<O, E> : never;

const saveErrorText =
  (t: Words<'Editor'>, errorText: ApiErrorText): ApiErrorText =>
  (cause) =>
    cause.code === 'UNAUTHORIZED' ? t('signInToSave') : errorText(cause);

/** 更新か公開が断られたか失敗したときの、残りの扱い。ほかの人が編集していて断られた（409 NOTE_BEING_EDITED）なら待つ */
export const refusedEvent = (
  error: Settled<
    ReturnType<
      | typeof browserApi.notes.update
      | typeof browserApi.notes.changeDraftRelations
      | typeof browserApi.notes.publish
      | typeof browserApi.suggestions.apply
    >
  >['error'],
  t: Words<'Editor'>,
  errorText: ApiErrorText,
): AutosaveEvent =>
  isDefinedError(error) && error.code === 'NOTE_BEING_EDITED'
    ? { type: 'beingEdited', since: null, current: error.data.current }
    : { type: 'failed', ...requestFailure(error, t('unsettled'), errorText) };

/** 作成（新しいノート・別の下書きへの退避）の結果を、状態遷移のイベントにする */
export function createdEvent(
  kind: 'create' | 'fork',
  result: Settled<ReturnType<typeof browserApi.notes.create>>,
  t: Words<'Editor'>,
  errorText: ApiErrorText,
): AutosaveEvent {
  // 送り直しで、作ったあとにほかの画面が書き換えていれば 409 といまの下書きが返る。
  // どちらも送った内容と比べさせる（退避なら残せたか、作成なら食い違いとして選ばせる）
  const conflict =
    isDefinedError(result.error) && result.error.code === 'CONFLICT'
      ? result.error.data.current
      : null;
  if (kind === 'fork') {
    if (result.error === null) return { type: 'forked', current: result.data };
    if (conflict !== null) return { type: 'forked', current: conflict };
    return {
      type: 'forkFailed',
      ...requestFailure(result.error, t('unsettled'), saveErrorText(t, errorText)),
    };
  }
  if (result.error === null) return { type: 'created', current: result.data };
  if (conflict !== null) return { type: 'conflicted', current: conflict };
  return {
    type: 'failed',
    ...requestFailure(result.error, t('unsettled'), saveErrorText(t, errorText)),
  };
}

/** 自動保存（下書きの更新）の結果を、状態遷移のイベントにする */
export function updatedEvent(
  result: Settled<ReturnType<typeof browserApi.notes.update>>,
  t: Words<'Editor'>,
  errorText: ApiErrorText,
): AutosaveEvent {
  return result.error === null
    ? { type: 'saved', current: result.data }
    : notWrittenEvent(result.error, t, errorText);
}

/**
 * 下書きに付いている関係の変更の結果を、状態遷移のイベントにする。応答に本文はない。バージョン番号が合ったときだけ書くので、
 * 本文は送ったときに保存してあったもの（draft）のまま
 */
export function relationsChangedEvent(
  result: Settled<ReturnType<typeof browserApi.notes.changeDraftRelations>>,
  { change, draft: { markdown } }: { change: RelationChange; draft: Pick<Draft, 'markdown'> },
  t: Words<'Editor'>,
  errorText: ApiErrorText,
): AutosaveEvent {
  const { error } = result;
  if (error === null) return { type: 'saved', current: { ...result.data, markdown } };
  // 付ける関係の書き直しで直るものは、保存の失敗にせず、書いたフォームに出す
  if ('add' in change && error instanceof ORPCError && [400, 422].includes(error.status)) {
    const message = apiErrorMessage(errorText)(error, t('relationInvalid'));
    return { type: 'relationRefused', message };
  }
  return notWrittenEvent(error, t, errorText);
}

/**
 * 修正提案の反映の結果を、状態遷移のイベントにする。断られたら提案を本文に残さないので、保存の失敗とは分けて伝える。
 * 届いたかが分からないときは保存と同じに扱い、反映したあとの内容を保存し直す。届いていなければ、本文は直り、提案は要確認として残る
 * （同じ反映を送り直すと、続けて書いた文を離れるときに送れず、断られたときに直した文も戻ってしまう）
 */
export function suggestionAppliedEvent(
  result: Settled<ReturnType<typeof browserApi.suggestions.apply>>,
  t: Words<'Editor'>,
  errorText: ApiErrorText,
): AutosaveEvent {
  const { error } = result;
  if (error === null) return { type: 'saved', current: result.data.draft };
  if (isDefinedError(error) && error.code === 'CONFLICT') {
    return {
      type: 'suggestionRefused',
      message: t('suggestionChanged'),
      current: error.data.current,
    };
  }
  const refused = refusedEvent(error, t, saveErrorText(t, errorText));
  return refused.type === 'failed' && !refused.unknown
    ? { ...refused, type: 'suggestionRefused', current: null }
    : refused;
}

/** 下書きを書けなかったわけ。ほかで書かれていれば、返ったいまの下書きと比べさせる */
function notWrittenEvent(
  error: Settled<
    ReturnType<typeof browserApi.notes.update | typeof browserApi.notes.changeDraftRelations>
  >['error'],
  t: Words<'Editor'>,
  errorText: ApiErrorText,
): AutosaveEvent {
  return isDefinedError(error) && error.code === 'CONFLICT'
    ? { type: 'conflicted', current: error.data.current }
    : refusedEvent(error, t, saveErrorText(t, errorText));
}
