'use client';

import { IMAGE_MAX_BYTES } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog';
import {
  ArrowUpRightIcon,
  CheckIcon,
  CropIcon,
  GridIcon,
  RedoIcon,
  SquareIcon,
  UndoIcon,
  XIcon,
} from '../../components/ui/icons';
import { Toolbar, ToolbarButton, ToolbarToggle } from '../../components/ui/toolbar';
import { attachmentFilename } from '../../lib/file-paste';
import {
  drawEdits,
  exportImage,
  type OpenedImage,
  type OpenFailure,
  openImage,
} from '../../lib/image-canvas';
import {
  type Area,
  addEdit,
  areaBetween,
  arrowPath,
  drawnEdit,
  type EditHistory,
  framePath,
  type ImageEdit,
  type ImageTool,
  inspectionCenter,
  noEdits,
  outline,
  type Point,
  redoEdit,
  strokeWidth,
  toImagePoint,
  undoEdit,
  visibleArea,
} from '../../lib/image-edit';
import { actions, alert } from '../styles';
import { DiscardGuard } from './discard-guard';

const TOOLS = [
  { tool: 'crop', icon: CropIcon },
  { tool: 'arrow', icon: ArrowUpRightIcon },
  { tool: 'rect', icon: SquareIcon },
  { tool: 'mosaic', icon: GridIcon },
] as const satisfies { tool: ImageTool; icon: unknown }[];

/** これより小さなドラッグ（画面の px）は、押しただけとみなす */
const MINIMUM_DRAG = 4;

const MIB = 1024 * 1024;

/**
 * 本文の画像を編集するダイアログ。ツールを選んで画像の上をドラッグすると、離したところで 1 つの編集になる。
 * 確定すると、元の解像度で描き直した 1 枚の画像を onSave に渡す。アップロードと本文の置き換えは MarkdownEditor が行う。
 * 編集してから閉じるときは、破棄してよいかを確かめる。使うときだけ読み込む
 */
