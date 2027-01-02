'use client';

import { IMAGE_MAX_BYTES } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import {
  type KeyboardEvent,
  type MouseEvent,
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
  CircleIcon,
  CropIcon,
  DropletIcon,
  LineIcon,
  NumberIcon,
  RedoIcon,
  RotateIcon,
  SelectIcon,
  SquareIcon,
  TextIcon,
  UndoIcon,
} from '../../components/ui/icons';
import { Input } from '../../components/ui/input';
import { Toolbar, ToolbarButton, ToolbarToggle } from '../../components/ui/toolbar';
import { attachmentFilename } from '../../lib/file-paste';
import {
  drawEdits,
  exportImage,
  loadLabelFont,
  type OpenedImage,
  type OpenFailure,
  openImage,
} from '../../lib/image-canvas';
import {
  type Area,
  addEdit,
  type Drag,
  dragMark,
  drawnEdit,
  type EditHistory,
  type Handle,
  handleAt,
  handlesOf,
  type ImageEdit,
  type ImageTool,
  inspectionCenter,
  keepInside,
  LABEL_INK,
  LABEL_MAX,
  type Label,
  LINE_WIDTHS,
  type LineStyle,
  labelAt,
  labelBox,
  linePath,
  type Mark,
  type MarkColor,
  markAt,
  noEdits,
  outline,
  type Picture,
  type PlacedEdit,
  type Point,
  pictureOf,
  pillPath,
  placeMark,
  redoEdit,
  toImagePoint,
  undoEdit,
} from '../../lib/image-edit';
import { actions, alert } from '../styles';
import { DiscardGuard } from './discard-guard';

const TOOLS = [
  { tool: 'select', icon: SelectIcon },
  { tool: 'crop', icon: CropIcon },
  { tool: 'arrow', icon: ArrowUpRightIcon },
  { tool: 'rect', icon: SquareIcon },
  { tool: 'ellipse', icon: CircleIcon },
  { tool: 'number', icon: NumberIcon },
  { tool: 'text', icon: TextIcon },
  { tool: 'blur', icon: DropletIcon },
] as const satisfies { tool: ImageTool; icon: unknown }[];

/** ツールごとに選べるもの。line は線の太さと色、color は色だけ */
const SETTINGS: Record<ImageTool, 'line' | 'color' | null> = {
  // 選んだものによって出し入れすると、画像の大きさが変わって押した所がずれるので、いつも出しておく
  select: 'line',
  crop: null,
  arrow: 'line',
  rect: 'line',
  ellipse: 'line',
  number: 'color',
  text: 'color',
  blur: null,
};

const WIDTHS = Object.keys(LINE_WIDTHS) as LineStyle['width'][];

const COLORS = Object.keys(LABEL_INK) as MarkColor[];

/** 色を選ぶボタンと、引いている途中の線と印の塗り */
const FILLS: Record<MarkColor, string> = {
  red: 'fill-mark-red',
  yellow: 'fill-mark-yellow',
  green: 'fill-mark-green',
  blue: 'fill-mark-blue',
  black: 'fill-mark-black',
  white: 'fill-mark-white',
};

/** これより小さなドラッグ（画面の px）は、押しただけとみなす */
const MINIMUM_DRAG = 4;

/** 描いたものをつかめる、線や中心からの距離（画面の px）。指でも外さない大きさにする */
const REACH = 22;

const MIB = 1024 * 1024;

