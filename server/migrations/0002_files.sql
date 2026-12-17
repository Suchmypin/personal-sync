ALTER TABLE entries
    ALTER COLUMN text DROP NOT NULL,
    ADD COLUMN kind text NOT NULL DEFAULT 'text',
    ADD COLUMN file_name text,
    ADD COLUMN file_size bigint,
    ADD COLUMN file_hash bytea,
    ADD CONSTRAINT entry_content CHECK (
        (kind = 'text' AND text IS NOT NULL AND file_name IS NULL
            AND file_size IS NULL AND file_hash IS NULL)
        OR
        (kind = 'file' AND text IS NULL AND file_name IS NOT NULL
            AND file_size IS NOT NULL AND file_size BETWEEN 0 AND 67108864
            AND file_hash IS NOT NULL AND octet_length(file_hash) = 32)
    );
