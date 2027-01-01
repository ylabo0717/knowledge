import { expect, it } from 'vitest';
import { taskKeys } from './task-marks';

it('印は DB に残るので、同じ項目からはいつまでも同じ値を作る', () => {
  const under = '準備';
  expect(
    taskKeys([
      { text: '施錠する', under },
      { text: '確認', under },
      { text: '確認', under },
    ]),
  ).toEqual(['4:wtv51af2f5#1:1', '5:kqwmugg43b#1:2', '5:kqwmugg43b#2:2']);
});
