'use client';

import { IMAGE_MAX_BYTES } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import {
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog';
import {
  ArrowUpRightIcon,
  CalloutIcon,
  CircleIcon,
  CropIcon,
  DropletIcon,
  FlipIcon,
  LineIcon,
  MarginIcon,
  NumberIcon,
  PenIcon,
  RedoIcon,
  RotateIcon,
  SelectIcon,
  SquareIcon,
  TextIcon,
  UndoIcon,
} from '../../components/ui/icons';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import { Toolbar, ToolbarButton, ToolbarToggle } from '../../components/ui/toolbar';
import { attachmentFilename } from '../../lib/file-paste';
import {
  drawEdits,
  exportImage,
  fitsCanvas,
  loadLabelFont,
  type OpenedImage,
  type OpenFailure,
  writableTypes,
} from '../../lib/image-canvas';
import {
  CROP_RATIOS,
  type CropDraft,
  croppedArea,
  drawCrop,
  fitCrop,
  moveCrop,
  noCrop,
  placeCrop,
  ratioOf,
  sameArea,
} from '../../lib/image-crop';
import {
  type Area,
  addEdit,
  BLUR_STRENGTHS,
  type BlurStyle,
  besideTip,
  boundsOf,
  CALLOUT_MAX,
  cornerHandles,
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
  isInside,
  isMark,
  keepInside,
  LABEL_INK,
  LABEL_MAX,
  type Label,
  LINE_WIDTHS,
  type LineStyle,
  labelAt,
  labelBox,
  labelPath,
  linePath,
  type Mark,
  type MarkColor,
  type MarkStyle,
  markAt,
  markOf,
  noEdits,
  outline,
  type Picked,
  type Picture,
  type PlacedEdit,
  type Point,
  pictureOf,
  redoEdit,
  rewordLabel,
  SIDES,
  type Side,
  sameMark,
  toImagePoint,
  undoEdit,
  type View,
} from '../../lib/image-edit';
import {
  editedFilename,
  FORMATS,
  type Output,
  type OutputType,
  type PhotoDraft,
  scaledSize,
} from '../../lib/image-output';
import { editingOf, type OpenedPhoto, openPhoto } from '../../lib/photo-source';
import { actions, alert } from '../styles';
import { DiscardGuard } from './discard-guard';
import { OutputSettings } from './output-settings';

const TOOLS = [
  { tool: 'select', icon: SelectIcon },
  { tool: 'crop', icon: CropIcon },
  { tool: 'margin', icon: MarginIcon },
  { tool: 'arrow', icon: ArrowUpRightIcon },
  { tool: 'pen', icon: PenIcon },
  { tool: 'rect', icon: SquareIcon },
  { tool: 'ellipse', icon: CircleIcon },
  { tool: 'number', icon: NumberIcon },
  { tool: 'text', icon: TextIcon },
  { tool: 'callout', icon: CalloutIcon },
  { tool: 'blur', icon: DropletIcon },
] as const satisfies { tool: ImageTool; icon: unknown }[];

/** ツールごとに選べるもの。line は線の太さと色、color は色だけ、strength はぼかしの強さ */
const SETTINGS: Record<ImageTool, 'line' | 'color' | 'strength' | null> = {
  // 選んだものによって出し入れすると、画像の大きさが変わって押した所がずれるので、いつも出しておく
  select: 'line',
  crop: null,
  margin: null,
  arrow: 'line',
  pen: 'line',
  rect: 'line',
  ellipse: 'line',
  number: 'color',
  text: 'color',
  callout: 'color',
  blur: 'strength',
};

/** 1 回に足す余白の、見えている範囲の縦か横に対する割合 */
const MARGIN = 0.25;

const WIDTHS = Object.keys(LINE_WIDTHS) as LineStyle['width'][];

/** 弱い順に並べる。強いほど、しずくの中を濃くする */
const STRENGTHS = Object.keys(BLUR_STRENGTHS) as BlurStyle['strength'][];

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

/** 手描きの線の点と点を、これより近くには取らない（画面の px）。手の震えと、点の数を減らす */
const TRAIL_STEP = 3;

/** 描いたものをつかめる、線や中心からの距離（画面の px）。指でも外さない大きさにする */
const REACH = 22;

const MIB = 1024 * 1024;

/**
 * 本文の画像を編集するダイアログ。ツールを選んで画像の上をドラッグすると、離したところで 1 つの編集になる。切り抜きだけは、範囲を確かめて直してから決める。番号と文字は、押した所に置き、引いて動かす。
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
  initial: PhotoDraft | null;
  /** 編集するか大きさと形式を選ぶたびに、確定していない編集を受け取る。元のままに戻したら null */
  onEdit: (draft: PhotoDraft | null) => void;
  /** 編集した画像と、アップロードに添える編集を受け取り、ダイアログを閉じて、アップロードしたら替える。替えられなければ、閉じずにわけを返す */
  onSave: (file: File, editing: string | undefined) => string | null;
  onClose: () => void;
  /** 閉じたあとにフォーカスを戻す所 */
  finalFocus: () => HTMLElement | null;
}) {
  const t = useTranslations('BodyEditor.photo');
  const [opened, setOpened] = useState<OpenedPhoto | OpenFailure | null>(null);
  const [history, setHistory] = useState(initial ?? noEdits);
  const [tool, setTool] = useState<ImageTool>('crop');
  /** 次に描くものの色と太さ。番号と文字には、色だけを使う */
  const [pen, setPen] = useState<MarkStyle>({
    color: 'red',
    width: 'medium',
    strength: 'normal',
  });
  /** 選んだ、書き出す大きさと形式。選ぶまでは null */
  const [chosen, setChosen] = useState(initial?.output ?? null);
  const [writable, setWritable] = useState<OutputType[]>([]);
  /** 次に置く文字 */
  const [text, setText] = useState('');
  /** 置いた文字の書き直しを、すべて消したとき。字のない印は作れないので、画像の文字は消す前のまま残す */
  const [emptied, setEmptied] = useState(false);
  /** 選んでいるもの（Mark の id）。描いた直後は、それを選んでおく */
  const [selected, setSelected] = useState<number | null>(null);
  /** 切り抜く前の範囲。ほかの操作に移ると切り抜き、元に戻すと範囲だけをやめる */
  const [crop, setCrop] = useState(noCrop);
  const [inspect, setInspect] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const textInput = useRef<HTMLInputElement>(null);
  const ratioName = useId();
  const closed = useRef(false);
  /** 編集を重ねている画像。画面が隠れて戻ると読み直すが、残っている編集は同じ画像にしか重ねない */
  const draftOn = useRef(initial?.sourceId ?? null);

  useEffect(() => {
    const stop = new AbortController();
    // 書き出せる形式が分かる前に書き出すと、元の形式で足りるのに PNG になるので、両方がそろってから編集を始める
    void Promise.all([openPhoto(url, draftOn.current, stop.signal), writableTypes()]).then(
      ([result, types]) => {
        if (stop.signal.aborted) return;
        setWritable(types);
        if ('sourceId' in result) draftOn.current = result.sourceId;
        if ('reason' in result || result.saved === null) return setOpened(result);
        const { saved } = result;
        const { edits, scale } = saved;
        // ほかのブラウザーで保存した形式を、このブラウザーでは書き出せないことがある（Safari の WebP）
        const type = types.some((type) => type === saved.type) ? saved.type : 'image/png';
        setOpened({ ...result, saved: { edits, scale, type } });
        setHistory((now) => (now === noEdits ? { edits, undone: [] } : now));
        setChosen((now) => now ?? { scale, type });
        // 直しに来ているので、描いてあるものをすぐ選べるようにする
        setTool('select');
      },
    );
    return () => stop.abort();
  }, [url]);

  const photo = opened !== null && 'image' in opened ? opened : null;
  const image = photo?.image ?? null;
  const failure = opened !== null && 'reason' in opened ? opened : null;
  const { edits, undone } = history;
  const settings = SETTINGS[tool];
  const picture = useMemo(() => image && pictureOf(image, edits), [image, edits]);
  const cropping = picture && croppedArea(crop.area, picture.visible);
  /** 囲んである範囲まで切り抜いた編集と、その結果。原寸の確認と書き出しに使う */
  const settled = useMemo(() => cropTo(history, cropping), [history, cropping]);
  // 範囲がなければ picture をそのまま使い、原寸の確認との行き来で大きな画像を描き直さない
  const finished = useMemo(
    () => (settled === history ? picture : image && pictureOf(image, settled.edits)),
    [image, history, settled, picture],
  );
  /** 範囲を決めている間はやり直せない。やり直すと、囲んだ範囲が消えて戻せなくなる */
  const redoable = undone.length > 0 && crop.area === null;
  /** 書き出す大きさと形式。選ぶまでは、前に保存したときのものか、元の画像と同じ。ブラウザーが元の形式で書き出せなければ（Safari の WebP）PNG にする */
  const original = writable.find((type) => type === image?.type) ?? 'image/png';
  const output: Output = chosen ?? { scale: '100', type: original };
  const before = photo?.saved ?? { scale: '100', type: original };
  /** 反映できる変更があるか。戻して同じになれば、変わっていない */
  const differs = ({ edits }: EditHistory, { scale, type }: Output) =>
    scale !== before.scale ||
    type !== before.type ||
    JSON.stringify(edits) !== JSON.stringify(photo?.saved?.edits ?? []);
  /** 閉じる前に確かめ、画面を離れても残す */
  const changed = differs(settled, output);
  const mark = tool === 'select' && picture !== null ? markOf(picture, selected) : null;
  /** 選んでいるもののうち、書き直せる印。番号の字は、置いた順で決まるので変えない */
  const wordy = mark?.tool === 'text' || mark?.tool === 'callout' ? mark : null;
  /** 文字の欄に入る文字数 */
  const limit = (tool === 'select' ? wordy?.tool : tool) === 'callout' ? CALLOUT_MAX : LABEL_MAX;
  /** いま出している見た目。「選択」では、選んでいるもの。選んでいなければ null */
  const style: Partial<MarkStyle> | null = tool === 'select' ? mark && styleOf(mark) : pen;
  /** ぼかしの強さを出すか。「選択」では太さの代わりに同じ数だけ出し、画像の大きさを変えない */
  const strengthens = settings === 'strength' || (mark !== null && 'strength' in mark);

  const tell = (next: EditHistory, chose = output) =>
    onEdit(
      photo !== null && differs(next, chose)
        ? { ...next, output: chose, sourceId: photo.sourceId }
        : null,
    );

  function chooseOutput(next: Output) {
    setChosen(next);
    tell(history, next);
    setError(null);
  }

  function commit(next: EditHistory) {
    setHistory(next);
    setCrop(noCrop);
    setEmptied(false);
    tell(next);
    setError(null);
  }

  /** 編集を 1 つ足す。囲んである範囲があれば、先に切り抜く */
  const add = (edit: ImageEdit) => commit(addEdit(settled, edit));

  /** 切り抜く範囲を替える。決める前に画面を離れても失わないよう、切り抜いた編集として知らせる */
  function range(next: CropDraft) {
    setCrop(next);
    tell(cropTo(history, picture && croppedArea(next.area, picture.visible)));
  }

  /** 囲んである範囲があれば切り抜く */
  function settle() {
    if (cropping === null) setCrop(noCrop);
    else commit(settled);
  }

  function undo() {
    if (crop.area !== null) range(noCrop);
    else commit(undoEdit(history));
  }

  function choosePart(next: Partial<Pick<CropDraft, 'ratio' | 'custom'>>) {
    if (picture === null) return;
    const draft = { ...crop, ...next };
    const ratio = ratioOf(draft, picture.frame);
    const area = ratio === null ? crop.area : fitCrop(crop.drawn, ratio, picture.visible);
    range({ ...draft, area });
  }

  /** 見えている範囲の side の外に、余白を足す */
  function addMargin(side: Side) {
    if (image === null || picture === null) return;
    const { width, height } = picture.visible;
    const size = Math.ceil((side === 'left' || side === 'right' ? width : height) * MARGIN);
    const next = addEdit(history, { tool: 'margin', side, size });
    const grown = pictureOf(image, next.edits);
    if (fitsCanvas(grown)) commit(next);
    else setError(t('tooLarge', { width: grown.width, height: grown.height }));
  }

  /** 文字の欄に打つ。「選択」では選んでいる印の字を、ほかのツールでは次に置く字を変える */
  function write(value: string) {
    if (tool !== 'select') setText(value);
    else if (wordy !== null) {
      if (value.trim() === '') setEmptied(true);
      else commit(rewordLabel(history, wordy.id, value));
    }
  }

  /** 色か太さを選ぶ。「選択」では選んでいるものを、ほかのツールでは次に描くものを変える */
  function choose(next: Partial<MarkStyle>) {
    if (tool !== 'select') setPen({ ...pen, ...next });
    else if (mark !== null) add({ tool: 'style', id: mark.id, style: next });
  }

  /** 作った画像を渡す。作れなかったか、渡せなければわけを返す */
  function given(file: File | null): string | null {
    if (file === null) return t('saveFailed');
    if (file.size > IMAGE_MAX_BYTES) return t('tooManyBytes', { max: IMAGE_MAX_BYTES / MIB });
    return onSave(
      file,
      photo === null ? undefined : editingOf(photo.sourceId, settled.edits, output),
    );
  }

  /** 確定している編集を、選んである大きさと形式の画像にする */
  const { scale, type } = output;
  const make = useCallback(async () => {
    if (image === null || finished === null || canvas.current === null) return null;
    // 引いている途中のものは画像から外して見せているので、確定しているすべてを描き直してから書き出す
    drawEdits(canvas.current, image, finished);
    const { visible } = finished;
    const blob = await exportImage(canvas.current, visible, scaledSize(visible, scale), type);
    const name = editedFilename(attachmentFilename(url, 'image'), type);
    return blob && new File([blob], name, { type });
  }, [url, image, finished, scale, type]);

  async function save() {
    settle();
    setSaving(true);
    setError(null);
    const file = await make();
    // 作っている間に破棄して閉じたら、本文に入れない
    if (closed.current) return;
    const refused = given(file);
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
    // 文字と数の欄では、打った文字を取り消す
    if (event.target instanceof HTMLInputElement) return;
    if (saving || event.altKey || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    const redo = key === 'y' || (key === 'z' && event.shiftKey);
    if (!redo && key !== 'z') return;
    event.preventDefault();
    if (inspect) return;
    if (!redo) undo();
    else if (redoable) commit(redoEdit(history));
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
                  onPressedChange={() => {
                    if (name !== 'crop') settle();
                    setTool(name);
                  }}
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
                onClick={() => add({ tool: 'rotate' })}
              >
                <RotateIcon />
              </ToolbarButton>
              <ToolbarButton
                aria-label={t('flip')}
                title={t('flip')}
                disabled={saving || image === null}
                onClick={() => add({ tool: 'flip' })}
              >
                <FlipIcon />
              </ToolbarButton>
              <ToolbarButton
                aria-label={t('undo')}
                title={t('undo')}
                disabled={saving || (edits.length === 0 && crop.area === null)}
                onClick={undo}
              >
                <UndoIcon />
              </ToolbarButton>
              <ToolbarButton
                aria-label={t('redo')}
                title={t('redo')}
                disabled={saving || !redoable}
                onClick={() => commit(redoEdit(history))}
              >
                <RedoIcon />
              </ToolbarButton>
            </Toolbar>
          )}
          {!inspect && settings !== null && (
            <Toolbar wrap aria-label={t(tool === 'select' ? 'selectedStyle' : settings)}>
              {/* 狭い画面では、太さと色の間で折り返す */}
              {strengthens ? (
                <Choices
                  values={STRENGTHS}
                  chosen={style?.strength}
                  disabled={saving}
                  name={(strength) => t(`strengths.${strength}`)}
                  onChoose={(strength) => choose({ strength })}
                >
                  {(_, i) => (
                    <DropletIcon fill="currentColor" fillOpacity={i / (STRENGTHS.length - 1)} />
                  )}
                </Choices>
              ) : (
                settings === 'line' && (
                  <Choices
                    values={WIDTHS}
                    chosen={style?.width}
                    disabled={saving}
                    name={(width) => t(`lineWidth.${width}`)}
                    onChoose={(width) => choose({ width })}
                  >
                    {(width) => <LineIcon strokeWidth={LINE_WIDTHS[width] * 4} />}
                  </Choices>
                )
              )}
              {settings !== 'strength' && (
                <Choices
                  values={COLORS}
                  chosen={style?.color}
                  disabled={saving}
                  name={(color) => t(`colors.${color}`)}
                  onChoose={(color) => choose({ color })}
                >
                  {(color) => (
                    <CircleIcon strokeWidth={1} className={`stroke-muted ${FILLS[color]}`} />
                  )}
                </Choices>
              )}
            </Toolbar>
          )}
          {!inspect && tool === 'crop' && picture !== null && (
            <div className="flex flex-wrap items-center gap-2">
              <span id={ratioName} className="text-meta font-semibold">
                {t('ratio')}
              </span>
              <div>
                <Select
                  aria-labelledby={ratioName}
                  items={CROP_RATIOS.map((value) => ({
                    value,
                    label: value.includes(':') ? value : t(`ratios.${value as 'free'}`),
                  }))}
                  value={crop.ratio}
                  onValueChange={(ratio) => choosePart({ ratio })}
                />
              </div>
              {crop.ratio === 'custom' && (
                <div className="flex items-center gap-1">
                  {(['width', 'height'] as const).map((side) => (
                    <Fragment key={side}>
                      {side === 'height' && <span aria-hidden="true">:</span>}
                      <Input
                        type="number"
                        min="0"
                        step="any"
                        className="w-20"
                        aria-label={t(`customRatio.${side}`)}
                        value={crop.custom[side]}
                        onChange={(event) =>
                          choosePart({ custom: { ...crop.custom, [side]: event.target.value } })
                        }
                      />
                    </Fragment>
                  ))}
                </div>
              )}
              <Button
                size="small"
                disabled={saving || cropping === null}
                onClick={() => commit(settled)}
              >
                {t('cropNow')}
              </Button>
              <Button
                size="small"
                disabled={saving || crop.area === null}
                onClick={() => range(noCrop)}
              >
                {t('clearCrop')}
              </Button>
            </div>
          )}
          {!inspect && tool === 'margin' && (
            <Toolbar wrap aria-label={t('marginSide')}>
              {SIDES.map((side) => (
                <ToolbarButton key={side} disabled={saving} onClick={() => addMargin(side)}>
                  {t(`sides.${side}`)}
                </ToolbarButton>
              ))}
            </Toolbar>
          )}
          {/* 「選択」では、選ぶたびに出し入れすると画像の大きさが変わるので、いつも出しておく */}
          {!inspect && (tool === 'text' || tool === 'callout' || tool === 'select') && (
            <Input
              ref={textInput}
              className="w-60 max-w-full"
              disabled={saving || (tool === 'select' && wordy === null)}
              aria-label={t('label')}
              placeholder={t('label')}
              maxLength={limit}
              value={tool === 'select' ? (emptied ? '' : (wordy?.text ?? '')) : text}
              onChange={(event) => write(event.target.value)}
              onBlur={() => setEmptied(false)}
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
          {image !== null && picture !== null && finished !== null && (
            <Stage
              ref={canvas}
              image={image}
              picture={inspect ? finished : picture}
              tool={tool}
              crop={inspect ? null : crop.area}
              ratio={ratioOf(crop, picture.frame)}
              onCrop={(area, moved) => range(placeCrop(crop, area, moved))}
              pen={pen}
              text={[...text.trim()].slice(0, limit).join('')}
              inspect={inspect}
              disabled={saving || inspect}
              selected={mark}
              onSelect={(id) => {
                setSelected(id);
                setEmptied(false);
              }}
              onDraw={(drawn) => {
                add(drawn);
                if (drawn.tool !== 'place') setSelected(settled.edits.length);
                if (drawn.tool === 'text' || drawn.tool === 'callout') setText('');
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
            <Button
              tone="primary"
              disabled={saving || finished === null || !changed || !FORMATS[type].forNotes}
              onClick={() => void save()}
            >
              {t('apply')}
            </Button>
            <Button onClick={close}>{t('cancel')}</Button>
            {finished !== null && !saving && (
              <OutputSettings
                output={output}
                onChange={chooseOutput}
                size={scaledSize(finished.visible, output.scale)}
                writable={writable}
                make={make}
                onOpen={settle}
              />
            )}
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

/** 範囲があれば、そこまで切り抜く編集を足す */
const cropTo = (history: EditHistory, area: Area | null) =>
  area === null ? history : addEdit(history, { tool: 'crop', area });

/** 描いてあるものの、選び直せる見た目 */
const styleOf = (mark: Picked): Partial<MarkStyle> => ('line' in mark ? mark.line : mark);

/** 見た目を 1 つ選ぶボタンの並び。chosen がなければ、選んでいるものにその見た目はないので押せない */
function Choices<T extends string>({
  values,
  chosen,
  disabled,
  name,
  onChoose,
  children,
}: {
  values: readonly T[];
  chosen: T | undefined;
  disabled: boolean;
  name: (value: T) => string;
  onChoose: (value: T) => void;
  children: (value: T, index: number) => ReactNode;
}) {
  return (
    <div className="flex gap-0.5">
      {values.map((value, i) => (
        <ToolbarToggle
          key={value}
          aria-label={name(value)}
          title={name(value)}
          disabled={disabled || chosen === undefined}
          pressed={chosen === value}
          onPressedChange={(pressed) => pressed && onChoose(value)}
        >
          {children(value, i)}
        </ToolbarToggle>
      ))}
    </div>
  );
}

/** 画像の上を押してから離すまで */
type Hold = { picture: Picture } & (
  | Drag
  /** 手描きの線。trail は、引いた点 */
  | { line: LineStyle; trail: Point[] }
  /** 切り抜く範囲。start は押したとき、area はいま見せている範囲。anchor があれば、そこを角にして tip の側を引く。なければ全体を動かす */
  | {
      start: Area | null;
      area: Area | null;
      anchor: Point | null;
      tip: Point;
      from: Point;
      moved: boolean;
    }
  /**
   * つかんだもの。start は押したとき、mark はいま見せている形で、離すと確定する。from は押した所。
   * handle があれば、そこだけを引いて形を変える。placing があれば、これから置く印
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
  crop,
  ratio,
  pen,
  text,
  disabled,
  inspect,
  selected,
  onSelect,
  onCrop,
  onDraw,
  onTextNeeded,
}: {
  ref: RefObject<HTMLCanvasElement | null>;
  image: OpenedImage;
  picture: Picture;
  tool: ImageTool;
  /** 切り抜く前の範囲と、その横を縦で割った比（決めていなければ null） */
  crop: Area | null;
  ratio: number | null;
  /** これから描くものの色と太さ */
  pen: MarkStyle;
  /** 文字か吹き出しのツールで置く文字 */
  text: string;
  disabled: boolean;
  inspect: boolean;
  /** 「選択」で選んでいるもの */
  selected: Picked | null;
  onSelect: (id: number | null) => void;
  onCrop: (area: Area, moved: boolean) => void;
  onDraw: (edit: ImageEdit) => void;
  /** 文字を入れずに置こうとした */
  onTextNeeded: () => void;
}) {
  const t = useTranslations('BodyEditor.photo');
  const [held, setHeld] = useState<Hold | null>(null);
  // 引いている間に元に戻したり回したりしたら、押した所の意味が変わるので、なかったことにする
  // 切り抜く範囲も、ほかから変わるか、ほかの道具に替わったら、離しても戻さない
  const stale = held !== null && 'tip' in held && (held.start !== crop || tool !== 'crop');
  const hold = held?.picture === picture && !stale ? held : null;
  const { visible } = picture;
  const viewport = useRef<HTMLElement>(null);
  /** 押したとき、置く文字がなかったか */
  const lacking = useRef(false);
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
    labelAt(picture.labels, pointAt(event), visible, reach(event));

  function press(event: PointerEvent) {
    const from = pointAt(event);
    const grab = (start: Mark, handle: Handle | null = null, placing: PlacedEdit | null = null) =>
      setHeld({ picture, start, mark: start, from, handle, placing, moved: false });
    if (tool === 'select') {
      const handle = selected && handleAt(handlesOf(selected), from, reach(event));
      const mark = handle === null ? markAt(picture, from, reach(event)) : selected;
      onSelect(mark?.id ?? null);
      if (mark !== null && isMark(mark)) grab(mark, handle);
      return;
    }
    if (tool === 'crop') {
      const handle = crop && handleAt(cornerHandles(crop), from, reach(event));
      // 全体を囲んでいるときは動かせないので、囲み直す
      const movable = croppedArea(crop, visible);
      const inside = movable !== null && isInside(from, movable);
      const anchor = handle?.part === 'corner' ? handle.opposite : inside ? null : from;
      setHeld({
        picture,
        start: crop,
        area: crop,
        anchor,
        tip: handle?.at ?? from,
        from,
        moved: false,
      });
      return;
    }
    if (tool === 'margin') return;
    const { strength, ...line } = pen;
    if (tool === 'pen') {
      setHeld({ picture, line, trail: [from] });
      return;
    }
    if (tool === 'blur') {
      setHeld({ picture, tool, strength, from, to: from });
      return;
    }
    if (tool !== 'number' && tool !== 'text' && tool !== 'callout') {
      setHeld({ picture, tool, line, from, to: from });
      return;
    }
    const pressed = pressedLabel(event);
    if (pressed !== null) {
      grab(pressed);
      return;
    }
    if (tool !== 'number' && text === '') return;
    const { color } = line;
    const label = { at: from, color, text: tool === 'number' ? String(picture.numbers + 1) : text };
    // 吹き出しは、押した所を指し、文字は指で隠れない所に置く
    const next: PlacedEdit & { text: string } =
      tool === 'callout'
        ? { ...label, tool, tip: from, at: besideTip(text, from, visible) }
        : { ...label, tool, at: keepInside(label, visible) };
    // まだ並びに入っていないので、どの番号とも重ならない id にする
    grab({ ...next, id: -1 }, null, next);
  }

  /** 押した所から event の所まで引いたとき */
  function dragged(current: Hold, event: PointerEvent): Hold {
    const to = pointAt(event);
    if ('to' in current) return { ...current, to };
    if ('trail' in current) {
      const last = current.trail.at(-1) ?? to;
      const near = Math.hypot(to.x - last.x, to.y - last.y) < TRAIL_STEP * pixelsPerPx(event);
      return near ? current : { ...current, trail: [...current.trail, to] };
    }
    const { from } = current;
    const by = { x: to.x - from.x, y: to.y - from.y };
    const minimum = MINIMUM_DRAG * pixelsPerPx(event);
    // 押しただけで、指の震えの分だけずらさない
    const moved = current.moved || Math.hypot(by.x, by.y) >= minimum;
    if (!moved) return current;
    if ('tip' in current) {
      const { start, anchor, tip } = current;
      const pulled = { x: tip.x + by.x, y: tip.y + by.y };
      const area =
        anchor === null
          ? start && moveCrop(start, by, visible)
          : drawCrop(anchor, pulled, ratio, visible, minimum);
      return { ...current, moved, area: area ?? start };
    }
    const { start, handle } = current;
    return { ...current, moved, mark: dragMark(start, handle, by, visible, minimum) };
  }

  function release(event: PointerEvent) {
    if (!event.isPrimary) return;
    setHeld(null);
    if (disabled || hold === null) return;
    const done = dragged(hold, event);
    if ('tip' in done) {
      const { start, area, anchor } = done;
      if (area !== null && !sameArea(area, start)) onCrop(area, anchor === null);
      return;
    }
    if ('trail' in done) {
      const { line, trail } = done;
      if (trail.length > 1) onDraw({ tool: 'pen', line, points: trail });
      return;
    }
    if (!('mark' in done)) {
      const drawn = drawnEdit(done, MINIMUM_DRAG * pixelsPerPx(event));
      if (drawn !== null) onDraw(drawn);
      return;
    }
    const { placing, mark } = done;
    if (placing !== null && 'at' in mark) onDraw({ ...placing, at: mark.at });
    // 端に押し当てたか、引いて戻したときは、取り消しの 1 回に数えない
    else if (!sameMark(mark, done.start)) onDraw({ tool: 'place', mark });
  }

  /** 選んでいるものの、いま見せている形 */
  const chosen =
    hold !== null && 'mark' in hold && hold.mark.id === selected?.id ? hold.mark : selected;
  const frame = chosen && frameOf(chosen, visible);
  const cropArea = hold !== null && 'tip' in hold ? hold.area : crop;
  const handles = chosen ? handlesOf(chosen) : cropArea ? cornerHandles(cropArea) : [];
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
          lacking.current = text === '';
          press(event);
        }}
        onPointerMove={(event) => {
          if (hold !== null && event.isPrimary) setHeld(dragged(hold, event));
        }}
        onPointerUp={release}
        onPointerCancel={() => setHeld(null)}
        onClick={(event) => {
          // 指では、離したあとに届く mousedown がフォーカスを外すので、そのあとの click で移す
          // 置くと欄が空になるので、押したときに空だったかで決める
          if (disabled || (tool !== 'text' && tool !== 'callout') || !lacking.current) return;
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
        {(hold !== null || frame !== null || cropArea !== null) && (
          <svg
            aria-hidden="true"
            viewBox={`${visible.x} ${visible.y} ${visible.width} ${visible.height}`}
            className="pointer-events-none absolute inset-0 size-full"
          >
            {hold !== null && 'mark' in hold && <DraftMark mark={hold.mark} visible={visible} />}
            {hold !== null && 'trail' in hold && (
              <path
                d={linePath({ tool: 'pen', line: hold.line, points: hold.trail }, visible)}
                className={FILLS[hold.line.color]}
              />
            )}
            {hold !== null && 'to' in hold && <DraftEdit drag={hold} visible={visible} />}
            {cropArea !== null && (
              <>
                {/* 残らない所を暗くする */}
                <path
                  d={outline(visible) + outline(cropArea)}
                  fillRule="evenodd"
                  className="fill-fg/40"
                />
                <rect
                  {...cropArea}
                  className="fill-none stroke-accent"
                  strokeWidth={2}
                  vectorEffect="non-scaling-stroke"
                />
              </>
            )}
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
        {!inspect &&
          handles.map(({ part, at }, index) => (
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
function frameOf(mark: Picked, visible: View): Area | null {
  if ('text' in mark) {
    const { x, y, width, height } = labelBox(mark, visible);
    return { x, y, width, height };
  }
  if (mark.tool === 'pen') return boundsOf(mark.points);
  return mark.tool === 'ellipse' || mark.tool === 'blur' ? mark.area : null;
}

/** つかんでいるもの。できあがりと同じ形で見せる */
function DraftMark({ mark, visible }: { mark: Mark; visible: View }) {
  if ('text' in mark) return <DraftLabel label={mark} visible={visible} />;
  return <path d={linePath(mark, visible)} className={FILLS[mark.line.color]} />;
}

/** 置いている途中の印。できあがりと同じ形で見せる */
function DraftLabel({ label, visible }: { label: Label; visible: View }) {
  const box = labelBox(label, visible);
  return (
    <>
      <path d={labelPath(label, visible)} className={FILLS[label.color]} />
      {box.lines.map(({ text, baseline }) => (
        <text
          key={baseline}
          x={label.at.x}
          y={baseline}
          textAnchor="middle"
          className={`font-bold ${FILLS[LABEL_INK[label.color]]}`}
          // 画像の画素の数なので、画面の文字の段は使えない
          style={{ fontSize: box.font }}
        >
          {text}
        </text>
      ))}
    </>
  );
}

/** 引いている途中の編集。線はできあがりと同じ形で、ぼかしは囲んでいる範囲を見せる */
function DraftEdit({ drag, visible }: { drag: Drag; visible: View }) {
  const edit = drawnEdit(drag, 1);
  if (edit === null) return null;
  if ('line' in edit) {
    return <path d={linePath(edit, visible)} className={FILLS[edit.line.color]} />;
  }
  return (
    <rect
      {...edit.area}
      className="fill-fg/40 stroke-accent"
      strokeWidth={2}
      vectorEffect="non-scaling-stroke"
    />
  );
}
