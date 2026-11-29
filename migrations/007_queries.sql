-- Saved read-only queries: reports and calculations over the data, created from the panel.
CREATE TABLE queries (
  id uuid PRIMARY KEY DEFAULT uuidv7(), name text NOT NULL, sql text NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(), "archivedAt" timestamptz
);
