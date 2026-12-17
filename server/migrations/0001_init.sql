CREATE TABLE devices (
    id uuid PRIMARY KEY,
    name text NOT NULL,
    platform text NOT NULL CHECK (platform IN ('android', 'ios', 'linux')),
    token_hash bytea NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
);

CREATE TABLE pairing_codes (
    code_hash bytea PRIMARY KEY,
    expires_at timestamptz NOT NULL,
    used_at timestamptz
);

CREATE TABLE entries (
    id uuid PRIMARY KEY,
    source_device_id uuid NOT NULL REFERENCES devices (id),
    text text NOT NULL CHECK (octet_length(text) BETWEEN 1 AND 262144),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE feed_state (
    singleton boolean PRIMARY KEY CHECK (singleton),
    cursor bigint NOT NULL CHECK (cursor >= 0)
);

INSERT INTO feed_state (singleton, cursor) VALUES (true, 0);

CREATE TABLE feed_events (
    cursor bigint PRIMARY KEY CHECK (cursor > 0),
    entry_id uuid NOT NULL UNIQUE REFERENCES entries (id)
);
