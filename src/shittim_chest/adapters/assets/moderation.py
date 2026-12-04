"""Bundled fallback artwork for image requests blocked as sexual."""

from importlib.resources import files
from typing import Final

from shittim_chest.domain import ParticipantSlot

_IMAGE_NAMES: Final = {
    ParticipantSlot.PARTICIPANT_A: "student-gacha-moderation.png",
    ParticipantSlot.PARTICIPANT_B: "moderation-plana.png",
    ParticipantSlot.PARTICIPANT_C: "moderation-shinzo-abe.png",
}


def load_sexual_moderation_image(participant: ParticipantSlot) -> bytes:
    return files(__package__).joinpath(_IMAGE_NAMES[participant]).read_bytes()
