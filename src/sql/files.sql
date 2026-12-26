-- name: usage(owner)
SELECT coalesce(sum(bytes), 0)::bigint AS "bytes!" FROM files WHERE owner = $1;

-- name: add(id, owner, name, ctype, bytes)
INSERT INTO files (id, owner, name, ctype, bytes) VALUES ($1, $2, $3, $4, $5);

-- name: get(owner, id)
SELECT name, ctype FROM files WHERE owner = $1 AND id = $2;

-- name: remove(owner, id)
WITH removed AS (
    DELETE FROM files WHERE owner = $1 AND id = $2 AND NOT EXISTS (
        SELECT FROM docs WHERE owner = $1 AND kind IN ('drafts', 'posts')
        AND body->'media' @> jsonb_build_array(jsonb_build_object('id', $2::text))
    ) RETURNING id
)
INSERT INTO file_cleanup (id, after) SELECT id, now() FROM removed RETURNING id;

-- name: reserve(id)
INSERT INTO file_cleanup (id, after) VALUES ($1, now() + interval '1 minute') ON CONFLICT DO NOTHING;

-- name: draft(owner, draft)
SELECT (body->>'status' IS NOT DISTINCT FROM 'draft' AND body->>'dropped' IS NULL) AS "open!" FROM docs WHERE owner = $1 AND kind = 'drafts' AND id = $2;

-- name: attach(owner, draft, media, rev)
UPDATE docs SET body = body || jsonb_build_object(
    'media', (CASE WHEN jsonb_typeof(body->'media') = 'array' THEN body->'media' ELSE '[]'::jsonb END) || $3::jsonb,
    'updated', to_char((CASE WHEN body->>'updated' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
                            AND pg_input_is_valid(body->>'updated', 'timestamp with time zone')
                        THEN greatest(clock_timestamp(), (body->>'updated')::timestamptz + interval '1 millisecond')
                        ELSE clock_timestamp() END) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
), rev = $4
WHERE owner = $1 AND kind = 'drafts' AND id = $2 AND body->>'status' = 'draft' AND body->>'dropped' IS NULL
RETURNING (body->>'updated') AS "updated!";

-- name: receipt(prefix)
SELECT id FROM file_cleanup WHERE id LIKE ($1::text || ':%');

-- name: remember(id, expires)
INSERT INTO file_cleanup (id, after) VALUES ($1, to_timestamp($2::bigint) + interval '1 minute');

-- name: claim(id)
SELECT id FROM file_cleanup WHERE id = $1 FOR UPDATE;

-- name: due()
SELECT id FROM file_cleanup WHERE after <= now() ORDER BY after LIMIT 1 FOR UPDATE SKIP LOCKED;

-- name: clear(id)
DELETE FROM file_cleanup WHERE id = $1;

-- name: retry(id)
UPDATE file_cleanup SET after = now() + interval '1 minute' WHERE id = $1;

-- name: pending_usage(prefix, exclude)
SELECT coalesce(sum(split_part(id, ':', 4)::bigint), 0)::bigint AS "bytes!"
FROM file_cleanup WHERE id LIKE ($1::text || ':%') AND id <> $2;

-- name: reserve_partial(id)
INSERT INTO file_cleanup (id, after) VALUES ($1, now() + interval '24 hours')
ON CONFLICT (id) DO UPDATE SET after = excluded.after;

-- name: unlink_partial(id)
INSERT INTO file_cleanup (id, after) VALUES ($1, now()) ON CONFLICT DO NOTHING;

-- name: expiry(expires)
SELECT to_char(to_timestamp($1::bigint) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "at!";
