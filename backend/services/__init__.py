"""
Paperdana Services Layer
Encapsulates domain business logic, external API integrations, and transactions.
"""

from backend.services.doi_service import (
    clean_doi, is_valid_doi, query_crossref_api, resolve_doi_metadata
)
from backend.services.paper_service import (
    build_paper_citations, toggle_marker, export_paper_notes
)

