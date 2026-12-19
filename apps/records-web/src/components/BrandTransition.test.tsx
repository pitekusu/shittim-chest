import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { BrandTransition } from "./BrandTransition";
import { mockMediaQuery } from "../test/mediaQuery";

const reducedMotion = "(prefers-reduced-motion: reduce)";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each([
  { action: "login", reduced: false, duration: 4_000 },
  { action: "logout", reduced: false, duration: 4_000 },
  { action: "login", reduced: true, duration: 100 },
  { action: "logout", reduced: true, duration: 100 },
] as const)(
  "finishes $action once after $duration ms without restarting on a render",
  ({ action, reduced, duration }) => {
    vi.useFakeTimers();
    mockMediaQuery(reducedMotion, reduced);
    const before = vi.fn<() => void>();
    const after = vi.fn<() => void>();
    const { rerender } = render(<BrandTransition action={action} onComplete={before} />);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    act(() => {
      vi.advanceTimersByTime(duration - 1);
    });
    expect(screen.getByRole("status")).not.toBeEmptyDOMElement();
    expect(before).not.toHaveBeenCalled();
    rerender(<BrandTransition action={action} onComplete={after} />);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(after).toHaveBeenCalledOnce();
    expect(before).not.toHaveBeenCalled();
  },
);

it("keeps a static greeting when motion is re-enabled before the short timeout", () => {
  vi.useFakeTimers();
  const motion = mockMediaQuery(reducedMotion, true);
  const complete = vi.fn<() => void>();
  render(<BrandTransition action="login" onComplete={complete} />);
  act(() => motion.change(false));
  expect(screen.getByRole("main")).toHaveAttribute("data-still", "true");
  act(() => {
    vi.advanceTimersByTime(100);
  });
  expect(complete).toHaveBeenCalledOnce();
});

it("finishes immediately when motion is reduced during logout and cancels the previous timer", () => {
  vi.useFakeTimers();
  const motion = mockMediaQuery(reducedMotion, false);
  const complete = vi.fn<() => void>();
  const { unmount } = render(<BrandTransition action="logout" onComplete={complete} />);
  act(() => motion.change(true));
  expect(complete).toHaveBeenCalledOnce();
  unmount();
  motion.change(false);
  motion.change(true);
  vi.advanceTimersByTime(4_000);
  expect(complete).toHaveBeenCalledOnce();
});
