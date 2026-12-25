-- name: me(owner)
SELECT u.name, u.email, a.provider, a.model, a.hint
FROM users u LEFT JOIN ai_keys a ON a.owner = u.id WHERE u.id = $1;
