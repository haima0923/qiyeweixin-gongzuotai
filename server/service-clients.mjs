import { assert, clean, phoneNumber } from './domain.mjs';
import { hasPermission as has, roleSettings, employeeView } from './permissions.mjs';
import { now, itemSelect } from './store.mjs';
import { customerPhoneRedactor } from './customer-privacy.mjs';

const stages = { new: '新咨询', qualified: '需求确认', following: '跟进中', lost: '未成交' };
const labels = { ...stages, quoted: '已报价', won: '已成单' };
export const canReadClients = user => has(user, 'serviceOwn') || has(user, 'serviceAll');
export const canReadClient = (user, c) => has(user, 'serviceAll') || (c.owner === user.id && has(user, 'serviceOwn'));
export const canEditClient = (user, c) => canReadClient(user, c) &&
  (has(user, 'serviceAssign') || (c.owner === user.id && has(user, 'serviceEdit')));
export const canFollow = (user, c) => canReadClient(user, c) &&
  (has(user, 'serviceFollowAll') || (c.owner === user.id && has(user, 'serviceFollow')));
export function requireRight(user, key) {
  assert(has(user, key), 403, '当前员工没有该操作权限');
}
export function requireRevision(row, revision) {
  assert(row.revision === revision, 409, '记录已发生变化，请刷新后核对再保存');
}
export function positiveId(value) {
  assert(Number.isSafeInteger(value) && value > 0 && value <= 999999999999, 400, '记录编号无效');
  return value;
}
export function pageOf(query) {
  const number = Number(query.get('page') || 1);
  return Number.isSafeInteger(number) && number > 0 && number <= 100000 ? number : 1;
}
export function staffById(db, id) {
  const row = db.get('SELECT * FROM employees WHERE id = ? AND active = 1', id);
  return row && employeeView(row, roleSettings(db));
}
export function event(db, id, user, kind, detail, time = now()) {
  db.run('INSERT INTO service_events (client_id,actor,kind,detail,created_at) VALUES (?,?,?,?,?)',
    id, user.id, kind, detail, time);
}

// 同次询价只有主商品有整票报价及订单，按询价关联且不展开整票成员，避免重复统计。
const hasBusiness = join => `EXISTS (SELECT 1 FROM service_inquiries si
  JOIN items i ON i.inquiry_id = si.inquiry_id ${join} WHERE si.client_id = c.id)`;
const clientSelect = `SELECT c.id,c.name,c.company,c.owner,COALESCE(e.display_name,e.name) AS owner_name,
    c.products,c.source,c.updated_at,c.last_contact_at,c.revision,c.stage AS manual_stage,
    CASE WHEN ${hasBusiness('JOIN orders o ON o.item_id = i.id')} THEN 'won'
      WHEN c.stage='lost' THEN 'lost'
      WHEN ${hasBusiness('JOIN quotes p ON p.item_id = i.id AND p.deleted_batch_id IS NULL')} THEN 'quoted'
      ELSE c.stage END AS stage,
    (SELECT min(due_at) FROM service_tasks WHERE client_id=c.id AND status='pending') AS next_due_at,
    (SELECT count(*) FROM service_tasks WHERE client_id=c.id AND status='pending') AS pending,
    c.external_hash IS NOT NULL AS linked
  FROM service_clients c JOIN employees e ON e.id=c.owner`;
const clientDetail = clientSelect.replace('SELECT c.id,', 'SELECT c.phone,c.summary,c.lost_reason,c.created_at,c.id,');
const clientScope = user => {
  assert(canReadClients(user), 403, '当前员工没有客户台账权限');
  return has(user, 'serviceAll') ? ['1=1', []] : ['c.owner=?', [user.id]];
};
function ownerOptions(db, user, scopeUser, eligibleOnly = false) {
  if (!has(user, 'serviceAll') && !has(user, 'serviceAssign')) return [{ id: user.id, name: user.name }];
  const settings = roleSettings(db);
  return db.all(`SELECT * FROM employees e WHERE active=1 OR EXISTS
    (SELECT 1 FROM service_clients c WHERE c.owner=e.id) ORDER BY COALESCE(display_name,name),id`)
    .map(row => scopeUser(employeeView(row, settings)))
    .filter(person => eligibleOnly ? person.active && canReadClient(person, { owner: person.id }) :
      canReadClients(person))
    .map(({ id, name, active }) => ({ id, name: name + (active ? '' : '（停用）') }));
}
function readProfile(input, current = {}) {
  const value = { ...current, ...input };
  const stage = input.stage ?? current.manual_stage ?? 'new';
  assert(Object.hasOwn(stages, stage), 400, '报价和成交只能通过原业务流程确认');
  const phone = clean(value.phone, 40, '手机号', false);
  return {
    name: clean(value.name, 80, '客户称呼'), company: clean(value.company, 160, '公司', false),
    phone: phone ? phoneNumber(phone) : '', source: clean(value.source ?? '企业微信', 60, '来源'),
    products: clean(value.products, 1000, '意向货物', false),
    summary: clean(value.summary, 3000, '需求摘要', false), stage,
    lostReason: stage === 'lost' ? clean(value.lost_reason, 1000, '未成交原因') : '',
  };
}

