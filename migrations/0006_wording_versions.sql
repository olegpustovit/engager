CREATE TABLE wording_versions (
    seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner bigint NOT NULL,
    kind text NOT NULL CHECK (kind IN ('targets', 'drafts')),
    doc_id text NOT NULL,
    at timestamptz NOT NULL,
    who text NOT NULL CHECK (who IN ('ai', 'me')),
    agent text,
    words text NOT NULL,
    posted boolean NOT NULL,
    set_aside boolean NOT NULL,
    latest boolean NOT NULL,
    FOREIGN KEY (owner, kind, doc_id) REFERENCES docs(owner, kind, id) ON DELETE CASCADE
);
CREATE INDEX wording_versions_doc ON wording_versions (owner, kind, doc_id, seq DESC);
CREATE INDEX wording_versions_recent ON wording_versions (owner, at DESC, seq DESC) WHERE latest;

CREATE FUNCTION engager_record_wording(o bigint, k text, i text, words text, agent text,
    posted boolean DEFAULT false, aside boolean DEFAULT false, at timestamptz DEFAULT clock_timestamp())
RETURNS void LANGUAGE plpgsql AS $$
DECLARE last wording_versions%ROWTYPE;
DECLARE prior bigint;
DECLARE who text := CASE WHEN agent IS NULL THEN 'me' ELSE 'ai' END;
BEGIN
    IF words IS NULL OR words = '' THEN RETURN; END IF;
    SELECT * INTO last FROM wording_versions v WHERE (v.owner, v.kind, v.doc_id) = (o, k, i)
    ORDER BY v.seq DESC LIMIT 1;

    IF aside AND last.words = words AND last.who = 'me' AND NOT last.posted THEN
        -- The user put away the current version. A later typing save must not overwrite it.
        UPDATE wording_versions v SET set_aside = true WHERE v.seq = last.seq AND NOT v.set_aside;
        RETURN;
    END IF;
    IF aside AND EXISTS (SELECT FROM wording_versions v WHERE (v.owner, v.kind, v.doc_id) = (o, k, i)
        AND v.words = engager_record_wording.words) THEN RETURN; END IF;

    IF last.words = words THEN
        IF (posted AND NOT last.posted) OR (last.set_aside AND NOT aside) THEN
            UPDATE wording_versions v SET posted = last.posted OR engager_record_wording.posted,
                set_aside = last.set_aside AND aside, at = engager_record_wording.at WHERE v.seq = last.seq;
        END IF;
        RETURN;
    END IF;

    IF who = 'me' AND last.who = 'me' AND NOT last.posted AND NOT last.set_aside AND NOT posted AND NOT aside THEN
        SELECT v.seq INTO prior FROM wording_versions v WHERE (v.owner, v.kind, v.doc_id) = (o, k, i)
            AND v.seq < last.seq ORDER BY v.seq DESC LIMIT 1;
        IF EXISTS (SELECT FROM wording_versions v WHERE v.seq = prior AND v.words = engager_record_wording.words) THEN
            DELETE FROM wording_versions v WHERE v.seq = last.seq;
            UPDATE wording_versions v SET latest = true, at = engager_record_wording.at WHERE v.seq = prior;
            RETURN;
        END IF;
        UPDATE wording_versions v SET words = engager_record_wording.words, at = engager_record_wording.at
        WHERE v.seq = last.seq;
        RETURN;
    END IF;

    IF last.seq IS NOT NULL THEN UPDATE wording_versions v SET latest = false WHERE v.seq = last.seq; END IF;
    INSERT INTO wording_versions (owner, kind, doc_id, at, who, agent, words, posted, set_aside, latest)
    VALUES (o, k, i, at, who, agent, words, posted, aside, true);
    IF NOT posted THEN
        -- Keep the first known AI wording and every posted receipt regardless of age.
        DELETE FROM wording_versions v WHERE v.seq IN (
            SELECT s.seq FROM wording_versions s WHERE (s.owner, s.kind, s.doc_id) = (o, k, i) AND NOT s.posted
            ORDER BY s.seq DESC OFFSET 64
        ) AND v.seq IS DISTINCT FROM (
            SELECT min(a.seq) FROM wording_versions a WHERE (a.owner, a.kind, a.doc_id) = (o, k, i) AND a.who = 'ai'
        );
    END IF;
END
$$;

CREATE FUNCTION engager_posted_wording(o bigint, k text, i text, words text, at timestamptz)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE agent text;
BEGIN
    IF words IS NULL OR words = '' THEN RETURN; END IF;
    SELECT v.agent INTO agent FROM wording_versions v WHERE (v.owner, v.kind, v.doc_id) = (o, k, i)
        AND v.who = 'ai' AND v.words = engager_posted_wording.words ORDER BY v.seq DESC LIMIT 1;
    PERFORM engager_record_wording(o, k, i, words, agent, true, false, at);
END
$$;

