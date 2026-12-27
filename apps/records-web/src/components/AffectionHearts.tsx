import type { Ref } from "react";

const HEART_COUNT = 10;

export function AffectionHearts({
  participantName,
  requesterName,
  score,
  previousScore = score,
  maxScore = 1000,
  className,
  ref,
}: {
  readonly participantName: string;
  readonly requesterName: string;
  readonly score: number;
  readonly previousScore?: number;
  readonly maxScore?: number;
  readonly className: string;
  readonly ref?: Ref<HTMLElement>;
}) {
  const count = (value: number) =>
    Math.min(HEART_COUNT, Math.max(0, Math.floor((value * HEART_COUNT) / maxScore)));
  const filled = count(score);
  const previous = count(previousScore);
  return (
    <figure
      ref={ref}
      className={className}
      aria-label={`${participantName}から${requesterName}への親愛度 ${score}点（${maxScore}点満点、ハート${HEART_COUNT}個中${filled}個）`}
    >
      {Array.from({ length: HEART_COUNT }, (_, index) => {
        const wasFilled = index < previous;
        const isFilled = index < filled;
        return (
          <svg
            key={index}
            data-filled={isFilled}
            data-changed={wasFilled !== isFilled || undefined}
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path d="M12 21 4.13 13.56A5.18 5.18 0 0 1 11.45 6.23L12 6.8l.55-.57a5.18 5.18 0 0 1 7.32 7.33Z" />
            {!wasFilled && isFilled && (
              <g fill="currentColor" stroke="none" opacity="0">
                <path d="M5-10 6-6 10-5 6-4 5 0 4-4 0-5 4-6ZM15-4 16-1 19 0 16 1 15 4 14 1 11 0 14-1ZM21-10 22-8 24-7 22-6 21-4 20-6 18-7 20-8Z" />
              </g>
            )}
          </svg>
        );
      })}
    </figure>
  );
}
