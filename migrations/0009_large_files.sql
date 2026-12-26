-- mote:rollback-safe
ALTER TABLE files DROP CONSTRAINT files_size,
    ADD CONSTRAINT files_size CHECK (bytes BETWEEN 0 AND 1073741824);
