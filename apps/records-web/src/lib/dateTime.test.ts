// @vitest-environment node

import { describe, expect, it } from "vite-plus/test";

import { formatCompletedDateTime, revisionDateParts } from "./dateTime";

describe("formatCompletedDateTime", () => {
  it("groups revisions by the Japanese year and month at midnight", () => {
    expect(revisionDateParts("2026-12-31T15:00:00Z")).toEqual({
      month: "2027年1月",
      day: "1日",
      time: "00:00",
      full: "2027年1月1日 00:00",
    });
  });

  it("formats completed timestamps in fixed JST to minute precision", () => {
    expect(formatCompletedDateTime("2026-08-15T06:00:00Z")).toBe("2026年8月15日 15:00");
    expect(formatCompletedDateTime("2026-12-31T15:00:00Z")).toBe("2027年1月1日 00:00");
    expect(formatCompletedDateTime("2026-08-15T14:59:59Z")).toBe("2026年8月15日 23:59");
  });
});
