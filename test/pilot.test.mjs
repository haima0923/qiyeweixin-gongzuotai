import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, startApp, inquiryForm } from './support.mjs';
import { createService, grantAdminPilot, serviceEmployee } from '../server/service.mjs';
import { createClients } from '../server/service-clients.mjs';
import { createServiceNotices } from '../server/service-notices.mjs';
import { roleSettings } from '../server/permissions.mjs';
import { openStore } from '../server/store.mjs';
import { createToolbar } from '../server/service-toolbar.mjs';
import { createWeCom } from '../server/integrations.mjs';

const appUrl='https://example.invalid';
const when = d => new Date(d).toISOString();
const serviceKeys = user => user.permissions.filter(k=>k.startsWith('service'));
const baseKeys = user => user.permissions.filter(k=>!k.startsWith('service'));

test('超管试用只追加超管客服权限，保存的岗位、本人撤权和原业务权限照旧', async t => {
  const f=fixture(t);
  const { db, domain, employee }=f;
  for (const role of ['admin','sales']) {
    db.run('INSERT INTO role_permissions(role,permissions,revision) VALUES (?,?,?)',role,
      JSON.stringify(['ownOrders','readNotices','viewEmployees','receiveWecomNotices']),7);
  }
  const before=roleSettings(db);
  const nonadminRow=db.get("SELECT * FROM role_permissions WHERE role='sales'");
  const make=mode=>createService({db,domain,demo:false,appUrl,
    wecom:{enabled:false},env:{ SERVICE_ACCESS:mode,SERVICE_GRANT_ADMIN:'1' },appKey:'pilot-unit-test',rate(){}});
  assert.equal(make('typo').mode,'off');
  assert.equal(serviceKeys(roleSettings(db).admin).length,0);
  const service=make('admin');
  assert.equal(grantAdminPilot(db),false);
  const after=roleSettings(db);
  assert.equal(after.admin.revision,8);
  assert.equal(serviceKeys(after.admin).length,10);
  assert.deepEqual(baseKeys(before.admin),baseKeys(after.admin));
  assert.deepEqual(db.get("SELECT * FROM role_permissions WHERE role='sales'"),nonadminRow);
  db.run("UPDATE employees SET permission_overrides=? WHERE id='demo-quote'",JSON.stringify({serviceAI:'allow',serviceAll:'allow'}));
  const admin=employee('admin');
  const reader=user=>serviceEmployee(user,service.mode);
  for (const role of ['sales','sales-2','executive','warehouse','quote']) {
    const person=employee(role);
    assert.deepEqual(serviceKeys(reader(person)),[]);
    assert.deepEqual(baseKeys(reader(person)),baseKeys(person));
    assert.equal(service.summary(reader(person)),undefined);
    await assert.rejects(service.api('GET',new URL('/api/service/clients',appUrl),()=>person),{status:403});
  }
  assert.equal(serviceKeys(serviceEmployee(admin,'off')).length,0);
  assert.equal(serviceKeys(reader(admin)).length,10);
  assert.deepEqual(service.clients.list(admin,new URLSearchParams()).assignable.map(c=>c.id),[admin.id]);
  assert.throws(()=>service.clients.create(admin,{name:'测试移交',owner:f.quote.id}),{status:400});
  const {id}=service.clients.create(admin,{name:'超管客户'});
  assert.throws(()=>service.clients.update(admin,id,{revision:1,owner:f.exec.id}),{status:400});
  db.run("UPDATE employees SET permission_overrides=? WHERE id='demo-admin'",JSON.stringify({serviceAI:'deny'}));
  assert.ok(!serviceKeys(reader(employee('admin'))).includes('serviceAI'));
  db.run("UPDATE role_permissions SET permissions='[]' WHERE role='admin'");
  make('admin');
  assert.deepEqual(serviceKeys(roleSettings(db).admin),[]);
});

function notices(t,options={},scope=user=>user) {
  const f=fixture(t);
  const clients=createClients(f.db,f.domain);
  const sent=[];
  const wecom={ enabled:true,send:async (...args)=>sent.push(args) };
  const reminders=createServiceNotices(f.db,wecom,{SERVICE_WECOM_NOTICES:'1', ...options},appUrl,scope);
  const id=clients.create(f.sales,{ name:'不可放到企微内容中的称呼' }).id;
  const at=Date.now();
  const createTask=()=>clients.task(f.sales,id,{due_at:when(at),note:'客户电话和内部备注'}).id;
  return {...f,clients,sent,reminders,wecom,id,at,createTask};
}

