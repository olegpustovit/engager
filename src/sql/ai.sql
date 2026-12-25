-- name: store(owner, provider, model, sealed, hint)
INSERT INTO ai_keys (owner, provider, model, sealed, hint) VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (owner) DO UPDATE SET provider = excluded.provider, model = excluded.model, sealed = excluded.sealed, hint = excluded.hint;

-- name: get(owner)
SELECT provider, model, sealed FROM ai_keys WHERE owner = $1;

-- name: remove(owner)
DELETE FROM ai_keys WHERE owner = $1;

-- name: prune(owner)
DELETE FROM ai_requests WHERE owner = $1 AND at <= now() - interval '1 minute';

-- name: reserve(owner)
INSERT INTO ai_requests (owner) SELECT $1
WHERE (SELECT count(*) FROM ai_requests WHERE owner = $1) < 20 RETURNING owner;

-- name: change_model(owner, sealed, model)
UPDATE ai_keys SET model = $3 WHERE owner = $1 AND sealed = $2 RETURNING owner;
