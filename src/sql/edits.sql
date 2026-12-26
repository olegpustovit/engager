-- name: recent(owner, kind?, platform?, since?, before_at?, before_seq?, include_learned, limit)
WITH page AS MATERIALIZED (
    SELECT h.owner, h.kind, h.doc_id, h.at, h.seq
    FROM wording_versions h
    WHERE h.owner = $1 AND h.latest AND ($2::text IS NULL OR h.kind = $2)
        AND ($4::text IS NULL OR h.at >= $4::text::date::timestamp AT TIME ZONE 'UTC')
        AND ($5::text IS NULL OR (h.at, h.seq) < ($5::text::timestamptz, $6::bigint))
        AND (($3::text IS NULL AND $7::boolean) OR EXISTS (
            SELECT FROM docs d WHERE (d.owner, d.kind, d.id) = (h.owner, h.kind, h.doc_id)
                AND ($3::text IS NULL OR d.body->>'plat' = $3)
                AND ($7::boolean OR d.body->'learned' IS DISTINCT FROM 'true'::jsonb) OFFSET 0
        ))
    ORDER BY h.at DESC, h.seq DESC LIMIT $8
)
SELECT to_char(p.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || p.seq AS "cursor!",
    jsonb_build_object(
        'id', p.doc_id, 'kind', CASE p.kind WHEN 'targets' THEN 'reply' ELSE 'post' END,
        'platform', d.body->>'plat', 'date', left(coalesce(d.body->>'day', d.body->>'postedAt', d.body->>'created'), 10),
        'status', CASE WHEN p.kind = 'drafts' AND d.body->>'dropped' IS NOT NULL THEN 'dropped' ELSE d.body->>'status' END, 'learned', d.body->'learned' IS NOT DISTINCT FROM 'true'::jsonb,
        'first_ai_text', left(first_ai.words, 1000),
        'last_ai_text', CASE WHEN last_ai.words IS DISTINCT FROM first_ai.words THEN left(last_ai.words, 1000) END,
        'user_or_posted_text', left(chosen.words, 1000),
        'proofread_before_text', left(proof.before_proof, 1000),
        'proofread_after_text', left(proof.words, 1000),
        'final_text', left(coalesce(CASE WHEN d.closed AND chosen.posted THEN chosen.words END,
            engager_wording(p.kind, d.body)), 1000),
        'user_text', left(CASE WHEN evidence.edited THEN user_edit.words END, 1000),
        'changed', CASE WHEN first_ai.words IS NOT NULL AND user_edit.words IS NOT NULL THEN evidence.edited END,
        'posted', d.closed AND coalesce(chosen.posted, false),
        'posted_as_written', d.closed AND coalesce(chosen.posted, false) AND matched.seq IS NOT NULL,
        'why', left(d.body->>'why', 500),
        'note', left(d.body#>>'{fb,note}', 500),
        'agent_note', CASE WHEN p.kind = 'drafts' THEN left(d.body->>'note', 500) END,
        'reply_reasons', coalesce(reasons.items, '[]'::jsonb),
        'skip_reasons', coalesce(CASE WHEN p.kind = 'targets' THEN post_reasons.items END, '[]'::jsonb),
        'post_reasons', coalesce(CASE WHEN p.kind = 'drafts' THEN post_reasons.items END, '[]'::jsonb),
        'truncated', coalesce(length(first_ai.words) > 1000, false)
            OR coalesce(length(last_ai.words) > 1000, false) OR coalesce(length(chosen.words) > 1000, false)
            OR coalesce(length(proof.before_proof) > 1000 OR length(proof.words) > 1000, false)
            OR coalesce(length(user_edit.words) > 1000, false) OR length(engager_wording(p.kind, d.body)) > 1000
    ) AS "item!"
FROM page p
JOIN LATERAL (
    SELECT d.body, d.body->>'status' IN ('done', 'posted') AS closed
    FROM docs d WHERE (d.owner, d.kind, d.id) = (p.owner, p.kind, p.doc_id) OFFSET 0
) d ON true
LEFT JOIN LATERAL (
    SELECT v.words FROM wording_versions v WHERE (v.owner, v.kind, v.doc_id) = (p.owner, p.kind, p.doc_id)
        AND v.who = 'ai' ORDER BY v.seq LIMIT 1
) first_ai ON true
LEFT JOIN LATERAL (
    SELECT v.words FROM wording_versions v WHERE (v.owner, v.kind, v.doc_id) = (p.owner, p.kind, p.doc_id)
        AND v.who = 'ai' ORDER BY v.seq DESC LIMIT 1
) last_ai ON true
LEFT JOIN LATERAL (
    SELECT v.words, v.posted FROM wording_versions v WHERE (v.owner, v.kind, v.doc_id) = (p.owner, p.kind, p.doc_id)
        AND NOT v.set_aside AND ((d.closed AND v.posted) OR (v.who IN ('me', 'proofread') AND NOT v.posted))
        ORDER BY v.posted DESC, v.seq DESC LIMIT 1
) chosen ON true
LEFT JOIN LATERAL (
    SELECT v.seq FROM wording_versions v WHERE (v.owner, v.kind, v.doc_id) = (p.owner, p.kind, p.doc_id)
        AND v.who = 'ai' AND v.words = chosen.words LIMIT 1
) matched ON true
LEFT JOIN LATERAL (
    SELECT v.words, v.before_proof, v.proof_ai_seq FROM wording_versions v
    WHERE (v.owner, v.kind, v.doc_id) = (p.owner, p.kind, p.doc_id) AND v.who = 'proofread' ORDER BY v.seq DESC LIMIT 1
) proof ON true
LEFT JOIN wording_versions proof_ai ON proof_ai.seq = proof.proof_ai_seq
    AND (proof_ai.owner, proof_ai.kind, proof_ai.doc_id) = (p.owner, p.kind, p.doc_id)
CROSS JOIN LATERAL (
    SELECT CASE
        WHEN chosen.words = engager_wording(p.kind, d.body) AND jsonb_typeof(d.body->'proof') = 'object'
            THEN engager_unproof(chosen.words, d.body->'proof')
        WHEN chosen.words = proof.words THEN coalesce(proof_ai.words, proof.before_proof)
        ELSE chosen.words END AS words OFFSET 0
) user_edit
LEFT JOIN LATERAL (
    SELECT v.seq FROM wording_versions v WHERE (v.owner, v.kind, v.doc_id) = (p.owner, p.kind, p.doc_id)
        AND user_edit.words IS DISTINCT FROM chosen.words AND v.who = 'ai' AND v.words = user_edit.words LIMIT 1
) user_match ON true
CROSS JOIN LATERAL (
    SELECT CASE WHEN user_edit.words IS DISTINCT FROM chosen.words THEN user_match.seq IS NULL ELSE matched.seq IS NULL END AS edited
) evidence
LEFT JOIN LATERAL (
    SELECT jsonb_agg(left(value #>> '{}', 200) ORDER BY n) AS items
    FROM jsonb_array_elements(CASE jsonb_typeof(d.body#>'{fb,reply}')
        WHEN 'array' THEN d.body#>'{fb,reply}' ELSE '[]' END) WITH ORDINALITY AS r(value, n)
    WHERE n <= 8 AND jsonb_typeof(value) = 'string'
) reasons ON p.kind = 'targets'
LEFT JOIN LATERAL (
    SELECT jsonb_agg(left(value #>> '{}', 200) ORDER BY n) AS items
    FROM jsonb_array_elements(CASE jsonb_typeof(d.body#>'{fb,post}')
        WHEN 'array' THEN d.body#>'{fb,post}' ELSE '[]' END) WITH ORDINALITY AS r(value, n)
    WHERE n <= 8 AND jsonb_typeof(value) = 'string'
) post_reasons ON true
ORDER BY p.at DESC, p.seq DESC;

-- name: versions(owner, kind, id, since?, before_at?, before_seq?, limit)
SELECT to_char(v.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || v.seq AS "cursor!",
    jsonb_build_object('at', to_char(v.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'who', v.who, 'agent', v.agent, 'text', v.words, 'posted', v.posted, 'set_aside', v.set_aside,
        'before_proof', left(v.before_proof, 1000), 'before_proof_truncated', coalesce(length(v.before_proof) > 1000, false)) AS "item!"
FROM wording_versions v WHERE (v.owner, v.kind, v.doc_id) = ($1, $2, $3)
    AND ($4::text IS NULL OR v.at >= $4::text::date::timestamp AT TIME ZONE 'UTC')
    AND ($5::text IS NULL OR (v.at, v.seq) < ($5::text::timestamptz, $6::bigint))
ORDER BY v.at DESC, v.seq DESC LIMIT $7;
