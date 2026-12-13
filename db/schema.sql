-- Esquema inicial para una instalación privada con una conexión de Google.
CREATE TABLE IF NOT EXISTS google_connection (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  subject text NOT NULL,
  encrypted_token text,
  connected_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sites (
  id serial PRIMARY KEY,
  property text NOT NULL UNIQUE,
  enabled boolean NOT NULL DEFAULT true,
  last_error text,
  lock_until timestamptz,
  lock_id uuid
);

CREATE TABLE IF NOT EXISTS pages (
  id serial PRIMARY KEY,
  site_id integer NOT NULL REFERENCES sites ON DELETE CASCADE,
  url text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','indexed','excluded','unknown')),
  checked_at timestamptz,
  attempted_at timestamptz,
  last_error text,
  detail jsonb,
  UNIQUE (site_id, url)
);
CREATE INDEX IF NOT EXISTS pages_queue ON pages(site_id, attempted_at NULLS FIRST, id);

CREATE TABLE IF NOT EXISTS inspections (
  id serial PRIMARY KEY,
  page_id integer NOT NULL REFERENCES pages ON DELETE CASCADE,
  checked_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL CHECK (status IN ('indexed','excluded','unknown')),
  previous text CHECK (previous IN ('indexed','excluded')),
  detail jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS inspections_page ON inspections(page_id, checked_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS inspections_changes ON inspections(checked_at DESC) WHERE previous IS NOT NULL;

CREATE TABLE IF NOT EXISTS usage_log (
  id serial PRIMARY KEY,
  site_id integer NOT NULL REFERENCES sites ON DELETE CASCADE,
  amount integer NOT NULL CHECK (amount > 0),
  attempted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS usage_window ON usage_log(site_id, attempted_at);

CREATE TABLE IF NOT EXISTS daily (
  site_id integer NOT NULL REFERENCES sites ON DELETE CASCADE,
  day date NOT NULL,
  indexed integer NOT NULL,
  excluded integer NOT NULL,
  pending integer NOT NULL,
  unknown integer NOT NULL,
  PRIMARY KEY(site_id, day)
);
