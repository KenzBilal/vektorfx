import { useEffect, useRef } from 'react';

export function focusTimeframe() {
  const choices = document.querySelectorAll<HTMLButtonElement>('.timeframes [aria-pressed="true"]');
  Array.from(choices).find(button => button.offsetWidth)?.focus();
}

export function useViewFocus(view: string) {
  const previous = useRef(view);
  useEffect(() => {
    window.scrollTo(0, 0);
    // A shortcut or in-page link can remove the focused element. Keep the initial tab order intact.
    if (previous.current !== view && document.activeElement === document.body) {
      const current = document.querySelectorAll<HTMLElement>('nav [aria-current="page"]');
      Array.from(current).find(button => button.offsetWidth)?.focus({ preventScroll: true });
    }
    previous.current = view;
  }, [view]);
}