test('到期、逾期与指定主管各一次，站内已读独立，卡片不暴露姓名和备注',async t=>{
  const {db,admin,sales,other,reminders,sent,id,at,createTask,clients}=notices(t,{
    SERVICE_OVERDUE_HOURS:'2',SERVICE_SUPERVISOR_HOURS:'5',SERVICE_SUPERVISORS:'demo-admin,demo-sales-2,demo-admin' });
  const task=createTask();
  const original=db.get('SELECT count(*) n FROM inquiries').n;
  assert.equal(reminders.schedule(at-1),0);
  assert.equal(reminders.schedule(at),1);
  assert.equal(reminders.schedule(at),0);
  assert.equal(reminders.inbox(sales).unread,1);
  assert.equal(reminders.inbox(other).unread,0);
  reminders.markRead(sales);
  assert.equal(reminders.inbox(sales).unread,0);
  await Promise.all([reminders.flush(at),reminders.flush(at)]);
  assert.equal(sent.length,1);
  assert.equal(sent[0][0],sales.id);
  assert.equal(sent[0][1].client_id,id);
  assert.doesNotMatch(JSON.stringify(sent),/称呼|电话|备注/);
  assert.equal(clients.dashboard(admin).tasks[0].delivery,'sent');
  assert.equal(reminders.schedule(at+7200000),1);
  await reminders.flush(at+7200000);
  assert.equal(reminders.schedule(at+18000000),1);
  await reminders.flush(at+18000000);
  assert.deepEqual(sent.map(row=>row[0]),[sales.id,sales.id,admin.id]);
  assert.equal(reminders.inbox(admin).unread,1);
  assert.equal(reminders.schedule(at+30000000),0);
  clients.task(sales,id,{revision:1,status:'done',result:'已反馈'},task);
  assert.equal(reminders.inbox(admin).unread,0);
  assert.equal(reminders.inbox(sales).items.length,0);
  assert.equal(db.get('SELECT count(*) n FROM inquiries').n,original);
  assert.equal(reminders.schedule(at+36000000),0);
});

test('改期再改回、移交、停用、撤权及超管试用均重新评估提醒对象',async t=>{
  const {db,sales,admin,other,reminders,sent,id,at,createTask,clients}=notices(t);
  const job=createTask();
  reminders.schedule(at);
  clients.task(sales,id,{revision:1,due_at:when(at+60000),note:'改期'},job);
  await reminders.flush(at);
  assert.equal(sent.length,0);
  clients.task(sales,id,{revision:2,due_at:when(at),note:'改回'},job);
  assert.equal(reminders.schedule(at),1);
  clients.update(admin,id,{ revision:clients.client(admin,id).revision,owner:other.id });
  assert.equal(reminders.schedule(at),1);
  await reminders.flush(at);
  assert.deepEqual(sent.map(item=>item[0]),[other.id]);
  assert.equal(reminders.inbox(sales).unread,0);
  for (const statement of ["permission_overrides='{\"serviceNotice\":\"deny\"}'","active=0"]) {
    clients.task(other,id,{due_at:when(at),note:'核对员工'});
    reminders.schedule(at);
    db.run('UPDATE employees SET '+statement+' WHERE id=?',other.id);
    await reminders.flush(at);
    db.run("UPDATE employees SET active=1,permission_overrides='{}' WHERE id=?",other.id);
    assert.equal(sent.length,1);
  }
  const pilot=notices(t,{},user=>serviceEmployee(user,'admin'));
  pilot.createTask();
  assert.equal(pilot.reminders.schedule(pilot.at),0);
  await pilot.reminders.flush(pilot.at);
  assert.equal(pilot.sent.length,0);
});

test('提醒重试退避最多五次，站内仍可查，逾期不补发两份旧消息',async t=>{
  const {wecom,db,sales,reminders,at,createTask}=notices(t);
  let attempts=0;
  wecom.send=async ()=>{attempts++;throw new Error('mock failure');};
  const task=createTask();
  reminders.schedule(at);
  for(const ms of [0,0,29999,30000,90000,210000,450000,1000000]){
    await reminders.flush(at+ms);
  }
  assert.equal(attempts,5);
  assert.equal(reminders.inbox(sales).unread,1);
  assert.equal(db.get('SELECT delivery FROM service_notices WHERE task_id=?',task).delivery,'failed');
  const late=notices(t,{SERVICE_OVERDUE_HOURS:'1'});
  late.createTask();
  late.reminders.schedule(late.at);
  late.reminders.schedule(late.at+3600000);
  await late.reminders.flush(late.at+3600000);
  assert.equal(late.sent.length,1);
  assert.equal(late.sent[0][1].title,'客户跟进已逾期');
});

