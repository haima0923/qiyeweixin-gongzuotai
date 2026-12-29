import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, startApp, inquiryForm } from './support.mjs';

test('询价、附件、暂缓、整票报价、备案、成交、分批入仓、物流与短信查询', async t => {
  const { client, login } = await startApp(t);
  const sales = await login('sales'), other = await login('sales-2');
  const quote = await login('quote'), warehouse = await login('warehouse'), exec = await login('executive');
  const contents = '产品,数量\r\n五金,3\r\n';
  const form = inquiryForm({ customer_name: '测试客户', items: [{ product: '把手' }, { product: '合页' }] });
  form.append('attachment', new Blob([contents]), 'items.csv');
  const { inquiry_id: inquiry, item_ids: [id, member] } = await sales('/api/inquiries', form);
  const item = '/api/items/' + id;
  const fileId = (await quote(item)).files[0].id;
  assert.equal(await quote(item + '/files/' + fileId), contents);
  await other(item, undefined, 404);
  await sales(item + '/review', { action: 'quote' }, 403);
  assert.ok((await quote('/api/notifications')).items.some(n => n.inquiry_id === inquiry));
  await quote(item + '/review', { action: 'defer', reason: '核实重量' });
  await quote('/api/inquiries/' + inquiry + '/review', { item_ids: [id, member], price: '1299.90', currency: 'MAD' });
  assert.equal((await sales(item)).item.price_minor, 129990);
  assert.equal((await exec(item)).item.shipment_size, 2);
  assert.ok((await exec('/api/notifications')).items.some(n => n.item_id === id && n.kind === 'quote_archived'));
  const deal = new FormData();
  for (const [k,v] of Object.entries({ stage: 'confirmed', deal_amount: '1240.58', deal_currency: 'USD' })) deal.append(k, v);
  deal.append('product_list', new Blob([contents]), 'sale.csv');
  await sales('/api/items/' + member + '/progress', deal, 409);
  await sales(item + '/progress', deal);
  assert.equal((await exec(item)).deal.amount_minor, 124058);
  assert.equal(await warehouse(item + '/product-list'), contents);
  await warehouse(item + '/progress', { stage: 'warehouse_submitted', note: '清单已核对' });
  const batch = { request_id: '1'.repeat(32), previous_batch_id: 0, quantity: '1 件', warehouse_verified: '1', is_final: '0' };
  await warehouse(item + '/intake', batch);
  await warehouse(item + '/intake', batch);
  const { batches } = await warehouse(item);
  assert.equal(batches.length, 1);
  await warehouse(item + '/intake', { ...batch, request_id: '2'.repeat(32), previous_batch_id: batches[0].id, is_final: '1' });
  const { tracking } = (await sales(item)).item;
  assert.match(tracking, /^BS-/);
  await sales(item + '/progress', { stage: 'in_transit', note: '已离仓' });
  const customer = client();
  const phone = '13800000000';
  await customer('/api/customer/tracking', { tracking }, 401);
  await customer('/api/customer/code', { phone });
  await customer('/api/customer/verify', { phone, code: '246810' });
  const result = await customer('/api/customer/tracking', { tracking });
  assert.equal(result.status, 'in_transit');
  assert.ok(!('deal' in result));
  await customer('/api/dashboard', undefined, 401);
  await customer('/api/logout', { kind: 'customer' });
  await customer('/api/customer/tracking', { tracking }, 401);
});

test('客户与员工会话分离、来源检查、个人覆盖、停用失效、超管保护', async t => {
  const { login } = await startApp(t);
  const sales = await login('sales'), admin = await login('admin');
  await sales('/api/logout', { kind: 'employee' }, 403, 'POST', { origin: 'https://invalid.example' });
  await sales('/api/employees', undefined, 403);
  await admin('/api/employees/demo-admin', { active: false }, 409, 'PUT');
  await admin('/api/employees/demo-admin', { permissionOverrides: { configureRoles: 'deny' } }, 400, 'PUT');
  await admin('/api/employees/demo-sales', { permissionOverrides: { createInquiry: 'deny' } }, 200, 'PUT');
  await sales('/api/inquiries', {}, 403);
  await admin('/api/employees/demo-sales', { active: false }, 200, 'PUT');
  await sales('/api/dashboard', undefined, 401);
  await sales('/api/demo/login', { id: 'demo-sales' }, 403);
  await admin('/api/logout', { kind: 'employee' });
  assert.equal((await admin('/api/session')).employee, null);
});

test('正式模式禁用演示登录，无企微配置时明确失败', async t => {
  const { client } = await startApp(t, {}, false);
  const api = client();
  assert.equal((await api('/api/session')).demo, false);
  await api('/api/demo/login', { id: 'demo-admin' }, 404);
  await api('/auth/wecom', undefined, 503);
});

test('单项报价、计价单位、删除后禁止成交与删除批次', t => {
  const { sales, quote, admin, domain } = fixture(t);
  const [id] = domain.submit(sales, { items: [{ product: '地毯' }] }).item_ids;
  domain.review(quote, id, { action: 'quote', price: '4.30', price_unit: 'kg', currency: 'CNY' });
  assert.equal(domain.detail(sales, id).item.price_unit, 'kg');
  domain.deleteQuotes(admin, { item_ids: [id], confirmation: '确认删除' });
  assert.equal(domain.detail(sales, id).item.status, 'quote_deleted');
  assert.throws(() => domain.advance(sales, id, { stage: 'confirmed' }), { status: 409 });
  assert.equal(domain.quoteDeletionLog(admin, new URLSearchParams()).total, 1);
});