export function PhotoDialog({
  url,
  initial,
  onEdit,
  onSave,
  onClose,
  finalFocus,
}: {
  /** 編集する画像（/files/…） */
  url: string;
  /** 画面を離れる前の、確定していない編集。なければ null */
  initial: EditHistory | null;
  /** 編集するたびに、確定していない編集を受け取る。すべて取り消したら null */
  onEdit: (history: EditHistory | null) => void;
  /** 編集した画像を受け取り、ダイアログを閉じて、アップロードしたら替える。替えられなければ、閉じずにわけを返す */
  onSave: (file: File) => string | null;
  onClose: () => void;
  /** 閉じたあとにフォーカスを戻す所 */
  finalFocus: () => HTMLElement | null;
}) {
  const t = useTranslations('BodyEditor.photo');
  const [opened, setOpened] = useState<OpenedImage | OpenFailure | null>(null);
  const [history, setHistory] = useState(initial ?? noEdits);
  const [tool, setTool] = useState<ImageTool>('crop');
  const [inspect, setInspect] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const closed = useRef(false);

  useEffect(() => {
    const stop = new AbortController();
    void openImage(url, stop.signal).then((result) => {
      if (!stop.signal.aborted) setOpened(result);
    });
    return () => stop.abort();
  }, [url]);

  const image = opened !== null && 'source' in opened ? opened : null;
  const failure = opened !== null && 'reason' in opened ? opened : null;
  const { edits, undone } = history;
  const changed = edits.length > 0;

  function edit(next: typeof history) {
    setHistory(next);
    onEdit(next.edits.length > 0 ? next : null);
    setError(null);
  }

  /** 作った画像を渡す。作れなかったか、渡せなければわけを返す */
  function given(image: OpenedImage, blob: Blob | null): string | null {
    if (blob === null) return t('saveFailed');
    if (blob.size > IMAGE_MAX_BYTES) return t('tooManyBytes', { max: IMAGE_MAX_BYTES / MIB });
    return onSave(
      new File([blob], editedFilename(url, image.type, blob.type), { type: blob.type }),
    );
  }

  async function save() {
    if (image === null || canvas.current === null) return;
    setSaving(true);
    setError(null);
    const blob = await exportImage(canvas.current, visibleArea(image, edits), image.type);
    // 作っている間に破棄して閉じたら、本文に入れない
    if (closed.current) return;
    const refused = given(image, blob);
    if (refused === null) return;
    setError(refused);
    setSaving(false);
  }

  function close() {
    if (changed) setDiscarding(true);
    else onClose();
  }
  function discard() {
    closed.current = true;
    onClose();
  }

  function shortcut(event: KeyboardEvent) {
    if (saving || event.altKey || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    const redo = key === 'y' || (key === 'z' && event.shiftKey);
    if (!redo && key !== 'z') return;
    event.preventDefault();
    if (!inspect) edit(redo ? redoEdit(history) : undoEdit(history));
  }

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      {/* 描くにはドラッグが要るので、エージェントは操作できない（本文には API の添付で入れる） */}
      <DialogContent
        size="screen"
        finalFocus={finalFocus}
        data-agent-hidden=""
        onKeyDown={shortcut}
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <DialogTitle>{t('edit')}</DialogTitle>
          <div className="sr-only">
            <DialogDescription>{t('guide')}</DialogDescription>
          </div>
          {image !== null && (
            <Button size="small" onClick={() => setInspect(!inspect)}>
              {t(inspect ? 'backToEdit' : 'actualSize')}
            </Button>
          )}
          {!inspect && (
            <Toolbar aria-label={t('tools')}>
              {TOOLS.map(({ tool: name, icon: Icon }) => (
                <ToolbarToggle
                  key={name}
                  pressed={tool === name}
                  onPressedChange={() => setTool(name)}
                >
                  {/* 狭い画面では名前だけで幅を使い切るので、アイコンを出さない */}
                  <Icon className="max-sm:hidden" />
                  {t(name)}
                </ToolbarToggle>
              ))}
              <ToolbarButton
                aria-label={t('undo')}
                title={t('undo')}
                disabled={saving || !changed}
                onClick={() => edit(undoEdit(history))}
              >
                <UndoIcon />
              </ToolbarButton>
              <ToolbarButton
                aria-label={t('redo')}
                title={t('redo')}
                disabled={saving || undone.length === 0}
                onClick={() => edit(redoEdit(history))}
              >
                <RedoIcon />
              </ToolbarButton>
            </Toolbar>
          )}
        </div>
        <div className="grid min-h-0 grid-cols-[minmax(0,1fr)] rounded-control bg-subtle-bg p-2">
          {opened === null && (
            <p role="status" className="m-auto text-muted">
              {t('loading')}
            </p>
          )}
          {failure !== null && (
            <p role="alert" className={`${alert} m-auto`}>
              {failure.reason === 'tooLarge'
                ? t('tooLarge', { width: failure.width, height: failure.height })
                : t(failure.reason)}
            </p>
          )}
          {image !== null && (
            <Stage
              ref={canvas}
              image={image}
              edits={edits}
              tool={tool}
              inspect={inspect}
              disabled={saving || inspect}
              onDraw={(drawn) => edit(addEdit(history, drawn))}
            />
          )}
        </div>
        <div className="grid gap-2">
          <div role="status" className="empty:hidden">
            {(tool === 'mosaic' || edits.some((e) => e.tool === 'mosaic')) && (
              <p className="m-0 rounded-control border border-notice/30 bg-notice-bg px-4 py-2 text-meta">
                {t('mosaicNotice')}
              </p>
            )}
          </div>
          <div className={`${actions} items-center`}>
            <Button tone="primary" disabled={saving || !changed} onClick={() => void save()}>
              <CheckIcon />
              {t('apply')}
            </Button>
            <Button onClick={close}>
              <XIcon />
              {t('cancel')}
            </Button>
            {saving && (
              <span role="status" className="text-muted">
                {t('saving')}
              </span>
            )}
            {error && (
              <span role="alert" className="text-danger">
                {error}
              </span>
            )}
          </div>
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

/** もとの画像の名前を引き継ぐ。ブラウザーが元の種類で書き出せずに種類が変わったら、拡張子を合わせる */
function editedFilename(url: string, from: string, to: string): string {
  const name = attachmentFilename(url, 'image');
  return from === to ? name : `${name.replace(/\.[^.]*$/, '')}.${to.split('/')[1]}`;
}

/**
 * 編集の結果を元の解像度の canvas（ref）に描き、切り抜いて残る範囲だけを見せる。引いている途中の線は、上に重ねた SVG に出す。
 * マウスでも指でもペンでも、押してから離すまでの線を 1 つの編集として onDraw に渡す
 */
function Stage({
  ref,
  image,
  edits,
  tool,
  disabled,
  inspect,
  onDraw,
}: {
  ref: RefObject<HTMLCanvasElement | null>;
  image: OpenedImage;
  edits: readonly ImageEdit[];
  tool: ImageTool;
  disabled: boolean;
  inspect: boolean;
  onDraw: (edit: ImageEdit) => void;
}) {
  const t = useTranslations('BodyEditor.photo');
  const [line, setLine] = useState<{ from: Point; to: Point } | null>(null);
  const visible = useMemo(() => visibleArea(image, edits), [image, edits]);
  const viewport = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const frame = viewport.current;
    if (!inspect || frame === null) return;
    const center = inspectionCenter(visible, edits);
    const align = () => {
      frame.scrollLeft = center.x - frame.clientWidth / 2;
      frame.scrollTop = center.y - frame.clientHeight / 2;
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [inspect, visible, edits]);

  useLayoutEffect(() => {
    if (ref.current === null) return;
    const color = getComputedStyle(ref.current).getPropertyValue('--color-danger').trim();
    drawEdits(ref.current, image, edits, color);
  }, [ref, image, edits]);

  const pointAt = (event: PointerEvent) =>
    toImagePoint(event, event.currentTarget.getBoundingClientRect(), visible);

  function release(event: PointerEvent) {
    if (line === null || !event.isPrimary) return;
    setLine(null);
    if (disabled) return;
    const scale = event.currentTarget.getBoundingClientRect().width / visible.width;
    const drawn = drawnEdit(tool, line.from, pointAt(event), MINIMUM_DRAG / scale);
    if (drawn !== null) onDraw(drawn);
  }

  const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;
  return (
    <section
      ref={viewport}
      aria-label={t(inspect ? 'actualSize' : 'canvas')}
      tabIndex={inspect ? 0 : undefined}
      className="flex min-h-0 overflow-auto"
      style={{ containerType: 'size' }}
    >
      <div
        className={`relative m-auto shrink-0 select-none overflow-hidden ${inspect ? 'pointer-events-none' : 'cursor-crosshair touch-none'}`}
        // 編集時は全体を枠に収め、原寸確認では切り抜いた範囲をそのままの大きさで見せる。
        style={{
          aspectRatio: `${visible.width} / ${visible.height}`,
          width: inspect
            ? visible.width
            : `min(100cqw, ${(visible.width / visible.height) * 100}cqh, ${visible.width}px)`,
        }}
        onPointerDown={(event) => {
          if (disabled || !event.isPrimary || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          const from = pointAt(event);
          setLine({ from, to: from });
        }}
        onPointerMove={(event) => {
          if (line !== null && event.isPrimary) setLine({ ...line, to: pointAt(event) });
        }}
        onPointerUp={release}
        onPointerCancel={() => setLine(null)}
      >
        <canvas
          ref={ref}
          role="img"
          aria-label={t('canvas')}
          width={image.width}
          height={image.height}
          className="absolute max-w-none"
          style={{
            width: percent(image.width, visible.width),
            left: percent(-visible.x, visible.width),
            top: percent(-visible.y, visible.height),
          }}
        />
        {line !== null && <Draft tool={tool} line={line} visible={visible} />}
      </div>
    </section>
  );
}

/** 引いている途中の線。矢印と枠はできあがりと同じ形で、切り抜きとモザイクは囲んでいる範囲を見せる */
function Draft({
  tool,
  line: { from, to },
  visible,
}: {
  tool: ImageTool;
  line: { from: Point; to: Point };
  visible: Area;
}) {
  const area = areaBetween(from, to);
  const width = strokeWidth(visible);
  return (
    <svg
      aria-hidden="true"
      viewBox={`${visible.x} ${visible.y} ${visible.width} ${visible.height}`}
      className="pointer-events-none absolute inset-0 size-full"
    >
      {tool === 'arrow' && (from.x !== to.x || from.y !== to.y) && (
        <path d={arrowPath(from, to, width)} className="fill-danger" />
      )}
      {tool === 'rect' && (
        <path d={framePath(area, width)} fillRule="evenodd" className="fill-danger" />
      )}
      {tool === 'crop' && (
        // 残らない所を暗くする
        <path d={outline(visible) + outline(area)} fillRule="evenodd" className="fill-fg/40" />
      )}
      {(tool === 'crop' || tool === 'mosaic') && (
        <rect
          {...area}
          className={`stroke-accent ${tool === 'mosaic' ? 'fill-fg/40' : 'fill-none'}`}
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
      )}
    </svg>
  );
}
