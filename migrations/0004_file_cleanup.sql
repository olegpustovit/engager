-- A committed name with no live metadata must be removed after a crash.
CREATE TABLE file_cleanup (
    id text PRIMARY KEY,
    after timestamptz NOT NULL
);
CREATE INDEX file_cleanup_due ON file_cleanup (after);
