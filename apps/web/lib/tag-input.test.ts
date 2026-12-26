import { NOTE_TAG_MAX_LENGTH, NOTE_TAGS_MAX } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { addTags, endsWithSeparator, entersTag, pastedTags } from './tag-input';

describe('addTags', () => {
  it('読点・カンマ・改行・タブで区切って、付いているタグのあとに足す。名前の中の空白は残す', () => {
    expect(addTags(['設計'], 'API,GitHub Copilot、運用，手順\nC++\tC#\r\n全角　空白').tags).toEqual(
      ['設計', 'API', 'GitHub Copilot', '運用', '手順', 'C++', 'C#', '全角 空白'],
    );
  });

  it('番号を含む候補は 1 個のまま、ハッシュタグの並びだけを分ける', () => {
    expect(addTags([], 'Issue #36, #当番 #鍵', ['Issue #36']).tags).toEqual([
      'Issue #36',
      '当番',
      '鍵',
    ]);
    expect(addTags([], 'Issue ＃36').tags).toEqual(['Issue #36']);
  });

  it('全角と半角をそろえ、前後と続いた空白を詰める。大文字と小文字は打ったまま残す', () => {
    expect(addTags([], '  ＧｉｔＨｕｂ　 Copilot ').tags).toEqual(['GitHub Copilot']);
  });

  it('先頭の # と ＃ は外し、途中と終わりの # は残す', () => {
    expect(addTags([], '#設計、＃ 運用,##API、F#').tags).toEqual(['設計', '運用', 'API', 'F#']);
  });

  it('空のもの、付いているものと同じもの（大文字と小文字だけの違いも）は足さない', () => {
    expect(addTags(['設計', 'LLM'], '  設計 、#、 ,運用、運用、llm、Llm').tags).toEqual([
      '設計',
      'LLM',
      '運用',
    ]);
  });

  it('小文字だけで打った語は、使われているタグにあればその表記で付ける。大文字を打った表記は変えない', () => {
    const known = ['LLM', 'GitHub Copilot', '生成AI'];
    expect(addTags([], 'llm、github  copilot、生成ai、mcp', known).tags).toEqual([
      'LLM',
      'GitHub Copilot',
      '生成AI',
      'mcp',
    ]);
    expect(addTags([], 'Llm、Github Copilot', known).tags).toEqual(['Llm', 'Github Copilot']);
  });

  it('上限を超える分は足さない', () => {
    const full = Array.from({ length: NOTE_TAGS_MAX - 1 }, (_, i) => `t${i}`);
    expect(addTags(full, 'a,b,c,B,t1')).toEqual({
      tags: [...full, 'a'],
      remaining: ['b', 'c'],
      invalid: false,
    });
  });

  it('保存できない文字（NUL と、絵文字の片方だけの文字）は取り除いて付ける', () => {
    expect(addTags([], 'a\0b,設計\ud83d,\0').tags).toEqual(['ab', '設計']);
  });

  it('API が受け付けないタグ（長すぎるもの、. と ..）は足さない', () => {
    const long = 'あ'.repeat(NOTE_TAG_MAX_LENGTH + 1);
    expect(addTags([], `${long},..,．,運用`)).toEqual({
      tags: ['運用'],
      remaining: [long, '..', '.'],
      invalid: true,
    });
  });
});

describe('endsWithSeparator', () => {
  it('最後に読点・カンマを打ったか。名前の中の空白は残す', () => {
    for (const typed of ['設計、', '設計,', '設計，']) {
      expect(endsWithSeparator(typed), typed).toBe(true);
    }
    for (const typed of ['設計', 'GitHub ', '設計　']) {
      expect(endsWithSeparator(typed), typed).toBe(false);
    }
  });
});

describe('pastedTags', () => {
  it('改行かタブの入った文字は、欄の選んだところに入れた文字にする', () => {
    const field = { value: 'APIxx', selectionStart: 3, selectionEnd: 5 };
    expect(pastedTags(field, '、LLM\nC++')).toBe('API、LLM\nC++');
    expect(pastedTags({ value: 'a', selectionStart: null, selectionEnd: null }, '\tb')).toBe(
      'a\tb',
    );
  });

  it('改行もタブもなければ、ブラウザーに貼り付けさせる（null）', () => {
    const field = { value: '', selectionStart: 0, selectionEnd: 0 };
    expect(pastedTags(field, 'GitHub Copilot、LLM')).toBeNull();
  });
});

describe('entersTag', () => {
  it('変換していないときの Enter はタグにする', () => {
    expect(entersTag({ key: 'Enter', isComposing: false, keyCode: 13 })).toBe(true);
  });

  it('変換中の Enter（Chrome）と、変換を確定した Enter（Safari は isComposing が false で keyCode 229）はタグにしない', () => {
    expect(entersTag({ key: 'Enter', isComposing: true, keyCode: 229 })).toBe(false);
    expect(entersTag({ key: 'Enter', isComposing: false, keyCode: 229 })).toBe(false);
  });

  it('Enter でないキーはタグにしない', () => {
    expect(entersTag({ key: 'a', isComposing: false, keyCode: 65 })).toBe(false);
    expect(entersTag({ key: 'Backspace', isComposing: false, keyCode: 229 })).toBe(false);
  });
});
