import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateCustomerLookupPermission, migrateQuoteRolePermissions } from './permissions.mjs';
import { randomBytes } from 'node:crypto';

export const now = () => new Date().toISOString();
export const token = () => randomBytes(32).toString('base64url');
export const trackingNumber = () => 'BS-' + randomBytes(12).toString('hex').toUpperCase();
export const stages = ['confirmed', 'warehouse_submitted', 'in_warehouse', 'in_transit', 'at_destination', 'delivered'];

export const categories = {
  '五金': ['水龙头', '花洒', '阀门', '合页', '门锁', '螺丝', '卫浴五金', '拉手', 'faucet', 'shower'],
  '鞋类': ['鞋', '靴', 'sneaker', 'shoe', 'boot'],
  '家居用品': ['收纳', '置物', '杯', '灯', '窗帘', '地毯', '餐具', '厨具', '桌', '椅'],
  '服装配饰': ['外套', '衬衫', '连衣裙', '裤', '围巾', '帽', '手套', '服装'],
  '箱包': ['箱包', '背包', '行李箱', '手提包', '挎包', '腰包', '旅行箱', '书包'],
  '数码电子': ['耳机', '充电', '键盘', '音箱', '数据线', '电池', '摄像头'],
  '其他': [],
};

const categoryAliases = {
  '五金': ['五金类', '卫浴'],
  '鞋类': ['鞋', '鞋品'],
  '家居用品': ['家居', '日用'],
  '服装配饰': ['服饰'],
  '箱包': ['箱包类'],
  '数码电子': ['电子', '数码'],
};

export function guessCategory(product) {
  const name = product.normalize('NFKC').toLowerCase();
  return Object.keys(categories).find(category =>
    [category, ...categories[category]].some(keyword => name.includes(keyword)),
  ) || '其他';
}

export function matchesQuote(record, input) {
  const words = input.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean);
  const fields = [record.product, record.spec, record.category, ...(categoryAliases[record.category] || [])]
    .join(' ').normalize('NFKC').toLowerCase();
  return words.every(word => fields.includes(word));
}

