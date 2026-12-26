import { editorMode } from '@knowledge/contract';
import type { EditorMode } from './api';

/**
 * 自分の情報（GET /me）から、書く画面を開いたときの表示方式を決める。
 * 自分で選んでいなければ（editorMode が null）、全体設定の既定値（defaultEditorMode）
 */
export const editorModeOf = (me: {
  editorMode: EditorMode | null;
  defaultEditorMode: EditorMode;
}): EditorMode => me.editorMode ?? me.defaultEditorMode;

/** 選べる表示方式（契約の順）。名前の文言は EditorMode の mode */
export const editorModes: readonly EditorMode[] = editorMode.options;
