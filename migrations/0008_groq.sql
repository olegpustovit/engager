ALTER TABLE ai_keys
    DROP CONSTRAINT ai_provider,
    ADD CONSTRAINT ai_provider CHECK (provider IN ('anthropic', 'openai', 'openrouter', 'groq'));
