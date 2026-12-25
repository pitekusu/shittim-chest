import type { Ref } from "react";

const HEART_COUNT = 10;

export function AffectionHearts({
  participantName,
  requesterName,
  score,
  maxScore = 1000,
  className,
  ref,
}: {
  readonly participantName: string;
  readonly requesterName: string;
  readonly score: number;
  readonly maxScore?: number;
  readonly className: string;
  readonly ref?: Ref<HTMLElement>;
}) {
  const filled = Math.min(HEART_COUNT, Math.max(0, Math.floor((score * HEART_COUNT) / maxScore)));
  return (
    <figure
      ref={ref}
      className={className}
      aria-label={`${participantName}から${requesterName}への親愛度 ${score}点（${maxScore}点満点、ハート${HEART_COUNT}個中${filled}個）`}
    >
      {Array.from({ length: HEART_COUNT }, (_, index) => (
        <svg key={index} data-filled={index < filled} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 21 4.13 13.56A5.18 5.18 0 0 1 11.45 6.23L12 6.8l.55-.57a5.18 5.18 0 0 1 7.32 7.33Z" />
        </svg>
      ))}
    </figure>
  );
}