function migrateOptionalInquiryFields(db, schema) {
  const tables = [['items', 'quantity'], ['item_cargo', 'weight_kg']];
  const column = db.prepare('SELECT "notnull" FROM pragma_table_info(?) WHERE name = ?');
  if (!tables.some(([table, name]) => column.get(table, name)?.notnull)) return;

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    for (const [table, name] of tables) {
      if (!column.get(table, name)?.notnull) continue;
      const prefix = 'CREATE TABLE IF NOT EXISTS ' + table + ' (';
      const start = schema.indexOf(prefix);
      const end = schema.indexOf('\n);', start);
      if (start < 0 || end < 0) throw new Error('找不到询价表结构：' + table);
      const replacement = table + '_optional';
      const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(table)
        .map(({ name: columnName }) => '"' + columnName.replaceAll('"', '""') + '"').join(',');
      const objects = db.prepare(`SELECT sql FROM sqlite_schema
        WHERE tbl_name = ? AND type IN ('index','trigger') AND sql IS NOT NULL`).all(table);
      const sequence = db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(table);
      db.exec('CREATE TABLE ' + replacement + ' (' + schema.slice(start + prefix.length, end) + '\n);');
      db.exec('INSERT INTO ' + replacement + ' (' + columns + ') SELECT ' + columns + ' FROM ' + table);
      db.exec('DROP TABLE ' + table + '; ALTER TABLE ' + replacement + ' RENAME TO ' + table + ';');
      for (const { sql } of objects) db.exec(sql);
      if (sequence) {
        const updated = db.prepare('UPDATE sqlite_sequence SET seq = max(seq, ?) WHERE name = ?').run(sequence.seq, table);
        if (!updated.changes) db.prepare('INSERT INTO sqlite_sequence (name,seq) VALUES (?,?)').run(table, sequence.seq);
      }
    }
    if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('询价表升级后的外键检查失败');
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

function migrateWarehouseRole(db, schema) {
  const definition = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'role_permissions'");
  if (definition.get().sql.includes("'warehouse'")) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!definition.get().sql.includes("'warehouse'")) {
      const replacement = schema.match(/^CREATE TABLE IF NOT EXISTS role_permissions \([\s\S]*?^\);/m)[0]
        .replace('role_permissions', 'role_permissions_new');
      db.exec(replacement);
      db.exec(`INSERT INTO role_permissions_new (role,permissions,revision) SELECT role,permissions,revision FROM role_permissions;
        DROP TABLE role_permissions;
        ALTER TABLE role_permissions_new RENAME TO role_permissions;`);
    }
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  try {
    db.exec(schema);
    migrateOptionalInquiryFields(db, schema);
    migrateWarehouseRole(db, schema);
    migrateQuoteRolePermissions(db);
    migrateCustomerLookupPermission(db);
    const addedColumns = [
      ['items', 'sku', "TEXT NOT NULL DEFAULT ''"],
      ['item_cargo', 'photo_key', 'TEXT'],
      ['inquiry_files', 'file_key', 'TEXT'],
      ['order_product_files', 'file_key', 'TEXT'],
      ['order_deals', 'note', "TEXT NOT NULL DEFAULT ''"],
      ['quotes', 'price_unit', "TEXT CHECK (price_unit IN ('个','kg','立方'))"],
      ['employees', 'display_name', 'TEXT'],
      ['employees', 'customer_access', "TEXT NOT NULL DEFAULT '{}'"],
      ['employees', 'permission_overrides', 'TEXT'],
      ['quotes', 'deleted_batch_id', 'INTEGER REFERENCES quote_deletion_batches(id)'],
      ['notifications', 'kind', 'TEXT'],
    ];
    const column = db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?');
    if (column.get('customer_banner', 'id')) addedColumns.push(['customer_banner', 'file_key', 'TEXT']);
    if (addedColumns.some(([table, name]) => !column.get(table, name))) {
      db.exec('BEGIN IMMEDIATE');
      for (const [table, name, type] of addedColumns) {
        if (!column.get(table, name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      }
      db.exec('COMMIT');
    }
    db.exec('CREATE INDEX IF NOT EXISTS quotes_deleted_batch ON quotes(deleted_batch_id, id) WHERE deleted_batch_id IS NOT NULL');
    const serviceSchema = readFileSync(new URL('./service.sql', import.meta.url), 'utf8');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(serviceSchema);
      if (db.prepare('PRAGMA user_version').get().user_version < 3) {
        if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('客服模块迁移前后存在外键异常，请先检查备份');
        db.exec('PRAGMA user_version = 3');
      }
      db.exec('COMMIT');
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    get: (sql, ...params) => db.prepare(sql).get(...params),
    all: (sql, ...params) => db.prepare(sql).all(...params),
    run: (sql, ...params) => db.prepare(sql).run(...params),
    transaction(work) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = work();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => db.close(),
  };
}

export const itemQuoteJoin = `
  LEFT JOIN shipment_quote_members sqm ON sqm.item_id = i.id
  LEFT JOIN quotes p ON p.item_id = COALESCE(sqm.quote_item_id, i.id) AND p.deleted_batch_id IS NULL
`;

export const itemSelect = `
  SELECT i.id, i.inquiry_id, i.product, i.sku, i.category, i.spec, i.quantity, i.unit, i.request_note,
    i.review_note, i.updated_at,
    CASE WHEN i.status = 'quoted' AND p.id IS NULL THEN 'quote_deleted' ELSE i.status END AS status,
    q.created_at, q.owner, q.customer_name, q.customer_phone,
    json_extract(c.fields, '$.customer_phone') AS original_customer_phone,
    COALESCE(e.display_name, e.name) AS owner_name, p.price_minor, p.currency, p.price_unit, p.terms, p.archived_at,
    CASE WHEN sqm.item_id IS NOT NULL OR EXISTS (
      SELECT 1 FROM shipment_quote_members members WHERE members.quote_item_id = i.id
    ) THEN COALESCE(sqm.quote_item_id, i.id) END AS shipment_quote_id,
    (SELECT COUNT(*) FROM shipment_quote_members members WHERE members.quote_item_id = i.id) + 1 AS shipment_size,
    COALESCE(reviewer.display_name, reviewer.name) AS reviewer_name, o.id AS order_id, o.status AS order_status,
    o.tracking, o.updated_at AS order_updated_at,
    CASE WHEN o.status = 'warehouse_submitted' AND EXISTS (
      SELECT 1 FROM warehouse_intake_batches b WHERE b.order_id = o.id
    ) THEN 1 ELSE 0 END AS partial_intake
  FROM items i
  JOIN inquiries q ON q.id = i.inquiry_id
  JOIN employees e ON e.id = q.owner
  ${itemQuoteJoin}
  LEFT JOIN employees reviewer ON reviewer.id = p.reviewer
  LEFT JOIN orders o ON o.item_id = i.id
  LEFT JOIN item_cargo_text c ON c.item_id = i.id
`;

export function seedDemo(store) {
  const date = (days, hours = 0) => new Date(Date.now() - (days * 24 + hours) * 3600000).toISOString();
  const warehouse = ['demo-warehouse', '李仓', ['warehouse']];
  if (store.get('SELECT 1 FROM employees LIMIT 1')) {
    if (store.get('SELECT 1 FROM employees WHERE id = ?', 'demo-admin')) {
      store.run('INSERT OR IGNORE INTO employees (id,name,roles,created_at) VALUES (?,?,?,?)',
        warehouse[0], warehouse[1], JSON.stringify(warehouse[2]), date(40));
    }
    return;
  }
  store.transaction(() => {
    for (const [id, name, permissions] of [
      ['demo-admin', '周宁', ['sales', 'quote', 'executive', 'admin']],
      ['demo-sales', '林晓', ['sales']],
      ['demo-quote', '陈宇', ['quote']],
      ['demo-executive', '王宁', ['executive']],
      warehouse,
      ['demo-sales-2', '赵敏', ['sales']],
    ]) store.run('INSERT INTO employees (id,name,roles,created_at) VALUES (?,?,?,?)', id, name, JSON.stringify(permissions), date(40));

    const rows = [
      ['不锈钢冷热水龙头','五金','304 不锈钢 · 拉丝银',300,'套','pending','林先生','demo-sales',0,0],
      ['轻量透气运动鞋','鞋类','39–44 码 · 黑白',500,'双','pending','赵女士','demo-sales-2',0,0],
      ['恒温淋浴花洒套装','五金','三出水 · 枪灰色',120,'套','deferred','许先生','demo-admin',0,1],
      ['折叠式多层收纳架','家居用品','四层 · 免安装',200,'件','quoted','林先生','demo-sales',0,2,3800],
      ['登机旅行箱','箱包','20 寸 · 雾面灰',80,'件','pending','何女士','demo-admin',1,0],
      ['真无线蓝牙耳机','数码电子','蓝牙 5.3 · 白色',350,'件','quoted','钱先生','demo-sales-2',1,2,6800,'in_transit'],
      ['儿童防滑运动鞋','鞋类','26–34 码 · 网面',300,'双','quoted','丁女士','demo-admin',1,3,5200,'in_warehouse'],
      ['磁吸式阅读灯','家居用品','暖光 · USB-C',150,'件','pending','罗先生','demo-sales',2,0],
      ['通勤防泼水双肩包','箱包','15.6 英寸 · 深蓝',100,'件','deferred','黄女士','demo-sales-2',2,2],
      ['静音缓冲合页','五金','液压 · 110°',1000,'个','quoted','方先生','demo-admin',2,3,630,'warehouse_submitted'],
      ['女士软底休闲鞋','鞋类','35–40 码 · 米白',300,'双','quoted','沈女士','demo-sales',3,0,4800,'confirmed'],
      ['便携式保温杯','家居用品','500 mL · 象牙白',180,'个','quoted','林先生','demo-sales',3,2,2600,'delivered'],
      ['USB-C 快充数据线','数码电子','1 米 · 100 W',500,'条','quoted','宋先生','demo-admin',4,0,1280],
      ['春季轻薄外套','服装配饰','S–XL · 卡其',220,'件','pending','章女士','demo-sales-2',4,2],
      ['复古皮面滑冰鞋','鞋类','34–41 码 · 白色',100,'双','quoted','林先生','demo-sales',4,3,10500,'at_destination'],
      ['抽拉式厨房水龙头','五金','冷热双控 · 铬色',140,'套','quoted','杜女士','demo-admin',5,2,7500,'in_transit'],
    ];
    for (const [product, category, spec, quantity, unit, status, customer, owner, days, hours, price, orderStage] of rows) {
      const time = date(days, hours);
      const reviewNote = status === 'deferred' ? '供应商正在确认交期，确认后补充报价。' : '';
      const phone = customer === '林先生' ? '+8613800000000' : '+861380000' + String(1000 + days * 10 + hours);
      const inquiry = store.run('INSERT INTO inquiries (owner,customer_name,customer_phone,created_at) VALUES (?,?,?,?)', owner, customer, phone, time).lastInsertRowid;
      const item = store.run(`INSERT INTO items
        (inquiry_id,product,category,spec,quantity,unit,status,review_note,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
      inquiry, product, category, spec, quantity, unit, status, reviewNote, time).lastInsertRowid;
      store.run('INSERT INTO activities (item_id,actor,kind,occurred_at) VALUES (?,?,?,?)', item, owner, 'submitted', time);
      if (status !== 'pending') store.run('INSERT INTO activities (item_id,actor,kind,detail,occurred_at) VALUES (?,?,?,?,?)', item, 'demo-quote', status, reviewNote, time);
      if (price) {
        store.run('INSERT INTO quotes (item_id,reviewer,price_minor,currency,terms,archived_at) VALUES (?,?,?,?,?,?)', item, 'demo-quote', price, 'CNY', '含税单价，报价有效期 7 天。', time);
        store.run('INSERT INTO notifications (recipient,item_id,title,body,created_at) VALUES (?,?,?,?,?)', owner, item, '产品报价已返回', product + '已完成报价，可以查看详情。', time);
      }
      if (orderStage) {
        const stageIndex = stages.indexOf(orderStage);
        const tracking = stageIndex >= 2 ? (customer === '林先生' && orderStage === 'delivered' ? 'BS-DEMO202611270001' : trackingNumber()) : null;
        const order = store.run('INSERT INTO orders (item_id,status,tracking,updated_at) VALUES (?,?,?,?)', item, orderStage, tracking, time).lastInsertRowid;
        for (let index = 0; index <= stageIndex; index += 1) {
          store.run('INSERT INTO order_events (order_id,stage,note,occurred_at,actor) VALUES (?,?,?,?,?)',
            order, stages[index], index === 3 ? '货物已离开起运仓。' : '', date(days, hours + stageIndex - index), owner);
        }
      }
    }
  });
}
