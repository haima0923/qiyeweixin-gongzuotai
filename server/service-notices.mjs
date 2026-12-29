import { assert, HttpError } from './domain.mjs';
import { employeeView, hasPermission as has, roleSettings } from './permissions.mjs';
import { canReadClient, staffById } from './service-clients.mjs';

function delay(value) {
  const hours = Number(value);
  return Number.isFinite(hours) && hours >= 1 && hours <= 720 ? hours * 3600000 : 0;
}
const notices = `FROM service_notices n JOIN service_tasks t ON t.id=n.task_id
  JOIN service_clients c ON t.client_id=c.id`;
const active = `t.status='pending' AND n.due_at=t.due_at AND n.delivery<>'cancelled'
  AND ((n.kind='supervisor' AND n.recipient<>c.owner) OR (n.kind<>'supervisor' AND n.recipient=c.owner))`;
const title = { due: '客户跟进到期', overdue: '客户跟进已逾期', supervisor: '团队跟进超时' };
function card(row) {
  return { title: title[row.kind], kind: 'service_followup', client_id: row.client_id,
    body: '跟进任务 #' + row.task_id + ' · ' + (row.kind === 'supervisor' ? '请协助负责人处理逾期任务。' : '请查看客户档案并填写跟进结果。') };
}

export function createServiceNotices(db, wecom, env, appUrl, scopeUser = user => user) {
  const enabled = wecom.enabled && env.SERVICE_WECOM_NOTICES === '1';
  const overdue = delay(env.SERVICE_OVERDUE_HOURS);
  const escalate = delay(env.SERVICE_SUPERVISOR_HOURS);
  const supervisors = [...new Set((env.SERVICE_SUPERVISORS || '').split(',').map(v => v.trim()).filter(Boolean))];
  const allowed = (user, task, kind) => user?.active && canReadClient(user, task) &&
    (kind === 'supervisor' ? has(user, 'serviceAll') && supervisors.includes(user.id) && escalate && task.owner !== user.id
      : task.owner === user.id && (kind === 'due' || overdue));
  const deliver = user => enabled && has(user, 'serviceNotice') && has(user, 'receiveWecomNotices');

  const canTest = user => Boolean(user?.active && user.roles.includes('admin') && deliver(user) &&
    (has(user,'serviceAll') || has(user,'serviceOwn')));
  async function testSelf(user, input, rate) {
    assert(canTest(user), 403, '当前账号未开放企微跟进提醒测试');
    assert(input.confirm === true, 400, '请确认仅给本人发送一条测试提醒');
    rate('service-notice-test:' + user.id, 1, 1800);
    try {
      await wecom.send(user.id, { kind:'service_test',title:'跟进提醒测试',
        body:'这是你在巴森报价系统中发起的测试，无需处理。点击可回到 AI 接待。' }, appUrl);
      return { accepted:true };
    } catch { throw new HttpError(502, '企微暂未确认受理，请检查应用可见范围和接口配置。系统不会自动重发测试消息'); }
  }
  function schedule(at = Date.now()) {
    const time = new Date(at).toISOString();
    const settings = roleSettings(db);
    const people = new Map();
    function person(id) {
      if (!people.has(id)) {
        const row = db.get('SELECT * FROM employees WHERE id=? AND active=1', id);
        people.set(id, row && scopeUser(employeeView(row, settings)));
      }
      return people.get(id);
    }
    return db.transaction(() => {
      let count = 0;
      function enqueue(task, id, kind) {
        const user = person(id);
        if (!allowed(user, task, kind) || (!has(user, 'readNotices') && !deliver(user))) return;
        const delivery = deliver(user) ? 'queued' : 'disabled';
        const existing = db.get(`SELECT id,delivery,attempts FROM service_notices
          WHERE task_id=? AND due_at=? AND recipient=? AND kind=?`, task.id, task.due_at, id, kind);
        if (!existing) {
          count += db.run(`INSERT INTO service_notices (task_id,recipient,due_at,kind,created_at,delivery)
            VALUES(?,?,?,?,?,?)`, task.id, id, task.due_at, kind, time, delivery).changes;
        } else if (existing.delivery === 'cancelled' && !existing.attempts) {
          // 计划改期后再改回原时间，只恢复从未尝试发送的提醒。
          count += db.run(`UPDATE service_notices SET delivery=?,created_at=?,read_at=NULL,retry_at=0
            WHERE id=?`, delivery, time, existing.id).changes;
        }
      }
      const rows = db.all(`SELECT t.id,t.owner,t.due_at FROM service_tasks t
        WHERE t.status='pending' AND t.due_at<=? ORDER BY t.due_at,t.id`, time);
      for (const task of rows) {
        const age = at - Date.parse(task.due_at);
        // 停机恢复时只入队当前应发送的一条，避免一次补发多份提醒。
        const late = overdue && age >= overdue;
        if (late) {
          db.run(`UPDATE service_notices SET delivery='cancelled',read_at=COALESCE(read_at,?)
            WHERE task_id=? AND recipient=? AND kind='due' AND delivery='queued'`, time,task.id,task.owner);
        }
        enqueue(task, task.owner, late ? 'overdue' : 'due');
        if (escalate && age >= escalate) for (const id of supervisors) enqueue(task, id, 'supervisor');
      }
      return count;
    });
  }

  function inbox(user) {
    const own = has(user, 'serviceOwn') || has(user, 'serviceAll');
    if (!own || !has(user, 'readNotices')) return { items: [], unread: 0 };
    const supervisor = Number(has(user, 'serviceAll') && supervisors.includes(user.id) && Boolean(escalate));
    const scope = `${notices} WHERE n.recipient=? AND ${active} AND (n.kind<>'supervisor' OR ?)`;
    const params = [user.id, supervisor];
    const unread = db.get(`SELECT count(*) AS n ${scope} AND n.read_at IS NULL`, ...params).n;
    const items = db.all(`SELECT n.id,n.kind,n.task_id,t.client_id,n.created_at,n.read_at ${scope}
      ORDER BY n.id DESC LIMIT 60`, ...params).map(r => ({
        ...card(r), id: 'follow-' + r.id, created_at: r.created_at, read_at: r.read_at,
      }));
    return { items, unread };
  }
  function markRead(user) {
    if (!has(user,'serviceOwn') && !has(user,'serviceAll')) return;
    db.run('UPDATE service_notices SET read_at=? WHERE recipient=? AND read_at IS NULL', new Date().toISOString(), user.id);
  }

  let busy = false;
  async function flush(at = Date.now()) {
    if (busy || !enabled) return;
    busy = true;
    try {
      const queue = db.all(`SELECT id FROM service_notices WHERE delivery IN ('queued','sending')
        AND retry_at<=? ORDER BY id LIMIT 20`, at);
      for (const { id } of queue) {
        const row = db.transaction(() => {
          const item = db.get(`SELECT n.*,t.owner,t.client_id ${notices} WHERE n.id=? AND ${active}
            AND n.delivery IN ('queued','sending') AND n.retry_at<=?`, id, at);
          const user = item && scopeUser(staffById(db, item.recipient));
          if (!item || !allowed(user, item, item.kind) || !deliver(user)) {
            db.run(`UPDATE service_notices SET delivery='cancelled' WHERE id=? AND delivery IN ('queued','sending') AND retry_at<=?`, id, at);
            return;
          }
          if (item.attempts >= 5) {
            db.run("UPDATE service_notices SET delivery='failed' WHERE id=?", id);
            return;
          }
          // 发送前持有短期租约，进程中断后允许恢复。企微接口同时启用内容去重。
          db.run("UPDATE service_notices SET delivery='sending',attempts=attempts+1,retry_at=? WHERE id=?", at + 90000, id);
          return item;
        });
        if (!row) continue;
        try {
          await wecom.send(row.recipient, card(row), appUrl);
          db.run("UPDATE service_notices SET delivery='sent' WHERE id=? AND delivery='sending'", id);
        } catch {
          db.run(`UPDATE service_notices SET delivery=CASE WHEN attempts>=5 THEN 'failed' ELSE 'queued' END,
            retry_at=? WHERE id=? AND delivery='sending'`, at + 30000 * 2 ** row.attempts, id);
          console.warn('企微跟进通知未送达，记录号', id);
        }
      }
    } finally { busy = false; }
  }
  async function tick() {
    schedule();
    await flush();
  }
  return { enabled, schedule, flush, tick, inbox, markRead, canTest, testSelf };
}
