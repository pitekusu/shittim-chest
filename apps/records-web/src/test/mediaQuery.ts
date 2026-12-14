import { vi } from "vite-plus/test";

export function mockMediaQuery(query: string, initial: boolean) {
  const matchMedia = window.matchMedia.bind(window);
  const preference = matchMedia(query);
  const matches = vi.spyOn(preference, "matches", "get").mockReturnValue(initial);
  vi.spyOn(window, "matchMedia").mockImplementation((value) =>
    value === query ? preference : matchMedia(value),
  );
  return {
    preference,
    change(next: boolean) {
      matches.mockReturnValue(next);
      preference.dispatchEvent(new MediaQueryListEvent("change", { media: query, matches: next }));
    },
  };
}
