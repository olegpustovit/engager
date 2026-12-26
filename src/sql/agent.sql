-- name: targets(owner, status?, day?, platform?, before?, limit, needs?) -> AgentDocument
WITH anchor AS (SELECT body->>'day' AS day, id FROM docs WHERE owner = $1 AND kind = 'targets' AND id = $5::text)
SELECT kind AS "kind!", id AS "id!", body AS "body!", proof_edits,
    CASE WHEN (proof_edits & 1) <> 0 AND jsonb_typeof(body->'proof') = 'object'
        THEN engager_unproof(body->>'reply', body->'proof') END AS "user_text?" FROM docs
WHERE owner = $1 AND kind = 'targets'
    AND ($3::text IS NULL OR body->>'day' = $3) AND ($4::text IS NULL OR body->>'plat' = $4)
    AND ($5::text IS NULL OR (body->>'day', id) < (SELECT day, id FROM anchor))
    AND ($2::text IS NULL OR body->>'status' = $2 OR ($2 = 'feedback' AND body->'learned' IS DISTINCT FROM 'true'::jsonb AND (
        (CASE WHEN jsonb_typeof(body#>'{fb,post}') = 'array' THEN jsonb_array_length(body#>'{fb,post}') > 0 END) OR
        (CASE WHEN jsonb_typeof(body#>'{fb,reply}') = 'array' THEN jsonb_array_length(body#>'{fb,reply}') > 0 END) OR
        coalesce(body#>>'{fb,note}', '') ~ '[^[:space:]]' OR
        coalesce((proof_edits & 1) <> 0, body->>'reply' IS NOT NULL AND body->'reply' IS DISTINCT FROM body->'draft')
    )))
    -- Match String.trim() in the prototype, including nonbreaking spaces and BOM.
    AND ($7::text IS NULL OR btrim(coalesce(body->>$7, ''), U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') = '')
ORDER BY body->>'day' DESC, id DESC LIMIT $6;

-- name: target_urls(owner)
SELECT id, body->>'url' AS "url!" FROM docs WHERE owner = $1 AND kind = 'targets' AND body->>'url' IS NOT NULL ORDER BY id;

-- name: posts(owner, platform?, kind?, needs?, before?, limit) -> Document
WITH anchor AS (SELECT coalesce(body->>'date', '') AS day, id FROM docs WHERE owner = $1 AND kind = 'posts' AND id = $5::text)
SELECT kind AS "kind!", id AS "id!", body AS "body!" FROM docs
WHERE owner = $1 AND kind = 'posts'
    AND ($2::text IS NULL OR body->>'plat' = $2) AND ($3::text IS NULL OR body->>'kind' = $3)
    AND ($5::text IS NULL OR (coalesce(body->>'date', ''), id) < (SELECT day, id FROM anchor))
    AND ($4::text IS NULL OR ($4 = 'text' AND coalesce(body->>'text', '') !~ '[^[:space:]]') OR ($4 = 'numbers' AND NOT EXISTS (
        SELECT FROM jsonb_array_elements(CASE WHEN jsonb_typeof(body->'snaps') = 'array' THEN body->'snaps' ELSE '[]' END) AS snap
        WHERE snap->>'d' BETWEEN ((now() AT TIME ZONE 'UTC')::date - 7)::text AND (now() AT TIME ZONE 'UTC')::date::text
    )))
ORDER BY coalesce(body->>'date', '') DESC, id DESC LIMIT $6;

-- name: dropped_drafts(owner, platform?) -> Document
SELECT kind AS "kind!", id AS "id!", body AS "body!" FROM docs
WHERE owner = $1 AND kind = 'drafts' AND body->>'dropped' IS NOT NULL
    AND ($2::text IS NULL OR body->>'plat' = $2)
ORDER BY body->>'dropped' DESC, id LIMIT 100;

-- name: draft_feedback(owner)
SELECT id, CASE WHEN body->>'dropped' IS NOT NULL THEN 'dropped' ELSE body->>'status' END AS "status!",
    coalesce(reasons.items, '[]'::jsonb) AS "reasons!", left(body#>>'{fb,note}', 500) AS "note?",
    CASE WHEN wording.mine <> wording.ai THEN left(wording.ai, 1000) END AS "ai?",
    CASE WHEN wording.mine <> wording.ai THEN left(wording.mine, 1000) END AS "mine?",
    coalesce(length(wording.ai) > 1000, false) AS "ai_long!",
    coalesce(length(wording.mine) > 1000, false) AS "mine_long!"
FROM docs
CROSS JOIN LATERAL (
    SELECT body#>>'{ai,text}' AS ai, coalesce(engager_unproof(body->>'text', body->'proof'), body->>'text') AS mine OFFSET 0
) wording
LEFT JOIN LATERAL (
    SELECT jsonb_agg(left(value #>> '{}', 200) ORDER BY n) AS items
    FROM jsonb_array_elements(CASE jsonb_typeof(body#>'{fb,post}')
        WHEN 'array' THEN body#>'{fb,post}' ELSE '[]' END) WITH ORDINALITY AS r(value, n)
    WHERE n <= 8 AND jsonb_typeof(value) = 'string' AND value #>> '{}' ~ '[^[:space:]]'
) reasons ON true
WHERE owner = $1 AND kind = 'drafts' AND body->'learned' IS DISTINCT FROM 'true'::jsonb
    AND (reasons.items IS NOT NULL OR body#>>'{fb,note}' ~ '[^[:space:]]' OR wording.mine <> wording.ai)
ORDER BY rev DESC, greatest(body->>'dropped', body->>'updated', body->>'postedAt', body->>'created') DESC NULLS LAST, id
LIMIT 20;
