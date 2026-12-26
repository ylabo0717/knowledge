'use client';

import { IMAGE_MAX_BYTES } from '@knowledge/contract';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '../../components/ui/dialog';
import { CheckIcon, PenIcon, XIcon } from '../../components/ui/icons';
import {
  type DiagramRequest,
  diagramEditorUrl,
  diagramFile,
  diagramXml,
  readDiagramMessage,
} from '../../lib/diagram';
import { attachmentFilename } from '../../lib/file-paste';
import { FailureMessage } from '../failure-message';
import { actions } from '../styles';
import { DiscardGuard } from './discard-guard';

interface DiagramDialogProps {
  /** 描き直すもとの図（/files/…）。新しい図なら null */
  url: string | null;
  /** 画面を離れる前の描きかけの図。なければ null */
  initial: string | null;
  /** 図が変わるたびに、描きかけの図を受け取る */
  onEdit: (xml: string) => void;
  /** 描いた図を受け取り、ダイアログを閉じて、アップロードしたら本文に入れる。入れられなければ、閉じずにわけを返す */
  onSave: (file: File) => string | null;
  onClose: () => void;
  /** 閉じたあとにフォーカスを戻す所 */
  finalFocus: () => HTMLElement | null;
}

const MIB = 1024 * 1024;
/** 打ち終えさせた文字で図が変わったかの返事を待つ長さ。変わらなければ返事は来ない。実測は 26〜59 ミリ秒 */
const ANSWER_MS = 200;

/**
 * 図を描くダイアログ。画面いっぱいに図のエディター（切り離した枠の中の draw.io。lib/diagram.ts）を出し、
 * 確定すると、編集用のデータの入った SVG にして onSave に渡す。描きかけで閉じるときは、捨ててよいかを確かめる。
 * 大きすぎて送れない図は渡さず、減らして確定し直せるよう、描いた図を残してわけを出す
 */
