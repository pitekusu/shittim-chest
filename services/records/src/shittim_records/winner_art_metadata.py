"""Storage and display conventions shared by winner illustration writers and readers."""

from shittim_records.contracts import ParticipantSlot

SEXUAL_MODERATION_FALLBACK = "sexual_moderation_fallback"


def winner_art_size(participant: ParticipantSlot, *, fallback: bool = False) -> tuple[int, int]:
    return (1024, 1536) if participant == "participant-c" and not fallback else (1536, 1024)
