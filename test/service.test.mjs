import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './support.mjs';
import { createClients } from '../server/service-clients.mjs';
import { createKnowledge } from '../server/service-knowledge.mjs';
import { seedServiceDemo } from '../server/service-demo.mjs';
import { openStore, seedDemo } from '../server/store.mjs';
import { roleSettings } from '../server/permissions.mjs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, copyFileSync } from 'node:fs';

function setup(t) {
  const f = fixture(t);
  const clients = createClients(f.db, f.domain);
  const knowledge = createKnowledge(f.db);
  const { id } = clients.create(f.sales, { name: '测试客户', company: '示例商行', products: '灯具、配件' });
  return { ...f, clients, knowledge, id };
}

test('同手机号不合并，业务员不能读取他人，管理层可以移交，个人拒绝生效', t => {
  const { db, clients, sales, other, warehouse, admin, exec, id, employee, domain } = setup(t);
  const phone = '13800000000';
  clients.update(sales, id, { revision: 1, phone });
  const second = clients.create(other, { name: '同名客户', phone, external_hash: 'bad' }).id;
  assert.equal(clients.client(other, second).linked, 0);
  assert.equal(clients.list(sales, new URLSearchParams()).total, 1);
  assert.equal(clients.list(exec, new URLSearchParams()).total, 2);
  assert.equal(clients.list(sales, new URLSearchParams('q=配件')).total, 1);
  assert.throws(() => clients.detail(other, id), { status: 404 });
  assert.throws(() => clients.detail(warehouse, id), { status: 404 });
  assert.throws(() => clients.update(sales, id, { revision: 2, owner: other.id }), { status: 403 });
  assert.throws(() => clients.update(exec, id, { revision: 1, owner: other.id }), { status: 409 });
  clients.task(sales, id, { due_at: new Date(0).toISOString(), note: '核对资料' });
  const client = clients.client(exec, id);
  clients.update(exec, id, { revision: client.revision, owner: other.id });
  assert.equal(clients.detail(other, id).tasks[0].owner, other.id);
  assert.throws(() => clients.detail(sales, id), { status: 404 });
  assert.equal(db.get('SELECT count(*) AS n FROM customers').n, 0);
  domain.updateEmployee(admin, other.id, { permissionOverrides: { serviceOwn: 'deny' } });
  assert.throws(() => clients.list(employee('sales-2'), new URLSearchParams()), { status: 403 });
});

test('关联失败回滚询价，整票只计一次，删除报价立即回退，已成交以订单为准，按币种汇总', t => {
  const { db, clients, sales, quote, admin, other, domain, id } = setup(t);
  const submit = (user, n) => domain.submit(user, { items: Array.from({ length: n }, () => ({ product: '灯具' })) },
    [], [], inquiry => clients.attachInquiry(user, id, inquiry));
  const previous = db.get('SELECT count(*) AS n FROM inquiries').n;
  assert.throws(() => submit(other, 2), { status: 404 });
  assert.equal(db.get('SELECT count(*) AS n FROM inquiries').n, previous);
  assert.throws(() => clients.update(sales, id, { revision: 1, stage: 'won' }), { status: 400 });
  const first = submit(sales, 2);
  domain.reviewShipment(quote, first.inquiry_id, { item_ids: first.item_ids, price: '108', currency: 'USD' });
  assert.equal(clients.client(sales, id).stage, 'quoted');
  assert.equal(clients.detail(sales, id).items.length, 1);
  assert.equal(clients.dashboard(sales).quotes.length, 1);
  domain.deleteQuotes(admin, { item_ids: [first.item_ids[1]], confirmation: '确认删除' });
  assert.equal(clients.client(sales, id).stage, 'new');
  assert.equal(clients.dashboard(sales).quotes.length, 0);
  for (const currency of ['CNY','USD','CNY']) {
    const group = submit(sales, 3);
    domain.reviewShipment(quote, group.inquiry_id, { item_ids: group.item_ids, price: '1000', currency });
    domain.advance(sales, group.item_ids[0], { stage: 'confirmed', deal_amount: '998.22', deal_currency: currency },
      { name: 'test.csv', bytes: Buffer.from('sku\nlamp') });
    domain.deleteQuotes(admin, { item_ids: [group.item_ids[0]], confirmation: '确认删除' });
  }
  const metrics = clients.dashboard(sales);
  assert.equal(metrics.stages.won, 1);
  assert.deepEqual(metrics.amounts.map(v => [v.currency,v.amount_minor]), [['CNY',199644],['USD',99822]]);
  assert.equal(clients.dashboard(other).amounts.length, 0);
  assert.throws(() => clients.update(sales, id, { revision: clients.client(sales, id).revision, stage: 'lost', lost_reason: '手误' }), { status: 409 });
});

