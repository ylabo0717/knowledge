/**
 * キーボードのショートカット。mod は Apple の機器では Command、ほかでは Control。
 * 押している途中の日本語の変換と、ほかの部品が先に使ったキー（書く画面の Mod-k のリンクなど）では動かない
 */
export { useShortcut, useShortcutHint } from '@ui-sdk/react/shortcuts';
