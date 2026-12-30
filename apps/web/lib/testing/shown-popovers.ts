/**
 * jsdom には Popover API がなく、popover 属性の付いた面（ダイアログなど）は、開いても隠れたままと扱われてフォーカスできない。
 * 開いたときに属性を外し、ブラウザーと同じように中へフォーカスを移せるようにする
 */
export function showPopoversInJsdom() {
  HTMLElement.prototype.showPopover = function showPopover() {
    this.removeAttribute('popover');
  };
  HTMLElement.prototype.hidePopover = () => {};
}
