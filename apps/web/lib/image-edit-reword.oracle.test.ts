import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  type Area,
  addEdit,
  besideTip,
  type ImageEdit,
  labelBox,
  noEdits,
  type Point,
  pictureOf,
  rewordLabel,
  undoEdit,
} from './image-edit';
import { at, image, sequences } from './testing/image-edit';

/** 打つ・元に戻すの並び */
const keys = ['あと打つ', 'いと打つ', '別の印に打つ', '色を変える', '元に戻す'] as const;

oracleProperty({
  id: 'photo-reword',
  owns: ['lib/image-edit.ts#rewordLabel'],
  law: {
    statement:
      '同じ印に続けて打った字は、1 回の「元に戻す」で打つ前に戻る。間に別の印か色を直すか、元に戻すと、そこで区切る。',
    authority: 'issue #644（文字を後から調整できる。元に戻す／やり直すことができる）',
    limits: '2 つの印に、打つ・色・元に戻すを 5 手まで並べる。',
  },
  histories: [1, 2, 3, 4, 5].flatMap((length) => sequences(length, keys)),
  label: (history) => history.join('・'),
  model: (history) => {
    // それぞれの手のあとの 2 つの字と、区切りの名前を積む
    const stack = [{ texts: ['甲', '乙'], color: 'red', kind: '' }];
    for (const key of history) {
      const now = stack.at(-1) as (typeof stack)[number];
      if (key === '元に戻す') {
        if (stack.length > 1) stack.pop();
        // 戻したあとに打つ字は、前に打った分とまとめない
        stack[stack.length - 1] = { ...(stack.at(-1) as typeof now), kind: '' };
        continue;
      }
      if (key === '色を変える') {
        stack.push({ ...now, color: 'blue', kind: '' });
        continue;
      }
      const index = key === '別の印に打つ' ? 1 : 0;
      const letter = index === 1 ? 'う' : key[0];
      const texts = now.texts.map((text, i) => (i === index ? `${text}${letter}` : text));
      const kind = `打つ${index}`;
      if (now.kind === kind) stack.pop();
      stack.push({ texts, color: now.color, kind });
    }
    const { texts, color } = stack.at(-1) as (typeof stack)[number];
    return [...texts, color, stack.length - 1];
  },
  driver: (history, observe) => {
    let result: unknown;
    try {
      const put = (x: number, text: string): ImageEdit => ({
        tool: 'text',
        color: 'red',
        at: at(x, 300),
        text,
      });
      let now = addEdit(addEdit(noEdits, put(200, '甲')), put(600, '乙'));
      for (const key of history) {
        const { labels } = pictureOf(image, now.edits);
        if (key === '元に戻す') {
          if (now.edits.length > 2) now = undoEdit(now);
        } else if (key === '色を変える') {
          now = addEdit(now, { tool: 'style', id: 0, style: { color: 'blue' } });
        } else {
          const id = key === '別の印に打つ' ? 1 : 0;
          now = rewordLabel(now, id, `${labels[id]?.text}${id === 1 ? 'う' : key[0]}`);
        }
      }
      const { labels } = pictureOf(image, now.edits);
      result = [...labels.map(({ text }) => text), labels[0]?.color, now.edits.length - 2];
    } catch (error) {
      result = String(error);
    }
    observe('字', result);
  },
  check: (_, trace, expected) =>
    differs('字', '続けて打った分をまとめる', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '1 字ずつ別の編集になる',
      history: { enumerated: 'あと打つ・いと打つ' },
      law: '続けて打った分をまとめる',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: ['甲あい', '乙', 'red', 2] })),
    },
  ],
});

/* ---------- 直したあとの吹き出し ---------- */

const sizes = {
  横長: { width: 1280, height: 800 },
  横に細長い: { width: 800, height: 200 },
  小さい: { width: 90, height: 60 },
};
const longest = 'あ'.repeat(60);
/** いま見えている範囲に、次にすること */
const changes: Record<string, (visible: Area) => ImageEdit> = {
  回す: () => ({ tool: 'rotate' }),
  長く書き直す: () => ({ tool: 'reword', id: 0, text: longest }),
  右に余白: ({ width }) => ({ tool: 'margin', side: 'right', size: Math.ceil(width / 4) }),
  左の半分を残す: (visible) => ({
    tool: 'crop',
    area: { ...visible, width: Math.round(visible.width / 2) },
  }),
  下の半分を残す: (visible) => {
    const height = Math.round(visible.height / 2);
    return { tool: 'crop', area: { ...visible, y: visible.y + visible.height - height, height } };
  },
};

