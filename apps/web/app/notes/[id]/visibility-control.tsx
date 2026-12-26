'use client';

import { visibility as noteVisibility } from '@knowledge/contract';
import { type ClientPromiseResult, isDefinedError, safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useId, useRef, useState } from 'react';
import { Radio, RadioGroup } from '../../../components/ui/radio';
import { browserApi, type NoteDraft } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { useServerValue } from '../../../lib/server-value';
import { Failure } from '../../failure-message';
import { PeoplePicker } from '../people-picker';
import { RestrictedAudience } from '../restricted-audience';

type Visibility = NoteDraft['visibility'];

/** 持ち主が選んだ人。readers は「指定した人だけ」の読める人（ほかの公開範囲なら空）、coEditors は共同編集者（非公開なら空） */
export type ChosenPeople = Pick<NoteDraft, 'readers' | 'coEditors'>;

/** 公開範囲・読める人・共同編集者を変える要求 */
type Change = (typeof browserApi.notes)['changeVisibility' | 'addReader' | 'addCoEditor'];
type ErrorOf<P> = P extends ClientPromiseResult<unknown, infer E> ? E : never;

/** だれに見せ、だれに書かせるか。people は、下書きを読み込めなければ null */
interface Audience {
  visibility: Visibility;
  people: ChosenPeople | null;
}

const audienceOf = ({ visibility, readers, coEditors }: NoteDraft): Audience => ({
  visibility,
  people: { readers, coEditors },
});

/** その一覧に人を選べる公開範囲か */
const choosable: Record<keyof ChosenPeople, (visibility: Visibility) => boolean> = {
  readers: (visibility) => visibility === 'restricted',
  coEditors: (visibility) => visibility !== 'private',
};

/** 選んだ公開範囲か人を API に送ったところか。saving の間に選び直しても送らない（後から送った方が先に届くと、画面と食い違う） */
type Status =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'failed'; message: string }
  /** 公開範囲を変えられたかどうかが分からない。どれも選んでいないように見せる */
  | { kind: 'unknown'; message: string };

/**
 * 読む画面の、持ち主が公開範囲（公開・指定した人だけ・非公開）を切り替え、指定した人だけなら読める人を、非公開でなければ共同編集者を足し引きする欄。
 * 選ぶとすぐ API に送り、終わったら画面を読み直して公開範囲の印を合わせる。
 * 公開中の版はそのままで、だれに見せるかだけが変わる。publishedRevision はこの画面に出している公開中の版の番号（まだ公開していなければ
 * null）で、一緒に送って照合する。ほかの画面で公開し直していれば変えずに断られるので、画面を読み直して新しい版を見せる。
 * 応答だけが届かなければ、変わったかどうかを読み直して確かめる（公開したのに「非公開」と見せない）
 */
