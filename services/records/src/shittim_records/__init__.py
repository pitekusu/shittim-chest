"""Shittim Chest Records service package."""

# The Activity entry point does not use the Records response models.
lazy from shittim_records.contracts import RECORDS_API_SCHEMA_VERSION

__all__ = ["RECORDS_API_SCHEMA_VERSION"]
