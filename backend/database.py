"""
Paperdana Database Module (Facade).
Re-exports from modular backend.db package for 100% backwards compatibility.
"""

from backend.db.connection import (
    natural_sort_key, natural_collation,
    SERVER_INSTANCE_ID, SERVER_HOSTNAME,
    set_library_read_only, is_library_read_only,
    check_db_integrity, get_system_recovery_state,
    set_system_recovery_state, is_system_in_recovery_mode,
    to_sqlite_uri,
    bump_db_write_generation, get_db_write_generation, get_db_cache_epoch,
    should_use_wal_mode, checkpoint_and_close_wal,
    get_connection, db_session, DB_DIR, BACKUPS_DIR,
    LIBRARY_ROOT, PAPERS_DIR, ATTACHMENTS_DIR, DATA_DIR,
    DB_PATH, DB_BACKUPS_DIR, THUMBNAILS_DIR, ensure_library_structure
)
from backend.config import LIBRARY_WRITE_LOCK

from backend.db.schema import (
    init_db, CURRENT_SCHEMA_VERSION, ensure_schema_migrated_on_connection
)

from backend.db.collection_repo import (
    MAX_COLLECTION_DEPTH,
    get_collection_depth, get_subtree_relative_depth,
    get_collections_with_counts,
    get_uncategorized_paper_count, get_hidden_paper_count, get_total_paper_count,
    get_collection_by_id, get_collection_with_descendants,
    create_collection, update_collection, update_collection_notes,
    move_collection, delete_collection,
    get_paper_collections, set_paper_collections,
    add_paper_to_collection, remove_paper_from_collection,
    save_collection_attachment, get_collection_attachments,
    get_collection_attachment_by_id, delete_collection_attachment_by_id,
    get_collection_web_links, save_collection_web_links,
    bulk_add_papers_to_collection, bulk_remove_papers_all_collections,
    bulk_remove_papers_from_collection, bulk_update_paper_collections
)

from backend.db.system_repo import (
    format_size, create_backup, maybe_create_auto_backup,
    list_backups, cleanup_old_backups, restore_backup,
    delete_backup_file, delete_all_backups, get_all_settings, save_settings,
    get_library_summary
)

from backend.db.paper_repo import (
    ALLOWED_PAPER_COLUMNS, clean_year_value, build_fts_match_query,
    normalize_external_url,
    upsert_paper, get_paper_by_id, get_paper_thumbnail_path, peek_paper_thumbnail_path,
    get_paper_pdf_view_meta, peek_paper_pdf_view_meta, get_paper_by_filename,
    list_papers, update_paper_metadata, update_reading_progress, bulk_update_papers_metadata,
    soft_delete_paper, restore_deleted_paper, restore_all_trash_papers, permanent_delete_paper,
    empty_trash, get_deleted_papers, delete_paper_record,
    update_paper_file_replacement, set_paper_hidden, toggle_paper_hidden,
    atomic_toggle_paper_marker,
    save_attachment, get_attachments_by_paper_id, get_attachment_by_id,
    delete_attachment_by_id, get_attachment_by_paper_id, delete_attachment_by_paper_id,
    get_existing_filenames, update_paper_file_info,
    mark_paper_missing, unmark_paper_missing,
    get_paper_by_hash, get_paper_by_uid, get_all_papers_raw, update_paper_hash,
    update_paper_pdf_file_meta,
    update_paper_pdf_meta_sync, update_paper_pdf_meta_status,
    bulk_soft_delete_papers, bulk_clean_missing_papers,
    bulk_update_markers, get_duplicate_hash_groups,
    get_papers_aggregate_stats,
    get_papers_for_fulltext_reconcile, count_papers_for_fulltext, set_paper_derived_flags,
    split_search_scopes, free_search_terms, memo_search_terms, get_meta_match_ids,
    disambiguate_trashed_collision, _is_pdf_referenced_by_other_paper,
    unlink_thumbnail_if_unreferenced
)

# 본문 색인 DB (서재 DB 와 분리된 파생 캐시, 261108 PDF 인덱싱 계획)
from backend.db.fulltext_repo import (
    FULLTEXT_WRITE_LOCK,
    get_fulltext_index_dir, get_fulltext_index_path,
    open_index_connection, index_session,
    replace_paper_index, mark_paper_missing_in_index, delete_paper_index,
    replace_paper_annotations, get_paper_annotations, get_doc_state, get_doc_ids_by_status,
    get_doc_states, prune_orphan_docs, get_index_stats, get_index_file_size,
    prune_unknown_index_files, check_index_integrity, reset_index_file
)
