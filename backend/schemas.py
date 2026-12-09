from typing import Optional, List, Dict, Any
from pydantic import BaseModel

class RenameRequest(BaseModel):
    new_filename: str

class MetadataUpdateRequest(BaseModel):
    title: Optional[str] = None
    subtitle: Optional[str] = None
    authors: Optional[str] = None
    year: Optional[str] = None
    month: Optional[str] = None
    journal: Optional[str] = None
    volume: Optional[str] = None
    issue: Optional[str] = None
    pages: Optional[str] = None
    publisher: Optional[str] = None
    doc_type: Optional[str] = None
    keywords: Optional[str] = None
    abstract: Optional[str] = None
    doi: Optional[str] = None
    url: Optional[str] = None
    issn: Optional[str] = None
    isbn: Optional[str] = None
    language: Optional[str] = None
    translator: Optional[str] = None
    publish_city: Optional[str] = None
    extra_meta: Optional[Dict[str, Any]] = None
    tags: Optional[str] = None
    is_starred: Optional[int] = None
    is_favorite: Optional[int] = None
    is_checked: Optional[int] = None
    is_circle: Optional[int] = None
    is_cross: Optional[int] = None
    notes: Optional[str] = None
    google_doc_url: Optional[str] = None
    link_url: Optional[str] = None
    sync_pdf_metadata: Optional[bool] = False
    base_rev: Optional[int] = None
    base_updated_at: Optional[str] = None
    force: Optional[bool] = False

class WebLinkUpdateRequest(BaseModel):
    link_url: str
    title: Optional[str] = None

class WebLinkItemRequest(BaseModel):
    url: str
    title: Optional[str] = None

class TagsUpdateRequest(BaseModel):
    tags: str

class GoogleDocUpdateRequest(BaseModel):
    google_doc_url: str

class MetadataLookupRequest(BaseModel):
    query: str

class MarkerToggleRequest(BaseModel):
    marker: str
    value: Optional[int] = None

class PaperHiddenToggleRequest(BaseModel):
    is_hidden: Optional[bool] = None

class NotesUpdateRequest(BaseModel):
    notes: str
    base_updated_at: Optional[str] = None
    base_rev: Optional[int] = None
    force: Optional[bool] = False

class ReadingProgressRequest(BaseModel):
    page: int

class ConvertNotesAttachmentRequest(BaseModel):
    format: str
    clear_notes: Optional[bool] = False
    include_annotations: Optional[bool] = True  # 261108 PDF 인덱싱 계획 §8: PDF 주석 모음 포함 (기본 켜 둠)

class CollectionCreateRequest(BaseModel):
    name: str
    parent_id: Optional[int] = None
    icon: Optional[str] = "📁"
    color: Optional[str] = ""
    description: Optional[str] = ""

class CollectionUpdateRequest(BaseModel):
    name: Optional[str] = None
    parent_id: Optional[Any] = -999
    icon: Optional[str] = None
    color: Optional[str] = None
    description: Optional[str] = None
    notes: Optional[str] = None
    sort_order: Optional[int] = None

class CollectionNotesRequest(BaseModel):
    notes: str

class PaperCollectionsUpdateRequest(BaseModel):
    collection_ids: List[int]

class BulkPaperIdsRequest(BaseModel):
    paper_ids: List[int]

class BulkPaperCollectionsUpdateRequest(BaseModel):
    paper_ids: List[int]
    add_collection_ids: Optional[List[int]] = []
    remove_collection_ids: Optional[List[int]] = []

class BulkEditMetadataRequest(BaseModel):
    paper_ids: List[int]
    fields: Optional[Dict[str, Any]] = None
    sync_pdf_metadata: Optional[bool] = False

class BulkRenameItem(BaseModel):
    paper_id: int
    new_filename: str

class BulkRenameRequest(BaseModel):
    items: List[BulkRenameItem]

class BulkMarkersRequest(BaseModel):
    paper_ids: List[int]
    marker: str
    value: Optional[int] = 1

class ResolveDuplicatesRequest(BaseModel):
    keep_id: int
    trash_ids: List[int]

class LibrarySwitchRequest(BaseModel):
    path: Optional[str] = ""
    library_id: Optional[str] = ""
    create_if_missing: Optional[bool] = False
    telemetry_enabled: Optional[bool] = None

class LibrarySetupRequest(BaseModel):
    user_name: Optional[str] = None
    library_name: str
    custom_path: Optional[str] = None
    create_if_missing: Optional[bool] = True
    telemetry_enabled: Optional[bool] = None

class RecentLibraryDeleteRequest(BaseModel):
    path: str

class LibraryScanPathRequest(BaseModel):
    path: str

class FolderBrowseRequest(BaseModel):
    initial_dir: Optional[str] = None

class BulkExportRequest(BaseModel):
    paper_ids: List[int]
    type: str = "package"  # "pdf" | "package"

class LibraryMergeRequest(BaseModel):
    source_library: str

class LibraryTransferPreviewRequest(BaseModel):
    target_library: str
    paper_ids: Optional[List[int]] = None
    collection_id: Optional[int] = None
    include_sub: bool = True

class LibraryTransferRequest(BaseModel):
    target_library: str
    paper_ids: Optional[List[int]] = None
    collection_id: Optional[int] = None
    include_sub: bool = True
    mode: str = "copy"                    # "copy" | "move"
    duplicate_policy: str = "skip"        # "skip" | "merge" | "copy"
    collection_mode: str = "uncategorized"  # "uncategorized" | "target_collection" | "keep_source"
    target_collection_id: Optional[int] = None

class LibrarySharingRequest(BaseModel):
    shared: bool
