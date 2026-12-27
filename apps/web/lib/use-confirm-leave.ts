import { useEffect, useEffectEvent } from 'react';
import { opensInThisTab } from './same-tab-click';

export function useConfirmLeave(message: () => string | null, onDiscard?: () => void) {
  const discard = useEffectEvent(() => onDiscard?.());
  const readMessage = useEffectEvent(message);
  useEffect(() => {
    function check(event: MouseEvent) {
      const link = event.target instanceof Element ? event.target.closest('a') : null;
      if (
        !link ||
        !opensInThisTab(event) ||
        link.target === '_blank' ||
        link.hasAttribute('download') ||
        link.pathname === location.pathname
      )
        return;
      const message = readMessage();
      if (!message) return;
      if (window.confirm(message)) {
        discard();
      } else {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    window.addEventListener('click', check, true);
    return () => window.removeEventListener('click', check, true);
  }, []);
}
