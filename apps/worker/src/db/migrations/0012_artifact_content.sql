-- Hosts without a disk shared by the dashboard and worker keep the file in the row.
-- Rows uploaded before this keep using storage_path.
alter table release_artifacts add column content text;
