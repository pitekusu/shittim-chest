import { createContext, useCallback, useContext, type RefObject } from "react";

export const RouteLoadingStart = createContext<RefObject<CSSNumberish | null> | null>(null);

// The illustration and the page can mount separately. Keep their CSS animations
// on the same timeline so an in-progress turn continues when the page mounts.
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
