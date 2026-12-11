"""Rank generated alternatives for Minds Audiences through the existing Minds Study API."""

from .client import MindsClient, MindsError
from .preference import Preference, run_preference

__all__ = ["MindsClient", "MindsError", "Preference", "run_preference"]
__version__ = "0.1.0"
