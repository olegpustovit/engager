-- name: account(subject, email, name)
INSERT INTO users (subject, email, name, rev) VALUES ($1, $2, $3, 1)
ON CONFLICT (subject) DO UPDATE SET email = excluded.email, name = excluded.name
RETURNING id;

-- name: init_guide(owner)
INSERT INTO docs (owner, kind, id, body, rev)
VALUES ($1, 'guide', 'main', jsonb_build_object('x', 15, 'linkedin', 15, 'min', 0, 'max', 50000,
    'who', '', 'topics', '', 'skip', '', 'voice', '', 'own', '', 'facts', '',
    'by', 'me', 'updated', (now() AT TIME ZONE 'UTC')::date::text), 1)
ON CONFLICT DO NOTHING;

-- name: rev(owner) -> Revision
SELECT rev FROM users WHERE id = $1;

-- name: bump(owner) -> Revision
UPDATE users SET rev = rev + 1 WHERE id = $1 RETURNING rev;

-- name: lock(owner)
SELECT id FROM users WHERE id = $1 FOR UPDATE;

-- name: snapshot()
SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

-- name: full(owner) -> Document
(SELECT kind AS "kind!", id AS "id!", body AS "body!" FROM docs WHERE owner = $1 AND kind = 'targets' ORDER BY body->>'day' DESC, id LIMIT 1000)
UNION ALL
(SELECT kind AS "kind!", id AS "id!", body AS "body!" FROM docs WHERE owner = $1 AND kind = 'posts' ORDER BY body->>'date' DESC NULLS LAST, id LIMIT 1000)
UNION ALL
(SELECT kind AS "kind!", id AS "id!", body AS "body!" FROM docs WHERE owner = $1 AND kind IN ('drafts', 'lessons', 'guide'));

-- name: delta(owner, since) -> Document
SELECT kind AS "kind!", id AS "id!", body AS "body!" FROM docs WHERE owner = $1 AND rev > $2 ORDER BY rev, kind, id;

-- name: gone(owner, since)
SELECT kind, id FROM gone WHERE owner = $1 AND rev > $2 ORDER BY rev, kind, id;

-- name: put(owner, kind, id, body, rev)
WITH saved AS (
    INSERT INTO docs (owner, kind, id, body, rev) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (owner, kind, id) DO UPDATE SET body = excluded.body, rev = excluded.rev
    RETURNING owner, kind, id
)
DELETE FROM gone USING saved WHERE (gone.owner, gone.kind, gone.id) = (saved.owner, saved.kind, saved.id);

-- name: patch(owner, kind, id, body, rev) -> Revision
UPDATE docs SET body = CASE WHEN $4::jsonb ? 'proof' THEN engager_proof_patch(kind, docs.body, $4::jsonb)
    ELSE engager_merge(docs.body, $4::jsonb) END, rev = $5
WHERE owner = $1 AND kind = $2 AND id = $3 RETURNING rev;

-- name: proofread_patch(owner, kind, id, body, rev) -> Revision
WITH candidate AS MATERIALIZED (
    SELECT rev, engager_proof_patch(kind, docs.body, $4::jsonb) AS proposed
    FROM docs WHERE owner = $1 AND kind = $2 AND id = $3
), saved AS (
    UPDATE docs SET body = candidate.proposed, rev = $5 FROM candidate
    WHERE owner = $1 AND kind = $2 AND id = $3 AND candidate.proposed IS NOT NULL
    RETURNING docs.rev
)
SELECT rev AS "rev!" FROM saved UNION ALL SELECT rev FROM candidate WHERE proposed IS NULL;

-- name: remove(owner, kind, id, rev)
WITH removed AS (DELETE FROM docs WHERE owner = $1 AND kind = $2 AND id = $3 RETURNING owner, kind, id)
INSERT INTO gone (owner, kind, id, rev) SELECT owner, kind, id, $4 FROM removed
ON CONFLICT (owner, kind, id) DO UPDATE SET rev = excluded.rev;

-- name: import_doc(owner, kind, id, body, rev)
WITH saved AS (
    INSERT INTO docs (owner, kind, id, body, rev) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (owner, kind, id) DO UPDATE SET body = excluded.body, rev = excluded.rev
    WHERE docs.kind = 'guide' AND docs.rev = 1
    RETURNING owner, kind, id
), cleared AS (
    DELETE FROM gone USING saved WHERE (gone.owner, gone.kind, gone.id) = (saved.owner, saved.kind, saved.id)
)
SELECT id FROM saved;

-- name: get(owner, kind, id) -> AgentDocument
SELECT kind AS "kind!", id AS "id!", body AS "body!", proof_edits,
    CASE WHEN kind = 'drafts' THEN engager_unproof(body->>'text', body->'proof')
        WHEN (proof_edits & 1) <> 0 AND jsonb_typeof(body->'proof') = 'object'
        THEN engager_unproof(body->>'reply', body->'proof') END AS "user_text?" FROM docs WHERE owner = $1 AND kind = $2 AND id = $3;

-- name: list(owner, kind, limit) -> AgentDocument
SELECT kind AS "kind!", id AS "id!", body AS "body!", proof_edits,
    CASE WHEN (proof_edits & 1) <> 0 AND jsonb_typeof(body->'proof') = 'object'
        THEN engager_unproof(body->>'reply', body->'proof') END AS "user_text?" FROM docs WHERE owner = $1 AND kind = $2
    AND (kind <> 'drafts' OR body->>'dropped' IS NULL)
ORDER BY CASE kind WHEN 'targets' THEN body->>'day' WHEN 'drafts' THEN body->>'created' WHEN 'posts' THEN body->>'date' ELSE id END DESC NULLS LAST, id
LIMIT $3;

-- name: find_url(owner, kind, url)
SELECT id FROM docs WHERE owner = $1 AND kind = $2 AND kind IN ('targets', 'posts') AND md5(body->>'url') = md5($3) AND body->>'url' = $3 ORDER BY id LIMIT 1;

-- name: target_number(owner, day, plat)
SELECT coalesce(max(CASE WHEN body->>'n' ~ '^[0-9]{1,9}$' THEN (body->>'n')::bigint END), 0) AS "n!"
FROM docs WHERE owner = $1 AND kind = 'targets' AND body->>'day' = $2 AND body->>'plat' = $3;

-- name: clock()
SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "now!",
    to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "day!";

-- name: new_id()
SELECT replace(gen_random_uuid()::text, '-', '') AS "id!";

-- name: updated_after(previous)
SELECT to_char((CASE WHEN $1::text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
                     AND pg_input_is_valid($1, 'timestamp with time zone')
                THEN greatest(clock_timestamp(), $1::timestamptz + interval '1 millisecond')
                ELSE clock_timestamp() END) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "now!";
