import { participantPortraits } from "../lib/victoryPortrait";

export function ParticipantPortraits({ className }: { readonly className: string }) {
  return (
    <div className={className} aria-hidden="true">
      {Object.entries(participantPortraits).map(([slot, portrait]) => (
        <img key={slot} alt="" loading="lazy" src={portrait.url ?? undefined} />
      ))}
    </div>
  );
}
