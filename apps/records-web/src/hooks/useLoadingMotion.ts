import { createContext, useCallback, useContext, type RefObject } from "react";

export const RouteLoadingStart = createContext<RefObject<CSSNumberish | null> | null>(null);

// The illustration and the page can mount separately. Keep their CSS animations
// on the same timeline, including the initial delay and the finite repeat count.
export function useLoadingMotion() {
  const start = useContext(RouteLoadingStart);
  return useCallback(
    (element: Element | null) => {
      if (!element || start?.current == null) return;
      for (const animation of element.getAnimations({ subtree: true })) {
        animation.startTime = start.current;
      }
    },
    [start],
  );
}