CREATE FUNCTION engager_capture_wording(o bigint, k text, i text, old jsonb, new jsonb, stamp timestamptz)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE agent text;
DECLARE receipt text;
DECLARE aside text;
BEGIN
    IF k = 'targets' THEN
        IF old->>'draft' IS DISTINCT FROM new->>'draft' THEN
            PERFORM engager_record_wording(o, k, i, new->>'draft', coalesce(nullif(new->>'by', ''), 'AI'), at => stamp);
        END IF;
        IF old->'mine' IS DISTINCT FROM new->'mine' THEN
            FOR aside IN SELECT x.value #>> '{}' FROM jsonb_array_elements(CASE jsonb_typeof(new->'mine')
                WHEN 'array' THEN new->'mine' WHEN 'string' THEN jsonb_build_array(new->'mine') ELSE '[]' END)
                WITH ORDINALITY AS x(value, n)
                WHERE x.n <= 64 AND jsonb_typeof(x.value) = 'string'
                  AND x.value IS DISTINCT FROM new->'draft' AND x.value IS DISTINCT FROM new->'reply'
                ORDER BY x.n DESC
            LOOP
                PERFORM engager_record_wording(o, k, i, aside, NULL, aside => true, at => stamp);
            END LOOP;
        END IF;
        IF new->>'status' <> 'done' AND old->>'reply' IS DISTINCT FROM new->>'reply'
            AND new->>'reply' IS DISTINCT FROM new->>'draft' THEN
            PERFORM engager_record_wording(o, k, i, new->>'reply', NULL, at => stamp);
        END IF;
        IF new->>'status' = 'done' AND (old->>'status' IS DISTINCT FROM 'done' OR
            coalesce(old->>'reply', old->>'draft') IS DISTINCT FROM coalesce(new->>'reply', new->>'draft')) THEN
            PERFORM engager_posted_wording(o, k, i, coalesce(new->>'reply', new->>'draft'), stamp);
        END IF;
    ELSIF k = 'drafts' THEN
        IF old->>'text' IS DISTINCT FROM new->>'text' THEN
            IF old->'was' IS DISTINCT FROM new->'was' AND (new#>>'{was,kind}' = 'agent' OR
                (new#>>'{was,kind}' IN ('proof', 'ask') AND new#>>'{was,by}' = 'AI')) THEN
                agent := coalesce(nullif(new#>>'{was,by}', ''), 'AI');
            ELSIF old IS NULL AND new->'edited' IS DISTINCT FROM 'true'::jsonb AND new->>'by' <> 'me' THEN
                agent := nullif(new->>'by', '');
            END IF;
            PERFORM engager_record_wording(o, k, i, new->>'text', agent, at => stamp);
        END IF;
        IF new->>'status' = 'posted' AND (old->>'status' IS DISTINCT FROM 'posted' OR
            old->>'post' IS DISTINCT FROM new->>'post' OR old->>'text' IS DISTINCT FROM new->>'text') THEN
            SELECT d.body->>'text' INTO receipt FROM docs d
            WHERE (d.owner, d.kind, d.id) = (o, 'posts', new->>'post');
            -- The page marks the draft first. Its following linked post supplies the actual wording.
            IF old IS NULL OR nullif(new->>'post', '') IS NULL THEN receipt := coalesce(receipt, new->>'text'); END IF;
            PERFORM engager_posted_wording(o, k, i, receipt, stamp);
        END IF;
    END IF;
END
$$;

-- Historical timestamps and authors are only used where the documents supply them.
DO $$ BEGIN
    PERFORM engager_capture_wording(d.owner, d.kind, d.id, NULL, d.body, CASE
        WHEN d.body->>'updated' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$'
            AND pg_input_is_valid(d.body->>'updated', 'timestamp with time zone') THEN (d.body->>'updated')::timestamptz
        WHEN pg_input_is_valid(d.body->>'day', 'date') THEN (d.body->>'day')::date::timestamp AT TIME ZONE 'UTC'
        ELSE clock_timestamp() END)
    FROM docs d WHERE d.kind IN ('targets', 'drafts');
END $$;

CREATE FUNCTION engager_wording_after_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.kind = 'posts' THEN
        IF NEW.body->>'draft' IS NOT NULL AND (OLD.body->>'text' IS DISTINCT FROM NEW.body->>'text'
            OR OLD.body->>'draft' IS DISTINCT FROM NEW.body->>'draft') AND EXISTS (
            SELECT FROM docs d WHERE (d.owner, d.kind, d.id) = (NEW.owner, 'drafts', NEW.body->>'draft')
            AND d.body->>'status' = 'posted' AND d.body->>'post' = NEW.id
        ) THEN
            PERFORM engager_posted_wording(NEW.owner, 'drafts', NEW.body->>'draft', NEW.body->>'text', clock_timestamp());
        END IF;
    ELSE
        PERFORM engager_capture_wording(NEW.owner, NEW.kind, NEW.id, OLD.body, NEW.body, clock_timestamp());
    END IF;
    RETURN NULL;
END
$$;

CREATE TRIGGER docs_wording_versions AFTER INSERT OR UPDATE OF body ON docs
FOR EACH ROW WHEN (NEW.kind IN ('targets', 'drafts', 'posts')) EXECUTE FUNCTION engager_wording_after_write();
