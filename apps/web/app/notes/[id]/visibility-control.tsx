'use client';

import { visibility as noteVisibility } from '@knowledge/contract';
import { type ClientPromiseResult, isDefinedError, safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTextTrigger,
  DialogTitle,
} from '../../../components/ui/dialog';
import { EyeIcon, PeopleIcon } from '../../../components/ui/icons';
import {
  Popover,
  PopoverContent,
  PopoverTextTrigger,
  PopoverTitle,
} from '../../../components/ui/popover';
import { Radio, RadioGroup } from '../../../components/ui/radio';
import { browserApi, type NoteDraft, type SecretScan } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import {
  type Audience,
  type ChosenPeople,
  gainedReaders,
  handlesOf,
  lostPeople,
  sameAudience,
  settledAudience,
  withPeople,
} from '../../../lib/audience';
import { rememberWrite } from '../../../lib/own-writes';
import { useServerValue } from '../../../lib/server-value';
import { Failure } from '../../failure-message';
import { actionButton, actions, alert, noticeBox } from '../../styles';
import { LostPeople } from '../lost-people';
import { PeoplePicker } from '../people-picker';
import { RestrictedAudience } from '../restricted-audience';
import { SecretWarning } from '../secret-warning';
import { PublishedMentions, usePublishedMentions } from './published-mentions';
import { useWideningCheck, WideningCheck } from './widening-check';

/** 公開範囲・読める人・共同編集者を変える要求 */
type Change = (typeof browserApi.notes)['changeVisibility' | 'addCoEditor'];
type ErrorOf<P> = P extends ClientPromiseResult<unknown, infer E> ? E : never;

/** いまの、だれに見せ、だれに書かせるか */
type Applied = Audience & ChosenPeople;

const appliedOf = ({ visibility, readers, coEditors }: NoteDraft): Applied => ({
  visibility,
  readers,
  coEditors,
});

/** API に送る変更の成り行き。sending（送る直前に確かめ直す間も）は、公開範囲も共同編集者も続けて送らない（後から送った方が先に届くと、画面と食い違う） */
type Status =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'saved' }
  | { kind: 'failed'; message: string }
  /** 公開範囲を変えられたかどうかが分からない。いまの公開範囲が分からないので、選んだものをもう一度反映するまで、元に戻させない */
  | { kind: 'unknown'; message: string };
const IDLE: Status = { kind: 'idle' };

/**
 * 書く画面の上の行で、公開範囲と読める人（ダイアログ）と、共同編集者（浮かせた面）を選ぶ。変えた結果は自動保存に渡し、あとの公開の照合に使う。
 * 送る変更は 1 つずつにするので、2 つの操作の状態をここでまとめて持つ。
 * 公開範囲と読める人は、選んだだけでは画面の中だけの選択で、「変更を反映」を押したときに 1 つの要求でまとめて送る。
 * 選ぶたびに送ると、矢印キーで選択肢を通り過ぎただけで、ノートが全員に見えたり、選んでいた人が消えたりする。
 * 公開中の版はそのままで、だれに見せるかだけが変わる。押した人が見ていた公開中の版（publishedRevision。まだ公開していなければ null）と
 * 公開範囲と人も一緒に送って照合する。ほかの画面で変わっていれば変えずに断られるので、応答のいまの状態を見せる。
 * 応答だけが届かなければ、変わったかどうかを読み直して確かめる（公開したのに「非公開」と見せない）。
 * 共同編集者は、1 人ずつボタンで足し引きするので、押すとすぐ送る
 */