test('单聊仅接受核实后的跟进人、固定签名地址和一次性关联，绑定不泄露外部联系人 ID',async t=>{
  const f=fixture(t), {db,sales,admin,other,domain}=f;
  const clients=createClients(db,domain);
  const env={SERVICE_WECOM_TOOLBAR:'1',WECOM_AGENT_ID:'100',WECOM_CORP_ID:'unit-corp'};
  const contact={ userId:'external-abc123',entry:'single_chat_tools' };
  const wecom={ enabled:true, signature:async(url,agent)=>({url,agent}),contactFor:async(user,id)=>
    user===sales.id && id===contact.userId ? {name:'外部客户',company:'虚构商行'} : null };
  const toolbar=createToolbar({db,clients,wecom,env,appKey:'test',appUrl});
  const url=appUrl+'/?toolbar=1';
  assert.deepEqual(await toolbar.sign(sales,{url,kind:'agent'}),{url,agent:true});
  await assert.rejects(toolbar.sign(sales,{url:url+'&redirect=test',kind:'corp'}),{status:400});
  await assert.rejects(toolbar.verify(sales,{...contact,entry:'group_chat_tools'},()=>sales),{status:400});
  await assert.rejects(toolbar.verify(other,contact,()=>other),{status:403});
  await assert.rejects(toolbar.verify(sales,contact,()=>other),{status:403});
  const proof=await toolbar.verify(sales,contact,()=>sales);
  assert.ok(proof.proof && !JSON.stringify(proof).includes(contact.userId));
  const {id}=clients.create(sales,{name:'客户甲'});
  const bind={proof:proof.proof,client_id:id,revision:1,action:'bind'};
  assert.throws(()=>toolbar.bind(other,bind),{status:409});
  assert.equal(toolbar.bind(sales,bind).id,id);
  assert.throws(()=>toolbar.bind(sales,bind),{status:409});
  assert.deepEqual(await toolbar.verify(sales,contact,()=>sales),{client_id:id});
  assert.doesNotMatch(JSON.stringify(clients.detail(sales,id)),/external-abc|external_hash/);
  assert.throws(()=>toolbar.unbind(sales,id,{revision:2}),{status:403});
  toolbar.unbind(admin,id,{revision:2});
  const second=await toolbar.verify(sales,contact,()=>sales);
  const fresh=toolbar.bind(sales,{proof:second.proof,action:'create',name:second.name,company:second.company});
  assert.notEqual(fresh.id,id);
  assert.equal(clients.client(sales,fresh.id).linked,1);
  assert.ok(!JSON.stringify(db.all('SELECT * FROM service_clients')).includes(contact.userId));
});

test('企微票据分开缓存、逐页核对跟进员工、消息深链与重复检查（模拟接口）',async t=>{
  const api=createWeCom({WECOM_CORP_ID:'test',WECOM_AGENT_ID:'100',WECOM_SECRET:'test'});
  const calls=[];
  const external_contact={external_userid:'external-test',name:'测试客户'};
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const path=new URL(url);
    calls.push([path.pathname,opts?.body && JSON.parse(opts.body)]);
    const data=path.pathname.endsWith('/gettoken')?{access_token:'test-token',expires_in:7200}:
      path.pathname.endsWith('/externalcontact/get')? (path.searchParams.has('cursor')?{
        external_contact,follow_user:[{userid:'employee-2',remark:'本人的备注'}]}:
        {external_contact,next_cursor:'next',follow_user:[{userid:'employee-1'}]})
      :path.pathname.endsWith('/message/send')?{}:{ticket:'local-test',expires_in:7200};
    return Response.json({errcode:0,...data});
  });
  const url=appUrl+'/?toolbar=1';
  const responses=await Promise.all([api.signature(url,true),api.signature(url,true),api.signature(url,false)]);
  assert.ok(responses.every(row=>row.signature.length===40 && row.nonceStr && row.timestamp));
  assert.equal(calls.filter(([path])=>path.endsWith('ticket/get')).length,1);
  assert.equal(calls.filter(([path])=>path.endsWith('get_jsapi_ticket')).length,1);
  assert.equal((await api.contactFor('employee-2','external-test')).name,'本人的备注');
  assert.equal(await api.contactFor('employee-3','external-test'),null);
  assert.equal(await api.contactFor('employee-2','external-other'),null);
  await api.send('employee-2',{title:'客户跟进',body:'提醒',kind:'service_followup',client_id:42},appUrl);
  const last=calls.at(-1)[1];
  assert.equal(last.touser,'employee-2');
  assert.equal(last.enable_duplicate_check,1);
  assert.equal(last.textcard.url,appUrl+'/?client=42');
  await assert.rejects(api.send('employee-2',{kind:'service_followup',client_id:-2},appUrl),/无效/);
});