export function VisibilityControl({
  id,
  initial,
  publishedRevision,
}: {
  id: string;
  initial: Audience;
  publishedRevision: number | null;
}) {
  const t = useTranslations('Visibility');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const [audience, setAudience] = useServerValue(initial);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  /** 送っている間か。読める人と共同編集者の欄は、同じ描画の中で続けて送ろうとするので、次の描画で変わる status では分からない */
  const sending = useRef(false);
  const legendId = useId();
  const { visibility, people } = audience;

  /** 送った結果を画面に合わせる。応答だけが届かなければ、いまの下書きを読んで、変わっていたか（reached）を確かめる */
  async function send(
    request: ClientPromiseResult<NoteDraft, ErrorOf<ReturnType<Change>>>,
    {
      reached,
      onReached,
      conflict,
      failed,
      canRetry,
      unknown,
    }: {
      reached: (now: Audience) => boolean;
      onReached: Status;
      /** ほかの画面で先に変わっていて、押したとおりにならなかったときの文 */
      conflict: string;
      failed: string;
      /** 読み直した公開範囲で、同じ操作をもう一度できるか。できなければ failed ではなく conflict を出す */
      canRetry: (now: Audience) => boolean;
      unknown: Status;
    },
  ) {
    // 変えられなかったときに戻す、確かに分かっている公開範囲と人
    const confirmed = status.kind === 'unknown' ? null : audience;
    sending.current = true;
    setStatus({ kind: 'saving' });
    const result = await safe(request);
    const finish = (next: Status) => {
      sending.current = false;
      setStatus(next);
    };
    const settle = (now: Audience, next: Status) => {
      setAudience(now);
      finish(next);
      router.refresh();
    };
    const changedElsewhere: Status = { kind: 'failed', message: conflict };
    if (result.error === null) {
      // 読める人を外す操作は、ほかの画面で公開に変わっていても成功を返す。外せたように見せず、いまの公開範囲を知らせる
      const now = audienceOf(result.data);
      return settle(now, reached(now) ? onReached : changedElsewhere);
    }
    if (isDefinedError(result.error)) {
      // ほかの画面で公開範囲も変わっていれば、押す前の値ではなく、いまの公開範囲に合わせる
      if (result.error.code === 'PUBLISH_TARGET_CHANGED' || result.error.code === 'NOTE_PRIVATE') {
        return settle(audienceOf(result.error.data.current), changedElsewhere);
      }
      const message = errorMessage(result.error, failed);
      if (confirmed === null) return finish({ kind: 'unknown', message });
      setAudience(confirmed);
      return finish({ kind: 'failed', message });
    }
    const current = await safe(browserApi.notes.getDraft({ id }));
    if (current.error !== null) return finish(unknown);
    const now = audienceOf(current.data);
    if (reached(now)) return settle(now, onReached);
    settle(
      now,
      canRetry(now)
        ? { kind: 'failed', message: errorMessage(result.error, failed) }
        : changedElsewhere,
    );
  }

  function change(next: Visibility) {
    if (sending.current) return;
    const request = browserApi.notes.changeVisibility({ id, visibility: next, publishedRevision });
    void send(request, {
      reached: (now) => now.visibility === next,
      onReached: { kind: 'saved' },
      conflict: t('conflict'),
      failed: t('failed'),
      canRetry: () => true,
      unknown: { kind: 'unknown', message: t('unknown') },
    });
    // 応答を待たずに、選んだ公開範囲を出す。読める人は、応答が届くまで出さない
    setAudience({ visibility: next, people: people && { ...people, readers: [] } });
  }

  /** list に人を足すか外す */
  function choose(list: keyof ChosenPeople, handle: string, chosen: boolean): boolean {
    if (sending.current) return false;
    const { notes } = browserApi;
    const request =
      list === 'readers'
        ? chosen
          ? notes.addReader({ id, handle, publishedRevision })
          : notes.removeReader({ id, handle })
        : chosen
          ? notes.addCoEditor({ params: { id, handle }, body: {} })
          : notes.removeCoEditor({ id, handle });
    void send(request, {
      reached: (now) =>
        choosable[list](now.visibility) &&
        now.people?.[list].some((person) => person.handle === handle) === chosen,
      // 一覧と人数が変わるので、文では知らせない
      onReached: { kind: 'idle' },
      conflict: t(`${list}Conflict`),
      failed: t(`${list}Failed`),
      canRetry: (now) => choosable[list](now.visibility),
      unknown: { kind: 'failed', message: t(`${list}Unknown`) },
    });
    return true;
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {/* 見出し（legend）とラジオボタンを 1 行に並べる。float にした legend は、枠の上でなく中に並ぶ */}
        <fieldset
          className="m-0 flex items-center gap-3 border-none p-0"
          data-agent-confirm={t('agent')}
        >
          <legend id={legendId} className="float-left shrink-0 whitespace-nowrap p-0 text-muted">
            {t('title')}
          </legend>
          <RadioGroup
            aria-labelledby={legendId}
            className="flex flex-wrap items-center gap-x-3 gap-y-1"
            value={status.kind === 'unknown' ? null : visibility}
            onValueChange={(next) => next !== null && change(next)}
          >
            {noteVisibility.options.map((choice) => (
              <Radio key={choice} value={choice} className="flex items-center gap-1">
                {t(`choice.${choice}`)}
              </Radio>
            ))}
          </RadioGroup>
        </fieldset>
        <span role="status">
          {status.kind === 'saved' &&
            // まだ公開していなければ、変わるのは次に公開するときの公開先だけ。もう読めるようになったとは書かない
            t(`${publishedRevision === null ? 'savedUnpublished' : 'saved'}.${visibility}`)}
        </span>
        {(status.kind === 'failed' || status.kind === 'unknown') && (
          <Failure className="m-0">{status.message}</Failure>
        )}
      </div>
      {/* 選んだ人は、ほかの操作の下に幅いっぱいで出す */}
      {status.kind !== 'unknown' && visibility !== 'private' && (
        <div className="order-last grid basis-full gap-3">
          {people === null ? (
            <Failure className="m-0">{t('peopleMissing')}</Failure>
          ) : (
            <>
              {visibility === 'restricted' && people.coEditors.length > 0 && (
                <RestrictedAudience {...people} />
              )}
              {choosable.readers(visibility) && (
                <PeoplePicker
                  kind="Readers"
                  people={people.readers}
                  busy={status.kind === 'saving'}
                  onChoose={(handle, chosen) => choose('readers', handle, chosen)}
                />
              )}
              {/* 選ぶことは少ないので、人数だけを出して畳んでおく */}
              <details>
                <summary className="w-fit cursor-pointer text-muted">
                  {t('coEditors', { count: people.coEditors.length })}
                </summary>
                <div className="mt-2">
                  <PeoplePicker
                    kind="CoEditors"
                    people={people.coEditors}
                    busy={status.kind === 'saving'}
                    onChoose={(handle, chosen) => choose('coEditors', handle, chosen)}
                  />
                </div>
              </details>
            </>
          )}
        </div>
      )}
    </>
  );
}