export function VisibilityControl({
  id,
  initial,
  publishedRevision,
  onCoEditorsChange,
  onAudienceChange,
}: {
  id: string;
  initial: Applied;
  publishedRevision: number | null;
  onCoEditorsChange: (now: NoteDraft) => void;
  onAudienceChange: (now: NoteDraft) => void;
}) {
  const t = useTranslations('Visibility');
  const tCoEditors = useTranslations('CoEditors');
  const errorMessage = useApiErrorMessage();
  const [applied, setApplied] = useServerValue(initial);
  const { visibility, coEditors } = applied;
  /** found は、この選択を反映しようとして見つかった、版 revision の秘密情報。見せたあとに押せば、確かめたことを送る */
  const [choice, setChoice] = useState<{
    from: Audience;
    to: Audience;
    found?: { revision: number | null; secrets: SecretScan };
  } | null>(null);
  const [status, setStatus] = useState(IDLE);
  /** 公開範囲のダイアログが開いているか */
  const [choosing, setChoosing] = useState(false);
  /** 共同編集者を選ぶ面 */
  const [picker, setPicker] = useState<'unopened' | 'open' | 'closed'>('unopened');
  /** 送っている間か。続けて押したものは同じ描画の中で届くことがあるので、次の描画で変わる status では分からない */
  const sending = useRef(false);
  const radios = useRef<HTMLDivElement>(null);
  const pendingId = useId();
  const applyId = useId();
  // まだ公開していなければ、変わるのは次に公開するときの公開先だけ。もう読める・読めるようになるとは書かない
  const unpublished = publishedRevision === null;

  // 前に送ったものが届いたか分からないなら、変えたのはこの画面かもしれない
  const conflictMessage = () => t(status.kind === 'unknown' ? 'conflictAfterUnknown' : 'conflict');

  // 公開範囲が変わったら（反映できた、ほかの画面で変わった）、前の公開範囲を見て選んだものは捨てる。送っている間は、結果が決まるまで待つ。
  // 選んでいる間に届いた読み直し（WideningCheck）で変わったときは、選んだものが黙って消えないように、わけを出す
  if (choice !== null && status.kind !== 'sending' && !sameAudience(choice.from, applied)) {
    setChoice(null);
    if (status.kind === 'idle' || status.kind === 'unknown') {
      setStatus(
        sameAudience(settledAudience(choice.to), applied)
          ? { kind: 'saved' }
          : { kind: 'failed', message: conflictMessage() },
      );
    }
  }
  // 選ぶ面は非公開になると消える。開いたままにすると、公開に戻ったときに面がひとりでに開き、書いている本文からフォーカスを奪う
  if (picker !== 'unopened' && visibility === 'private') setPicker('unopened');
  const chosen = choice?.to ?? applied;
  const next = settledAudience(chosen);
  const busy = status.kind === 'sending';
  const pending = status.kind === 'unknown' || !sameAudience(next, applied);

  // 見せたあとに公開し直していれば、確かめたのは前の版なので使わない
  const secrets = choice?.found?.revision === publishedRevision ? choice.found.secrets : null;
  // 警告が出たらフォーカスを移す。押したボタンに残すと、キーを押したままか続けて押したときに、読む前に確かめたことになる
  const warning = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 見つけたものが替わるたびに移す。警告が出ていなければ、移す先がない
  useLayoutEffect(() => {
    warning.current?.focus();
  }, [secrets]);
  // まだ公開していなければ、反映しても何も見えるようにならない
  const gained = pending && !unpublished ? gainedReaders(applied, next) : null;
  const widening = useWideningCheck(id, gained !== null);

  // 気づくためだけの確認なので、調べ終わらなくても反映は止めない（公開したものを急いで狭めることがある）
  const mentions = usePublishedMentions({
    id,
    publishedRevision,
    visibility: chosen.visibility,
    picking: choosing || picker === 'open',
  });

  // 反映するかキャンセルすると、押したボタンは消える。フォーカスを、いまの公開範囲へ戻す
  const wasPending = useRef(pending);
  useLayoutEffect(() => {
    if (wasPending.current && !pending && document.activeElement === document.body) {
      radios.current?.querySelector<HTMLElement>('[role=radio][aria-checked=true]')?.focus();
    }
    wasPending.current = pending;
  }, [pending]);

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
      onSettled,
    }: {
      reached: (now: Applied) => boolean;
      onReached: Status;
      /** ほかの画面で先に変わっていて、押したとおりにならなかったときの文 */
      conflict: string;
      failed: string;
      /** 読み直した公開範囲で、同じ操作をもう一度できるか。できなければ failed ではなく conflict を出す */
      canRetry: (now: Applied) => boolean;
      unknown: Status;
      /** 確定したいまの状態を、自動保存に渡す */
      onSettled: (now: NoteDraft) => void;
    },
  ) {
    const wasUnknown = status.kind === 'unknown';
    sending.current = true;
    setStatus({ kind: 'sending' });
    const result = await safe(request);
    const finish = (after: Status) => {
      sending.current = false;
      setStatus(after);
    };
    const settleOr = (current: NoteDraft, otherwise: Status) => {
      const now = appliedOf(current);
      setApplied(now);
      finish(reached(now) ? onReached : otherwise);
      onSettled(current);
      // 離れて出る読む画面と一覧の公開範囲も合わせる。ほかの画面で公開し直していると、自動保存の側は公開先を変えず、書いたことに数えない
      rememberWrite(false);
    };
    const changedElsewhere: Status = { kind: 'failed', message: conflict };
    // 共同編集者を外す操作は、ほかの画面で非公開に変わっていても成功を返す。外せたように見せず、いまの公開範囲を知らせる
    if (result.error === null) return settleOr(result.data, changedElsewhere);
    if (isDefinedError(result.error)) {
      if (result.error.code === 'COMMENTS_CHANGED') {
        await widening.onCommentsChanged();
        return finish(wasUnknown ? status : IDLE);
      }
      if (result.error.code === 'PUBLISH_TARGET_CHANGED' || result.error.code === 'NOTE_PRIVATE') {
        setChoice(null);
        return settleOr(result.error.data.current, changedElsewhere);
      }
      if (result.error.code === 'SECRETS_FOUND') {
        const found = { revision: publishedRevision, secrets: result.error.data.secrets };
        setChoice((current) => current && { ...current, found });
        return finish(wasUnknown ? status : IDLE);
      }
      const message = errorMessage(result.error, failed);
      return finish({ kind: wasUnknown ? 'unknown' : 'failed', message });
    }
    const current = await safe(browserApi.notes.getDraft({ id }));
    if (current.error !== null) return finish(unknown);
    settleOr(
      current.data,
      canRetry(appliedOf(current.data))
        ? { kind: 'failed', message: errorMessage(result.error, failed) }
        : changedElsewhere,
    );
  }

  /** 送っている間は選び直させない（false を返す） */
  function choose(to: Audience): boolean {
    if (sending.current) return false;
    setChoice({ from: applied, to });
    if (status.kind !== 'unknown') setStatus(IDLE);
    return true;
  }

  const chooseReaders = (people: NoteDraft['readers'], reads: boolean) =>
    choose({ ...chosen, readers: withPeople(chosen.readers, people, reads) });

  async function apply() {
    if (sending.current) return;
    if (gained !== null) {
      sending.current = true;
      setStatus({ kind: 'sending' });
      const same = await widening.recheck();
      sending.current = false;
      // わけは、確かめるもの（WideningCheck）の所に出る
      if (!same) return setStatus(status.kind === 'unknown' ? status : IDLE);
    }
    const request = browserApi.notes.changeVisibility({
      id,
      visibility: next.visibility,
      readers: handlesOf(next.readers),
      publishedRevision,
      expectedCommentVersion: gained !== null ? widening.commentVersion : undefined,
      confirmSecrets: secrets !== null ? true : undefined,
      confirmed: {
        visibility: applied.visibility,
        readers: handlesOf(applied.readers),
        // 限定公開で読める人と、非公開にすると外れる人を確認したので、共同編集者の変更も照合する
        ...(next.visibility !== 'public' ? { coEditors: handlesOf(applied.coEditors) } : {}),
      },
    });
    void send(request, {
      reached: (now) => sameAudience(now, next),
      onReached: { kind: 'saved' },
      conflict: conflictMessage(),
      failed: t('failed'),
      canRetry: (now) => sameAudience(now, applied),
      unknown: { kind: 'unknown', message: t('unknown') },
      onSettled: onAudienceChange,
    });
  }

  function changeCoEditor(handle: string, add: boolean): boolean {
    if (sending.current) return false;
    const { addCoEditor, removeCoEditor } = browserApi.notes;
    void send(
      add ? addCoEditor({ params: { id, handle }, body: {} }) : removeCoEditor({ id, handle }),
      {
        reached: (now) =>
          now.visibility !== 'private' &&
          now.coEditors.some((person) => person.handle === handle) === add,
        // 一覧と人数が変わるので、文では知らせない
        onReached: IDLE,
        conflict: t('coEditorsConflict'),
        failed: t('coEditorsFailed'),
        canRetry: (now) => now.visibility !== 'private',
        unknown: { kind: 'failed', message: t('coEditorsUnknown') },
        onSettled: onCoEditorsChange,
      },
    );
    return true;
  }

  /** 選んだものを捨てる。変えられたか分からないあとは、いまの公開範囲が分からないので捨てない */
  function discard() {
    if (status.kind === 'unknown') return;
    setChoice(null);
    setStatus(IDLE);
  }

  const failed = (status.kind === 'failed' || status.kind === 'unknown') && (
    <Failure className="m-0">{status.message}</Failure>
  );
  return (
    <>
      <Dialog
        open={choosing}
        onOpenChange={(open) => {
          // 送っている間は閉じさせない。閉じたあとに失敗しても、気づけないため
          if (!open && sending.current) return;
          setChoosing(open);
          // 開くときに、共同編集者を変えられなかったわけは持ち込まない。共同編集者を送っている間は、送り終えるまで待つ
          if (!sending.current) discard();
        }}
      >
        <DialogTextTrigger className={actionButton}>
          <EyeIcon />
          {t('title')}
        </DialogTextTrigger>
        <DialogContent>
          <DialogTitle>{t('title')}</DialogTitle>
          <div className="grid content-start gap-3 overflow-y-auto overscroll-contain">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <RadioGroup
                ref={radios}
                aria-label={t('title')}
                className="flex flex-wrap items-center gap-x-3 gap-y-1"
                value={chosen.visibility}
                onValueChange={(to) => to !== null && choose({ ...chosen, visibility: to })}
              >
                {noteVisibility.options.map((option) => (
                  <Radio key={option} value={option} className="flex items-center gap-1">
                    {t(`choice.${option}`)}
                  </Radio>
                ))}
              </RadioGroup>
              <span role="status">
                {pending
                  ? t('pending')
                  : status.kind === 'saved' &&
                    t(`${unpublished ? 'savedUnpublished' : 'saved'}.${visibility}`)}
              </span>
              {failed}
            </div>
            {chosen.visibility === 'restricted' && coEditors.length > 0 && (
              <RestrictedAudience readers={chosen.readers} coEditors={coEditors} />
            )}
            {/* ほかの公開範囲に変えて戻しても、まとめて追加の入力と、探している人の結果を失わないよう、隠すだけにする */}
            <div hidden={chosen.visibility !== 'restricted'}>
              <PeoplePicker
                kind="Readers"
                people={chosen.readers}
                busy={busy}
                onChoose={chooseReaders}
              />
            </div>
            <PublishedMentions
              mentions={mentions}
              audience={chosen}
              coEditors={coEditors}
              busy={busy}
              onAdd={(person) => chooseReaders([person], true)}
            />
            {pending && (
              // 確かめるものの「再読み込み」（SectionRetry）が消えるとき、フォーカスをこの欄の初めの文へ移せるよう、名前のある section にする
              <section aria-labelledby={applyId} className={`grid gap-2 ${noticeBox}`}>
                <div id={pendingId} className="grid gap-1">
                  <p id={applyId} className="m-0">
                    {t(`${unpublished ? 'applyUnpublished' : 'apply'}.${next.visibility}`)}
                  </p>
                  <LostPeople {...lostPeople(applied, next)} />
                  {gained !== null && publishedRevision !== null && (
                    <WideningCheck
                      id={id}
                      applied={applied}
                      publishedRevision={publishedRevision}
                      gained={gained}
                      check={widening}
                    />
                  )}
                </div>
                {secrets !== null && (
                  <div ref={warning} role="alert" tabIndex={-1} className={alert}>
                    <SecretWarning secrets={secrets} past={next.visibility === 'public'} />
                  </div>
                )}
              </section>
            )}
          </div>
          <div className={actions}>
            {pending && (
              <Button
                tone="primary"
                disabled={busy || (gained !== null && widening.blocked)}
                aria-describedby={pendingId}
                data-agent-confirm={t('agent', { visibility: next.visibility })}
                onClick={() => void apply()}
              >
                {t(busy ? 'applying' : secrets !== null ? 'applyAnyway' : 'applyAction')}
              </Button>
            )}
            {pending && status.kind !== 'unknown' ? (
              <Button disabled={busy} onClick={discard}>
                {t('cancel')}
              </Button>
            ) : (
              <DialogClose>{t('close')}</DialogClose>
            )}
          </div>
        </DialogContent>
      </Dialog>
      {visibility !== 'private' && (
        /* 上の行は公開のボタンと同じ行なので、並びを動かさないよう、選ぶ欄は浮かせて出す */
        <Popover
          open={picker === 'open'}
          onOpenChange={(open) => setPicker(open ? 'open' : 'closed')}
        >
          <PopoverTextTrigger className={`${actionButton} text-start`}>
            <PeopleIcon />
            {t('coEditors', { count: coEditors.length })}
          </PopoverTextTrigger>
          {/* 続けて選んだ人は、前の応答が返るまで選ぶ欄が覚えている。先に面を閉じても送り終えるよう、一度開いたら閉じても残す */}
          <PopoverContent align="end" keepMounted={picker !== 'unopened'}>
            <PopoverTitle>{tCoEditors('title')}</PopoverTitle>
            <PeoplePicker
              kind="CoEditors"
              people={coEditors}
              busy={busy}
              onChoose={(people, writes) =>
                people.every(({ handle }) => changeCoEditor(handle, writes))
              }
            />
            {picker === 'open' && (
              <PublishedMentions
                mentions={mentions}
                audience={chosen}
                coEditors={coEditors}
                busy={busy}
              />
            )}
            {picker === 'open' && failed}
          </PopoverContent>
        </Popover>
      )}
      {/* 変えられなかったわけは、面を閉じたあとに届いても、ほかの画面で非公開に変わって面が消えても見えるようにする。公開範囲を変えられたか分からないあとも、ダイアログを閉じただけで前の公開範囲が確かなように見せない */}
      {picker !== 'open' && !choosing && failed && (
        <>
          {visibility === 'private' && <span>{t('choice.private')}</span>}
          {failed}
        </>
      )}
    </>
  );
}
