DROP TABLE items;

CREATE TABLE users (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    subject text NOT NULL UNIQUE,
    email text NOT NULL,
    name text NOT NULL,
    rev bigint NOT NULL DEFAULT 0,
    created timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE docs (
    owner bigint NOT NULL REFERENCES users ON DELETE CASCADE,
    kind text NOT NULL,
    id text NOT NULL,
    body jsonb NOT NULL,
    rev bigint NOT NULL,
    PRIMARY KEY (owner, kind, id),
    CONSTRAINT docs_kind CHECK (kind IN ('targets', 'lessons', 'posts', 'drafts', 'guide')),
    CONSTRAINT docs_id CHECK (id COLLATE "C" ~ '^[A-Za-z0-9._-]{1,80}$' AND (kind <> 'guide' OR id = 'main')),
    CONSTRAINT docs_body CHECK (jsonb_typeof(body) = 'object' AND octet_length(body::text) <= 262144),
    CONSTRAINT docs_platform CHECK (kind NOT IN ('targets', 'drafts', 'posts') OR (body->>'plat' IN ('x', 'linkedin')) IS TRUE),
    CONSTRAINT docs_target_status CHECK (kind <> 'targets' OR (body->>'status' IN ('todo', 'done', 'skipped')) IS TRUE),
    CONSTRAINT docs_target_day CHECK (kind <> 'targets' OR (body->>'day' COLLATE "C" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') IS TRUE),
    CONSTRAINT docs_draft_status CHECK (kind <> 'drafts' OR (body->>'status' IN ('draft', 'posted')) IS TRUE),
    CONSTRAINT docs_post_kind CHECK (kind <> 'posts' OR (body->>'kind' IN ('post', 'reply')) IS TRUE),
    CONSTRAINT docs_lesson_kind CHECK (kind <> 'lessons' OR (body->>'kind' IN ('find', 'write')) IS TRUE),
    CONSTRAINT docs_url CHECK (coalesce(body->>'url', '') ~* '^(https?://[^[:space:][:cntrl:]]|$)'),
    CONSTRAINT docs_reply_url CHECK (coalesce(body->>'replyUrl', '') ~* '^(https?://[^[:space:][:cntrl:]]|$)')
);
CREATE INDEX docs_rev ON docs (owner, rev);
CREATE INDEX docs_target_day ON docs (owner, (body->>'day') DESC, id) WHERE kind = 'targets';
CREATE INDEX docs_post_date ON docs (owner, (body->>'date') DESC NULLS LAST, id) WHERE kind = 'posts';
CREATE INDEX docs_url_lookup ON docs (owner, kind, md5(body->>'url')) WHERE kind IN ('targets', 'posts');

CREATE TABLE gone (
    owner bigint NOT NULL REFERENCES users ON DELETE CASCADE,
    kind text NOT NULL,
    id text NOT NULL,
    rev bigint NOT NULL,
    PRIMARY KEY (owner, kind, id)
);
CREATE INDEX gone_rev ON gone (owner, rev);

CREATE TABLE files (
    id text PRIMARY KEY,
    owner bigint NOT NULL REFERENCES users ON DELETE CASCADE,
    name text NOT NULL,
    ctype text NOT NULL,
    bytes bigint NOT NULL CONSTRAINT files_size CHECK (bytes BETWEEN 0 AND 20971520),
    created timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_owner ON files (owner);

CREATE TABLE ai_keys (
    owner bigint PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    provider text NOT NULL CONSTRAINT ai_provider CHECK (provider IN ('anthropic', 'openai', 'openrouter')),
    model text NOT NULL,
    sealed bytea NOT NULL,
    hint text NOT NULL
);

CREATE TABLE ai_requests (
    owner bigint NOT NULL REFERENCES users ON DELETE CASCADE,
    at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ai_requests_owner_time ON ai_requests (owner, at);

-- Keep explicit nulls. Recurse only where both values are objects.
CREATE FUNCTION engager_merge(original jsonb, patch jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT CASE WHEN jsonb_typeof(original) = 'object' AND jsonb_typeof(patch) = 'object' THEN
        COALESCE((SELECT jsonb_object_agg(coalesce(a.key, b.key),
            CASE WHEN b.key IS NULL THEN a.value WHEN a.key IS NULL THEN b.value
                 ELSE engager_merge(a.value, b.value) END)
            FROM jsonb_each(original) a FULL JOIN jsonb_each(patch) b USING (key)), '{}'::jsonb)
        ELSE patch END
$$;
