-- Instalación privada con Google como cuenta de acceso y origen del inventario.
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

-- Los motores adicionales comparten el inventario de páginas, pero nunca los
-- intentos, la cuota ni los veredictos de la propiedad de Search Console.
CREATE TABLE IF NOT EXISTS engine_sites (
  id serial PRIMARY KEY,
  site_id integer NOT NULL REFERENCES sites ON DELETE CASCADE,
  engine text NOT NULL,
  property text NOT NULL,
  prefix text NOT NULL,
  linked boolean NOT NULL DEFAULT true,
  last_error text,
  lock_until timestamptz,
  lock_id uuid,
  index_stats jsonb,
  stats_attempted_at timestamptz,
  stats_error text,
  UNIQUE (engine, site_id, property)
);
CREATE UNIQUE INDEX IF NOT EXISTS engine_site_active ON engine_sites(engine, site_id) WHERE linked;
CREATE UNIQUE INDEX IF NOT EXISTS engine_property_active ON engine_sites(engine, prefix) WHERE linked;

CREATE TABLE IF NOT EXISTS engine_pages (
  id serial PRIMARY KEY,
  site_id integer NOT NULL REFERENCES engine_sites ON DELETE CASCADE,
  page_id integer NOT NULL REFERENCES pages ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','indexed','excluded','unknown')),
  checked_at timestamptz,
  attempted_at timestamptz,
  last_error text,
  detail jsonb,
  performance jsonb,
  UNIQUE (site_id, page_id)
);
CREATE INDEX IF NOT EXISTS engine_page_source ON engine_pages(page_id);
CREATE INDEX IF NOT EXISTS engine_queue ON engine_pages(site_id, attempted_at NULLS FIRST, id);

CREATE TABLE IF NOT EXISTS engine_inspections (
  id serial PRIMARY KEY,
  page_id integer NOT NULL REFERENCES engine_pages ON DELETE CASCADE,
  checked_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL CHECK (status IN ('indexed','excluded','unknown')),
  previous text CHECK (previous IN ('indexed','excluded')),
  detail jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS engine_history ON engine_inspections(page_id, checked_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS engine_usage_log (
  id serial PRIMARY KEY,
  site_id integer NOT NULL REFERENCES engine_sites ON DELETE CASCADE,
  amount integer NOT NULL CHECK (amount > 0),
  attempted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS engine_usage_window ON engine_usage_log(site_id, attempted_at);

-- La descarga usa su propia reserva. No retiene el bloqueo de las inspecciones.
CREATE TABLE IF NOT EXISTS sitemap_sync (
  site_id integer PRIMARY KEY REFERENCES sites ON DELETE CASCADE,
  url text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  synced_at timestamptz,
  last_error text,
  found integer NOT NULL DEFAULT 0,
  added integer NOT NULL DEFAULT 0,
  rejected integer NOT NULL DEFAULT 0,
  lock_id uuid,
  lock_until timestamptz
);

-- Las URLs vistas se conservan aunque dejen de aparecer o se quiten del monitor.
CREATE TABLE IF NOT EXISTS sitemap_seen (
  site_id integer NOT NULL REFERENCES sites ON DELETE CASCADE,
  url text NOT NULL,
  PRIMARY KEY (site_id, url)
);

-- Cada salida del índice conserva su propia marca de lectura.
ALTER TABLE inspections ADD COLUMN IF NOT EXISTS alert_read_at timestamptz;
ALTER TABLE engine_inspections ADD COLUMN IF NOT EXISTS alert_read_at timestamptz;
CREATE INDEX IF NOT EXISTS inspections_losses ON inspections(page_id, checked_at DESC, id DESC)
  INCLUDE (alert_read_at) WHERE previous='indexed' AND status='excluded';
CREATE INDEX IF NOT EXISTS engine_inspections_losses ON engine_inspections(page_id, checked_at DESC, id DESC)
  INCLUDE (alert_read_at) WHERE previous='indexed' AND status='excluded';


-- Accesos declarados por el servidor del sitio. Cada minuto cuenta una sola vez.
CREATE TABLE IF NOT EXISTS crawl_events (
  page_id integer NOT NULL REFERENCES pages ON DELETE CASCADE,
  bot text NOT NULL,
  minute timestamptz NOT NULL,
  PRIMARY KEY (page_id, bot, minute)
);
CREATE INDEX IF NOT EXISTS crawl_events_minute ON crawl_events(minute);
CREATE INDEX IF NOT EXISTS pages_crawl_url ON pages(url);

ALTER TABLE pages ADD COLUMN IF NOT EXISTS priority_at timestamptz;
CREATE INDEX IF NOT EXISTS pages_priorities ON pages(site_id, priority_at) WHERE priority_at IS NOT NULL;
