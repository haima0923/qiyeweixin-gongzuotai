import { categories, guessCategory, itemQuoteJoin, itemSelect, matchesQuote, now, stages, trackingNumber } from './store.mjs';
import {
  customerAccessKeys, employeePermissionOverrides, employeePermissionRules, employeeView,
  hasPermission as has, roles, roleSettings, validEmployeePermissionChanges,
} from './permissions.mjs';
import { parseCargoPaste, readCargoNumbers } from '../public/cargo-paste.js';
import { canReadCustomerPhone, customerPhoneRedactor, moroccoQuoteRedactor, redactPhoneFields } from './customer-privacy.mjs';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function assert(condition, status, message) {
  if (!condition) throw new HttpError(status, message);
}

export function clean(value, max, label, required = true) {
  const string = typeof value === 'string' ? value.trim() : '';
  assert((!required || string) && string.length <= max, 400, label + (required ? '不能为空，最多 ' : '最多 ') + max + ' 字');
  return string;
}

export function phoneNumber(value) {
  let phone = clean(value, 40, '手机号').normalize('NFKC').replace(/[\s()-]/g, '');
  if (/^1[3-9]\d{9}$/.test(phone)) phone = '+86' + phone;
  if (/^861[3-9]\d{9}$/.test(phone)) phone = '+' + phone;
  if (phone.startsWith('00')) phone = '+' + phone.slice(2);
  assert(/^\+[1-9]\d{7,14}$/.test(phone) && (!phone.startsWith('+86') || /^\+861[3-9]\d{9}$/.test(phone)), 400, '请输入有效手机号，境外号码需带国际区号');
  return phone;
}

const publicQuoteFields = ({ id, product, spec, category, unit, price_minor, currency, price_unit, terms, archived_at, shipment_quote_id, price_text, date_text }) =>
  ({ id, product, spec, category, unit, price_minor, currency, price_unit, terms, archived_at, shipment_quote_id, ...(id < 0 && { price_text, date_text }) });
const libraryColumns = 'id,product,spec,category,unit,price_minor,currency,price_unit,terms,archived_at,shipment_quote_id,customer_phone,original_customer_phone';
const moroccoLibraryRows = `SELECT -id AS id, product, related_product AS spec, category,
    NULL AS unit, NULL AS price_minor, NULL AS currency, NULL AS price_unit, terms, quote_day AS archived_at,
    NULL AS shipment_quote_id, NULL AS customer_phone, NULL AS original_customer_phone, price_text, date_text
  FROM morocco_quotes WHERE deleted_batch_id IS NULL`;
const itemPhoneRedactor = (item, source) => customerPhoneRedactor(
  item.customer_phone, item.original_customer_phone, source ? parseCargoPaste(source).customer_phone : '');
function itemForEmployee(employee, item, redact = itemPhoneRedactor(item)) {
  const { original_customer_phone, ...view } = item;
  if (canReadCustomerPhone(employee, item)) return view;
  delete view.customer_phone;
  return redactPhoneFields(view, redact);
}

function redactCargo(cargo, redact) {
  if (!cargo) return cargo;
  const { raw, ...fields } = cargo;
  const result = redactPhoneFields(fields, redact);
  if (raw) {
    const { customer_phone, ...cargoFields } = raw;
    result.raw = redactPhoneFields(cargoFields, redact);
  }
  return result;
}

const currencies = ['CNY', 'USD', 'EUR', 'MAD'];
const priceUnits = ['个', 'kg', '立方'];
const progressNoteLimit = 1000;
const warehouseReceiptLimit = 3000;
const warehouseStages = ['warehouse_submitted', 'in_warehouse'];
const receivedOrder = "o.status NOT IN ('confirmed','warehouse_submitted')";
const warehouseFields = ({ id, product, sku, category, quantity, unit, owner_name, created_at, order_status, partial_intake, shipment_size }) =>
  ({ id, product, sku, category, quantity, unit, owner_name, created_at, partial_intake, shipment_size,
    order_status: warehouseStages.includes(order_status) || order_status === 'confirmed' ? order_status : 'in_warehouse' });
const quoteDeletionLimit = 100;
const unquotedItem = "i.status IN ('pending','deferred')";
const quotedItem = "i.status = 'quoted' AND p.id IS NOT NULL";
const openOrder = "o.status != 'delivered'";
const closedQuote = "i.status = 'quoted' AND p.id IS NULL";
const dayLength = 86400000;
const beijingOffset = 8 * 3600000;
const managementPeriods = { today: 1, week: 7, month: 30 };
const personalPeriods = { yesterday: 1, three_days: 3, week: 7, month: 30 };
const beijingDay = time => new Date(time + beijingOffset).toISOString().split('T')[0];

function previousYearDay(time) {
  const date = new Date(time + beijingOffset);
  const month = date.getUTCMonth();
  date.setUTCFullYear(date.getUTCFullYear() - 1);
  if (date.getUTCMonth() !== month) date.setUTCDate(0);
  return date.getTime() - beijingOffset;
}
export const legacyNoticeKinds = {
  '报价暂缓': 'quote_return',
  '产品报价已返回': 'quote_return',
  '整票报价已返回': 'quote_return',
  '入仓单已回执': 'warehouse_return',
  '入库已完成': 'warehouse_return',
  '订单已成交': 'order_milestone',
  '订单已入仓': 'order_milestone',
  '订单已签收': 'order_milestone',
};
const orderMilestones = {
  confirmed: ['订单已成交', '业务员已确认成交。'],
  in_warehouse: ['订单已入仓', '货物已入仓，物流单号已生成。'],
  delivered: ['订单已签收', '订单已完成签收。'],
};
const quoteReviewable = status => status === 'pending' || status === 'deferred';

function inquiryText(value, label) {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  assert(text.length <= 12000, 400, label + '超过 12,000 字，请拆分后提交');
  return text;
}

function amountMinor(value, maxDigits, label) {
  const amount = String(value ?? '');
  assert(new RegExp('^\\d{1,' + maxDigits + '}(?:\\.\\d{1,2})?$').test(amount), 400, label + '须为最多两位小数的有效金额');
  const [whole, decimal = ''] = amount.split('.');
  const minor = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
  assert(minor > 0, 400, label + '必须大于 0');
  return minor;
}

function cargoDetails(item, text) {
  const pieces = text(item.piece_count, '个数').trim();
  const packages = text(item.package_count, '件数').trim();
  const raw = {
    weight_kg: text(item.weight_kg, '货物重量'),
    volume_m3: text(item.volume_m3, '货物体积'),
    total_value: text(item.total_value, '货物总货值'),
    value_currency: text(item.value_currency, '货值币种'),
    quantity_text: text(item.quantity_text, '货物数量') ||
      [packages && '件数：' + packages, pieces && '个数：' + pieces].filter(Boolean).join('\n'),
    photo_note: text(item.photo_note, '照片说明'),
  };
  return {
    raw,
    cargo: {
      customs_code: text(item.customs_code, '货物海关编码').trim(),
      material: text(item.material, '货物材质').trim(),
      purpose: text(item.purpose, '货物用途').trim(),
      destination: text(item.destination, '目的地国家').trim(),
      ...readCargoNumbers(raw),
    },
  };
}

function rangeLimit(value, fallback, max) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) return fallback;
  return Math.min(number, max);
}

function managementRange(query) {
  const period = query.get('period') || 'month';
  const isoDay = time => new Date(time).toISOString().slice(0, 10);
  const localMidnight = date => {
    assert(typeof date === 'string' && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(date), 400, '请选择有效的开始和结束日期');
    const midnight = Date.parse(date + 'T00:00:00Z');
    assert(Number.isFinite(midnight) && isoDay(midnight) === date, 400, '请选择有效的开始和结束日期');
    return midnight - beijingOffset;
  };
  let to = isoDay(Date.now() + beijingOffset);
  let from;
  if (period === 'custom') {
    from = query.get('from');
    to = query.get('to');
  } else {
    assert(Object.hasOwn(managementPeriods, period), 400, '请选择有效的统计周期');
    from = isoDay(localMidnight(to) + beijingOffset - (managementPeriods[period] - 1) * dayLength);
  }
  const start = localMidnight(from);
  const last = localMidnight(to);
  assert(start <= last, 400, '开始日期不能晚于结束日期');
  return { period, from, to, start, end: last + dayLength };
}