export function createClients(db, domain, scopeUser = user => user) {
  function client(user, id, mode = 'read') {
    const row = db.get(clientDetail + ' WHERE c.id=?', positiveId(id));
    assert(row && canReadClient(user, row), 404, '未找到可访问的客户');
    if (mode === 'edit') assert(canEditClient(user, row), 403, '没有编辑该客户的权限');
    if (mode === 'follow') assert(canFollow(user, row), 403, '没有管理该客户跟进的权限');
    return row;
  }

  function list(user, query) {
    const [scope, params] = clientScope(user);
    const filters = [scope];
    const term = clean(query.get('q'), 160, '搜索内容', false);
    if (term) {
      filters.push("instr(lower(c.name || ' ' || c.company || ' ' || c.products), lower(?)) > 0");
      params.push(term);
    }
    const owner = query.get('owner');
    if (owner) { filters.push('c.owner=?'); params.push(owner); }
    const stage = query.get('stage');
    const outer = ['1=1'];
    if (Object.hasOwn(labels, stage)) { outer.push('stage=?'); params.push(stage); }
    if (query.get('due') === 'overdue') { outer.push('next_due_at < ?'); params.push(now()); }
    if (query.get('due') === 'pending') outer.push('next_due_at IS NOT NULL');
    if (query.get('due') === 'none') outer.push('next_due_at IS NULL');
    const from = `FROM (${clientSelect} WHERE ${filters.join(' AND ')}) WHERE ${outer.join(' AND ')}`;
    const limit = 20;
    const total = db.get('SELECT count(*) AS n ' + from, ...params).n;
    const page = Math.min(pageOf(query), Math.max(1, Math.ceil(total / limit)));
    const items = db.all(`SELECT * ${from} ORDER BY next_due_at IS NULL, next_due_at, updated_at DESC, id DESC LIMIT ? OFFSET ?`,
      ...params, limit, (page - 1) * limit);
    return { items, total, page, limit, owners: ownerOptions(db, user, scopeUser),
      assignable: has(user, 'serviceAssign') ? ownerOptions(db, user, scopeUser, true) : [] };
  }

  function ownerOf(user, input, fallback) {
    const owner = input.owner ?? fallback;
    if (owner === fallback) return owner;
    requireRight(user, 'serviceAssign');
    requireRight(user, 'serviceAll');
    const person = scopeUser(staffById(db, clean(owner, 128, '负责人')));
    assert(person && canReadClient(person, { owner }), 400, '请选择可访问客户台账的在职员工');
    return owner;
  }

  // 仅由已核实企微跟进关系的内部调用传入 externalHash，普通 JSON 字段不会影响绑定。
  function create(user, input, externalHash = null) {
    const numbered = externalHash && input.numbered === true;
    const v = readProfile(numbered ? { ...input, name: '未命名客户' } : input);
    return db.transaction(() => {
      const owner = ownerOf(user, input, user.id);
      assert(canEditClient(user, { owner }), 403, '没有新建客户权限');
      if (externalHash) assert(!db.get('SELECT 1 FROM service_clients WHERE external_hash=?', externalHash), 409, '此联系人已经关联，请重新识别');
      const time = now();
      const id = db.run(`INSERT INTO service_clients
        (owner,name,company,phone,source,products,summary,stage,lost_reason,created_by,created_at,updated_at,external_hash,linked_at,linked_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, owner, v.name, v.company, v.phone, v.source,
        v.products, v.summary, v.stage, v.lostReason, user.id, time, time, externalHash,
        externalHash ? time : null, externalHash ? user.id : null).lastInsertRowid;
      // 仅在本人选择按编号建档时使用台账的内部编号，无需在称呼中暴露企微标识。
      if (numbered) db.run("UPDATE service_clients SET name='未命名客户 #' || id WHERE id=?", id);
      event(db, id, user, 'created', externalHash ? '从企微单聊建档并关联联系人' : '新建客户档案', time);
      return { id };
    });
  }

  function update(user, id, input) {
    return db.transaction(() => {
      const row = client(user, id, 'edit');
      requireRevision(row, input.revision);
      const v = readProfile(input, row);
      assert(row.stage !== 'won' || input.stage !== 'lost', 409, '已有关联订单，请先核对成交记录');
      const owner = ownerOf(user, input, row.owner);
      const time = now();
      if (owner !== row.owner) {
        db.run(`UPDATE service_tasks SET owner=?,updated_at=?,revision=revision+1
          WHERE client_id=? AND status='pending'`, owner, time, id);
        cancelNotices(id);
        const next = staffById(db, owner);
        event(db, id, user, 'assigned', '负责人由 ' + row.owner_name + ' 变更为 ' + next.name + '，待办同步移交', time);
      }
      db.run(`UPDATE service_clients SET owner=?,name=?,company=?,phone=?,source=?,products=?,summary=?,
          stage=?,lost_reason=?,updated_at=?,revision=revision+1 WHERE id=?`,
        owner, v.name, v.company, v.phone, v.source, v.products, v.summary, v.stage, v.lostReason, time, id);
      if (row.manual_stage !== v.stage) event(db, id, user, 'stage', '更新跟进阶段为' + stages[v.stage], time);
      else event(db, id, user, 'edited', '更新客户档案', time);
      return { id };
    });
  }

  function cancelNotices(clientId) {
    db.run(`UPDATE service_notices SET read_at=COALESCE(read_at,?),
      delivery=CASE WHEN delivery IN ('sent','failed') THEN delivery ELSE 'cancelled' END
      WHERE task_id IN (SELECT id FROM service_tasks WHERE client_id=? AND status='pending')`, now(), clientId);
  }

  function task(user, clientId, input, id = null) {
    return db.transaction(() => {
      const c = client(user, clientId, 'follow');
      const time = now();
      const existing = id && db.get('SELECT * FROM service_tasks WHERE client_id=? AND id=?', clientId, positiveId(id));
      if (id) {
        assert(existing, 404, '跟进任务不存在');
        requireRevision(existing, input.revision);
        assert(existing.status === 'pending', 409, '该跟进已经处理');
      }
      if (id && ['done','cancelled'].includes(input.status)) {
        const done = input.status === 'done';
        const result = clean(input.result, 2000, '跟进结果', done);
        db.run(`UPDATE service_tasks SET status=?,result=?,finished_at=?,updated_at=?,revision=revision+1 WHERE id=?`,
          input.status, result, time, time, id);
        if (done) db.run('UPDATE service_clients SET last_contact_at=?,updated_at=? WHERE id=?', time, time, clientId);
        event(db, clientId, user, input.status, done ? '已填写跟进结果' : '已取消跟进', time);
      } else {
        assert(input.status === undefined || input.status === 'pending', 400, '跟进状态无效');
        const note = clean(input.note, 1000, '跟进事项');
        const due = new Date(input.due_at);
        assert(typeof input.due_at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(input.due_at) &&
          Number.isFinite(+due) && due.toISOString() === input.due_at, 400, '请填写有效跟进时间');
        if (id) {
          db.run('UPDATE service_tasks SET due_at=?,note=?,updated_at=?,revision=revision+1 WHERE id=?',
            input.due_at, note, time, id);
        } else {
          id = db.run(`INSERT INTO service_tasks (client_id,owner,due_at,note,created_by,created_at,updated_at)
            VALUES (?,?,?,?,?,?,?)`, clientId, c.owner, input.due_at, note, user.id, time, time).lastInsertRowid;
          if (['new','qualified'].includes(c.manual_stage) && !['quoted','won'].includes(c.stage)) {
            db.run("UPDATE service_clients SET stage='following',revision=revision+1 WHERE id=?", clientId);
          }
        }
        event(db, clientId, user, 'task', existing ? '调整跟进计划' : '安排下次跟进', time);
      }
      if (existing && (input.due_at !== existing.due_at || input.status === 'cancelled' || input.status === 'done')) {
        db.run(`UPDATE service_notices SET read_at=COALESCE(read_at,?),
          delivery=CASE WHEN delivery IN ('sent','failed') THEN delivery ELSE 'cancelled' END WHERE task_id=?`, time, id);
      }
      db.run('UPDATE service_clients SET updated_at=? WHERE id=?', time, clientId);
      return { id };
    });
  }

  function cancelPending(user, clientId, input) {
    return db.transaction(() => {
      const c = client(user, clientId, 'follow');
      assert(['won','lost'].includes(c.stage), 409, '请核对当前客户阶段');
      const tasks = db.all(`SELECT id,revision FROM service_tasks WHERE client_id=? AND status='pending' ORDER BY id`, clientId);
      assert(Array.isArray(input.tasks) && tasks.length === input.tasks.length &&
        tasks.every((task, i) => task.id === input.tasks[i]?.id && task.revision === input.tasks[i]?.revision),
      409, '待办已变化，请刷新后核对');
      cancelNotices(clientId);
      const time = now();
      db.run(`UPDATE service_tasks SET status='cancelled',updated_at=?,finished_at=?,revision=revision+1
          WHERE client_id=? AND status='pending'`, time, time, clientId);
      event(db, clientId, user, 'cancelled', '确认取消剩余 ' + tasks.length + ' 项跟进');
      return { cancelled: tasks.length };
    });
  }

  function linkable(user, id, query) {
    const c = client(user, id, 'edit');
    assert(has(user, 'allInquiries') || (has(user, 'ownInquiries') && c.owner === user.id), 403, '没有该负责人的询价权限');
    const term = clean(query.get('q'), 120, '搜索内容', false).replace(/^XQ-0*/i, '');
    return db.all(`SELECT q.id,q.customer_name,q.created_at,group_concat(substr(i.product,1,60),'、') AS products
      FROM inquiries q JOIN items i ON i.inquiry_id=q.id LEFT JOIN service_inquiries si ON q.id=si.inquiry_id
      WHERE q.owner=? AND si.inquiry_id IS NULL GROUP BY q.id
      HAVING ?='' OR CAST(q.id AS TEXT)=? OR instr(lower(q.customer_name || ' ' || products),lower(?))>0
      ORDER BY q.id DESC LIMIT 25`, c.owner, term, term, term);
  }

  // 在询价创建事务内执行。若关联失败，询价、附件引用和通知一并回滚。
  function attachInquiry(user, id, inquiryId, source = 'new') {
    const c = client(user, id, 'edit');
    const inquiry = db.get('SELECT owner FROM inquiries WHERE id=?', positiveId(inquiryId));
    assert(inquiry?.owner === c.owner && (source === 'new'
      ? user.id === c.owner && has(user, 'createInquiry')
      : has(user, 'allInquiries') || (user.id === c.owner && has(user, 'ownInquiries'))),
    403, '只能关联同一负责人且有权访问的询价');
    assert(!db.get('SELECT 1 FROM service_inquiries WHERE inquiry_id=?', inquiryId), 409, '此询价已关联，请先核对客户');
    const time = now();
    db.run('INSERT INTO service_inquiries(inquiry_id,client_id,source,actor,created_at) VALUES (?,?,?,?,?)',
      inquiryId, id, source, user.id, time);
    db.run('UPDATE service_clients SET updated_at=?,revision=revision+1 WHERE id=?', time, id);
    event(db, id, user, 'link', (source === 'new' ? '发起并关联询价 ' : '确认关联已有询价 ') + 'XQ-' + String(inquiryId).padStart(5, '0'), time);
    return { id };
  }

  function link(user, id, input) {
    return db.transaction(() => {
      const c = client(user, id, 'edit');
      requireRevision(c, input.revision);
      const inquiry = positiveId(input.inquiry_id);
      if (input.action === 'link') return attachInquiry(user, id, inquiry, 'manual');
      assert(input.action === 'unlink', 400, '关联操作无效');
      const row = db.get(`SELECT q.owner FROM inquiries q JOIN service_inquiries si ON si.inquiry_id=q.id
        WHERE si.client_id=? AND q.id=?`, id, inquiry);
      assert(row && (has(user, 'serviceAssign') || (row.owner === user.id && has(user, 'ownInquiries'))),
        403, '没有解除此关联的权限');
      db.run('DELETE FROM service_inquiries WHERE inquiry_id=? AND client_id=?', inquiry, id);
      db.run('UPDATE service_clients SET updated_at=?,revision=revision+1 WHERE id=?', now(), id);
      event(db, id, user, 'unlink', '解除询价关联 XQ-' + String(inquiry).padStart(5, '0'));
      return { id };
    });
  }

  function business(user, clientId) {
    const rows = db.all(itemSelect + ` JOIN service_inquiries si ON si.inquiry_id=q.id
      WHERE si.client_id=? ORDER BY COALESCE(p.archived_at,i.updated_at) DESC,i.id DESC`, clientId);
    const byId = new Map();
    for (const item of rows) {
      if (!domain.visible(user, item)) continue;
      const key = item.shipment_quote_id ?? item.id;
      const product = customerPhoneRedactor(item.customer_phone, item.original_customer_phone)(item.product).slice(0, 180);
      if (!byId.has(key)) byId.set(key, { products: [] });
      const record = byId.get(key);
      record.products.push(product);
      if (item.id !== key) continue;
      const { id, inquiry_id, status, created_at, price_minor, currency, price_unit, archived_at, shipment_quote_id, unit } = item;
      Object.assign(record, { id, inquiry_id, status, created_at, price_minor, currency, price_unit, archived_at, shipment_quote_id, unit });
      if (item.order_id && (has(user, 'allOrders') || (has(user, 'ownOrders') && item.owner === user.id))) {
        const deal = db.get('SELECT amount_minor,currency FROM order_deals WHERE order_id=?', item.order_id);
        const confirmed = db.get("SELECT occurred_at FROM order_events WHERE order_id=? AND stage='confirmed' ORDER BY id LIMIT 1", item.order_id);
        Object.assign(record, { order_status: item.order_status, order_updated_at: item.order_updated_at,
          order_created_at: confirmed?.occurred_at, deal });
      }
    }
    return [...byId.values()].filter(r => r.id);
  }

  function detail(user, id) {
    const c = client(user, id);
    const items = business(user, id);
    const tasks = db.all(`SELECT t.*, COALESCE(e.display_name,e.name) AS owner_name
      FROM service_tasks t JOIN employees e ON e.id=t.owner WHERE client_id=?
      ORDER BY status='pending' DESC,CASE WHEN status='pending' THEN due_at END,finished_at DESC`, id);
    const events = db.all(`SELECT v.kind,v.detail,v.created_at,COALESCE(e.display_name,e.name) AS actor_name
      FROM service_events v JOIN employees e ON v.actor=e.id WHERE v.client_id=? ORDER BY v.id DESC LIMIT 100`, id);
    const notes = canReadClient(user, c) ? db.all(`SELECT n.question,n.reply,n.created_at,COALESCE(e.display_name,e.name) AS actor_name
      FROM service_notes n JOIN employees e ON e.id=n.actor WHERE n.client_id=? ORDER BY n.id DESC LIMIT 10`, id) : [];
    return { client: c, items, tasks, events, notes, edit: canEditClient(user, c), follow: canFollow(user, c),
      assignable: has(user, 'serviceAssign') ? ownerOptions(db, user, scopeUser, true) : [] };
  }

  function dashboard(user, focus = 'pending', page = 1) {
    const [scope, values] = clientScope(user);
    const timestamp = Date.now();
    const offset = 8 * 3600000;
    const start = Math.floor((timestamp + offset) / 86400000) * 86400000 - offset;
    const [today, tomorrow, at] = [start, start + 86400000, timestamp].map(t => new Date(t).toISOString());
    const stages = Object.fromEntries(db.all(`SELECT stage,count(*) AS n FROM (${clientSelect} WHERE ${scope}) GROUP BY stage`,
      ...values).map(row => [row.stage, row.n]));
    const queue = ` FROM service_tasks t JOIN service_clients c ON c.id=t.client_id JOIN employees e ON e.id=t.owner
      WHERE ${scope} AND t.status='pending'`;
    const counts = db.get(`SELECT count(*) AS pending,count(*) FILTER(WHERE t.due_at < ?) AS overdue,
      count(*) FILTER(WHERE t.due_at >= ? AND t.due_at < ?) AS today ${queue}`, at, today, tomorrow, ...values);
    const due = focus === 'today' ? [' AND t.due_at>=? AND t.due_at<?', today, tomorrow]
      : focus === 'overdue' ? [' AND t.due_at<?', at] : [''];
    const [filter, ...bounds] = due;
    const limit = 12;
    const total = focus === 'today' || focus === 'overdue' ? counts[focus] : counts.pending;
    page = Math.min(page, Math.max(1, Math.ceil(total / limit)));
    const tasks = db.all(`SELECT t.id,t.note,t.due_at,t.client_id,t.revision,c.name,c.company,c.owner,COALESCE(e.display_name,e.name) AS owner_name,
      (SELECT n.delivery FROM service_notices n WHERE n.task_id=t.id AND n.recipient=t.owner
        AND n.kind IN ('due','overdue') AND n.due_at=t.due_at AND n.delivery<>'cancelled' ORDER BY n.id DESC LIMIT 1) AS delivery
      ${queue} ${filter} ORDER BY t.due_at,t.id LIMIT ? OFFSET ?`, ...values, ...bounds, limit, (page - 1) * limit)
      .map(t => ({ ...t, follow: canFollow(user, t) }));
    const base = ` FROM service_clients c JOIN service_inquiries si ON si.client_id=c.id
      JOIN inquiries q ON q.id=si.inquiry_id JOIN items i ON i.inquiry_id=q.id `;
    const orders = has(user, 'allOrders') ? ['1=1'] : has(user, 'ownOrders') ? ['q.owner=?', user.id] : ['0=1'];
    const [orderWhere, ...orderValues] = orders;
    const amounts = db.all(`SELECT d.currency, sum(d.amount_minor) AS amount_minor, count(*) AS deals ${base}
      JOIN orders o ON o.item_id=i.id JOIN order_deals d ON d.order_id=o.id
      WHERE ${scope} AND ${orderWhere} GROUP BY d.currency ORDER BY d.currency`, ...values, ...orderValues);
    const allQuotes = has(user, 'allInquiries') || has(user, 'quoteArchive') ||
      (has(user, 'quoteQueue') && has(user, 'submitQuote'));
    const quotes = db.all(`SELECT p.archived_at,p.price_minor,p.price_unit,p.currency,i.unit,i.id,i.product,q.customer_phone,
      json_extract(raw.fields, '$.customer_phone') AS original_customer_phone,c.name,c.id AS client_id,
      CASE WHEN EXISTS (SELECT 1 FROM shipment_quote_members m WHERE m.quote_item_id=i.id) THEN i.id END AS shipment_quote_id
      ${base} JOIN quotes p ON p.item_id=i.id AND p.deleted_batch_id IS NULL
      LEFT JOIN item_cargo_text raw ON raw.item_id=i.id
      WHERE ${scope} AND ( ? OR (q.owner=? AND ?)) ORDER BY p.archived_at DESC,p.id DESC LIMIT 6`,
      ...values, Number(allQuotes), user.id, Number(has(user, 'ownInquiries')))
      .map(({ customer_phone, original_customer_phone, ...q }) => ({
        ...q, product: customerPhoneRedactor(customer_phone, original_customer_phone)(q.product),
      }));
    const ai = has(user, 'serviceStats') ? db.get(`SELECT count(*) AS requests,
      count(*) FILTER (WHERE s.status='ok') AS generated, count(*) FILTER (WHERE s.status='failed') AS failed,
      count(s.adopted_at) AS adopted, count(s.ignored_at) AS ignored,
      count(*) FILTER (WHERE s.modified=1) AS modified FROM service_suggestions s
      JOIN service_clients c ON c.id=s.client_id WHERE ${scope} AND s.created_at>=?`,
      ...values, new Date(timestamp - 30 * 86400000).toISOString()) : undefined;
    return { stages, counts, tasks, total, page, limit, amounts, quotes, ai, now: at };
  }

  return { client, list, create, update, task, cancelPending, linkable, attachInquiry, link, business, detail, dashboard };
}
