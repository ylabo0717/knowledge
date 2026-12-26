'use client';

import { useTranslations } from 'next-intl';
import {
  type ClipboardEvent,
  type Dispatch,
  type KeyboardEvent,
  memo,
  type SetStateAction,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '../../components/ui/dialog';
import {
  AlignCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CheckIcon,
  TrashIcon,
  XIcon,
} from '../../components/ui/icons';
import { Toggle } from '../../components/ui/toggle';
import { inConversion } from '../../lib/ime';
import {
  type ColumnAlign,
  insertColumn,
  insertRow,
  pasteCells,
  pastedCells,
  removeColumn,
  removeRow,
  setAlign,
  setCell,
  type TableGrid,
  type TableSource,
  writeTable,
} from '../../lib/table-grid';
import { actions } from '../styles';
import { DiscardGuard } from './discard-guard';

interface TableDialogProps {
  source: TableSource;
  /** 画面を離れる前の、本文に入れていない升目。なければ null */
  initial: TableGrid | null;
  /** 変えるたびに、本文に入れていない升目を受け取る。もとの表と同じなら null */
  onEdit: (grid: TableGrid | null) => void;
  /** 変えた表を本文に入れて閉じる。できなければわけを返す（ダイアログは変えた内容を残して開いたまま） */
  onSave: (markdown: string) => string | null;
  onClose: () => void;
  /** 閉じたあとにフォーカスを戻す所 */
  finalFocus: () => HTMLElement | null;
}

/** 升目の中の場所。row は見出しの行が 0 */
interface Place {
  row: number;
  column: number;
}

const alignments = [
  { align: 'left', icon: <AlignLeftIcon /> },
  { align: 'center', icon: <AlignCenterIcon /> },
  { align: 'right', icon: <AlignRightIcon /> },
] as const;

const alignClass: Record<ColumnAlign, string> = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
};

const cellAt = (table: HTMLTableElement | null, { row, column }: Place) =>
  table?.rows[row]?.cells[column]?.querySelector('textarea') ?? null;

/**
 * 本文の表を升目で直すダイアログ。Tab で次のセル、Enter で下の行に移り、Shift+Enter でセルの中で改行する。
 * 行と列を足す・消す・そろえるのは、いまのセルに対して行う。セルの範囲を貼ると升目に広げる。
 * 「変更を反映」で onSave に Markdown を渡し、変えたまま閉じるときは捨ててよいかを確かめる
 */
