-- General SOPs belong to signed-in staff, not a particular property.
-- Existing property documents keep their foreign key and current access scope.
alter table staycrew.doc_chunks alter column property_id drop not null;

-- The existing unique constraint covers property documents; NULLs need a separate index.
create unique index doc_chunks_general_source_chunk_key
  on staycrew.doc_chunks (source, chunk_index) where property_id is null;
