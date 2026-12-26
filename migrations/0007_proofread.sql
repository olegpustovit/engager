ALTER TABLE wording_versions DROP CONSTRAINT wording_versions_who_check,
    ADD CONSTRAINT wording_versions_who_check CHECK (who IN ('ai', 'me', 'proofread')),
    ADD COLUMN before_proof text,
    ADD COLUMN proof_ai_seq bigint;
ALTER TABLE docs ADD COLUMN proof_edits integer;
ALTER TABLE docs ADD CONSTRAINT docs_proof_base CHECK (NOT (body ? 'proof_base')) NOT VALID;

CREATE FUNCTION engager_proof_time(t text) RETURNS boolean LANGUAGE sql STABLE STRICT AS $$
    SELECT t ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
        AND pg_input_is_valid(t, 'timestamp with time zone')
$$;

CREATE FUNCTION engager_valid_proof(p jsonb) RETURNS boolean LANGUAGE plpgsql STABLE STRICT AS $$
DECLARE f jsonb;
BEGIN
    IF p = 'null'::jsonb THEN RETURN true; END IF;
    IF jsonb_typeof(p) <> 'object' OR NOT (p ?& ARRAY['fixes', 'kept', 'at'])
        OR p - ARRAY['fixes', 'kept', 'at'] <> '{}'::jsonb
        OR jsonb_typeof(p->'fixes') <> 'array' OR jsonb_typeof(p->'kept') <> 'array'
        OR jsonb_typeof(p->'at') <> 'string' OR NOT engager_proof_time(p->>'at') THEN RETURN false; END IF;
    IF jsonb_array_length(p->'fixes') > 200 OR jsonb_array_length(p->'kept') > 200 THEN RETURN false; END IF;
    FOR f IN SELECT value FROM jsonb_array_elements(p->'fixes') LOOP
        IF jsonb_typeof(f) <> 'object' OR NOT (f ?& ARRAY['at', 'was', 'now', 'kind', 'why'])
            OR f - ARRAY['at', 'was', 'now', 'kind', 'why'] <> '{}'::jsonb
            OR jsonb_typeof(f->'at') <> 'number' OR f->>'at' !~ '^[0-9]{1,6}$' OR (f->>'at')::int > 262144
            OR jsonb_typeof(f->'was') <> 'string' OR length(f->>'was') > 2000
            OR jsonb_typeof(f->'now') <> 'string' OR length(f->>'now') > 2000
            OR jsonb_typeof(f->'why') <> 'string' OR length(f->>'why') > 2000
            OR jsonb_typeof(f->'kind') <> 'string' OR f->>'kind' NOT IN ('spelling', 'grammar', 'punctuation', 'word_choice') THEN RETURN false; END IF;
    END LOOP;
    FOR f IN SELECT value FROM jsonb_array_elements(p->'kept') LOOP
        IF jsonb_typeof(f) <> 'array' THEN RETURN false; END IF;
        IF jsonb_array_length(f) <> 2 OR jsonb_typeof(f->0) <> 'string' OR length(f->>0) > 2000
            OR jsonb_typeof(f->1) <> 'string' OR length(f->>1) > 2000 THEN RETURN false; END IF;
    END LOOP;
    RETURN true;
END
$$;

CREATE FUNCTION engager_wording(k text, b jsonb) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT CASE k WHEN 'targets' THEN coalesce(b->>'reply', b->>'draft', '') ELSE coalesce(b->>'text', '') END
$$;

