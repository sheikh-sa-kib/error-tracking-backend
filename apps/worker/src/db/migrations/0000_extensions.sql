-- Migration 0000: Extensions
-- Enable required PostgreSQL extensions

-- citext: case-insensitive text for emails
create extension if not exists citext;

-- pg_trgm: trigram-based fuzzy text search for issue titles
-- Needed because issue titles are short fragments (like "renderRow")
-- that to_tsvector would mangle. ILIKE with trigrams gives real substring search.
create extension if not exists pg_trgm;