export function createDomain(db, wecomEnabled) {
  const getItem = id => db.get(itemSelect + ' WHERE i.id = ?', id);
  const canViewAllOrders = employee => has(employee, 'allOrders');
  const canReadOrder = (employee, item) => item.owner === employee.id || canViewAllOrders(employee);
  const canReadReviewedInquiries = employee => has(employee, 'quoteQueue') && has(employee, 'submitQuote');
  const withoutOrder = ({ order_id, order_status, tracking, order_updated_at, partial_intake, ...item }) => item;
  const canViewManagementStats = employee => has(employee, 'managementStats');
  const orderScope = employee => canViewAllOrders(employee)
    ? { where: '1 = 1', params: [] }
    : { where: 'q.owner = ?', params: [employee.id] };
  const isWarehouseOnly = employee => employee.roles.length === 1 && employee.roles.includes('warehouse');
  const visible = (employee, item) => !isWarehouseOnly(employee) && (
    has(employee, 'allInquiries') ||
    (item.owner === employee.id && has(employee, 'ownInquiries')) ||
    (quoteReviewable(item.status) && has(employee, 'quoteQueue')) ||
    (item.status === 'quoted' && canReadReviewedInquiries(employee)) ||
    (item.status === 'quoted' && has(employee, 'quoteArchive')) ||
    (item.order_id && (canViewAllOrders(employee) || (item.owner === employee.id && has(employee, 'ownOrders')))));
  const canUseWarehouse = employee => has(employee, 'warehouseQueue');
  const canWarehouseStep = (employee, stage) => canUseWarehouse(employee) &&
    has(employee, stage === 'warehouse_submitted' ? 'issueWarehouseReceipt' : 'completeWarehouseIntake');
  const canReadInquiryFiles = (employee, item) => visible(employee, item) && (
    item.owner === employee.id || canReadCustomerPhone(employee, item) ||
    (has(employee, 'quoteQueue') && (quoteReviewable(item.status) || canReadReviewedInquiries(employee))));
  const canReadProductFile = (employee, item) => item.order_id &&
    ((visible(employee, item) && canReadOrder(employee, item)) || canUseWarehouse(employee));
  const noticePermissions = {
    warehouse_order: employee => canWarehouseStep(employee, 'warehouse_submitted'),
    inquiry_received: employee => has(employee, 'quoteQueue') && (has(employee, 'submitQuote') || has(employee, 'deferQuote')),
    quote_archived: employee => has(employee, 'quoteArchive'),
    order_milestone: employee => has(employee, 'quoteArchive') && canViewAllOrders(employee),
    quote_converted: employee => has(employee, 'submitQuote') && canViewAllOrders(employee),
    quote_return: employee => has(employee, 'ownInquiries') || has(employee, 'allInquiries'),
    warehouse_return: employee => has(employee, 'ownOrders') || canViewAllOrders(employee) || has(employee, 'ownInquiries'),
    general: () => true,
  };
  const canReceiveNotice = (employee, kind) =>
    Boolean(employee?.active && (!isWarehouseOnly(employee) || kind === 'warehouse_order') &&
      (has(employee, 'readNotices') || has(employee, 'receiveWecomNotices')) && noticePermissions[kind]?.(employee));
  const viewableNoticeKinds = employee => Object.keys(noticePermissions).filter(kind => canReceiveNotice(employee, kind));
  const activeEmployees = () => {
    const settings = roleSettings(db);
    return db.all('SELECT * FROM employees WHERE active = 1').map(row => employeeView(row, settings));
  };
  const activity = (id, actor, kind, detail, timestamp) =>
    db.run('INSERT INTO activities (item_id,actor,kind,detail,occurred_at) VALUES (?,?,?,?,?)', id, actor, kind, detail, timestamp);

  function notify(recipient, item, title, message, timestamp, kind = legacyNoticeKinds[title] ?? 'general') {
    const body = item.product ? item.product.slice(0, 100) + ' · ' + message : message;
    db.run('INSERT INTO notifications (recipient,item_id,title,body,created_at,delivery,kind) VALUES (?,?,?,?,?,?,?)',
      recipient, item.id, title, body, timestamp, wecomEnabled ? 'queued' : 'disabled', kind);
  }

  function notifyOrderMilestone(item, stage, timestamp) {
    if (stage === 'warehouse_submitted') {
      notify(item.owner, item, '入仓单已回执', '仓库已填写入仓单，请转发给客户安排送货。', timestamp);
    } else if (stage === 'in_warehouse') {
      notify(item.owner, item, '入库已完成', '仓库已核对货物并确认入库，可查看物流单号。', timestamp);
    }
    const milestone = orderMilestones[stage];
    if (!milestone) return;
    const [title, message] = milestone;
    const reviewer = stage === 'confirmed'
      ? db.get('SELECT reviewer FROM quotes WHERE item_id = ? AND deleted_batch_id IS NULL', item.id)?.reviewer
      : null;
    for (const recipient of activeEmployees()) {
      if (stage === 'confirmed' && canReceiveNotice(recipient, 'warehouse_order')) {
        notify(recipient.id, item, '新成交订单待开入仓单', '客户已确认成交，请填写入仓单并回执业务员。', timestamp, 'warehouse_order');
        continue;
      }
      if (recipient.id === item.owner) continue;
      if (canReceiveNotice(recipient, 'order_milestone')) {
        notify(recipient.id, item, title, message, timestamp, 'order_milestone');
      } else if (recipient.id === reviewer && canReceiveNotice(recipient, 'quote_converted')) {
        notify(recipient.id, item, title, message, timestamp, 'quote_converted');
      }
    }
  }

  function submit(employee, data, photos = [], files = [], onCreated) {
    assert(has(employee, 'createInquiry'), 403, '当前员工没有发起询价权限');
    let name = inquiryText(data.customer_name, '客户名称').trim();
    const legacyPhone = String(data.customer_phone ?? '').slice(0, 120);
    assert(Array.isArray(data.items) && data.items.length >= 1 && data.items.length <= 30, 400, '每次可提交 1 至 30 个产品');
    const items = data.items.map((item, index) => {
      assert(item && typeof item === 'object' && !Array.isArray(item), 400, '请填写货物信息');
      const pasted = inquiryText(item.source_text, '粘贴的货物原文');
      const redact = customerPhoneRedactor(legacyPhone, parseCargoPaste(pasted).customer_phone);
      const text = (value, label) => redact(inquiryText(value, label));
      name = redact(name);
      const product = text(item.product, '货物名称').trim();
      const sku = clean(text(item.sku, 'SKU'), 120, 'SKU', false);
      const { cargo, raw } = cargoDetails(item, text);
      const [photo, ...extraPhotos] = (Array.isArray(photos[index]) ? photos[index] : [photos[index]]).filter(Boolean);
      const quantity = cargo.piece_count ?? cargo.package_count;
      const unit = cargo.piece_count ? '个' : cargo.package_count ? '件' : '';
      const category = item.category || guessCategory(product);
      assert(Object.hasOwn(categories, category), 400, '请选择已有产品分类');
      return {
        product: product || (sku ? 'SKU ' + sku : files.length ? '附件询价' : ''),
        sku, category, quantity, unit, cargo, photo, extraPhotos, raw, source: redact(pasted),
        spec: text(item.spec, '规格').trim(), note: text(item.note, '询价备注').trim(),
      };
    });
    return db.transaction(() => {
      const timestamp = now();
      const inquiry = db.run('INSERT INTO inquiries (owner,customer_name,customer_phone,created_at) VALUES (?,?,?,?)',
        employee.id, name, '', timestamp).lastInsertRowid;
      onCreated?.(Number(inquiry));
      for (const file of files) {
        db.run('INSERT INTO inquiry_files (inquiry_id,name,bytes,file_key) VALUES (?,?,?,?)',
          inquiry, file.name, file.bytes ?? Buffer.alloc(0), file.key ?? null);
      }
      const ids = items.map(item => {
        const id = db.run(`INSERT INTO items (inquiry_id,product,sku,category,spec,quantity,unit,request_note,updated_at)
          VALUES (?,?,?,?,?,?,?,?,?)`, inquiry, item.product, item.sku, item.category, item.spec, item.quantity, item.unit, item.note, timestamp).lastInsertRowid;
        db.run(`INSERT INTO item_cargo (item_id,customs_code,material,weight_kg,volume_m3,value_minor,value_currency,
          package_count,piece_count,purpose,destination,photo_type,photo,photo_key)
          VALUES ($item_id,$customs_code,$material,$weight_kg,$volume_m3,$value_minor,$value_currency,
            $package_count,$piece_count,$purpose,$destination,$photo_type,$photo,$photo_key)`,
          { item_id: id, ...item.cargo, photo_type: item.photo?.type ?? null, photo_key: item.photo?.key ?? null,
            photo: item.photo ? item.photo.bytes ?? Buffer.alloc(0) : null });
        item.extraPhotos.forEach((photo, index) => {
          db.run('INSERT INTO item_cargo_extra_photos (item_id,position,type,file_key) VALUES (?,?,?,?)',
            id, index + 1, photo.type, photo.key);
        });
        if (item.source || Object.values(item.raw).some(Boolean)) {
          db.run('INSERT INTO item_cargo_text (item_id,fields,source_text) VALUES (?,?,?)',
            id, JSON.stringify(item.raw), item.source);
        }
        activity(id, employee.id, 'submitted', '', timestamp);
        return Number(id);
      });
      const inquiryCode = 'XQ-' + String(inquiry).padStart(5, '0');
      const message = inquiryCode + ' · ' + employee.name.slice(0, 60) + '提交了 ' + ids.length + ' 项产品，请查看并处理。';
      for (const recipient of activeEmployees()) {
        if (canReceiveNotice(recipient, 'inquiry_received')) {
          notify(recipient.id, { id: ids[0] }, '新询价待报价', message, timestamp, 'inquiry_received');
        }
      }
      return { inquiry_id: Number(inquiry), item_ids: ids };
    });
  }

  function review(employee, id, data) {
    assert(data.action === 'quote' || data.action === 'defer', 400, '请选择报价处理方式');
    assert(has(employee, data.action === 'defer' ? 'deferQuote' : 'submitQuote'), 403, '当前员工没有该报价处理权限');
    return db.transaction(() => {
      const item = accessibleItem(employee, id);
      assert(quoteReviewable(item.status), 409, '该产品的报价状态已变更，请刷新记录');
      const timestamp = now();
      if (data.action === 'defer') {
        const reason = clean(data.reason, 500, '暂缓原因');
        db.run('UPDATE items SET status = ?, review_note = ?, updated_at = ? WHERE id = ?', 'deferred', reason, timestamp, id);
        activity(id, employee.id, 'deferred', reason, timestamp);
        notify(item.owner, item, '报价暂缓', reason, timestamp);
        return { ok: true };
      }
      const minor = amountMinor(data.price, 8, '报价单价');
      assert(currencies.includes(data.currency), 400, '请选择币种');
      const priceUnit = data.price_unit;
      assert(priceUnit === undefined || priceUnits.includes(priceUnit), 400, '请选择报价单位：个、kg 或立方');
      const terms = clean(data.terms, 500, '报价说明', false);
      const category = data.category || item.category;
      assert(Object.hasOwn(categories, category), 400, '请选择已有产品分类');
      db.run('INSERT INTO quotes (item_id,reviewer,price_minor,currency,price_unit,terms,archived_at) VALUES (?,?,?,?,?,?,?)',
        id, employee.id, minor, data.currency, priceUnit ?? null, terms, timestamp);
      db.run('UPDATE items SET status = ?, category = ?, review_note = ?, updated_at = ? WHERE id = ?',
        'quoted', category, '', timestamp, id);
      activity(id, employee.id, 'quoted', terms, timestamp);
      notify(item.owner, item, '产品报价已返回', '已完成报价，可以查看详情。', timestamp);
      for (const executive of activeEmployees()) {
        if (executive.id !== item.owner && canReceiveNotice(executive, 'quote_archived')) {
          notify(executive.id, item, '新报价已备案', '报价已归档，可以查看备案详情。', timestamp, 'quote_archived');
        }
      }
      const updated = getItem(id);
      return { ok: true, visible: Boolean(visible(employee, updated)) };
    });
  }

  function reviewShipment(employee, inquiryId, data) {
    assert(!isWarehouseOnly(employee) && has(employee, 'quoteQueue') && has(employee, 'submitQuote'), 403, '当前员工没有整票报价权限');
    const ids = data.item_ids;
    assert(Array.isArray(ids) && ids.length >= 2 && ids.length <= 30 &&
      ids.every(id => Number.isSafeInteger(id) && id > 0) && new Set(ids).size === ids.length, 400, '请选择同次询价中至少 2 项产品');
    const minor = amountMinor(data.price, 12, '整票报价总价');
    assert(currencies.includes(data.currency), 400, '请选择币种');
    const terms = clean(data.terms, 500, '报价说明', false);
    return db.transaction(() => {
      const items = db.all(itemSelect + ' WHERE i.inquiry_id = ? AND i.id IN (' + ids.map(() => '?').join(',') + ') ORDER BY i.id', inquiryId, ...ids);
      assert(items.length === ids.length && items.every(item => visible(employee, item) && quoteReviewable(item.status)),
        409, '部分产品已处理或不在同次询价中，请刷新后重选');
      const [main, ...members] = items;
      const timestamp = now();
      db.run('INSERT INTO quotes (item_id,reviewer,price_minor,currency,terms,archived_at) VALUES (?,?,?,?,?,?)',
        main.id, employee.id, minor, data.currency, terms, timestamp);
      for (const item of members) {
        db.run('INSERT INTO shipment_quote_members (item_id,quote_item_id) VALUES (?,?)', item.id, main.id);
      }
      for (const item of items) {
        db.run("UPDATE items SET status = 'quoted', review_note = '', updated_at = ? WHERE id = ?", timestamp, item.id);
        activity(item.id, employee.id, 'shipment_quoted', terms, timestamp);
      }
      const reference = { id: main.id };
      const message = '本次有 ' + items.length + ' 项产品已合并报价，可查看整票总价。';
      notify(main.owner, reference, '整票报价已返回', message, timestamp);
      for (const executive of activeEmployees()) {
        if (executive.id !== main.owner && canReceiveNotice(executive, 'quote_archived')) {
          notify(executive.id, reference, '新报价已备案', message, timestamp, 'quote_archived');
        }
      }
      return { id: main.id };
    });
  }

  function deleteQuotes(employee, data) {
    assert(has(employee, 'deleteQuotes'), 403, '当前员工没有删除报价权限');
    assert(data.confirmation === '确认删除', 400, '请输入「确认删除」');
    const ids = data.item_ids;
    assert(Array.isArray(ids) && ids.length >= 1 && ids.length <= quoteDeletionLimit,
      400, '每次可删除 1 至 100 条报价');
    assert(ids.every(id => Number.isSafeInteger(id) && id !== 0) && new Set(ids).size === ids.length,
      400, '选中的报价记录无效');
    return db.transaction(() => {
      const batchId = db.run('INSERT INTO quote_deletion_batches (actor,actor_name,occurred_at) VALUES (?,?,?)',
        employee.id, employee.name, now()).lastInsertRowid;
      const native = [...new Set(ids.filter(id => id > 0).map(id =>
        db.get('SELECT quote_item_id FROM shipment_quote_members WHERE item_id = ?', id)?.quote_item_id ?? id))];
      const imported = ids.filter(id => id < 0).map(id => -id);
      const remove = (table, column, selected) => selected.length ? db.run(
        `UPDATE ${table} SET deleted_batch_id = ? WHERE deleted_batch_id IS NULL AND ${column} IN (${selected.map(() => '?').join(',')})`,
        batchId, ...selected,
      ).changes : 0;
      const deleted = remove('quotes', 'item_id', native) + remove('morocco_quotes', 'id', imported);
      assert(deleted === native.length + imported.length, 409, '部分记录已变更，请关闭弹窗后重新查询并选择');
      return { deleted };
    });
  }

  function quoteDeletionLog(employee, query) {
    assert(has(employee, 'viewQuoteDeletionLog'), 403, '当前员工没有查看报价删除记录的权限');
    const page = rangeLimit(query.get('page'), 1, 100000);
    const limit = 15;
    const deletedQuotes = `SELECT p.deleted_batch_id, p.id AS quote_id, i.product, i.inquiry_id
      FROM quotes p JOIN items i ON i.id = p.item_id WHERE p.deleted_batch_id IS NOT NULL
      UNION ALL SELECT deleted_batch_id, -id, product, NULL FROM morocco_quotes WHERE deleted_batch_id IS NOT NULL`;
    const { total } = db.get('SELECT COUNT(*) AS total FROM (' + deletedQuotes + ')');
    const items = db.all(`SELECT b.id AS batch_id, b.actor, b.actor_name, b.occurred_at, d.quote_id, d.product, d.inquiry_id
      FROM (${deletedQuotes}) d JOIN quote_deletion_batches b ON b.id = d.deleted_batch_id
      ORDER BY d.deleted_batch_id DESC, d.quote_id DESC LIMIT ? OFFSET ?`, limit, (page - 1) * limit);
    return { items, total, page, limit };
  }

  function ownedOrderItem(employee, id, permission) {
    assert(has(employee, permission), 403, '当前员工没有该订单操作权限');
    const item = accessibleItem(employee, id);
    assert(item.owner === employee.id, 403, '只有负责该询价的员工可以执行该操作');
    return item;
  }

  function recordOrderStage(employee, item, stage, note, timestamp) {
    const orderId = item.order_id;
    let tracking = item.tracking;
    if (stage === 'in_warehouse' && !tracking) {
      do { tracking = trackingNumber(); } while (db.get('SELECT 1 FROM orders WHERE tracking = ?', tracking));
    }
    db.run('UPDATE orders SET status = ?, tracking = ?, updated_at = ? WHERE id = ?', stage, tracking, timestamp, orderId);
    db.run('INSERT INTO order_events (order_id,stage,note,occurred_at,actor) VALUES (?,?,?,?,?)',
      orderId, stage, note, timestamp, employee.id);
    activity(item.id, employee.id, stage, note, timestamp);
    notifyOrderMilestone(item, stage, timestamp);
  }

  function saveProductFile(orderId, file, timestamp) {
    assert(file, 400, '请上传完整的仓库核对产品清单');
    db.run('INSERT INTO order_product_files (order_id,name,bytes,file_key,created_at) VALUES (?,?,?,?,?)',
      orderId, file.name, file.bytes ?? Buffer.alloc(0), file.key ?? null, timestamp);
  }

  function advance(employee, id, data, productFile) {
    assert(data.stage !== 'in_warehouse', 400, '请通过「登记到仓批次」完成仓库核对');
    return db.transaction(() => {
      const warehouseStep = data.stage === 'warehouse_submitted';
      let item;
      if (warehouseStep) {
        assert(canWarehouseStep(employee, data.stage), 403, '需要相应的仓库管理员权限');
        item = getItem(id);
        assert(item?.order_id, 404, '未找到成交订单');
      } else {
        item = ownedOrderItem(employee, id, data.stage === 'confirmed' ? 'confirmOrder' : 'advanceOrder');
      }
      assert(item.order_id || item.status === 'quoted', 409, '完成有效报价后才能确认成交');
      assert(item.order_id || !item.shipment_quote_id || item.shipment_quote_id === id, 409, '请从整票报价确认成交');
      const expected = stages[stages.indexOf(item.order_status) + 1];
      assert(expected && data.stage === expected, 409, '订单进度已变更或已完成，请刷新记录');
      const warehouseNote = expected === 'warehouse_submitted' ? clean(data.note, warehouseReceiptLimit, '入仓单备注') : null;
      const note = warehouseNote === null ? clean(data.note, progressNoteLimit, '进度备注', false) : '';
      const timestamp = now();
      if (!item.order_id) {
        const amount = amountMinor(data.deal_amount, 12, '最终成交总价');
        assert(currencies.includes(data.deal_currency), 400, '请选择有效的成交币种');
        const orderId = db.run('INSERT INTO orders (item_id,status,updated_at) VALUES (?,?,?)', id, expected, timestamp).lastInsertRowid;
        const dealNote = clean(data.deal_note, 1000, '成交备注', false).replace(/\r\n?/g, '\n');
        db.run('INSERT INTO order_deals (order_id,amount_minor,currency,note) VALUES (?,?,?,?)',
          orderId, amount, data.deal_currency, dealNote);
        saveProductFile(orderId, productFile, timestamp);
        item.order_id = orderId;
      }
      if (warehouseNote !== null) {
        db.run('INSERT INTO warehouse_receipts (order_id,note,actor,created_at) VALUES (?,?,?,?)',
          item.order_id, warehouseNote, employee.id, timestamp);
      }
      recordOrderStage(employee, item, expected, note, timestamp);
      const updated = getItem(id);
      return warehouseStep
        ? redactPhoneFields(warehouseFields(updated), itemPhoneRedactor(updated))
        : itemForEmployee(employee, updated);
    });
  }

  function addProductFile(employee, id, file) {
    return db.transaction(() => {
      const item = ownedOrderItem(employee, id, 'confirmOrder');
      assert(['confirmed', 'warehouse_submitted'].includes(item.order_status), 409, '仅可为待入库订单补交清单');
      assert(!db.get('SELECT 1 FROM order_product_files WHERE order_id = ?', item.order_id), 409, '产品清单已上传');
      const timestamp = now();
      saveProductFile(item.order_id, file, timestamp);
      activity(id, employee.id, 'product_file_added', '', timestamp);
      for (const recipient of activeEmployees()) {
        if (canReceiveNotice(recipient, 'warehouse_order')) {
          notify(recipient.id, item, '订单产品清单已补交', '可以查看清单并核对到仓货物。', timestamp, 'warehouse_order');
        }
      }
      return { ok: true };
    });
  }

  function receiveBatch(employee, id, data) {
    assert(canWarehouseStep(employee, 'in_warehouse'), 403, '需要核对并完成入仓权限');
    const requestId = clean(data.request_id, 64, '批次请求编号');
    assert(/^[a-f\d]{32}$/.test(requestId), 400, '批次请求编号无效，请重新打开登记表');
    const quantity = clean(data.quantity, 500, '本批到仓数量');
    const note = clean(data.note, progressNoteLimit, '本批到仓备注', false);
    assert(data.is_final === '0' || data.is_final === '1', 400, '请选择本批是否为最后一批');
    const final = Number(data.is_final);
    assert(data.warehouse_verified === '1', 400, '请先核对产品清单和本批到仓货物');
    const previous = Number(data.previous_batch_id);
    assert(Number.isSafeInteger(previous) && previous >= 0, 400, '当前批次记录无效，请刷新订单');
    return db.transaction(() => {
      const item = getItem(id);
      assert(item?.order_id, 404, '未找到成交订单');
      const existing = db.get(`SELECT actor,quantity,note,is_final FROM warehouse_intake_batches
        WHERE order_id = ? AND request_id = ?`, item.order_id, requestId);
      if (existing) {
        assert(existing.actor === employee.id && existing.quantity === quantity && existing.note === note && existing.is_final === final,
          409, '本批次已登记，请刷新订单后查看');
        return { ok: true, complete: Boolean(final) };
      }
      assert(item.order_status === 'warehouse_submitted', 409, '订单须已回执入仓单且尚未完成入库');
      assert(db.get('SELECT 1 FROM order_product_files WHERE order_id = ?', item.order_id), 409, '请业务员先补交产品清单');
      const latest = db.get(`SELECT id FROM warehouse_intake_batches WHERE order_id = ?
        ORDER BY id DESC LIMIT 1`, item.order_id)?.id ?? 0;
      assert(latest === previous, 409, '已有新批次登记，请返回订单详情核对后再提交');
      const timestamp = now();
      db.run(`INSERT INTO warehouse_intake_batches (order_id,request_id,quantity,note,is_final,actor,created_at)
        VALUES (?,?,?,?,?,?,?)`, item.order_id, requestId, quantity, note, final, employee.id, timestamp);
      if (final) {
        recordOrderStage(employee, item, 'in_warehouse', '', timestamp);
      } else {
        db.run('UPDATE orders SET updated_at = ? WHERE id = ?', timestamp, item.order_id);
        activity(id, employee.id, 'intake_batch_received', '', timestamp);
        const count = db.get('SELECT COUNT(*) AS count FROM warehouse_intake_batches WHERE order_id = ?', item.order_id).count;
        notify(item.owner, item, '仓库已核对到仓批次', '第 ' + count + ' 批已登记，订单等待其余货物入仓。', timestamp, 'warehouse_return');
      }
      return { ok: true, complete: Boolean(final) };
    });
  }

  function editProgressNote(employee, id, data) {
    const note = clean(data.note, progressNoteLimit, '物流备注', false);
    assert(typeof data.note === 'string', 400, '请提供备注内容，留空可清除备注');
    return db.transaction(() => {
      const item = ownedOrderItem(employee, id, 'editProgressNote');
      assert(item.order_id, 409, '确认成交后才能编辑物流备注');
      const event = db.get('SELECT id,stage,note FROM order_events WHERE order_id = ? ORDER BY id DESC LIMIT 1', item.order_id);
      assert(event && event.id === data.event_id && event.stage === item.order_status, 409, '当前物流状态已变更，请返回详情查看后再编辑');
      assert(!warehouseStages.includes(event.stage), 403, '请联系仓库管理员核对入仓记录');
      if (event.note === note) return { ok: true };
      assert(event.note === data.previous_note, 409, '备注已更新，请返回详情查看最新内容后再编辑');

      const timestamp = now();
      db.run('UPDATE order_events SET note = ? WHERE id = ?', note, event.id);
      db.run('UPDATE orders SET updated_at = ? WHERE id = ?', timestamp, item.order_id);
      activity(id, employee.id, 'progress_note_updated', note || '已清除备注', timestamp);
      return { ok: true };
    });
  }

  function addLogisticsInfo(employee, id, data) {
    const note = clean(data.note, progressNoteLimit, '物流信息');
    const requestId = data.request_id;
    assert(typeof requestId === 'string' && /^[a-f0-9]{32}$/.test(requestId), 400, '请重新打开物流信息表单');
    return db.transaction(() => {
      const item = ownedOrderItem(employee, id, 'addLogisticsInfo');
      assert(item.order_id, 409, '确认成交后才能添加物流信息');
      const existing = db.get('SELECT note FROM order_logistics_info WHERE order_id = ? AND request_id = ?', item.order_id, requestId);
      if (existing) {
        assert(existing.note === note, 409, '这条信息已保存，请重新打开表单添加新内容');
        return { ok: true };
      }
      const timestamp = now();
      db.run(`INSERT INTO order_logistics_info (order_id,stage,note,occurred_at,actor,request_id)
        VALUES (?,?,?,?,?,?)`, item.order_id, item.order_status, note, timestamp, employee.id, requestId);
      db.run('UPDATE orders SET updated_at = ? WHERE id = ?', timestamp, item.order_id);
      activity(id, employee.id, 'logistics_info_added', note, timestamp);
      return { ok: true };
    });
  }

  function addCustomerPhone(employee, id, data) {
    const phone = phoneNumber(data.phone);
    return db.transaction(() => {
      const item = ownedOrderItem(employee, id, 'addCustomerPhone');
      assert(item.order_id, 409, '确认成交后才能补录客户手机号');
      if (item.customer_phone === phone) return { ok: true };
      assert(!item.customer_phone, 409, '该询价已登记客户手机号，请刷新查看');
      db.run("UPDATE inquiries SET customer_phone = ? WHERE id = ? AND customer_phone = ''", phone, item.inquiry_id);
      activity(id, employee.id, 'customer_phone_added', '', now());
      return { ok: true };
    });
  }

  function orderStats(employee) {
    const { where, params } = orderScope(employee);
    return db.get(`SELECT COUNT(CASE WHEN ${openOrder} THEN 1 END) AS orders, COUNT(*) AS deals
      FROM orders o JOIN items i ON i.id = o.item_id
      JOIN inquiries q ON q.id = i.inquiry_id WHERE ${where}`, ...params);
  }

  const searchableItem = (item, search) => matchesQuote(item, search) ||
    [item.sku, item.customer_name, item.tracking, 'XQ-' + String(item.inquiry_id).padStart(5, '0')]
      .some(field => field?.toLowerCase().includes(search.toLowerCase()));

  function queueList(employee, sql, values, search, page, limit) {
    const view = row => itemForEmployee(employee, withoutOrder(row));
    const offset = (page - 1) * limit;
    let total;
    let rows;
    if (search) {
      const groups = new Map();
      for (const row of db.all(sql + ' ORDER BY q.created_at DESC, i.id DESC', ...values).map(view)) {
        if (!groups.has(row.inquiry_id) && searchableItem(row, search)) groups.set(row.inquiry_id, row);
      }
      total = groups.size;
      rows = [...groups.values()].slice(offset, offset + limit);
    } else {
      total = db.get('SELECT COUNT(DISTINCT inquiry_id) AS total FROM (' + sql + ')', ...values).total;
      rows = db.all(`SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY inquiry_id ORDER BY id DESC) AS row_number
        FROM (${sql})) WHERE row_number = 1 ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`, ...values, limit, offset)
        .map(({ row_number, ...row }) => view(row));
    }
    const items = rows.map(row => {
      const counts = db.get(`SELECT COUNT(*) AS item_count, COUNT(CASE WHEN ${unquotedItem} THEN 1 END) AS pending_count,
        COUNT(CASE WHEN i.status = 'deferred' THEN 1 END) AS deferred_count
        FROM items i WHERE i.inquiry_id = ?`, row.inquiry_id);
      const hasPhoto = has(employee, 'viewCargoPhotos') &&
        Boolean(db.get('SELECT 1 FROM item_cargo WHERE item_id = ? AND photo_type IS NOT NULL', row.id));
      return { ...row, ...counts, has_photo: hasPhoto };
    });
    return { items, total, page, limit };
  }

  function list(employee, query) {
    const mode = query.get('mode') || 'mine';
    assert(!isWarehouseOnly(employee) || mode === 'warehouse', 403, '仓库管理员仅可查看仓库订单');
    const orderMode = mode === 'orders' || mode === 'warehouse';
    const status = query.get('status');
    const search = (query.get('q') || '').slice(0, 100).trim();
    const category = query.get('category');
    const page = rangeLimit(query.get('page'), 1, 100000);
    const limit = rangeLimit(query.get('limit'), 15, 50);
    const filters = [];
    const values = [];
    if (mode === 'mine') {
      assert(has(employee, 'ownInquiries'), 403, '当前员工没有查看本人询价权限');
      filters.push('q.owner = ?');
      values.push(employee.id);
    } else if (mode === 'queue') {
      assert(has(employee, 'quoteQueue'), 403, '当前员工没有查看待报价队列权限');
      if (status === 'quoted') assert(canReadReviewedInquiries(employee), 403, '当前员工没有查看已审核询价权限');
      else filters.push(unquotedItem);
    } else if (mode === 'managed') {
      assert(has(employee, 'allInquiries'), 403, '当前员工没有查看全员询价权限');
      filters.push('1 = 1');
    } else if (mode === 'archive' || mode === 'library') {
      assert(has(employee, mode === 'archive' ? 'quoteArchive' : 'quoteLibrary'), 403, '当前员工没有查看该报价列表的权限');
      filters.push(quotedItem);
      filters.push('p.item_id = i.id');
    } else if (mode === 'warehouse') {
      assert(canUseWarehouse(employee), 403, '需要仓库管理员权限');
      filters.push('o.id IS NOT NULL');
    } else if (mode === 'orders') {
      assert(canViewAllOrders(employee) || has(employee, 'ownOrders'), 403, '当前员工没有查看订单权限');
      const { where, params } = orderScope(employee);
      filters.push('o.id IS NOT NULL', where);
      values.push(...params);
    } else throw new HttpError(400, '无效的工作台列表');
    if (status && status !== 'all') {
      if (mode === 'warehouse') {
        assert(status === 'confirmed' || warehouseStages.includes(status) || ['received', 'partial'].includes(status), 400, '无效的仓库订单状态');
        if (status === 'received') filters.push(receivedOrder);
        else if (status === 'partial') filters.push("o.status = 'warehouse_submitted' AND EXISTS (SELECT 1 FROM warehouse_intake_batches b WHERE b.order_id = o.id)");
        else {
          filters.push('o.status = ?');
          values.push(status);
        }
      } else if (orderMode && status === 'open') {
        filters.push(openOrder);
      } else if (!orderMode && status === 'unquoted') {
        filters.push(unquotedItem);
      } else if (!orderMode && status === 'quoted') {
        filters.push(quotedItem);
      } else if (!orderMode && status === 'quote_deleted') {
        filters.push(closedQuote);
      } else {
        filters.push(orderMode ? 'o.status = ?' : 'i.status = ?');
        values.push(status);
      }
    }
    if (category) {
      filters.push('i.category = ?');
      values.push(category);
    }
    const exactInquiry = ['queue', 'mine'].includes(mode) ? /^XQ-(\d{5,12})$/i.exec(search) : null;
    if (exactInquiry) {
      filters.push('i.inquiry_id = ?');
      values.push(Number(exactInquiry[1]));
    }
    const orderBy = ['library', 'archive'].includes(mode) ? 'p.archived_at DESC'
      : mode === 'warehouse' ? receivedOrder + ', o.updated_at DESC'
      : orderMode ? 'o.updated_at DESC' : 'q.created_at DESC';
    let sql = itemSelect + ' WHERE ' + filters.join(' AND ');
    if (mode === 'queue') return queueList(employee, sql, values, exactInquiry ? '' : search, page, limit);
    let sort = ' ORDER BY ' + orderBy + ', i.id DESC';
    if (mode === 'library') {
      sql = `SELECT ${libraryColumns}, NULL AS price_text, NULL AS date_text FROM (${sql})`;
      if (!status || status === 'all' || status === 'quoted') {
        sql += ' UNION ALL ' + moroccoLibraryRows;
        if (category) {
          sql += ' AND category = ?';
          values.push(category);
        }
      }
      sort = ' ORDER BY archived_at DESC, id DESC';
    }
    const view = item => {
      if (mode === 'library') return redactPhoneFields(publicQuoteFields(item), itemPhoneRedactor(item));
      if (mode === 'warehouse') return redactPhoneFields(warehouseFields(item), itemPhoneRedactor(item));
      return itemForEmployee(employee, canReadOrder(employee, item) ? item : withoutOrder(item));
    };
    let items;
    let total;
    if (search && !exactInquiry) {
      const trimmed = db.all(sql + sort, ...values).map(view).filter(item =>
        mode === 'warehouse'
          ? matchesQuote({ product: item.product, spec: [item.sku, item.owner_name].join(' '), category: item.category }, search)
          : (mode === 'library' ? matchesQuote(item, search) : searchableItem(item, search)) ||
            (quoteSearchMembers(item).some(member => matchesQuote({ ...member, spec: [member.sku, member.spec].join(' ') }, search))));
      total = trimmed.length;
      items = trimmed.slice((page - 1) * limit, page * limit);
    } else {
      total = db.get('SELECT COUNT(*) AS total FROM (' + sql + ')', ...values).total;
      items = db.all(sql + sort + ' LIMIT ? OFFSET ?', ...values, limit, (page - 1) * limit).map(view);
    }
    if (items.length && has(employee, 'viewCargoPhotos')) {
      const ids = items.filter(item => item.id > 0).map(item => item.id);
      const historicalIds = items.filter(item => item.id < 0).map(item => -item.id);
      const photos = new Set();
      if (ids.length) {
        const placeholders = ids.map(() => '?').join(',');
        for (const row of db.all(
          'SELECT item_id FROM item_cargo WHERE item_id IN (' + placeholders + ') AND photo_type IS NOT NULL', ...ids
        )) photos.add(row.item_id);
      }
      if (historicalIds.length) {
        const placeholders = historicalIds.map(() => '?').join(',');
        for (const row of db.all(
          'SELECT quote_id FROM morocco_quote_photos WHERE quote_id IN (' + placeholders + ')', ...historicalIds
        )) photos.add(-row.quote_id);
      }
      for (const item of items) {
        if (photos.has(item.id)) item.has_photo = true;
      }
    }
    return { items, total, page, limit };
  }

  const inquiryCounts = `COUNT(*) AS total, COUNT(CASE WHEN ${unquotedItem} THEN 1 END) AS pending,
      COUNT(CASE WHEN ${quotedItem} THEN 1 END) AS quoted,
      COUNT(CASE WHEN ${closedQuote} THEN 1 END) AS removed,
      COUNT(o.id) AS deals`;
  const inquirySource = `FROM items i JOIN inquiries q ON q.id = i.inquiry_id
      ${itemQuoteJoin}
      LEFT JOIN orders o ON o.item_id = i.id`;
  function inquiryStats(condition, ...params) {
    return db.get(`SELECT ${inquiryCounts} ${inquirySource}` + condition, ...params);
  }

  function personalPerformance(employee, query) {
    assert(!isWarehouseOnly(employee) && has(employee, 'ownInquiries') && has(employee, 'ownOrders'),
      403, '当前员工没有查看个人业绩的权限');
    const period = query.get('period') || 'week';
    const view = query.get('view') || 'submitted';
    assert(Object.hasOwn(personalPeriods, period), 400, '请选择有效的统计周期');
    assert(view === 'submitted' || view === 'deals', 400, '请选择有效的记录类型');
    const today = Date.parse(beijingDay(Date.now()) + 'T00:00:00Z') - beijingOffset;
    const end = period === 'yesterday' ? today : today + dayLength;
    const start = end - personalPeriods[period] * dayLength;
    const bounds = [employee.id, new Date(start).toISOString(), new Date(end).toISOString()];
    const submissions = `SELECT q.id AS inquiry_id, q.customer_name, q.created_at AS occurred_at
      FROM inquiries q WHERE q.owner = ? AND q.created_at >= ? AND q.created_at < ?
      AND EXISTS (SELECT 1 FROM items i WHERE i.inquiry_id = q.id)`;
    const confirmations = `SELECT i.id AS item_id, i.inquiry_id, i.product, q.customer_name, o.status AS order_status,
      (SELECT MIN(ev.occurred_at) FROM order_events ev WHERE ev.order_id = o.id AND ev.stage = 'confirmed') AS occurred_at
      FROM inquiries q JOIN items i ON i.inquiry_id = q.id JOIN orders o ON o.item_id = i.id WHERE q.owner = ?`;
    const deals = `SELECT * FROM (${confirmations}) WHERE occurred_at >= ? AND occurred_at < ?`;
    const stats = db.get(`SELECT (SELECT COUNT(*) FROM (${submissions})) AS submitted,
      (SELECT COUNT(*) FROM (${deals})) AS deals`, ...bounds, ...bounds);
    const total = stats[view];
    const limit = 15;
    const page = Math.min(rangeLimit(query.get('page'), 1, 100000), Math.max(1, Math.ceil(total / limit)));
    const offset = (page - 1) * limit;
    const items = view === 'deals'
      ? db.all(`SELECT * FROM (${deals}) ORDER BY occurred_at DESC, item_id DESC LIMIT ? OFFSET ?`, ...bounds, limit, offset)
      : db.all(`WITH page_rows AS (${submissions} ORDER BY occurred_at DESC, inquiry_id DESC LIMIT ? OFFSET ?)
        SELECT r.*, MIN(i.id) AS item_id, COUNT(*) AS item_count,
          (SELECT first.product FROM items first WHERE first.inquiry_id = r.inquiry_id ORDER BY first.id LIMIT 1) AS product,
          COUNT(CASE WHEN ${quotedItem} THEN 1 END) AS quoted_count,
          COUNT(CASE WHEN ${unquotedItem} THEN 1 END) AS pending_count
        FROM page_rows r JOIN items i ON i.inquiry_id = r.inquiry_id ${itemQuoteJoin}
        GROUP BY r.inquiry_id ORDER BY r.occurred_at DESC, r.inquiry_id DESC`, ...bounds, limit, offset);
    return { range: { from: beijingDay(start), to: beijingDay(end - dayLength) }, stats, items, total, page, limit };
  }

  function managementDashboard(employee, query) {
    assert(canViewManagementStats(employee), 403, '当前员工没有查看管理层数据面板的权限');
    const { period, from, to, start, end } = managementRange(query);
    const intervals = [
      { key: 'current', start, end },
      { key: 'year', start: previousYearDay(start), end: previousYearDay(end - dayLength) + dayLength },
      { key: 'previous', start: start - (end - start), end: start },
    ];
    const select = `SELECT ? AS period_key, ${inquiryCounts} ${inquirySource} WHERE q.created_at >= ? AND q.created_at < ?`;
    const values = intervals.flatMap(({ key, start, end }) => [key, new Date(start).toISOString(), new Date(end).toISOString()]);
    const statsByPeriod = Object.fromEntries(db.all(intervals.map(() => select).join(' UNION ALL '), ...values)
      .map(({ period_key, ...stats }) => [period_key, {
        ...stats,
        quoteRate: stats.total ? stats.quoted / stats.total : 0,
        dealRate: stats.total ? stats.deals / stats.total : 0,
      }]));
    const comparisons = Object.fromEntries(intervals.slice(1).map(({ key, start, end }) => [key, {
      range: { from: beijingDay(start), to: beijingDay(end - dayLength) },
      stats: statsByPeriod[key],
    }]));
    const bounds = values.slice(1, 3);
    const employees = db.all(`WITH totals AS (
        SELECT q.owner,COUNT(*) AS submitted,0 AS deals FROM inquiries q
          JOIN items i ON i.inquiry_id = q.id
          WHERE q.created_at >= ? AND q.created_at < ? GROUP BY q.owner
        UNION ALL
        SELECT q.owner,0,COUNT(DISTINCT o.id) FROM order_events ev
          JOIN orders o ON o.id = ev.order_id JOIN items i ON i.id = o.item_id JOIN inquiries q ON q.id = i.inquiry_id
          WHERE ev.stage = 'confirmed' AND ev.occurred_at >= ? AND ev.occurred_at < ? GROUP BY q.owner
      )
      SELECT COALESCE(e.display_name, e.name) AS name,SUM(t.submitted) AS submitted,SUM(t.deals) AS deals
      FROM totals t JOIN employees e ON e.id = t.owner GROUP BY e.id ORDER BY name,e.id`, ...bounds, ...bounds);
    return { range: { period, from, to }, stats: statsByPeriod.current, comparisons, employees };
  }

  function dashboard(employee) {
    if (isWarehouseOnly(employee)) return { stats: {}, recent: [], recentByStatus: {}, feed: [] };
    const all = has(employee, 'allInquiries');
    const own = has(employee, 'ownInquiries');
    const pending = has(employee, 'quoteQueue');
    const scope = all ? '1 = 1' : own ? 'q.owner = ?' : pending ? unquotedItem : '0 = 1';
    const params = !all && own ? [employee.id] : [];
    const condition = ' WHERE ' + scope;
    const management = canViewManagementStats(employee);
    const { total, pending: unquoted, quoted } = management ? inquiryStats('') : inquiryStats(condition, ...params);
    const stats = { total, pending: unquoted, quoted };
    if (!management && !all && own && pending) {
      stats.pending = db.get('SELECT COUNT(*) AS total FROM items i WHERE ' + unquotedItem).total;
    }
    if (canViewAllOrders(employee) || has(employee, 'ownOrders')) {
      Object.assign(stats, orderStats(employee));
    }
    // Keep the empty sections for workbench tabs opened before this update.
    return { stats, recent: [], recentByStatus: {}, feed: [], inquiryScope: management ? 'company' : 'default' };
  }

  function accessibleItem(employee, id, allowWarehouse = false) {
    const item = getItem(id);
    assert(item && (visible(employee, item) || (allowWarehouse && item.order_id && canUseWarehouse(employee))),
      404, '未找到可访问的询价记录');
    return item;
  }

  function orderTimeline(orderId, byTrackingNumber = false) {
    return db.all(`SELECT id,stage,note,occurred_at,'progress' AS kind FROM order_events
      WHERE order_id = ? AND (? = 0 OR stage NOT IN ('confirmed','warehouse_submitted'))
      UNION ALL
      SELECT id,stage,note,occurred_at,'logistics_info' AS kind FROM order_logistics_info WHERE order_id = ?
      ORDER BY occurred_at DESC, kind ASC, id DESC`, orderId, Number(byTrackingNumber), orderId);
  }

  const customerTimeline = (orderId, byTrackingNumber, redact) =>
    orderTimeline(orderId, byTrackingNumber).map(({ id, ...event }) => redactPhoneFields(event, redact));

  const addExtraPhotos = (id, cargo) => {
    if (cargo) cargo.extra_photos = db.all('SELECT position,type FROM item_cargo_extra_photos WHERE item_id = ? ORDER BY position', id);
    return cargo;
  };

  function quoteSearchMembers(item) {
    return item.shipment_quote_id && item.id === item.shipment_quote_id
      ? db.all(`SELECT i.product,i.sku,i.spec,i.category FROM shipment_quote_members m
          JOIN items i ON i.id = m.item_id WHERE m.quote_item_id = ?`, item.id) : [];
  }

  function shipmentProducts(item, warehouseOnly = false) {
    if (!item.shipment_quote_id) return [];
    return db.all(`SELECT i.id,i.product,i.sku,i.category,i.quantity,i.unit FROM items i
      WHERE i.id = ? OR i.id IN (SELECT item_id FROM shipment_quote_members WHERE quote_item_id = ?) ORDER BY i.id`,
    item.shipment_quote_id, item.shipment_quote_id).map(row => ({
      item: redactPhoneFields(row, itemPhoneRedactor(item)),
      cargo: redactCargo(warehouseOnly ? warehouseCargo(row.id) : cargoForItem(row.id, false), itemPhoneRedactor(item)),
    }));
  }

  function reviewInquiry(employee, inquiryId) {
    assert(!isWarehouseOnly(employee) && has(employee, 'quoteQueue'), 403, '当前员工没有查看待报价队列权限');
    const all = db.all(itemSelect + ' WHERE i.inquiry_id = ? ORDER BY i.id', inquiryId);
    const items = all.filter(item => visible(employee, item));
    assert(items.length, 404, '未找到可访问的询价');
    const files = db.all('SELECT id,name FROM inquiry_files WHERE inquiry_id = ? ORDER BY id', inquiryId);
    const first = items[0];
    return {
      id: inquiryId,
      owner_name: first.owner_name,
      created_at: first.created_at,
      customer_name: itemForEmployee(employee, first).customer_name,
      file_item_id: first.id,
      files: canReadInquiryFiles(employee, first) ? files.map(file => redactPhoneFields(file, itemPhoneRedactor(first))) : [],
      products: items.map(item => {
        const cargo = cargoForItem(item.id, true);
        const redact = itemPhoneRedactor(item, cargo?.source_text);
        return {
          item: itemForEmployee(employee, withoutOrder(item), redact),
          cargo: canReadCustomerPhone(employee, item) ? cargo : redactCargo(cargo, redact),
        };
      }),
    };
  }

  function cargoForItem(id, includeInquirySource) {
    const cargo = addExtraPhotos(id, db.get(`SELECT customs_code,material,weight_kg,volume_m3,value_minor,value_currency,
      package_count,piece_count,purpose,destination,photo_type FROM item_cargo WHERE item_id = ?`, id));
    if (!cargo) return null;
    const input = db.get('SELECT fields,source_text FROM item_cargo_text WHERE item_id = ?', id);
    if (!input) return cargo;
    const raw = JSON.parse(input.fields);
    if (includeInquirySource) {
      cargo.raw = raw;
      cargo.source_text = input.source_text;
    } else {
      const { weight_kg, volume_m3, total_value, value_currency, quantity_text, photo_note } = raw;
      cargo.raw = { weight_kg, volume_m3, total_value, value_currency, quantity_text, photo_note };
    }
    return cargo;
  }

  function libraryItem(employee, id) {
    assert(has(employee, 'quoteLibrary'), 403, '当前员工没有报价资料库权限');
    const item = getItem(id);
    assert(item?.archived_at && item.status === 'quoted', 404, '报价资料库中未找到该记录');
    return item;
  }

  function libraryDetail(employee, id) {
    if (id < 0) {
      assert(!isWarehouseOnly(employee) && has(employee, 'quoteLibrary'), 403, '当前员工没有报价资料库权限');
      const record = db.get('SELECT * FROM morocco_quotes WHERE id = ? AND deleted_batch_id IS NULL', -id);
      assert(record, 404, '报价资料库中未找到该记录');
      const hasPhoto = has(employee, 'viewCargoPhotos') &&
        Boolean(db.get('SELECT 1 FROM morocco_quote_photos WHERE quote_id = ?', -id));
      const source = JSON.parse(record.source_json);
      const link = source.links[0];
      const inquiry = link?.inquiry_message;
      const quote = {
        item: { id, product: record.product, category: record.category, price_text: record.price_text,
          date_text: record.date_text, terms: record.terms, reviewer_name: source.sender, ...(hasPhoto && { has_photo: true }) },
        historical: {
          group: source.group_name, original: source.original,
          inquiry: link ? {
            product: link.inquiry_product, specs: link.inquiry_specs, sender: inquiry.sender,
            original: inquiry.chinese || inquiry.original, confirmed: link.state === 'confirmed',
          } : null,
        },
      };
      const redact = moroccoQuoteRedactor(source);
      return { item: redactPhoneFields(quote.item, redact),
        historical: { ...redactPhoneFields(quote.historical, redact),
          inquiry: quote.historical.inquiry && redactPhoneFields(quote.historical.inquiry, redact) } };
    }
    const record = libraryItem(employee, id);
    const { owner_name, reviewer_name, created_at, quantity } = record;
    const redact = itemPhoneRedactor(record);
    return {
      item: redactPhoneFields({ ...publicQuoteFields(record), owner_name, reviewer_name, created_at, quantity }, redact),
      cargo: redactCargo(cargoForItem(id, false), redact),
      shipmentProducts: shipmentProducts(record),
    };
  }

  function warehouseCargo(id) {
    const cargo = addExtraPhotos(id, db.get(`SELECT material,destination,weight_kg,volume_m3,package_count,piece_count,photo_type
      FROM item_cargo WHERE item_id = ?`, id));
    if (!cargo) return null;
    const input = db.get('SELECT fields FROM item_cargo_text WHERE item_id = ?', id);
    if (input) {
      const { weight_kg, volume_m3, quantity_text } = JSON.parse(input.fields);
      cargo.raw = { weight_kg, volume_m3, quantity_text };
    }
    return cargo;
  }

  function inquiryFile(employee, id, fileId) {
    const item = accessibleItem(employee, id);
    assert(canReadInquiryFiles(employee, item), 404, '未找到可访问的询价附件');
    const record = db.get('SELECT name,bytes,file_key AS key FROM inquiry_files WHERE id = ? AND inquiry_id = ?', fileId, item.inquiry_id);
    assert(record, 404, '询价附件不存在');
    return record;
  }

  function productFile(employee, id) {
    const item = accessibleItem(employee, id, true);
    assert(canReadProductFile(employee, item), 404, '未找到可访问的产品清单');
    const record = db.get('SELECT name,bytes,file_key AS key FROM order_product_files WHERE order_id = ?', item.order_id);
    assert(record, 404, '产品清单尚未上传');
    return record;
  }

  function detail(employee, id, warehouseView = false) {
    const item = accessibleItem(employee, id, true);
    const canReadFullDetail = visible(employee, item);
    const warehouseOnly = warehouseView || !canReadFullDetail;
    if (warehouseView) {
      assert(item.order_id && canUseWarehouse(employee), 404, '未找到可访问的仓库订单');
    }
    const orderVisible = canReadOrder(employee, item);
    const redact = itemPhoneRedactor(item);
    const files = !warehouseOnly && canReadInquiryFiles(employee, item)
      ? db.all('SELECT id,name FROM inquiry_files WHERE inquiry_id = ? ORDER BY id', item.inquiry_id) : [];
    const productList = canReadProductFile(employee, item)
      ? db.get('SELECT name,created_at FROM order_product_files WHERE order_id = ?', item.order_id) : undefined;
    const batches = item.order_id && (warehouseOnly || orderVisible)
      ? db.all(`SELECT b.id,b.quantity,b.note,b.is_final,b.created_at,COALESCE(e.display_name,e.name) AS actor_name
          FROM warehouse_intake_batches b JOIN employees e ON e.id = b.actor WHERE b.order_id = ? ORDER BY b.id`, item.order_id)
      : [];
    const intake = {
      productList: productList && redactPhoneFields(productList, redact),
      batches: batches.map(batch => redactPhoneFields(batch, redact)),
    };
    const warehouseReceipt = item.order_id && (warehouseOnly || orderVisible) &&
        (item.owner === employee.id || canUseWarehouse(employee))
      ? db.get(`SELECT r.note,r.created_at,COALESCE(e.display_name,e.name) AS actor_name
          FROM warehouse_receipts r JOIN employees e ON e.id = r.actor WHERE r.order_id = ?`, item.order_id)
      : undefined;
    if (warehouseOnly) {
      return {
        item: redactPhoneFields(warehouseFields(item), redact),
        cargo: redactCargo(warehouseCargo(id), redact),
        warehouseReceipt: warehouseReceipt ? { note: redact(warehouseReceipt.note) } : undefined,
        warehouseOnly,
        shipmentProducts: shipmentProducts(item, true),
        ...intake,
      };
    }
    const cargo = cargoForItem(id, true);
    const events = orderVisible && item.order_id ? orderTimeline(item.order_id) : [];
    const history = db.all(`SELECT a.kind,a.detail,a.occurred_at,COALESCE(e.display_name, e.name) AS actor_name
      FROM activities a JOIN employees e ON e.id = a.actor
      WHERE a.item_id = ? AND (? = 0 OR a.kind NOT IN ('quoted','shipment_quoted'))
        AND (? = 1 OR a.kind IN ('submitted','deferred','quoted','shipment_quoted'))
      ORDER BY a.id DESC`, id, Number(item.status === 'quote_deleted'), Number(orderVisible));
    const lookupHistory = canReadCustomerPhone(employee, item) && orderVisible && item.tracking &&
      has(employee, 'lookupHistory') && has(employee, 'viewCustomerDetails') ? orderLookupHistory(item.order_id) : undefined;
    const visibleItem = orderVisible ? item : withoutOrder(item);
    const redactSource = itemPhoneRedactor(item, cargo?.source_text);
    const view = itemForEmployee(employee, visibleItem, redactSource);
    const deal = orderVisible && item.order_id
      ? db.get('SELECT amount_minor,currency,note FROM order_deals WHERE order_id = ?', item.order_id) : undefined;
    if (deal && !canReadCustomerPhone(employee, item)) deal.note = redactSource(deal.note);
    const attachments = { ...intake, deal, files: files.map(file => redactPhoneFields(file, redactSource)),
      shipmentProducts: shipmentProducts(item) };
    if (canReadCustomerPhone(employee, item)) return { item: view, cargo, events, history, lookupHistory, warehouseReceipt, ...attachments };
    return {
      item: view,
      cargo: redactCargo(cargo, redactSource),
      events: events.map(event => redactPhoneFields(event, redactSource)),
      history: history.map(event => redactPhoneFields(event, redactSource)),
      warehouseReceipt: warehouseReceipt && redactPhoneFields(warehouseReceipt, redactSource),
      ...attachments,
    };
  }

  function photo(employee, id, fromLibrary, position = 0) {
    assert(has(employee, 'viewCargoPhotos'), 403, '当前员工没有查看货物照片的权限');
    if (fromLibrary && id < 0) {
      assert(!isWarehouseOnly(employee) && has(employee, 'quoteLibrary'), 403, '当前员工没有报价资料库权限');
      assert(!position, 404, '该历史报价暂无该货物照片');
      const photo = db.get(`SELECT p.type,p.bytes FROM morocco_quote_photos p
        JOIN morocco_quotes q ON q.id = p.quote_id WHERE p.quote_id = ? AND q.deleted_batch_id IS NULL`, -id);
      assert(photo, 404, '该历史报价暂无货物照片');
      return photo;
    }
    if (fromLibrary) libraryItem(employee, id);
    else if (!canUseWarehouse(employee) || !db.get(`SELECT 1 FROM shipment_quote_members m
      JOIN orders o ON o.item_id = m.quote_item_id WHERE m.item_id = ?`, id)) accessibleItem(employee, id, true);
    const record = position
      ? db.get('SELECT type,file_key AS key FROM item_cargo_extra_photos WHERE item_id = ? AND position = ?', id, position)
      : db.get('SELECT photo_type AS type,photo AS bytes,photo_key AS key FROM item_cargo WHERE item_id = ?', id);
    assert(record?.type && (record.key || record.bytes?.length), 404, '该询价暂无货物照片');
    return record;
  }

  // 兼容已发布的手机号订单查询入口；身份仅来自客户短信会话。
  function verifiedCustomerOrders(phone) {
    if (!phone) return [];
    const orders = db.all(`SELECT i.product,i.spec,i.quantity,i.unit,o.id,o.status,o.tracking,o.updated_at
      FROM orders o JOIN items i ON i.id=o.item_id JOIN inquiries q ON q.id=i.inquiry_id
      WHERE q.customer_phone=? ORDER BY o.updated_at DESC,o.id DESC`, phone);
    const redact = customerPhoneRedactor(phone);
    return orders.map(order => ({ ...redactPhoneFields(order, redact), events: customerTimeline(order.id, false, redact) }));
  }

  function tracking(number, phone = null) {
    function lookup() {
      const order = db.get(`SELECT o.id,o.status,o.tracking,o.updated_at,q.customer_phone FROM orders o
        JOIN items i ON i.id = o.item_id JOIN inquiries q ON q.id = i.inquiry_id
        WHERE o.tracking = ?`, number);
      assert(order, 404, '未查到该物流单号，请确认后重试');
      const { id, customer_phone, ...result } = order;
      if (phone) {
        const timestamp = now();
        db.run(`INSERT INTO customer_tracking_history (order_id,phone,first_at,last_at,lookup_count)
          VALUES (?,?,?,?,1) ON CONFLICT(order_id,phone) DO UPDATE SET
          last_at = excluded.last_at, lookup_count = lookup_count + 1`, id, phone, timestamp, timestamp);
      }
      return { ...result, events: customerTimeline(id, true, customerPhoneRedactor(customer_phone)) };
    }
    return phone ? db.transaction(lookup) : lookup();
  }

  const customerOrders = `FROM orders o JOIN items i ON i.id = o.item_id JOIN inquiries q ON q.id = i.inquiry_id`;

  function orderLookupHistory(orderId) {
    return db.all(`SELECT phone,first_at,last_at,lookup_count
      FROM customer_tracking_history WHERE order_id = ? ORDER BY last_at DESC, phone`, orderId);
  }

  function customers(employee, input) {
    assert(has(employee, 'viewCustomerDetails'), 403, '当前员工没有查看客户详情的权限');
    const query = clean(input.q, 100, '搜索内容', false);
    const page = rangeLimit(input.page, 1, 100000);
    const limit = 15;
    const conditions = [];
    if (input.matchedOnly === true) {
      conditions.push('EXISTS (SELECT 1 FROM customer_tracking_history h WHERE h.order_id = o.id)');
    }
    if (query) {
      conditions.push(`(instr(q.customer_name, ?) > 0 OR instr(i.product, ?) > 0 OR instr(o.tracking, ?) > 0 OR
        EXISTS (SELECT 1 FROM customer_tracking_history h WHERE h.order_id = o.id AND instr(h.phone, ?) > 0))`);
    }
    const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
    const params = query ? [query, query, query.toUpperCase(), query.replace(/[\s()-]/g, '') || query] : [];
    const total = db.get(`SELECT COUNT(*) AS total ${customerOrders} ${where}`, ...params).total;
    const items = db.all(`SELECT o.id,i.product,q.customer_name,o.tracking,o.status,
      (SELECT COUNT(*) FROM customer_tracking_history h WHERE h.order_id = o.id) AS matched_phones,
      (SELECT MAX(h.last_at) FROM customer_tracking_history h WHERE h.order_id = o.id) AS last_lookup
      ${customerOrders} ${where} ORDER BY o.updated_at DESC,o.id DESC LIMIT ? OFFSET ?`,
    ...params, limit, (page - 1) * limit);
    return { items, total, page, limit };
  }

  function customerDetail(employee, input) {
    assert(has(employee, 'viewCustomerDetails'), 403, '当前员工没有查看客户详情的权限');
    const id = input.id;
    assert(Number.isSafeInteger(id) && id > 0, 400, '请选择要查看的订单');
    const order = db.get(`SELECT o.id,i.product,i.category,i.quantity,i.unit,c.destination,q.customer_name,
      q.created_at,COALESCE(e.display_name,e.name) AS owner_name,o.status,o.tracking,o.updated_at
      ${customerOrders} JOIN employees e ON e.id = q.owner
      LEFT JOIN item_cargo c ON c.item_id = i.id WHERE o.id = ?`, id);
    assert(order, 404, '未找到该订单');
    return { order, lookupHistory: orderLookupHistory(id), events: orderTimeline(id) };
  }

  function updateEmployee(actor, id, data) {
    const changesRoles = Object.hasOwn(data, 'roles');
    const changesActive = Object.hasOwn(data, 'active');
    const changesName = Object.hasOwn(data, 'name');
    const changesAccess = Object.hasOwn(data, 'customerAccess');
    const changesPermissions = Object.hasOwn(data, 'permissionOverrides');
    assert(!changesRoles || has(actor, 'assignEmployees'), 403, '当前员工没有分配岗位权限');
    assert(!changesActive || has(actor, 'setEmployeeActive'), 403, '当前员工没有启停账号权限');
    assert(!changesName || has(actor, 'editEmployeeName'), 403, '当前员工没有编辑员工姓名权限');
    assert(!(changesAccess || changesPermissions) || has(actor, 'assignEmployees'), 403, '当前员工没有分配个人权限');
    assert(changesRoles || changesActive || changesName || changesAccess || changesPermissions, 400, '请提供需要修改的员工资料');
    assert(!changesRoles || (Array.isArray(data.roles) && data.roles.every(role => roles.includes(role))), 400, '存在无效权限');
    assert(!changesActive || typeof data.active === 'boolean', 400, '成员状态无效');
    assert(!changesAccess || validEmployeePermissionChanges(data.customerAccess, customerAccessKeys), 400, '客户权限设置无效');
    assert(!changesPermissions || validEmployeePermissionChanges(data.permissionOverrides), 400, '个人权限设置无效');
    const name = changesName ? clean(data.name, 80, '员工姓名') : null;
    return db.transaction(() => {
      const member = db.get('SELECT * FROM employees WHERE id = ?', id);
      assert(member, 404, '未找到该员工');
      const nextRoles = changesRoles ? [...new Set(data.roles)] : JSON.parse(member.roles);
      const active = changesActive ? data.active : Boolean(member.active);
      assert(actor.id !== id || !(changesRoles || changesActive) || (active && nextRoles.includes('admin')), 409, '当前管理员需要保留自己的管理权限');
      const overrides = employeePermissionOverrides(member);
      const { locked, excluded } = employeePermissionRules(nextRoles);
      for (const [key, value] of Object.entries({ ...data.customerAccess, ...data.permissionOverrides })) {
        assert(value === 'inherit' || (!locked.has(key) && !excluded.has(key)), 400,
          '部分权限由岗位固定或无法分配，请检查员工岗位和权限设置');
        if (value === 'inherit') delete overrides[key];
        else overrides[key] = value;
      }
      for (const key of Object.keys(overrides)) {
        if (locked.has(key) || excluded.has(key)) delete overrides[key];
      }
      const customerAccess = Object.fromEntries([...customerAccessKeys].filter(key => Object.hasOwn(overrides, key))
        .map(key => [key, overrides[key]]));
      const displayName = changesName ? (name === member.name ? null : name) : member.display_name;
      db.run('UPDATE employees SET roles = ?, active = ?, display_name = ?, customer_access = ?, permission_overrides = ? WHERE id = ?',
        JSON.stringify(nextRoles), Number(active), displayName, JSON.stringify(customerAccess), JSON.stringify(overrides), id);
      if (changesActive && !active) db.run("DELETE FROM sessions WHERE kind = 'employee' AND subject = ?", id);
      return employeeView(db.get('SELECT * FROM employees WHERE id = ?', id), roleSettings(db));
    });
  }

  return { visible, submit, review, reviewInquiry, reviewShipment, canReceiveNotice, viewableNoticeKinds, isWarehouseOnly, deleteQuotes, quoteDeletionLog, advance, addProductFile, receiveBatch, editProgressNote, addLogisticsInfo, addCustomerPhone, list, dashboard, personalPerformance, managementDashboard, detail, libraryDetail, photo, inquiryFile, productFile, verifiedCustomerOrders, tracking, customers, customerDetail, updateEmployee };
}
