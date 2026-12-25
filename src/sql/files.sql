-- name: usage(owner)
SELECT coalesce(sum(bytes), 0)::bigint AS "bytes!" FROM files WHERE owner = $1;

-- name: add(id, owner, name, ctype, bytes)
INSERT INTO files (id, owner, name, ctype, bytes) VALUES ($1, $2, $3, $4, $5);

-- name: get(owner, id)
SELECT name, ctype FROM files WHERE owner = $1 AND id = $2;

-- name: remove(owner, id)
WITH removed AS (DELETE FROM files WHERE owner = $1 AND id = $2 RETURNING id)
INSERT INTO file_cleanup (id, after) SELECT id, now() FROM removed RETURNING id;

-- name: reserve(id)
INSERT INTO file_cleanup (id, after) VALUES ($1, now() + interval '1 minute');

-- name: claim(id)
SELECT id FROM file_cleanup WHERE id = $1 FOR UPDATE;

-- name: due()
SELECT id FROM file_cleanup WHERE after <= now() ORDER BY after LIMIT 1 FOR UPDATE SKIP LOCKED;

-- name: clear(id)
DELETE FROM file_cleanup WHERE id = $1;

-- name: retry(id)
UPDATE file_cleanup SET after = now() + interval '1 minute' WHERE id = $1;