export function TableDialog({
  source,
  initial,
  onEdit,
  onSave,
  onClose,
  finalFocus,
}: TableDialogProps) {
  const t = useTranslations('BodyEditor.table');
  const [grid, setGrid] = useState(initial ?? source.grid);
  const [place, setPlace] = useState<Place>({ row: 0, column: 0 });
  const [error, setError] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const cells = useRef<HTMLTableElement>(null);

  const { row, column } = place;
  const lastRow = grid.rows.length - 1;
  const lastColumn = grid.aligns.length - 1;
  const markdown = writeTable(source, grid);
  const changed = markdown !== source.text;

  // 隠れて残った画面がまた出たとき（Activity）は effect が動き直すが、変えていない古い升目は渡さない
  const told = useRef(grid);
  const tell = useEffectEvent(() => onEdit(changed ? grid : null));
  useEffect(() => {
    if (told.current === grid) return;
    told.current = grid;
    tell();
  }, [grid]);

  // 移った先のセルにフォーカスを移す。行や列を足したときは、描いたあとでないとセルがない
  useLayoutEffect(() => {
    const cell = cellAt(cells.current, place);
    if (cell === null || cell === document.activeElement) return;
    cell.focus();
    cell.setSelectionRange(cell.value.length, cell.value.length);
  }, [place]);

  function change(next: TableGrid, to: Place) {
    setGrid(next);
    setPlace(to);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTableElement>) {
    const cell = event.target;
    if (!(cell instanceof HTMLTextAreaElement) || inConversion(event.nativeEvent)) return;
    const to = destination(event, cell);
    if (to === null) return;
    event.preventDefault();
    if (to.row > lastRow) change(insertRow(grid, to.row), to);
    else setPlace(to);
  }

  /** 押したキーで移る先のセル。最後の行の下なら、行を足す。キーを通すなら null */
  function destination(event: KeyboardEvent, cell: HTMLTextAreaElement): Place | null {
    if (event.ctrlKey || event.metaKey || event.altKey) return null;
    // 空の最後の行からは増やさない。Tab なら升目を出て「変更を反映」に移れる
    const canAdd = row === 0 || grid.rows[row]?.some((text) => text !== '') === true;
    switch (event.key) {
      case 'Tab':
        if (event.shiftKey) {
          if (column > 0) return { row, column: column - 1 };
          return row > 0 ? { row: row - 1, column: lastColumn } : null;
        }
        if (column < lastColumn) return { row, column: column + 1 };
        return row < lastRow || canAdd ? { row: row + 1, column: 0 } : null;
      case 'Enter':
        if (event.shiftKey) return null;
        return row < lastRow || canAdd ? { row: row + 1, column } : place;
      case 'ArrowDown':
        return cell.selectionStart === cell.value.length && row < lastRow
          ? { row: row + 1, column }
          : null;
      case 'ArrowUp':
        return cell.selectionEnd === 0 && row > 0 ? { row: row - 1, column } : null;
      default:
        return null;
    }
  }

  function onPaste(event: ClipboardEvent<HTMLTableElement>) {
    const pasted = pastedCells(
      event.clipboardData.getData('text/plain'),
      event.clipboardData.getData('text/html'),
    );
    if (pasted === null) return;
    event.preventDefault();
    change(pasteCells(grid, row, column, pasted), place);
  }

  function close() {
    if (changed) setDiscarding(true);
    else onClose();
  }

  const operations = [
    {
      name: 'rowAbove',
      icon: <ArrowUpIcon />,
      // 見出しの上には行を置けない
      disabled: row === 0,
      run: () => change(insertRow(grid, row), { row, column }),
    },
    {
      name: 'rowBelow',
      icon: <ArrowDownIcon />,
      disabled: false,
      run: () => change(insertRow(grid, row + 1), { row: row + 1, column }),
    },
    {
      name: 'columnLeft',
      icon: <ArrowLeftIcon />,
      disabled: false,
      run: () => change(insertColumn(grid, column), { row, column }),
    },
    {
      name: 'columnRight',
      icon: <ArrowRightIcon />,
      disabled: false,
      run: () => change(insertColumn(grid, column + 1), { row, column: column + 1 }),
    },
    {
      name: 'deleteRow',
      icon: <TrashIcon />,
      disabled: row === 0,
      run: () => change(removeRow(grid, row), { row: Math.min(row, lastRow - 1), column }),
    },
    {
      name: 'deleteColumn',
      icon: <TrashIcon />,
      disabled: lastColumn === 0,
      run: () =>
        change(removeColumn(grid, column), { row, column: Math.min(column, lastColumn - 1) }),
    },
  ] as const;

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      {/* エージェントは本文の Markdown をそのまま書き換えられるので、升目は見せない */}
      <DialogContent
        size="wide"
        initialFocus={() => cellAt(cells.current, place)}
        finalFocus={finalFocus}
        data-agent-hidden=""
      >
        <DialogTitle>{t('edit')}</DialogTitle>
        <div className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-3">
          <fieldset aria-label={t('actions')} className="m-0 flex flex-wrap gap-1.5 border-0 p-0">
            {operations.map(({ name, icon, disabled, run }) => (
              <Button key={name} size="small" disabled={disabled} onClick={run}>
                {icon}
                {t(name)}
              </Button>
            ))}
            <div className="flex gap-1.5">
              {alignments.map(({ align, icon }) => (
                <Toggle
                  key={align}
                  size="icon"
                  tone="accent"
                  aria-label={t(`align.${align}`)}
                  title={t(`align.${align}`)}
                  pressed={grid.aligns[column] === align}
                  onPressedChange={(pressed) =>
                    change(setAlign(grid, column, pressed ? align : null), { row, column })
                  }
                >
                  {icon}
                </Toggle>
              ))}
            </div>
          </fieldset>
          <div className="min-h-0 overflow-auto">
            <table
              ref={cells}
              className="w-full border-collapse"
              onKeyDown={onKeyDown}
              onPaste={onPaste}
            >
              <tbody>
                {grid.rows.map((texts, index) => (
                  <GridRow
                    // biome-ignore lint/suspicious/noArrayIndexKey: 行を見分けるものは順番しかない
                    key={index}
                    row={index}
                    texts={texts}
                    aligns={grid.aligns}
                    setGrid={setGrid}
                    setPlace={setPlace}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div className={`${actions} items-center`}>
          <Button tone="primary" disabled={!changed} onClick={() => setError(onSave(markdown))}>
            <CheckIcon />
            {t('apply')}
          </Button>
          <Button onClick={close}>
            <XIcon />
            {t('cancel')}
          </Button>
          {error && (
            <span role="alert" className="text-danger">
              {error}
            </span>
          )}
        </div>
        <DiscardGuard
          changed={changed}
          title={t('discardTitle')}
          open={discarding}
          onOpenChange={setDiscarding}
          onDiscard={onClose}
        />
      </DialogContent>
    </Dialog>
  );
}

const cellText = 'box-border w-full whitespace-pre-wrap wrap-anywhere px-2.5 py-1.5';

/** 升目の 1 行。大きな表でも 1 文字ごとにすべてのセルを描き直さないよう、変わった行だけを描く */
const GridRow = memo(function GridRow({
  row,
  texts,
  aligns,
  setGrid,
  setPlace,
}: {
  row: number;
  texts: readonly string[];
  aligns: TableGrid['aligns'];
  setGrid: Dispatch<SetStateAction<TableGrid>>;
  setPlace: Dispatch<SetStateAction<Place>>;
}) {
  const t = useTranslations('BodyEditor.table');
  const Cell = row === 0 ? 'th' : 'td';
  return (
    <tr>
      {texts.map((text, column) => {
        const look = `${cellText} ${alignClass[aligns[column] ?? 'left']} ${row === 0 ? 'font-bold' : ''}`;
        return (
          <Cell
            // biome-ignore lint/suspicious/noArrayIndexKey: 列を見分けるものは順番しかない
            key={column}
            className={`relative border border-border p-0 align-top font-normal ${row === 0 ? 'bg-subtle-bg' : ''}`}
          >
            {/* 入力欄は中身で大きさが決まらないので、同じ文字を裏に置いてセルの幅と高さを決める */}
            <div aria-hidden="true" className={`invisible min-w-24 ${look}`}>
              {`${text}\u200b`}
            </div>
            <textarea
              aria-label={
                row === 0
                  ? t('headerCell', { column: column + 1 })
                  : t('cell', { row, column: column + 1 })
              }
              value={text}
              rows={1}
              className={`absolute inset-0 h-full resize-none overflow-hidden border-0 bg-transparent font-[inherit] text-fg focus:outline-2 focus:-outline-offset-2 focus:outline-accent ${look}`}
              onChange={(event) => {
                const { value } = event.target;
                setGrid((grid) => setCell(grid, row, column, value));
              }}
              onFocus={() => setPlace({ row, column })}
            />
          </Cell>
        );
      })}
    </tr>
  );
});
