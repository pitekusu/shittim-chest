const COMPLETED_DATE_TIME_FORMAT = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "long",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function formatCompletedDateTime(value: string): string {
  return COMPLETED_DATE_TIME_FORMAT.format(new Date(value));
}

// Group a revision under the same Tokyo calendar date as its full timestamp.
export function revisionDateParts(value: string) {
  const parts = COMPLETED_DATE_TIME_FORMAT.formatToParts(new Date(value));
  const { year, month, day, hour, minute } = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );
  return {
    month: `${year}年${month}月`,
    day: `${day}日`,
    time: `${hour}:${minute}`,
    full: parts.map((part) => part.value).join(""),
  };
}
