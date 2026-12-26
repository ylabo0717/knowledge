import { noteTag, tagKey, tagKeyText } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { TAG_ICON_TAGS, tagIcon } from './tag-icon';

describe('tagIcon', () => {
  it.each([
    ['typescript', ['TypeScript', 'ts']],
    ['rust', ['Rust']],
    ['git', ['Git']],
    ['php', ['PHP']],
    ['cpp', ['C++', 'cpp']],
    ['html', ['HTML', 'HTML5']],
    ['css', ['CSS']],
    ['javascript', ['JavaScript', 'JS']],
    ['ruby', ['Ruby']],
    ['webassembly', ['WebAssembly']],
    ['markdown', ['Markdown']],
    ['bash', ['Bash']],
    ['linux', ['Linux', 'Linuxカーネル']],
    ['debian', ['Debian']],
    ['jenkins', ['Jenkins']],
    ['opencv', ['OpenCV']],
    ['godot', ['Godot']],
  ])('使う条件を確かめたロゴ %s を、その製品のタグに付ける', (logo, tags) => {
    expect(tags.map(tagIcon)).toEqual(tags.map(() => logo));
  });

  it('ロゴを使えない製品と、ふつうの言葉には、意味の近い線画を付ける', () => {
    expect(tagIcon('python')).toBe('code');
    expect(tagIcon('aws')).toBe('cloud');
    expect(tagIcon('議事録')).toBe('clipboard-list');
    expect(tagIcon('VS Code')).toBe('code');
    expect(tagIcon('Deep Learning')).toBe('brain');
    expect(tagIcon('PowerPoint')).toBe('presentation');
    expect(tagIcon('ディープラーニング')).toBe('brain');
    expect(tagIcon('Arduino')).toBe('cpu');
    expect(tagIcon('CICD')).toBe('rocket');
    expect(tagIcon('UIUX')).toBe('palette');
  });

  it('知らないタグは丸に # にする', () => {
    expect(tagIcon('人事評価の段取り')).toBe('hash');
    expect(tagIcon('constructor')).toBe('hash');
  });

  it('大文字と小文字、全角と半角、空白の有無が違っても見分ける', () => {
    expect(tagIcon('TypeScript')).toBe('typescript');
    expect(tagIcon('ＡＷＳ')).toBe('cloud');
    expect(tagIcon('GitHub Actions')).toBe('git-branch');
    expect(tagIcon('GitHub Copilot')).toBe('sparkles');
    expect(tagIcon('Google Cloud')).toBe('cloud');
  });
});

describe('TAG_ICON_TAGS', () => {
  const tags = Object.values(TAG_ICON_TAGS).flat();

  it('どれもタグとして付けられる、小文字で空白のない表記で書く（違うと一致しない）', () => {
    for (const tag of tags) {
      expect(noteTag.safeParse(tag).success, tag).toBe(true);
      expect(tagKeyText(tagKey(tag)).replaceAll(' ', '')).toBe(tag);
    }
  });

  it('同じタグを 2 つのアイコンに割り当てない', () => {
    expect(tags.filter((tag, i) => tags.indexOf(tag) !== i)).toEqual([]);
  });
});