export function DiagramDialog({
  url,
  initial,
  onEdit,
  onSave,
  onClose,
  finalFocus,
}: DiagramDialogProps) {
  const t = useTranslations('BodyEditor.diagram');
  const locale = useLocale();
  const frame = useRef<HTMLIFrameElement>(null);
  /** 頼んだ書き出しを待つのをやめる */
  const exporting = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'saving'>('loading');
  /** 描きかけの図。何も変えていなければ null */
  const [drawn, setDrawn] = useState(initial);
  const changed = drawn !== null;
  const [error, setError] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);

  // 枠はオリジンを持たないので、宛先のオリジンは指定できない。渡すのは、その枠で開く図だけ
  const send = (request: DiagramRequest) =>
    frame.current?.contentWindow?.postMessage(JSON.stringify(request), '*');

  /** 描きかけの図か、もとの図（新しい図なら空）を開く。読めなければ、空の図で上書きさせないよう、開かずにわけを出す */
  async function load() {
    try {
      const xml = drawn ?? (url === null ? '' : await readDiagram(url));
      send({ action: 'load', autosave: 1, xml });
      setPhase('ready');
    } catch {
      setError(t('loadFailed'));
    }
  }

  /** 打ち終えさせた文字の返事を待っている間なら、返事のあとにする操作（なければ null）と、待つのをやめる時計 */
  const answer = useRef<{ next: ((changed: boolean) => void) | null; timer: number } | null>(null);
  /** 返事を待っているか。待つ間は、まだ何も変わっていなくても「変更を反映」を押せるようにする */
  const [asking, setAsking] = useState(false);
  function answered(changed: boolean) {
    const waited = answer.current;
    if (waited === null) return;
    window.clearTimeout(waited.timer);
    answer.current = null;
    setAsking(false);
    waited.next?.(changed);
  }
  /** 図が変わったかが決まってから action をする。返事を待っていなければ、すぐにする */
  function onceAnswered(action: (changed: boolean) => void) {
    if (answer.current === null) action(changed);
    else answer.current.next = action;
  }

  function save(changed: boolean) {
    if (phase !== 'ready' || !changed) return;
    setPhase('saving');
    setError(null);
    // 書き出しを待つ間にほかのページへ移ると、下の effect の受け口は片付く。確定した図を失わないよう、
    // この書き出しだけは、届くか破棄するまで受け口を残す
    const waiting = new AbortController();
    exporting.current = waiting;
    const source = frame.current?.contentWindow;
    window.addEventListener(
      'message',
      (event) => {
        const message = event.source === source ? readDiagramMessage(event.data) : null;
        if (message?.event !== 'export') return;
        waiting.abort();
        exported(message.data);
      },
      { signal: waiting.signal },
    );
    send({ action: 'export', format: 'xmlsvg' });
  }

  function exported(data: string) {
    const file = diagramFile(data, attachmentFilename(url, t('filename')));
    const refused =
      file.size <= IMAGE_MAX_BYTES
        ? onSave(file)
        : t('tooManyBytes', { max: IMAGE_MAX_BYTES / MIB });
    if (refused === null) return;
    setError(refused);
    setPhase('ready');
  }

  const received = useEffectEvent((event: MessageEvent) => {
    if (event.source !== frame.current?.contentWindow) return;
    const message = readDiagramMessage(event.data);
    switch (message?.event) {
      case 'init':
        void load();
        return;
      case 'autosave':
        setDrawn(message.xml);
        onEdit(message.xml);
        answered(true);
        return;
      case 'save':
        save(changed);
        return;
    }
  });
  // 図形の文字は、打ち終えるまで autosave にも書き出しにも入らない。枠の外（確定・キャンセルのボタンなど）へ
  // フォーカスが移ったら打ち終えさせ、文字だけを変えたときも、変えたことが分かるようにする。
  // 変わったときの返事は遅れて届くので、すぐ押したボタンは返事を待ってから動かす
  const leftFrame = useEffectEvent(() => {
    if (phase !== 'ready') return;
    send({ action: 'resetEditor' });
    if (changed || answer.current !== null) return;
    answer.current = { next: null, timer: window.setTimeout(unanswered, ANSWER_MS) };
    setAsking(true);
  });
  const unanswered = useEffectEvent(() => answered(false));
  useEffect(() => {
    const listener = (event: MessageEvent) => received(event);
    const onFocus = () => leftFrame();
    window.addEventListener('message', listener);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('message', listener);
      window.removeEventListener('focus', onFocus);
      window.clearTimeout(answer.current?.timer);
      answer.current = null;
      setAsking(false);
    };
  }, []);

  const saving = phase === 'saving';
  const close = () => onceAnswered((changed) => (changed ? setDiscarding(true) : onClose()));
  function discard() {
    exporting.current?.abort();
    onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      {/* 中の図のエディターはエージェントが操作できない（本文には API の添付で入れる） */}
      <DialogContent size="screen" finalFocus={finalFocus} data-agent-hidden="">
        <DialogTitle>{t(url === null ? 'draw' : 'edit')}</DialogTitle>
        <div className="relative min-h-0">
          <iframe
            ref={frame}
            src={diagramEditorUrl(locale)}
            title={t('editor')}
            // 応答の CSP（next.config.ts）と同じ制限。allow-same-origin と allow-popups は付けない
            sandbox="allow-scripts allow-modals allow-downloads"
            className="box-border block size-full rounded-control border border-border"
          />
          {phase === 'loading' && error === null && (
            <p
              role="status"
              className="absolute inset-0 m-0 grid place-items-center rounded-control bg-bg text-muted"
            >
              {t('loading')}
            </p>
          )}
        </div>
        <div className={`${actions} items-center`}>
          <Button
            tone="primary"
            disabled={phase !== 'ready' || !(changed || asking)}
            onClick={() => onceAnswered(save)}
          >
            {url === null ? <PenIcon /> : <CheckIcon />}
            {t(url === null ? 'insert' : 'apply')}
          </Button>
          <Button onClick={close}>
            <XIcon />
            {t('cancel')}
          </Button>
          {saving && (
            <span role="status" className="text-muted">
              {t('exporting')}
            </span>
          )}
          {error && (
            <span role="alert" className="text-danger">
              <FailureMessage>{error}</FailureMessage>
            </span>
          )}
        </div>
        <DiscardGuard
          changed={changed}
          open={discarding}
          onOpenChange={setDiscarding}
          title={t('discardTitle')}
          onDiscard={discard}
        />
      </DialogContent>
    </Dialog>
  );
}

/** 添付の図の、編集用のデータを読む */
async function readDiagram(url: string): Promise<string> {
  const response = await fetch(url);
  const xml = response.ok ? diagramXml(await response.text()) : null;
  // biome-ignore lint/plugin: 開発者に向けた文で、画面には出ない
  if (xml === null) throw new Error(`${url} を図として読めませんでした（${response.status}）`);
  return xml;
}