oracleProperty({
  id: 'photo-callout-clear',
  owns: [
    'lib/image-edit.ts#placeLabel',
    'lib/image-edit.ts#besideTip',
    'lib/image-edit.ts#coversTip',
    'lib/image-edit.ts#pictureOf',
  ],
  law: {
    statement:
      '回す・書き直す・余白を足す・切り抜く・指す点の上まで動かすのどれをしても、吹き出しの文字は指す点を隠さない。文字も指す点も見えている範囲の中にあるので、切り抜いたあとも指す点をつかめる。',
    authority: 'issue #644（文字と指点・配置を後から調整できる。画像の内容を隠さずに補足する）',
    limits:
      '3 種類の大きさの画像の、縦横 3 つずつの点を指す 2 つの長さの文に、6 つの直し方を 2 手まで並べる。切り抜いて文字の中心が消えたものは、なくなる。',
  },
  histories: (Object.keys(sizes) as (keyof typeof sizes)[]).flatMap((size) =>
    ['ここを押すと、目的と決まりを読めます', 'ここ'].flatMap((text) =>
      [0, 0.5, 1].flatMap((x) =>
        [0, 0.5, 1].flatMap((y) =>
          [0, 1, 2].flatMap((length) =>
            sequences(length, [...Object.keys(changes), '指す点に重ねる']).map((steps) => ({
              size,
              text,
              x,
              y,
              steps,
            })),
          ),
        ),
      ),
    ),
  ),
  label: ({ size, text, x, y, steps }) =>
    `${size}・${text.length}字・${x},${y}・${steps.join('・') || 'なし'}`,
  model: () => 'どれも隠さない',
  driver: ({ size, text, x, y, steps }, observe) => {
    let result = 'どれも隠さない';
    try {
      const whole = sizes[size];
      const tip = at(whole.width * x, whole.height * y);
      const edits: ImageEdit[] = [
        {
          tool: 'callout',
          color: 'red',
          text,
          tip,
          at: besideTip(text, tip, pictureOf(whole, []).visible),
        },
      ];
      for (const name of ['', ...steps]) {
        const before = pictureOf(whole, edits);
        const [label] = before.labels;
        if (label === undefined) break;
        if (name === '指す点に重ねる' && label.tool === 'callout') {
          edits.push({ tool: 'place', mark: { ...label, at: label.tip } });
        } else if (name !== '') {
          edits.push((changes[name] as (visible: Area) => ImageEdit)(before.visible));
        }
        const { visible, labels } = pictureOf(whole, edits);
        const [now] = labels;
        if (now?.tip === undefined) continue;
        const box = labelBox(now, visible);
        const inside = (point: Point, area: Area, slack: number) =>
          point.x >= area.x - slack &&
          point.y >= area.y - slack &&
          point.x <= area.x + area.width + slack &&
          point.y <= area.y + area.height + slack;
        if (inside(now.tip, box, 0)) result = `${name}: 指す点を隠す`;
        if (!inside(now.tip, visible, 0)) result = `${name}: 指す点が外にある`;
        // 位置は画素に丸めるので、1 画素までのはみ出しは許す
        const corner = at(box.x + box.width, box.y + box.height);
        if (!inside(box, visible, 1) || !inside(corner, visible, 1))
          result = `${name}: 文字がはみ出す`;
      }
    } catch (error) {
      result = String(error);
    }
    observe('吹き出し', result);
  },
  check: (_, trace, expected) =>
    differs('吹き出し', '直しても指す点を隠さない', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '回すと、文字が指す点に重なる',
      history: { enumerated: '横長・18字・0.5,0.5・回す' },
      law: '直しても指す点を隠さない',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: '回す: 指す点を隠す' })),
    },
  ],
});
