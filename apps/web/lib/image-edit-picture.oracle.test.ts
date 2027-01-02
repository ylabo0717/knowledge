import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { type ImageEdit, type MarkColor, type Point, pictureOf } from './image-edit';
import { at, clear, image, pointText, sequences } from './testing/image-edit';

const steps: Record<string, ImageEdit> = {
  回す: { tool: 'rotate' },
  反転: { tool: 'flip' },
  番号: { tool: 'number', color: 'green', at: at(100, 140) },
  文字: { tool: 'text', color: 'yellow', at: at(220, 60), text: 'ここ' },
  端に長い文字: { tool: 'text', color: 'black', at: at(400, 26), text: 'ここを押してください' },
  枠: {
    tool: 'rect',
    line: { color: 'blue', width: 'thick' },
    area: { x: 20, y: 40, width: 200, height: 80 },
  },
  丸: {
    tool: 'ellipse',
    line: { color: 'yellow', width: 'medium' },
    area: { x: 300, y: 200, width: 100, height: 60 },
  },
  矢印: {
    tool: 'arrow',
    line: { color: 'white', width: 'thin' },
    from: at(60, 80),
    to: at(260, 160),
    bend: at(140, 40),
  },
};
/** 何番目に置いた印を、どこへ動かすか */
const moves: Record<string, { order: number; to: Point }> = {
  '1 つ目を動かす': { order: 0, to: at(60, 180) },
  '2 つ目を動かす': { order: 1, to: at(400, 60) },
};
/** history の手を、編集の並びにする。まだ置いていない印は指せないので、並びにない番号にする */
const editsOf = (history: readonly string[]): ImageEdit[] =>
  history.map((name) => {
    const edit = steps[name];
    if (edit !== undefined) return edit;
    const { order, to } = moves[name] as (typeof moves)[string];
    const id = history.flatMap((other, i) => (other in written ? [i] : []))[order] ?? -1;
    const { color = 'red', text = null } = written[history[id] ?? ''] ?? {};
    const number = history.slice(0, id + 1).filter((other) => other === '番号').length;
    const tool = text === null ? 'number' : 'text';
    return { tool: 'place', mark: { id, tool, color, at: to, text: text ?? String(number) } };
  });

/** 印を置く手で、色と、置く位置と文字。番号の文字は、置いた順で決まる */
const written: Record<string, { color: MarkColor; at: Point; text: string | null }> = {
  番号: { color: 'green', at: at(100, 140), text: null },
  文字: { color: 'yellow', at: at(220, 60), text: 'ここ' },
  端に長い文字: { color: 'black', at: at(400, 26), text: 'ここを押してください' },
};

/** 囲んで描く手の、線の色と太さと、囲んだ範囲の向かい合う 2 つの角 */
const boxed: Record<string, { style: string; corners: [Point, Point] }> = {
  枠: { style: 'blue thick', corners: [at(20, 40), at(220, 120)] },
  丸: { style: 'yellow medium', corners: [at(300, 200), at(400, 260)] },
};

/** 縦横が size の画像の点が、右に 90 度ずつ turns 回したあとに移る位置 */
function turned({ x, y }: Point, { width, height }: typeof image, turns: number): Point {
  if (turns === 1) return at(height - y, x);
  if (turns === 2) return at(width - x, height - y);
  return turns === 3 ? at(y, width - x) : at(x, y);
}
/** 画像の向きが分かる、中心からも端からもずれた点 */
const landmark = at(30, 70);