-- A normal save may keep the timestamp and update the surviving fixes. Proofread and undo
-- require the exact wording they were computed against, including when another writer changed it.
CREATE FUNCTION engager_proof_patch(k text, old jsonb, patch jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE p jsonb := patch->'proof';
DECLARE proposed jsonb;
DECLARE last_at text := old#>>'{proof,at}';
DECLARE next_at text := p->>'at';
BEGIN
    IF k NOT IN ('targets', 'drafts') OR NOT (patch ? 'proof') OR NOT engager_valid_proof(p) THEN
        RAISE check_violation USING CONSTRAINT = 'docs_proof', MESSAGE = 'invalid proof';
    END IF;
    proposed := engager_merge(old, patch - ARRAY['proof', 'proof_base']) || jsonb_build_object('proof', p);
    IF patch ? 'proof_base' THEN
        IF jsonb_typeof(patch->'proof_base') <> 'string' OR octet_length(patch->>'proof_base') > 262144
            OR jsonb_typeof(p) <> 'object'
            OR NOT (patch ? CASE k WHEN 'targets' THEN 'reply' ELSE 'text' END) THEN
            RAISE check_violation USING CONSTRAINT = 'docs_proof', MESSAGE = 'invalid proof precondition';
        END IF;
        IF p = old->'proof' AND engager_wording(k, proposed) = engager_wording(k, old) THEN RETURN NULL; END IF;
        IF patch->>'proof_base' IS DISTINCT FROM engager_wording(k, old) OR old->>'status' IN ('done', 'posted', 'skipped') THEN
            RAISE SQLSTATE 'P0701' USING MESSAGE = 'proof wording changed';
        END IF;
        IF engager_proof_time(last_at) AND next_at::timestamptz <= last_at::timestamptz THEN
            RAISE check_violation USING CONSTRAINT = 'docs_proof', MESSAGE = 'proof timestamp did not advance';
        END IF;
    ELSIF next_at IS NOT NULL AND next_at IS DISTINCT FROM last_at THEN
        RAISE check_violation USING CONSTRAINT = 'docs_proof', MESSAGE = 'proof precondition required';
    END IF;
    RETURN proposed;
END
$$;

CREATE FUNCTION engager_utf16(s text) RETURNS integer LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT length(s) + regexp_count(s, U&'[\+010000-\+10FFFF]')
$$;

-- Reconstruct the wording without active corrections. A rollback page may have changed the text
-- without moving the marks. Ignore marks that no longer describe what is at that offset.
CREATE FUNCTION engager_unproof(s text, p jsonb, check_offsets boolean DEFAULT false) RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE f jsonb;
DECLARE prefix text;
DECLARE pieces text[] := '{}';
DECLARE corrected text;
DECLARE prev integer := 0;
DECLARE at integer;
DECLARE gap integer;
DECLARE n integer;
DECLARE units integer;
DECLARE lo integer;
DECLARE hi integer;
BEGIN
    IF jsonb_typeof(p->'fixes') IS DISTINCT FROM 'array' THEN RETURN s; END IF;
    FOR f IN SELECT value FROM jsonb_array_elements(p->'fixes') WITH ORDINALITY AS r(value, n)
        WHERE r.n <= 200 AND value->>'at' ~ '^[0-9]{1,6}$' ORDER BY (value->>'at')::int, r.n
    LOOP
        at := (f->>'at')::int;
        gap := at - prev;
        IF gap < 0 OR f->>'was' IS NULL OR f->>'now' IS NULL THEN
            IF check_offsets THEN RAISE check_violation USING CONSTRAINT = 'docs_proof', MESSAGE = 'overlapping proof fixes'; END IF;
            CONTINUE;
        END IF;
        prefix := left(s, gap);
        units := engager_utf16(prefix);
        IF units < gap THEN
            IF check_offsets THEN RAISE check_violation USING CONSTRAINT = 'docs_proof', MESSAGE = 'proof fix is outside the wording'; END IF;
            EXIT;
        END IF;
        n := length(prefix);
        IF units > gap THEN
            lo := (gap + 1) / 2;
            hi := n - 1;
            WHILE lo <= hi LOOP
                n := (lo + hi) / 2;
                prefix := left(s, n);
                units := engager_utf16(prefix);
                IF units = gap THEN EXIT;
                ELSIF units > gap THEN hi := n - 1;
                ELSE lo := n + 1; END IF;
            END LOOP;
            IF units <> gap THEN
                IF check_offsets THEN RAISE check_violation USING CONSTRAINT = 'docs_proof', MESSAGE = 'invalid UTF-16 proof offset'; END IF;
                CONTINUE;
            END IF;
        END IF;
        corrected := f->>'now';
        IF substr(s, n + 1, length(corrected)) <> corrected THEN
            IF check_offsets THEN RAISE check_violation USING CONSTRAINT = 'docs_proof', MESSAGE = 'proof fix does not match the wording'; END IF;
            CONTINUE;
        END IF;
        pieces := pieces || ARRAY[prefix, f->>'was'];
        s := substr(s, n + 1 + length(corrected));
        prev := at + engager_utf16(corrected);
    END LOOP;
    RETURN array_to_string(pieces, '') || s;
END
$$;

CREATE FUNCTION engager_ai_target_seq(o bigint, i text, words text) RETURNS bigint LANGUAGE sql STABLE AS $$
    SELECT v.seq FROM wording_versions v WHERE (v.owner, v.kind, v.doc_id) = (o, 'targets', i)
        AND v.who = 'ai' AND v.words = engager_ai_target_seq.words ORDER BY v.seq DESC LIMIT 1
$$;

CREATE FUNCTION engager_proof_only(o bigint, i text, words text, draft text, p jsonb, ai_seq bigint)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT coalesce(words = draft OR engager_unproof(words, p) = draft, false)
        OR (ai_seq IS NOT NULL AND EXISTS (SELECT FROM wording_versions v
            WHERE (v.owner, v.kind, v.doc_id) = (o, 'targets', i) AND v.who = 'proofread'
                AND v.proof_ai_seq = ai_seq AND v.words = engager_proof_only.words))
$$;

CREATE FUNCTION engager_proof_before_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE was_ai boolean;
DECLARE basis bigint;
DECLARE p jsonb;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        -- Old MCP binaries do not know about proof. Clear their stale marks during a rollback too.
        was_ai := CASE NEW.kind
            WHEN 'targets' THEN OLD.body->>'draft' IS DISTINCT FROM NEW.body->>'draft'
            ELSE OLD.body->>'text' IS DISTINCT FROM NEW.body->>'text' AND OLD.body->'was' IS DISTINCT FROM NEW.body->'was'
                AND NEW.body#>>'{was,kind}' IN ('agent', 'ask', 'proof') END;
        IF was_ai AND NEW.body->'proof' = OLD.body->'proof' THEN
            NEW.body := NEW.body || '{"proof":null}'::jsonb;
        END IF;
    END IF;
    p := NEW.body->'proof';
    IF p IS DISTINCT FROM OLD.body->'proof' THEN
        IF NOT engager_valid_proof(p) THEN
            RAISE check_violation USING CONSTRAINT = 'docs_proof', MESSAGE = 'invalid proof';
        END IF;
        IF jsonb_typeof(p) = 'object' THEN PERFORM engager_unproof(engager_wording(NEW.kind, NEW.body), p, true); END IF;
    END IF;
    IF NEW.kind = 'targets' AND (jsonb_typeof(p) = 'object' OR OLD.proof_edits IS NOT NULL)
        AND (TG_OP = 'INSERT' OR OLD.proof_edits IS NULL OR OLD.body->'proof' IS DISTINCT FROM p
            OR OLD.body->'draft' IS DISTINCT FROM NEW.body->'draft' OR OLD.body->'reply' IS DISTINCT FROM NEW.body->'reply'
            OR OLD.body->'mine' IS DISTINCT FROM NEW.body->'mine') THEN
        NEW.proof_edits := 0;
        IF NEW.body->>'reply' IS NOT NULL AND NEW.body->'reply' IS DISTINCT FROM NEW.body->'draft' THEN
            basis := engager_ai_target_seq(NEW.owner, NEW.id, NEW.body->>'draft');
            IF NOT engager_proof_only(NEW.owner, NEW.id, NEW.body->>'reply', NEW.body->>'draft', p, basis) THEN
                NEW.proof_edits := 1;
            END IF;
        END IF;
        IF jsonb_typeof(NEW.body->'mine') IN ('array', 'string') THEN
            basis := coalesce(basis, engager_ai_target_seq(NEW.owner, NEW.id, NEW.body->>'draft'));
            IF EXISTS (SELECT FROM jsonb_array_elements(CASE jsonb_typeof(NEW.body->'mine')
                    WHEN 'string' THEN jsonb_build_array(NEW.body->'mine') ELSE NEW.body->'mine' END) AS m(value)
                WHERE jsonb_typeof(m.value) = 'string' AND NOT engager_proof_only(
                    NEW.owner, NEW.id, m.value #>> '{}', NEW.body->>'draft', p, basis)) THEN
                NEW.proof_edits := NEW.proof_edits + 2;
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER docs_proof_before_write BEFORE INSERT OR UPDATE OF body ON docs
FOR EACH ROW WHEN (NEW.kind IN ('targets', 'drafts') AND (NEW.body ? 'proof' OR NEW.proof_edits IS NOT NULL))
EXECUTE FUNCTION engager_proof_before_write();

CREATE FUNCTION engager_record_proof(o bigint, k text, i text, words text, before_proof text,
    proof_ai_seq bigint, posted boolean, stamp timestamptz)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    UPDATE wording_versions v SET latest = false WHERE (v.owner, v.kind, v.doc_id) = (o, k, i) AND v.latest;
    INSERT INTO wording_versions (owner, kind, doc_id, at, who, words, posted, set_aside, latest, before_proof, proof_ai_seq)
    VALUES (o, k, i, stamp, 'proofread', words, posted, false, true, before_proof, proof_ai_seq);
    IF NOT posted THEN
        DELETE FROM wording_versions v WHERE v.seq IN (
            SELECT s.seq FROM wording_versions s WHERE (s.owner, s.kind, s.doc_id) = (o, k, i) AND NOT s.posted
            ORDER BY s.seq DESC OFFSET 64
        ) AND v.seq IS DISTINCT FROM (
            SELECT min(a.seq) FROM wording_versions a WHERE (a.owner, a.kind, a.doc_id) = (o, k, i) AND a.who = 'ai'
        );
    END IF;
END
$$;

CREATE OR REPLACE FUNCTION engager_posted_wording(o bigint, k text, i text, words text, at timestamptz)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE previous wording_versions%ROWTYPE;
BEGIN
    IF words IS NULL OR words = '' THEN RETURN; END IF;
    SELECT v.* INTO previous FROM wording_versions v WHERE (v.owner, v.kind, v.doc_id) = (o, k, i)
        AND v.who IN ('ai', 'proofread') AND v.words = engager_posted_wording.words ORDER BY v.seq DESC LIMIT 1;
    -- Reuse the current version when marking it posted. Otherwise copy its provenance onto the receipt.
    IF previous.who = 'proofread' AND NOT EXISTS (SELECT FROM wording_versions v
        WHERE (v.owner, v.kind, v.doc_id) = (o, k, i) AND v.latest AND v.words = engager_posted_wording.words) THEN
        PERFORM engager_record_proof(o, k, i, words, previous.before_proof, previous.proof_ai_seq, true, at);
    ELSE
        PERFORM engager_record_wording(o, k, i, words, previous.agent, true, false, at);
    END IF;
END
$$;

CREATE OR REPLACE FUNCTION engager_capture_wording(o bigint, k text, i text, old jsonb, new jsonb, stamp timestamptz)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE agent text;
DECLARE receipt text;
DECLARE aside text;
DECLARE from_words text;
DECLARE to_words text;
DECLARE basis bigint;
DECLARE proofread boolean;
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
                IF old#>>'{proof,at}' IS NOT NULL THEN
                    UPDATE wording_versions v SET set_aside = true WHERE (v.owner, v.kind, v.doc_id) = (o, k, i)
                        AND v.latest AND v.who = 'proofread' AND NOT v.posted AND NOT v.set_aside AND v.words = aside;
                END IF;
                PERFORM engager_record_wording(o, k, i, aside, NULL, aside => true, at => stamp);
            END LOOP;
        END IF;
        IF old->>'reply' IS DISTINCT FROM new->>'reply' THEN
            IF new#>>'{proof,at}' IS NOT NULL AND old#>>'{proof,at}' IS DISTINCT FROM new#>>'{proof,at}' THEN
                to_words := engager_wording(k, new);
                from_words := coalesce(engager_wording(k, old), engager_unproof(to_words, new->'proof'));
                IF engager_unproof(to_words, new->'proof') = new->>'draft' THEN
                    basis := engager_ai_target_seq(o, i, new->>'draft');
                END IF;
                IF from_words IS DISTINCT FROM to_words THEN
                    PERFORM engager_record_proof(o, k, i, to_words, from_words, basis, false, stamp);
                END IF;
            ELSIF new->>'status' <> 'done' AND new->>'reply' IS DISTINCT FROM new->>'draft' THEN
                PERFORM engager_record_wording(o, k, i, new->>'reply', NULL, at => stamp);
            END IF;
        END IF;
        IF new->>'status' = 'done' AND (old->>'status' IS DISTINCT FROM 'done' OR
            coalesce(old->>'reply', old->>'draft') IS DISTINCT FROM coalesce(new->>'reply', new->>'draft')) THEN
            PERFORM engager_posted_wording(o, k, i, coalesce(new->>'reply', new->>'draft'), stamp);
        END IF;
    ELSIF k = 'drafts' THEN
        IF old->>'text' IS DISTINCT FROM new->>'text' THEN
            proofread := (new#>>'{proof,at}' IS NOT NULL AND old#>>'{proof,at}' IS DISTINCT FROM new#>>'{proof,at}')
                OR (old->'was' IS DISTINCT FROM new->'was' AND new#>>'{was,kind}' = 'proof' AND new#>>'{was,by}' = 'AI')
                OR (new->'was' = 'null'::jsonb AND old#>>'{was,kind}' = 'proof' AND old#>>'{was,by}' = 'AI'
                    AND new->>'text' = old#>>'{was,text}');
            IF proofread THEN
                to_words := engager_wording(k, new);
                from_words := coalesce(engager_wording(k, old), new#>>'{was,text}', engager_unproof(to_words, new->'proof'));
                PERFORM engager_record_proof(o, k, i, to_words, from_words, NULL, false, stamp);
            ELSE
                IF old->'was' IS DISTINCT FROM new->'was' AND (new#>>'{was,kind}' = 'agent' OR
                    (new#>>'{was,kind}' = 'ask' AND new#>>'{was,by}' = 'AI')) THEN
                    agent := coalesce(nullif(new#>>'{was,by}', ''), 'AI');
                ELSIF old IS NULL AND new->'edited' IS DISTINCT FROM 'true'::jsonb AND new->>'by' <> 'me' THEN
                    agent := nullif(new->>'by', '');
                END IF;
                PERFORM engager_record_wording(o, k, i, new->>'text', agent, at => stamp);
            END IF;
        END IF;
        IF new->>'status' = 'posted' AND (old->>'status' IS DISTINCT FROM 'posted' OR
            old->>'post' IS DISTINCT FROM new->>'post' OR old->>'text' IS DISTINCT FROM new->>'text') THEN
            SELECT d.body->>'text' INTO receipt FROM docs d
            WHERE (d.owner, d.kind, d.id) = (o, 'posts', new->>'post');
            IF old IS NULL OR nullif(new->>'post', '') IS NULL THEN receipt := coalesce(receipt, new->>'text'); END IF;
            PERFORM engager_posted_wording(o, k, i, receipt, stamp);
        END IF;
    END IF;
END
$$;