test('已有询价须人工关联，只可关联同一负责人，解除不删除原始业务单据', t => {
  const { clients, sales, id, domain } = setup(t);
  assert.ok(clients.linkable(sales, id, new URLSearchParams('q=XQ-00004')).some(r => r.id === 4));
  assert.throws(() => clients.link(sales, id, { action: 'link', inquiry_id: 2, revision: 1 }), { status: 403 });
  clients.link(sales, id, { action: 'link', inquiry_id: 4, revision: 1 });
  assert.equal(clients.client(sales, id).stage, 'quoted');
  const next = clients.create(sales, { name: '新客户' });
  assert.throws(() => clients.link(sales, next.id, { action: 'link', inquiry_id: 4, revision: 1 }), { status: 409 });
  clients.link(sales, id, { action: 'unlink', inquiry_id: 4, revision: 2 });
  assert.equal(clients.client(sales, id).stage, 'new');
  assert.equal(domain.detail(sales, 4).item.status, 'quoted');
});

test('跟进改期、结果必填、逾期筛选、未成交原因与取消剩余待办', t => {
  const { clients, sales, other, id } = setup(t);
  const time = new Date(Date.now()-120000).toISOString();
  const task = clients.task(sales, id, { note: '联系客户', due_at: time });
  assert.equal(clients.dashboard(sales).counts.overdue, 1);
  assert.equal(clients.list(sales, new URLSearchParams('due=overdue')).items[0].id, id);
  assert.throws(() => clients.task(other, id, {}, task.id), { status: 404 });
  assert.throws(() => clients.task(sales, id, { status: 'done', revision: 1 }, task.id), { status: 400 });
  clients.task(sales, id, { note: '补发图片', due_at: time, revision: 1 }, task.id);
  assert.throws(() => clients.task(sales, id, { status: 'done', revision: 1, result: '已收到' }, task.id), { status: 409 });
  clients.task(sales, id, { status: 'done', revision: 2, result: '已收到' }, task.id);
  const pending = clients.task(sales, id, { due_at: time, note: '等待回复' });
  assert.throws(() => clients.update(sales, id, { stage: 'lost', revision: 2 }), { status: 400 });
  clients.update(sales, id, { stage: 'lost', revision: 2, lost_reason: '客户计划改变' });
  assert.equal(clients.dashboard(sales).counts.pending, 1);
  assert.throws(() => clients.cancelPending(sales, id, { tasks: [] }), { status: 409 });
  clients.cancelPending(sales, id, { tasks: [{ id: pending.id, revision: 1 }] });
  assert.equal(clients.dashboard(sales).counts.pending, 0);
  assert.equal(clients.detail(sales, id).tasks.find(r => r.id === task.id).result, '已收到');
});

test('知识只检索启用条目，保留版本且并发编辑时拒绝覆盖', t => {
  const { knowledge: k, admin, sales, warehouse } = setup(t);
  const input = { title: '海运询价', question: '如何询价', answer: '发品名和尺寸', limits: '不作承诺',
    product: '海运', keywords: '体积，询价，运费', enabled: true };
  assert.throws(() => k.save(sales, input), { status: 403 });
  assert.throws(() => k.list(warehouse, new URLSearchParams()), { status: 403 });
  const { id } = k.save(admin, input);
  assert.equal(k.match(sales, '请问运费要多少').length, 1);
  assert.equal(k.match(sales, '意大利的建筑史').length, 0);
  assert.equal(k.list(sales, new URLSearchParams('q=品名&product=海运')).total, 1);
  k.save(admin, { enabled: false, revision: 1 }, id);
  assert.throws(() => k.save(admin, { enabled: true, revision: 1 }, id), { status: 409 });
  assert.equal(k.match(sales, '询价').length, 0);
  assert.equal(k.list(sales, new URLSearchParams('enabled=0')).total, 0);
  assert.equal(k.history(admin, id, new URLSearchParams()).items.length, 2);
  assert.throws(() => k.history(sales, id, new URLSearchParams()), { status: 403 });
});

test('保留旧库记录及手调岗位，迁移可重入，演示数据不会重复生成', t => {
  const dir = mkdtempSync(join(tmpdir(),'barsan-upgrade-'));
  t.after(() => rmSync(dir, { recursive:true, force:true, maxRetries:3 }));
  const path = join(dir, 'demo.sqlite');
  let db = openStore(path);
  seedDemo(db);
  db.run("INSERT INTO role_permissions VALUES ('sales','[\"ownInquiries\"]',3)");
  db.run('PRAGMA user_version=2');
  db.close();
  copyFileSync(path, join(dir, 'copy.sqlite'));
  for (let i=0;i<2;i++) {
    db = openStore(path);
    assert.equal(db.get('PRAGMA user_version').user_version, 3);
    assert.deepEqual(roleSettings(db).sales.permissions, ['ownInquiries']);
    assert.equal(db.get('SELECT count(*) AS n FROM items').n, 16);
    assert.equal(db.get('SELECT count(*) AS n FROM service_clients').n, 0);
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
    db.close();
  }
  const f = fixture(t);
  const seed = () => seedServiceDemo(f.db, createClients(f.db, f.domain), createKnowledge(f.db));
  seed(); seed();
  assert.equal(f.db.get('SELECT count(*) AS n FROM service_clients').n, 8);
});