/**
 * 本文の画像を編集するダイアログ。ツールを選んで画像の上をドラッグすると、離したところで 1 つの編集になる。番号と文字は、押した所に置き、引いて動かす。
 * 「選択」では、描いてあるものを選んで、場所・形・色・太さを直す。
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
  /** 次に描くものの色と太さ。番号と文字には、色だけを使う */
  const [pen, setPen] = useState<LineStyle>({ color: 'red', width: 'medium' });
  /** 次に置く文字 */
  const [text, setText] = useState('');
  /** 選んでいるもの（Mark の id）。描いた直後は、それを選んでおく */
  const [selected, setSelected] = useState<number | null>(null);
  const [inspect, setInspect] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const textInput = useRef<HTMLInputElement>(null);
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
  const settings = SETTINGS[tool];
  const picture = useMemo(() => image && pictureOf(image, edits), [image, edits]);
  const mark = tool === 'select' && picture !== null ? markOf(picture, selected) : null;
  /** いま出している色と太さ。「選択」では、選んでいるもの。選んでいなければ null */
  const style: Partial<LineStyle> | null = tool === 'select' ? mark && styleOf(mark) : pen;

  function edit(next: typeof history) {
    setHistory(next);
    onEdit(next.edits.length > 0 ? next : null);
    setError(null);
  }

  /** 色か太さを選ぶ。「選択」では選んでいるものを、ほかのツールでは次に描くものを変える */
  function choose(next: Partial<LineStyle>) {
    if (tool !== 'select') setPen({ ...pen, ...next });
    else if (mark !== null) edit(addEdit(history, { tool: 'style', id: mark.id, style: next }));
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
    if (image === null || picture === null || canvas.current === null) return;
    setSaving(true);
    setError(null);
    const blob = await exportImage(canvas.current, picture.visible, image.type);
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
    // 文字の欄では、打った文字を取り消す
    if (event.target === textInput.current) return;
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
            <Toolbar wrap aria-label={t('tools')}>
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
                aria-label={t('rotate')}
                title={t('rotate')}
                disabled={saving || image === null}
                onClick={() => edit(addEdit(history, { tool: 'rotate' }))}
              >
                <RotateIcon />
              </ToolbarButton>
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
          {!inspect && settings !== null && (
            <Toolbar wrap aria-label={t(tool === 'select' ? 'selectedStyle' : settings)}>
              {/* 狭い画面では、太さと色の間で折り返す */}
              {settings === 'line' && (
                <div className="flex gap-0.5">
                  {WIDTHS.map((width) => (
                    <ToolbarToggle
                      key={width}
                      aria-label={t(`lineWidth.${width}`)}
                      title={t(`lineWidth.${width}`)}
                      disabled={saving || style?.width === undefined}
                      pressed={style?.width === width}
                      onPressedChange={(pressed) => pressed && choose({ width })}
                    >
                      <LineIcon strokeWidth={LINE_WIDTHS[width] * 4} />
                    </ToolbarToggle>
                  ))}
                </div>
              )}
              <div className="flex gap-0.5">
                {COLORS.map((color) => (
                  <ToolbarToggle
                    key={color}
                    aria-label={t(`colors.${color}`)}
                    title={t(`colors.${color}`)}
                    disabled={saving || style === null}
                    pressed={style?.color === color}
                    onPressedChange={(pressed) => pressed && choose({ color })}
                  >
                    <CircleIcon strokeWidth={1} className={`stroke-muted ${FILLS[color]}`} />
                  </ToolbarToggle>
                ))}
              </div>
            </Toolbar>
          )}
          {!inspect && tool === 'text' && (
            <Input
              ref={textInput}
              className="w-60 max-w-full"
              aria-label={t('label')}
              placeholder={t('label')}
              maxLength={LABEL_MAX}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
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
          {image !== null && picture !== null && (
            <Stage
              ref={canvas}
              image={image}
              picture={picture}
              tool={tool}
              pen={pen}
              text={text.trim()}
              inspect={inspect}
              disabled={saving || inspect}
              selected={mark}
              onSelect={setSelected}
              onDraw={(drawn) => {
                edit(addEdit(history, drawn));
                if (drawn.tool !== 'place') setSelected(edits.length);
                if (drawn.tool === 'text') setText('');
              }}
              onTextNeeded={() => textInput.current?.focus()}
            />
          )}
        </div>
        <div className="grid gap-2">
          <div role="status" className="empty:hidden">
            {(tool === 'blur' || edits.some((e) => e.tool === 'blur')) && (
              <p className="m-0 rounded-control border border-notice/30 bg-notice-bg px-4 py-2 text-meta">
                {t('blurNotice')}
              </p>
            )}
          </div>
          <div className={`${actions} items-center`}>
            <Button tone="primary" disabled={saving || !changed} onClick={() => void save()}>
              {t('apply')}
            </Button>
            <Button onClick={close}>{t('cancel')}</Button>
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

/** id のもの。取り消したか切り落として、なくなっていれば null */
const markOf = ({ shapes, labels }: Picture, id: number | null): Mark | null =>
  [...shapes, ...labels].find((mark): mark is Mark => mark.id === id && !isBlur(mark)) ?? null;
const isBlur = (mark: object) => 'tool' in mark && mark.tool === 'blur';

/** 描いてあるものの、選び直せる色と太さ */
const styleOf = (mark: Mark): Partial<LineStyle> =>
  'line' in mark ? mark.line : { color: mark.color };

/** 画像の上を押してから離すまで */
type Hold = { picture: Picture } & (
  | Drag
  /**
   * つかんだもの。start は押したとき、mark はいま見せている形で、離すと確定する。from は押した所。
   * handle があれば、そこだけを引いて形を変える。placing があれば、これから置く番号か文字
   */
  | {
      start: Mark;
      mark: Mark;
      from: Point;
      handle: Handle | null;
      placing: PlacedEdit | null;
      moved: boolean;
    }
);

/**
 * 編集の結果を元の解像度の canvas（ref）に描き、切り抜いて残る範囲だけを見せる。引いている途中の線と印は、上に重ねた SVG に出す。
 * マウスでも指でもペンでも、押してから離すまでを 1 つの編集として onDraw に渡す
 */
function Stage({
  ref,
  image,
  picture,
  tool,
  pen,
  text,
  disabled,
  inspect,
  selected,
  onSelect,
  onDraw,
  onTextNeeded,
}: {
  ref: RefObject<HTMLCanvasElement | null>;
  image: OpenedImage;
  picture: Picture;
  tool: ImageTool;
  /** これから描くものの色と太さ */
  pen: LineStyle;
  /** 文字のツールで置く文字 */
  text: string;
  disabled: boolean;
  inspect: boolean;
  /** 「選択」で選んでいるもの */
  selected: Mark | null;
  onSelect: (id: number | null) => void;
  onDraw: (edit: ImageEdit) => void;
  /** 文字を入れずに置こうとした */
  onTextNeeded: () => void;
}) {
  const t = useTranslations('BodyEditor.photo');
  const [held, setHeld] = useState<Hold | null>(null);
  // 引いている間に元に戻したり回したりしたら、押した所の意味が変わるので、なかったことにする
  const hold = held?.picture === picture ? held : null;
  const { visible } = picture;
  const viewport = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const frame = viewport.current;
    if (!inspect || frame === null) return;
    const center = inspectionCenter(picture);
    const align = () => {
      frame.scrollLeft = center.x - frame.clientWidth / 2;
      frame.scrollTop = center.y - frame.clientHeight / 2;
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [inspect, picture]);

  const moving =
    hold !== null && 'mark' in hold && hold.moved && hold.placing === null ? hold.mark.id : null;
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (canvas === null) return;
    // 動かしているものは、上に重ねたほうだけを見せる
    const labels = picture.labels.filter((label) => label.id !== moving);
    const shapes = picture.shapes.filter((shape) => shape.id !== moving);
    const draw = () => drawEdits(canvas, image, { ...picture, shapes, labels });
    draw();
    let stale = false;
    void loadLabelFont(canvas, labels).then((loaded) => {
      if (loaded && !stale) draw();
    });
    return () => {
      stale = true;
    };
  }, [ref, image, picture, moving]);

  const pointAt = (event: MouseEvent) =>
    toImagePoint(event, event.currentTarget.getBoundingClientRect(), visible);
  /** 画面の 1px にあたる、画像の画素の数 */
  const pixelsPerPx = (event: MouseEvent) =>
    visible.width / event.currentTarget.getBoundingClientRect().width;

  const reach = (event: MouseEvent) => REACH * pixelsPerPx(event);
  const pressedLabel = (event: MouseEvent) =>
    picture.labels[labelAt(picture.labels, pointAt(event), visible, reach(event)) ?? -1] ?? null;

  function press(event: PointerEvent) {
    const from = pointAt(event);
    const grab = (start: Mark, handle: Handle | null = null, placing: PlacedEdit | null = null) =>
      setHeld({ picture, start, mark: start, from, handle, placing, moved: false });
    if (tool === 'select') {
      const handle = selected && handleAt(selected, from, reach(event));
      const mark = handle === null ? markAt(picture, from, reach(event)) : selected;
      onSelect(mark?.id ?? null);
      if (mark !== null) grab(mark, handle);
      return;
    }
    if (tool !== 'number' && tool !== 'text') {
      setHeld({ picture, tool, line: pen, from, to: from });
      return;
    }
    const pressed = pressedLabel(event);
    if (pressed !== null) {
      grab(pressed);
      return;
    }
    if (tool === 'text' && text === '') return;
    const { color } = pen;
    const next = { at: from, color, text: tool === 'text' ? text : String(picture.numbers + 1) };
    const at = keepInside(next, visible);
    // まだ並びに入っていないので、どの番号とも重ならない id にする
    grab(
      { ...next, at, id: -1 },
      null,
      tool === 'text' ? { tool, color, at, text } : { tool, color, at },
    );
  }

  /** 押した所から event の所まで引いたとき */
  function dragged(current: Hold, event: PointerEvent): Hold {
    const to = pointAt(event);
    if (!('mark' in current)) return { ...current, to };
    const { start, from, handle } = current;
    const by = { x: to.x - from.x, y: to.y - from.y };
    const minimum = MINIMUM_DRAG * pixelsPerPx(event);
    // 押しただけで、指の震えの分だけずらさない
    const moved = current.moved || Math.hypot(by.x, by.y) >= minimum;
    return moved
      ? { ...current, moved, mark: dragMark(start, handle, by, visible, minimum) }
      : current;
  }

  function release(event: PointerEvent) {
    if (!event.isPrimary) return;
    setHeld(null);
    if (disabled || hold === null) return;
    const done = dragged(hold, event);
    if (!('mark' in done)) {
      const drawn = drawnEdit(done, MINIMUM_DRAG * pixelsPerPx(event));
      if (drawn !== null) onDraw(drawn);
      return;
    }
    const { placing, mark, moved } = done;
    if (placing !== null && 'at' in mark) onDraw({ ...placing, at: mark.at });
    else if (moved) onDraw(placeMark(mark));
  }

  /** 選んでいるものの、いま見せている形 */
  const chosen =
    hold !== null && 'mark' in hold && hold.mark.id === selected?.id ? hold.mark : selected;
  const frame = chosen && frameOf(chosen, visible);
  const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;
  return (
    <section
      ref={viewport}
      aria-label={t(inspect ? 'actualSize' : 'canvas')}
      tabIndex={inspect ? 0 : undefined}
      className="flex min-h-0 overflow-auto"
      style={{ containerType: 'size' }}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: 画像の上の位置を指す操作で、キーでは代えられない */}
      <div
        className={`relative m-auto shrink-0 select-none overflow-hidden ${inspect ? 'pointer-events-none' : `touch-none ${tool === 'select' ? 'cursor-default' : 'cursor-crosshair'}`}`}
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
          press(event);
        }}
        onPointerMove={(event) => {
          if (hold !== null && event.isPrimary) setHeld(dragged(hold, event));
        }}
        onPointerUp={release}
        onPointerCancel={() => setHeld(null)}
        onClick={(event) => {
          // 指では、離したあとに届く mousedown がフォーカスを外すので、そのあとの click で移す
          if (disabled || tool !== 'text' || text !== '') return;
          if (pressedLabel(event) === null) onTextNeeded();
        }}
      >
        <canvas
          ref={ref}
          role="img"
          aria-label={t('canvas')}
          width={picture.width}
          height={picture.height}
          className="absolute max-w-none"
          style={{
            width: percent(picture.width, visible.width),
            left: percent(-visible.x, visible.width),
            top: percent(-visible.y, visible.height),
          }}
        />
        {(hold !== null || frame !== null) && (
          <svg
            aria-hidden="true"
            viewBox={`${visible.x} ${visible.y} ${visible.width} ${visible.height}`}
            className="pointer-events-none absolute inset-0 size-full"
          >
            {hold !== null &&
              ('mark' in hold ? (
                <DraftMark mark={hold.mark} visible={visible} />
              ) : (
                <DraftEdit drag={hold} visible={visible} />
              ))}
            {frame !== null && !inspect && (
              <rect
                {...frame}
                className="fill-none stroke-accent"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>
        )}
        {chosen !== null &&
          !inspect &&
          handlesOf(chosen).map(({ part, at }, index) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: つかむ所は、いつも同じ順に同じ数だけ並ぶ
              key={index}
              aria-hidden="true"
              data-handle={part}
              // 曲げる所だけは、両端と見分けられるようにひし形にする
              className={`pointer-events-none absolute size-3.5 -translate-1/2 border-2 border-accent bg-bg shadow-md ${part === 'bend' ? 'rotate-45' : 'rounded-full'}`}
              style={{
                left: percent(at.x - visible.x, visible.width),
                top: percent(at.y - visible.y, visible.height),
              }}
            />
          ))}
      </div>
    </section>
  );
}

