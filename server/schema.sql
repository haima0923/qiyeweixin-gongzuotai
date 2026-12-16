CREATE TABLE IF NOT EXISTS employees (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  display_name TEXT,
  customer_access TEXT NOT NULL DEFAULT '{}',
  permission_overrides TEXT,
  roles TEXT NOT NULL DEFAULT '["sales"]',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS customers (
  phone TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS role_permissions (
  role TEXT PRIMARY KEY CHECK (role IN ('staff','sales','quote','executive','warehouse','admin')),
  permissions TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0)
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('employee','customer')),
  subject TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_states (
  token TEXT PRIMARY KEY,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sms_challenges (
  phone TEXT PRIMARY KEY,
  digest TEXT NOT NULL,
  expires INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS inquiries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner TEXT NOT NULL REFERENCES employees(id),
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inquiry_id INTEGER NOT NULL REFERENCES inquiries(id),
  product TEXT NOT NULL,
  sku TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  spec TEXT NOT NULL DEFAULT '',
  quantity INTEGER CHECK (quantity > 0),
  unit TEXT NOT NULL,
  request_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','deferred','quoted')),
  review_note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS item_cargo (
  item_id INTEGER PRIMARY KEY REFERENCES items(id),
  customs_code TEXT NOT NULL,
  material TEXT NOT NULL,
  weight_kg REAL CHECK (weight_kg > 0),
  volume_m3 REAL CHECK (volume_m3 > 0),
  value_minor INTEGER CHECK (value_minor > 0),
  value_currency TEXT NOT NULL,
  package_count INTEGER CHECK (package_count > 0),
  piece_count INTEGER CHECK (piece_count > 0),
  purpose TEXT NOT NULL,
  destination TEXT NOT NULL,
  photo_type TEXT,
  photo BLOB,
  photo_key TEXT,
  CHECK ((photo_type IS NULL) = (photo IS NULL))
);
CREATE TABLE IF NOT EXISTS item_cargo_extra_photos (
  item_id INTEGER NOT NULL REFERENCES item_cargo(item_id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position > 0),
  type TEXT NOT NULL,
  file_key TEXT NOT NULL,
  PRIMARY KEY (item_id, position)
);
CREATE TABLE IF NOT EXISTS inquiry_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inquiry_id INTEGER NOT NULL REFERENCES inquiries(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  bytes BLOB NOT NULL,
  file_key TEXT
);
CREATE INDEX IF NOT EXISTS inquiry_files_inquiry ON inquiry_files(inquiry_id);
CREATE TABLE IF NOT EXISTS item_cargo_text (
  item_id INTEGER PRIMARY KEY REFERENCES items(id),
  fields TEXT NOT NULL CHECK (json_valid(fields)),
  source_text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS quote_deletion_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL REFERENCES employees(id),
  actor_name TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL UNIQUE REFERENCES items(id),
  reviewer TEXT NOT NULL REFERENCES employees(id),
  price_minor INTEGER NOT NULL CHECK (price_minor > 0),
  currency TEXT NOT NULL,
  price_unit TEXT CHECK (price_unit IN ('个','kg','立方')),
  terms TEXT NOT NULL DEFAULT '',
  archived_at TEXT NOT NULL,
  deleted_batch_id INTEGER REFERENCES quote_deletion_batches(id)
);
CREATE TABLE IF NOT EXISTS shipment_quote_members (
  item_id INTEGER PRIMARY KEY REFERENCES items(id),
  quote_item_id INTEGER NOT NULL REFERENCES quotes(item_id),
  CHECK (item_id != quote_item_id)
);
CREATE INDEX IF NOT EXISTS shipment_quote_members_quote ON shipment_quote_members(quote_item_id);
CREATE TABLE IF NOT EXISTS morocco_quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL UNIQUE,
  product TEXT NOT NULL,
  category TEXT NOT NULL,
  related_product TEXT NOT NULL,
  price_text TEXT NOT NULL,
  date_text TEXT NOT NULL,
  quote_day TEXT,
  terms TEXT NOT NULL,
  source_json TEXT NOT NULL CHECK (json_valid(source_json)),
  deleted_batch_id INTEGER REFERENCES quote_deletion_batches(id)
);
CREATE TABLE IF NOT EXISTS morocco_quote_photos (
  quote_id INTEGER PRIMARY KEY REFERENCES morocco_quotes(id),
  type TEXT NOT NULL CHECK (type IN ('image/jpeg','image/png')),
  sha256 TEXT NOT NULL,
  bytes BLOB NOT NULL CHECK (length(bytes) > 0)
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL UNIQUE REFERENCES items(id),
  status TEXT NOT NULL CHECK (status IN ('confirmed','warehouse_submitted','in_warehouse','in_transit','at_destination','delivered')),
  tracking TEXT UNIQUE,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS warehouse_receipts (
  order_id INTEGER PRIMARY KEY REFERENCES orders(id),
  note TEXT NOT NULL,
  actor TEXT NOT NULL REFERENCES employees(id),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS order_deals (
  order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency IN ('CNY','USD','EUR','MAD')),
  note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS order_product_files (
  order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  bytes BLOB NOT NULL,
  file_key TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS warehouse_intake_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  quantity TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  is_final INTEGER NOT NULL CHECK (is_final IN (0,1)),
  actor TEXT NOT NULL REFERENCES employees(id),
  created_at TEXT NOT NULL,
  UNIQUE (order_id, request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS warehouse_intake_final ON warehouse_intake_batches(order_id) WHERE is_final = 1;
CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  stage TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  occurred_at TEXT NOT NULL,
  actor TEXT NOT NULL REFERENCES employees(id)
);
CREATE TABLE IF NOT EXISTS customer_tracking_history (
  order_id INTEGER NOT NULL REFERENCES orders(id),
  phone TEXT NOT NULL REFERENCES customers(phone),
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  lookup_count INTEGER NOT NULL CHECK (lookup_count > 0),
  PRIMARY KEY (order_id, phone)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS customer_banner (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  image_type TEXT,
  image BLOB,
  file_key TEXT,
  published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0,1)),
  revision INTEGER NOT NULL CHECK (revision > 0),
  CHECK ((image_type IS NULL) = (image IS NULL))
);
CREATE TABLE IF NOT EXISTS order_logistics_info (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  stage TEXT NOT NULL,
  note TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  actor TEXT NOT NULL REFERENCES employees(id),
  request_id TEXT NOT NULL,
  UNIQUE (order_id, request_id)
);
CREATE TABLE IF NOT EXISTS activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id),
  actor TEXT NOT NULL REFERENCES employees(id),
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  occurred_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient TEXT NOT NULL REFERENCES employees(id),
  item_id INTEGER NOT NULL REFERENCES items(id),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  kind TEXT,
  read_at TEXT,
  delivery TEXT NOT NULL DEFAULT 'disabled' CHECK (delivery IN ('disabled','queued','sent')),
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS inquiries_owner ON inquiries(owner);
CREATE INDEX IF NOT EXISTS inquiries_customer ON inquiries(customer_phone);
CREATE INDEX IF NOT EXISTS inquiries_created ON inquiries(created_at);
CREATE INDEX IF NOT EXISTS items_inquiry ON items(inquiry_id);
CREATE INDEX IF NOT EXISTS items_status ON items(status);
CREATE INDEX IF NOT EXISTS order_events_order ON order_events(order_id, id);
CREATE INDEX IF NOT EXISTS order_events_confirmed ON order_events(occurred_at) WHERE stage = 'confirmed';
CREATE INDEX IF NOT EXISTS customer_tracking_history_phone ON customer_tracking_history(phone, last_at);
CREATE INDEX IF NOT EXISTS activities_item ON activities(item_id, id);
CREATE INDEX IF NOT EXISTS notifications_recipient ON notifications(recipient, id);
CREATE INDEX IF NOT EXISTS notifications_delivery ON notifications(delivery, retry_at);
