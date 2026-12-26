import { isPlainAsterisk } from '@knowledge/contract';
import { cjkFriendlyExtension } from 'micromark-extension-cjk-friendly';
import { gfmStrikethroughCjkFriendly } from 'micromark-extension-cjk-friendly-gfm-strikethrough';
import {
  isCodeHighSurrogate,
  isCodeLowSurrogate,
  tryGetGenuineNextCode,
  tryGetGenuinePreviousCode,
} from 'micromark-extension-cjk-friendly-util';
import { codes } from 'micromark-util-symbol';
import type { Code, Construct, Extension, Tokenizer } from 'micromark-util-types';
import type { Processor } from 'unified';

/** 取り消し線は ~~ だけ。1 つの ~ は「10:00~12:00、13:00~17:00」のような範囲に使うので、文字のままにする（remark-gfm にも渡す） */
export const STRIKETHROUGH = { singleTilde: false };

/**
 * 太字・斜体・取り消し線を、日本語の約物（「」・。・（）など）が端にあっても読む（「**「重要」**です」「**重要。**です」）。
 *
 * CommonMark は、囲みの内側が約物で外側が文字だと囲みと読まない。空白で語を区切る言語の決まりで、日本語では太字にならずに * が残り、
 * 同じ段落の別の * と組になって範囲もずれる。書く画面のライブプレビューも同じ決まりで読む（apps/web の lib/markdown-syntax.ts）。
 * remark-gfm の取り消し線より先に使われるよう、remark-gfm のあとに足す
 */
export function remarkCjkEmphasis(this: Processor) {
  const data = this.data();
  data.micromarkExtensions ??= [];
  data.micromarkExtensions.push(cjkEmphasis(), gfmStrikethroughCjkFriendly(STRIKETHROUGH));
}

/** micromark-extension-cjk-friendly の読み方のうち、1 つの * だけは、文字のままにする所（契約の isPlainAsterisk）では囲みにしない */
function cjkEmphasis(): Extension {
  const extension = cjkFriendlyExtension();
  const friendly = extension.text?.[codes.asterisk] as Construct;
  const asterisk: Construct = { ...friendly, tokenize: tokenizeAsterisk(friendly.tokenize) };
  return { ...extension, text: { ...extension.text, [codes.asterisk]: asterisk } };
}

/** 文字の番号から文字に。行の端と改行は空にする */
const charOf = (code: Code): string =>
  code === null || code < 0 ? '' : String.fromCodePoint(code);

function tokenizeAsterisk(tokenize: Tokenizer): Tokenizer {
  return function (effects, ok, nok) {
    const { previous, now, sliceSerialize } = this;
    const before = charOf(
      isCodeLowSurrogate(previous)
        ? tryGetGenuinePreviousCode(previous, now(), sliceSerialize)
        : previous,
    );
    return tokenize.call(
      this,
      effects,
      (code) => {
        const run = this.events.at(-1)?.[1];
        if (run !== undefined && run.end.offset - run.start.offset === 1) {
          // 改行と tab は負の番号で来る。文字ではないので、読み直すと例外になる
          const after = charOf(
            isCodeHighSurrogate(code) ? tryGetGenuineNextCode(code, now(), sliceSerialize) : code,
          );
          run._open &&= !isPlainAsterisk(after, before);
          run._close &&= !isPlainAsterisk(before, after);
        }
        return ok(code);
      },
      nok,
    );
  };
}
