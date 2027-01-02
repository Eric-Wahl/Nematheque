CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS users (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  disabled BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS users_username ON users (lower(username));

-- Added later than the table. What a scanned label opens first.
ALTER TABLE users ADD COLUMN IF NOT EXISTS scan_opens TEXT NOT NULL DEFAULT 'print';
-- Added later than the table. Keep each logged print instead of only taking its weight.
ALTER TABLE users ADD COLUMN IF NOT EXISTS print_history BOOLEAN NOT NULL DEFAULT false;

-- Two-factor sign-in, added later than the table. The secrets are encrypted.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret BYTEA; -- null when it is off
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending BYTEA; -- set up, but not proven yet
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_step BIGINT NOT NULL DEFAULT 0; -- last code used

CREATE TABLE IF NOT EXISTS recovery_codes (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  PRIMARY KEY (user_id, code_hash)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS api_tokens (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  can_write BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS api_tokens_user ON api_tokens(user_id);

-- The shared catalog. Rows edited by an admin are never overwritten by an update.
CREATE TABLE IF NOT EXISTS filaments (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  brand TEXT NOT NULL,
  material TEXT NOT NULL,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  colors TEXT[] NOT NULL,
  finishes TEXT[] NOT NULL DEFAULT '{}',
  density DOUBLE PRECISION NOT NULL DEFAULT 0,
  diameter DOUBLE PRECISION NOT NULL DEFAULT 1.75,
  weight_g INTEGER NOT NULL DEFAULT 1000,
  spool_g INTEGER NOT NULL DEFAULT 0,
  nozzle_min INTEGER NOT NULL DEFAULT 0, nozzle_max INTEGER NOT NULL DEFAULT 0,
  bed_min INTEGER NOT NULL DEFAULT 0, bed_max INTEGER NOT NULL DEFAULT 0,
  chamber_min INTEGER NOT NULL DEFAULT 0, chamber_max INTEGER NOT NULL DEFAULT 0,
  dry_temp INTEGER NOT NULL DEFAULT 0, dry_hours INTEGER NOT NULL DEFAULT 0,
  fan_min INTEGER NOT NULL DEFAULT 0, fan_max INTEGER NOT NULL DEFAULT 0,
  speed_max INTEGER NOT NULL DEFAULT 0, flow_max DOUBLE PRECISION NOT NULL DEFAULT 0,
  td DOUBLE PRECISION NOT NULL DEFAULT 0,
  discontinued BOOLEAN NOT NULL DEFAULT false,
  edited BOOLEAN NOT NULL DEFAULT false,
  hidden BOOLEAN NOT NULL DEFAULT false,
  -- derived, rebuilt on every write
  search TEXT NOT NULL,
  families TEXT[] NOT NULL,
  color_key DOUBLE PRECISION NOT NULL,
  lab_l DOUBLE PRECISION NOT NULL, lab_a DOUBLE PRECISION NOT NULL, lab_b DOUBLE PRECISION NOT NULL
);
CREATE INDEX IF NOT EXISTS filaments_brand ON filaments(brand, type, name);
CREATE INDEX IF NOT EXISTS filaments_material ON filaments(material);

CREATE TABLE IF NOT EXISTS racks (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  rows INTEGER NOT NULL,
  cols INTEGER NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
-- Added later than the table. Slots the real rack does not have, numbered like spools.slot.
ALTER TABLE racks ADD COLUMN IF NOT EXISTS hidden INTEGER[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS racks_user ON racks(user_id);

CREATE TABLE IF NOT EXISTS spools (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filament_id BIGINT NOT NULL REFERENCES filaments(id),
  label TEXT NOT NULL DEFAULT '',
  color_name TEXT NOT NULL DEFAULT '',
  color_hex TEXT NOT NULL DEFAULT '',
  initial_g DOUBLE PRECISION NOT NULL,
  remaining_g DOUBLE PRECISION NOT NULL CHECK (remaining_g >= 0),
  spool_g INTEGER,
  rack_id BIGINT REFERENCES racks(id) ON DELETE SET NULL,
  slot INTEGER,
  loaded BOOLEAN NOT NULL DEFAULT false,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ
);
-- Added later than the table. Printed on labels, and kept by export and import.
-- 48 random bits in 8 letters and digits: short, so that the QR code stays coarse.
ALTER TABLE spools ADD COLUMN IF NOT EXISTS code TEXT NOT NULL DEFAULT translate(left(encode(uuid_send(gen_random_uuid()), 'base64'), 8), '+/', 'xy');
-- Added later than the table. Last time the weight was set by hand, not by a print.
ALTER TABLE spools ADD COLUMN IF NOT EXISTS weighed_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS spools_code ON spools(user_id, code);
CREATE INDEX IF NOT EXISTS spools_user ON spools(user_id);
CREATE INDEX IF NOT EXISTS spools_filament ON spools(filament_id);
CREATE UNIQUE INDEX IF NOT EXISTS spools_slot ON spools(rack_id, slot) WHERE rack_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS prints (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  failed BOOLEAN NOT NULL DEFAULT false,
  printed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS prints_user ON prints(user_id, printed_at);

-- What a print took from each spool. The filament and color are copied: the spool may be deleted.
CREATE TABLE IF NOT EXISTS print_items (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  print_id BIGINT NOT NULL REFERENCES prints(id) ON DELETE CASCADE,
  spool_id BIGINT REFERENCES spools(id) ON DELETE SET NULL,
  filament_id BIGINT NOT NULL REFERENCES filaments(id),
  label TEXT NOT NULL DEFAULT '',
  color_name TEXT NOT NULL DEFAULT '',
  color_hex TEXT NOT NULL DEFAULT '',
  grams DOUBLE PRECISION NOT NULL,
  taken_g DOUBLE PRECISION NOT NULL
);
CREATE INDEX IF NOT EXISTS print_items_print ON print_items(print_id);
CREATE INDEX IF NOT EXISTS print_items_spool ON print_items(spool_id);
CREATE INDEX IF NOT EXISTS print_items_filament ON print_items(filament_id);

CREATE TABLE IF NOT EXISTS wishlist (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filament_id BIGINT NOT NULL REFERENCES filaments(id),
  label TEXT NOT NULL DEFAULT '',
  color_name TEXT NOT NULL DEFAULT '',
  color_hex TEXT NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 0,
  url TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Added later than the table. Price of one spool, null when unknown.
ALTER TABLE wishlist ADD COLUMN IF NOT EXISTS price DOUBLE PRECISION;
CREATE INDEX IF NOT EXISTS wishlist_user ON wishlist(user_id);
CREATE INDEX IF NOT EXISTS wishlist_filament ON wishlist(filament_id);

CREATE TABLE IF NOT EXISTS shares (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  show_weight BOOLEAN NOT NULL DEFAULT true,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shares_user ON shares(user_id);

CREATE TABLE IF NOT EXISTS share_spools (
  share_id BIGINT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
  spool_id BIGINT NOT NULL REFERENCES spools(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  PRIMARY KEY (share_id, spool_id)
);
CREATE INDEX IF NOT EXISTS share_spools_spool ON share_spools(spool_id);
