-- name: targets(owner, status?, day?, platform?, before?, limit) -> Document
WITH anchor AS (SELECT body->>'day' AS day, id FROM docs WHERE owner = $1 AND kind = 'targets' AND id = $5::text)
SELECT kind AS "kind!", id AS "id!", body AS "body!" FROM docs
WHERE owner = $1 AND kind = 'targets'
    AND ($3::text IS NULL OR body->>'day' = $3) AND ($4::text IS NULL OR body->>'plat' = $4)
    AND ($5::text IS NULL OR (body->>'day', id) < (SELECT day, id FROM anchor))
    AND ($2::text IS NULL OR body->>'status' = $2 OR ($2 = 'feedback' AND body->'learned' IS DISTINCT FROM 'true'::jsonb AND (
        (CASE WHEN jsonb_typeof(body#>'{fb,post}') = 'array' THEN jsonb_array_length(body#>'{fb,post}') > 0 END) OR
        (CASE WHEN jsonb_typeof(body#>'{fb,reply}') = 'array' THEN jsonb_array_length(body#>'{fb,reply}') > 0 END) OR
        coalesce(body#>>'{fb,note}', '') ~ '[^[:space:]]' OR
        (body->>'reply' IS NOT NULL AND body->'reply' IS DISTINCT FROM body->'draft')
    )))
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