/** 選んだことを示す枠。矢印と四角の枠は、つかむ所だけで分かるので null */
function frameOf(mark: Mark, visible: Area): Area | null {
  if ('text' in mark) {
    const { x, y, width, height } = labelBox(mark, visible);
    return { x, y, width, height };
  }
  return mark.tool === 'ellipse' ? mark.area : null;
}

/** つかんでいるもの。できあがりと同じ形で見せる */
function DraftMark({ mark, visible }: { mark: Mark; visible: Area }) {
  if ('text' in mark) return <DraftLabel label={mark} visible={visible} />;
  return <path d={linePath(mark, visible)} className={FILLS[mark.line.color]} />;
}

/** 置いている途中の印。できあがりと同じ形で見せる */
function DraftLabel({ label, visible }: { label: Label; visible: Area }) {
  const box = labelBox(label, visible);
  return (
    <>
      <path d={pillPath(box)} className={FILLS[label.color]} />
      <text
        x={label.at.x}
        y={box.baseline}
        textAnchor="middle"
        className={`font-bold ${FILLS[LABEL_INK[label.color]]}`}
        // 画像の画素の数なので、画面の文字の段は使えない
        style={{ fontSize: box.font }}
      >
        {label.text}
      </text>
    </>
  );
}

/** 引いている途中の編集。線はできあがりと同じ形で、切り抜きとぼかしは囲んでいる範囲を見せる */
function DraftEdit({ drag, visible }: { drag: Drag; visible: Area }) {
  const edit = drawnEdit(drag, 1);
  if (edit === null) return null;
  if ('line' in edit) {
    return <path d={linePath(edit, visible)} className={FILLS[edit.line.color]} />;
  }
  return (
    <>
      {edit.tool === 'crop' && (
        // 残らない所を暗くする
        <path d={outline(visible) + outline(edit.area)} fillRule="evenodd" className="fill-fg/40" />
      )}
      <rect
        {...edit.area}
        className={`stroke-accent ${edit.tool === 'blur' ? 'fill-fg/40' : 'fill-none'}`}
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
      />
    </>
  );
}