oracleProperty({
  id: 'photo-picture',
  owns: ['lib/image-edit.ts#pictureOf'],
  law: {
    statement:
      '右に 90 度回すか左右を反転すると、それまでに描いたものは、画像の同じ所に付いたまま、描いたときの色と線の太さで移る。反転しても文字は裏返らない。動かした印は、置いたときの色のまま最後に動かした所にあり、ほかの印は動かない。番号は置いた順に 1 から振り、動かしても変わらない。文字が端で切れる所では、いちばん近い切れない所に見せ、寄せた分は次に回したときに残さない。',
    authority:
      'issue #558（写真を 90 度ずつ回せる。番号と短い文字を置いて動かせる）と、issue #647（左右反転しても注釈が消えない）と、線の色と太さ、番号と文字の色を選べるようにする依頼',
    limits:
      '回す・反転・番号・文字・端に置いた長い文字・1 つ目と 2 つ目の印を動かす・枠・丸・矢印を、4 手まで並べる。',
  },
  histories: [0, 1, 2, 3, 4].flatMap((length) =>
    sequences(length, [...Object.keys(steps), ...Object.keys(moves)]),
  ),
  label: (history) => history.join('・') || 'なし',
  model: (history) => {
    // 何手目かで描いたものを、そのあとに回した回数だけ一度に移す
    const turnsBefore = (i: number) => history.slice(0, i).filter((name) => name === '回す').length;
    const total = turnsBefore(history.length);
    const sizeAt = (turns: number) =>
      turns % 2 === 1 ? { width: image.height, height: image.width } : image;
    /** i 手目の時点の点が、そのあとの手で移る位置 */
    const moved = (point: Point, i: number) =>
      history.slice(i).reduce((now, name, j) => {
        const size = sizeAt(turnsBefore(i + j));
        if (name === '反転') return at(size.width - now.x, now.y);
        return name === '回す' ? turned(now, size, 1) : now;
      }, point);
    const labels = history.flatMap((name, i) => (name in written ? [i] : []));
    const shapes = history.flatMap((name, i) => {
      const box = boxed[name];
      if (box !== undefined) {
        const [a, b] = box.corners.map((corner) => moved(corner, i)) as [Point, Point];
        return [
          `${name} ${box.style} ${Math.min(a.x, b.x)},${Math.min(a.y, b.y)} ${Math.abs(a.x - b.x)}×${Math.abs(a.y - b.y)}`,
        ];
      }
      if (name === '矢印')
        return [
          `矢印 white thin ${pointText(moved(at(60, 80), i))} ${pointText(moved(at(260, 160), i))} ${pointText(moved(at(140, 40), i))}`,
        ];
      return [];
    });
    const marks = labels.map((i, order) => {
      const name = history[i] ?? '';
      const { color, at: own, text: fixed } = written[name] as (typeof written)[string];
      const text =
        fixed ?? `${labels.slice(0, order + 1).filter((l) => history[l] === '番号').length}`;
      const move = history.findLastIndex((other, j) => j > i && moves[other]?.order === order);
      const last = order === 0 ? at(60, 180) : at(400, 60);
      const point = move === -1 ? moved(own, i) : moved(last, move);
      return `${text} ${color} ${pointText(clear(point, text, sizeAt(total)))}`;
    });
    const { width, height } = sizeAt(total);
    return [`${width}×${height}`, pointText(moved(landmark, 0)), ...shapes, ...marks];
  },
  driver: (history, observe) => {
    let result: unknown;
    try {
      const { width, height, turns, mirrored, shapes, labels } = pictureOf(image, editsOf(history));
      const { x, y } = landmark;
      result = [
        `${width}×${height}`,
        pointText(turned(at(mirrored ? image.width - x : x, y), image, turns)),
        ...shapes.map((shape) => {
          if (shape.tool === 'blur') return shape.tool;
          const style = `${shape.line.color} ${shape.line.width}`;
          if (shape.tool === 'pen') return shape.tool;
          return shape.tool === 'arrow'
            ? `矢印 ${style} ${pointText(shape.from)} ${pointText(shape.to)} ${shape.bend && pointText(shape.bend)}`
            : `${shape.tool === 'rect' ? '枠' : '丸'} ${style} ${pointText(shape.area)} ${shape.area.width}×${shape.area.height}`;
        }),
        ...labels.map((label) => `${label.text} ${label.color} ${pointText(label.at)}`),
      ];
    } catch (error) {
      result = String(error);
    }
    observe('結果', result);
  },
  check: (_, trace, expected) =>
    differs('結果', '画像に付いたまま回る', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '回しても、番号の位置が変わらない',
      history: { enumerated: '番号・回す' },
      law: '画像に付いたまま回る',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: ['600×800', '530,30', '1 green 100,140'] })),
    },
  ],
});