test('HTTP 超管试用门禁覆盖导航、接口、原询价关联、跨来源写入和可选模块',async t=>{
  const {login,client,path}=await startApp(t,{DEMO_SERVICE_ACCESS:'admin',DEMO_SERVICE_SEED:'0'});
  const api='/api/service';
  const admin=await login('admin'), sales=await login('sales'), exec=await login('executive');
  assert.equal((await admin('/api/session')).serviceMode,'admin');
  assert.equal((await admin(api+'/status')).history,false);
  assert.ok((await admin(api+'/clients')).setupNeeded);
  for(const request of [sales,exec]){
    const session=await request('/api/session');
    assert.equal(session.serviceMode,undefined);
    assert.deepEqual(serviceKeys(session.employee),[]);
    assert.equal((await request('/api/dashboard')).service,undefined);
    await request(api+'/clients',undefined,403);
    await request(api+'/knowledge',undefined,403);
    await request(api+'/clients',{name:'任意'},403);
  }
  await admin(api+'/clients',{name:'不应创建'},403,'POST',{origin:'https://other.invalid'});
  assert.equal((await admin(api+'/clients')).total,0);
  const {id}=await admin(api+'/clients',{name:'演练客户'});
  await admin(api+'/knowledge/templates',{entries:[(await import('../public/service-templates.js')).templates[0]]});
  assert.equal((await admin(api+'/status')).setupNeeded,false);
  assert.equal((await admin(api+'/match',{client_id:id,question:'海运询价资料'})).items.length,1);
  const pathClient=api+'/clients/'+id;
  await admin(pathClient+'/archive',{},404);
  await admin(api+'/toolbar/config',undefined,503);
  await admin(pathClient+'/suggest',{question:'询价',defer:true},503);
  await admin(pathClient+'/tasks',{due_at:'bad',note:'错误日期'},400);
  await sales(pathClient,undefined,403);
  const read=sql=>{
    const db=openStore(path);
    try { return db.all(sql); } finally { db.close(); }
  };
  const before=read('SELECT count(*) n FROM inquiries')[0].n;
  const payload={service_client_id:id,customer_name:'演练客户',items:[{product:'货物'}]};
  await sales('/api/inquiries',inquiryForm(payload),404);
  assert.equal(read('SELECT count(*) n FROM inquiries')[0].n,before);
  const {inquiry_id}=await admin('/api/inquiries',inquiryForm(payload));
  assert.equal((await admin(pathClient)).items[0].inquiry_id,inquiry_id);
  assert.equal((await admin('/api/dashboard')).service.stages.new,1);
  const outside=client();
  await outside('/api/demo/login',{id:'demo-warehouse'});
  await outside(api+'/status',undefined,403);
  await outside('/api/customer/code',{phone:'13800000000'});
  await outside('/api/customer/verify',{phone:'13800000000',code:'246810'});
  await outside(pathClient,undefined,403);
  assert.equal(read('PRAGMA foreign_key_check').length,0);
});

test('正式环境入口不开放演示与客服匿名访问，关闭模式不影响原应用静态资源',async t=>{
  const {client}=await startApp(t,{SERVICE_ACCESS:'off'},false);
  const empty=client();
  await empty('/api/service/clients',undefined,401);
  await empty('/api/service/clients',{name:'任意'},401);
  await empty('/api/service/clients/1/suggestion-result',{handle:'任意'},401);
  assert.equal((await empty('/api/session')).serviceMode,undefined);
  for(const path of ['/','/customer','/app.js','/service.js','/service-composer.js','/service-toolbar.js',
    '/service-templates.js','/service.css','/wecom-sdk.js'])assert.ok((await empty(path)).length>50);
});

test('企微自测必须由超管确认，忽略前端指定的其他收件人，无写入客户或任务',async t=>{
  const {sales,admin,sent,reminders,db}=notices(t);
  assert.equal(reminders.canTest(sales),false);
  assert.equal(reminders.canTest(admin),true);
  let limited=0;
  function limit(key,max,seconds) {
    assert.equal(key,'service-notice-test:'+admin.id);
    assert.equal(max,1);
    assert.equal(seconds,1800);
    if (limited++) throw new Error('超出限制');
  }
  await assert.rejects(reminders.testSelf(sales,{confirm:true},limit),{status:403});
  await assert.rejects(reminders.testSelf(admin,{},limit),{status:400});
  await reminders.testSelf(admin,{confirm:true,recipient:sales.id},limit);
  await assert.rejects(reminders.testSelf(admin,{confirm:true},limit),/超出限制/);
  assert.equal(sent.length,1);
  assert.equal(sent[0][0],admin.id);
  assert.equal(sent[0][1].kind,'service_test');
  assert.equal(db.get('SELECT count(*) n FROM service_tasks').n,0);
  assert.equal(db.get('SELECT count(*) n FROM service_notices').n,0);
});
