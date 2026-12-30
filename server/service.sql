-- 员工接待档案。手机号仅作联系资料，不参与客户登录，也不会触发自动合并。
CREATE TABLE IF NOT EXISTS service_migrations (
  name TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS service_clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner TEXT NOT NULL REFERENCES employees(id),
  name TEXT NOT NULL, company TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL, products TEXT NOT NULL, summary TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('new','qualified','following','lost')),
  lost_reason TEXT NOT NULL DEFAULT '',
  external_hash TEXT UNIQUE, linked_at TEXT, linked_by TEXT REFERENCES employees(id),
  created_by TEXT NOT NULL REFERENCES employees(id), created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, last_contact_at TEXT, revision INTEGER NOT NULL DEFAULT 1,
  CHECK (stage <> 'lost' OR length(trim(lost_reason)) > 0)
);
CREATE INDEX IF NOT EXISTS service_clients_owner ON service_clients(owner, updated_at DESC);
CREATE TABLE IF NOT EXISTS service_inquiries (
  inquiry_id INTEGER PRIMARY KEY REFERENCES inquiries(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL REFERENCES service_clients(id),
  source TEXT NOT NULL CHECK (source IN ('new','manual','demo')),
  actor TEXT NOT NULL REFERENCES employees(id), created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS service_inquiries_client ON service_inquiries(client_id, inquiry_id);
CREATE TABLE IF NOT EXISTS service_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES service_clients(id),
  owner TEXT NOT NULL REFERENCES employees(id), due_at TEXT NOT NULL, note TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','cancelled')),
  result TEXT NOT NULL DEFAULT '', finished_at TEXT,
  created_by TEXT NOT NULL REFERENCES employees(id), created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
  CHECK (status <> 'done' OR length(trim(result)) > 0),
  CHECK ((status = 'pending') = (finished_at IS NULL))
);
CREATE INDEX IF NOT EXISTS service_tasks_due ON service_tasks(status, due_at);
CREATE INDEX IF NOT EXISTS service_tasks_client ON service_tasks(client_id, status, due_at);
CREATE INDEX IF NOT EXISTS service_tasks_owner ON service_tasks(owner, status, due_at);
CREATE TABLE IF NOT EXISTS service_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES service_clients(id),
  actor TEXT NOT NULL REFERENCES employees(id), kind TEXT NOT NULL, detail TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS service_events_client ON service_events(client_id, id DESC);
CREATE TABLE IF NOT EXISTS service_knowledge (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL, limits TEXT NOT NULL,
  product TEXT NOT NULL, keywords TEXT NOT NULL, enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  created_by TEXT NOT NULL REFERENCES employees(id), created_at TEXT NOT NULL,
  updated_by TEXT NOT NULL REFERENCES employees(id), updated_at TEXT NOT NULL, revision INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS service_knowledge_search ON service_knowledge(enabled, product, updated_at);
CREATE TABLE IF NOT EXISTS service_knowledge_history (
  knowledge_id INTEGER NOT NULL REFERENCES service_knowledge(id),
  revision INTEGER NOT NULL, actor TEXT NOT NULL REFERENCES employees(id), created_at TEXT NOT NULL,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  PRIMARY KEY (knowledge_id, revision)
);
-- 不保存模型请求、原始响应和密钥。仅记录引用版本、结论及采用情况。
CREATE TABLE IF NOT EXISTS service_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL REFERENCES service_clients(id),
  actor TEXT NOT NULL REFERENCES employees(id), created_at TEXT NOT NULL,
  request_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','ok','failed')),
  confidence TEXT, needs_human INTEGER, sources TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(sources)),
  reply_hash TEXT, adopted_at TEXT, ignored_at TEXT, recorded_at TEXT, modified INTEGER,
  UNIQUE (actor, request_id)
);
CREATE INDEX IF NOT EXISTS service_suggestions_actor ON service_suggestions(actor, created_at);
CREATE INDEX IF NOT EXISTS service_suggestions_client ON service_suggestions(client_id, created_at);
CREATE TABLE IF NOT EXISTS service_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL REFERENCES service_clients(id),
  actor TEXT NOT NULL REFERENCES employees(id), created_at TEXT NOT NULL,
  question TEXT NOT NULL, reply TEXT NOT NULL, suggestion_id INTEGER UNIQUE REFERENCES service_suggestions(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS service_notes_client ON service_notes(client_id, id DESC);
CREATE INDEX IF NOT EXISTS service_notes_expiry ON service_notes(created_at);
-- 跟进通知有自己的目标和幂等键，不创建询价或商品占位记录。
CREATE TABLE IF NOT EXISTS service_notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL REFERENCES service_tasks(id),
  recipient TEXT NOT NULL REFERENCES employees(id), due_at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('due','overdue','supervisor')),
  created_at TEXT NOT NULL, read_at TEXT,
  delivery TEXT NOT NULL CHECK (delivery IN ('disabled','queued','sending','sent','failed','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE(task_id, due_at, recipient, kind)
);
CREATE INDEX IF NOT EXISTS service_notices_retry ON service_notices(delivery, retry_at);
CREATE INDEX IF NOT EXISTS service_notices_recipient ON service_notices(recipient, read_at, id);

-- 单人试用，开启前表为空。原文、客户标识和单票条件都不写入下列三张表。
CREATE TABLE IF NOT EXISTS service_learning (
  slot INTEGER PRIMARY KEY CHECK(slot=1), actor TEXT NOT NULL UNIQUE REFERENCES employees(id),
  generation TEXT NOT NULL, enabled_at INTEGER NOT NULL, earliest INTEGER NOT NULL,
  cursor TEXT NOT NULL DEFAULT '0', attempted INTEGER NOT NULL DEFAULT 0, checked INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'new' CHECK(state IN ('new','ready','limited','unavailable','scope')),
  personalized INTEGER NOT NULL DEFAULT 1 CHECK(personalized IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS service_learning_signals (
  actor TEXT NOT NULL REFERENCES service_learning(actor) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL, contact TEXT NOT NULL, day INTEGER NOT NULL,
  features TEXT NOT NULL CHECK(json_valid(features)),
  PRIMARY KEY (actor, fingerprint)
);
CREATE INDEX IF NOT EXISTS learning_day ON service_learning_signals(day);
CREATE TABLE IF NOT EXISTS service_learning_omit (
  actor TEXT NOT NULL REFERENCES service_learning(actor) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL, day INTEGER NOT NULL,
  PRIMARY KEY (actor,fingerprint)
);
