import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
import { fixture, startApp } from './support.mjs';
import { DatabaseSync } from 'node:sqlite';
import {createService} from '../server/service.mjs';
import {createWeCom} from '../server/integrations.mjs';
import {diagnose} from '../deploy/check-toolbar.mjs';
import {currentContact,sendConfirmedText} from '../public/service-toolbar.js';
import {createServiceDesk} from '../public/service.js';

// 无实际企微凭据、网络访问或客户数据。只模拟原生 JSBridge 和上游 API，执行随包 SDK 与项目模块。
test('单聊桌面版在本地加载随包企微 SDK，从入口环境到服务端关联验证', async t=>{
  const {db,domain,admin,sales}=fixture(t);
  const appUrl='https://example.invalid';
  const url=new URL(appUrl+'/?toolbar=1#start');
  const env={WECOM_CORP_ID:'test-corp',WECOM_AGENT_ID:'1234',WECOM_SECRET:'simulated',
    SERVICE_WECOM_TOOLBAR:'1',SERVICE_ACCESS:'admin'};
  let contact='wmExample001',entry='single_chat_tools',user=admin, grant=true, follow=true;
  const native=[], calls=[],routes=[], deliveries=[];
  const bridge={invoke(method,params,callback){
    native.push(method);
    if (method==='sendChatMessage') deliveries.push([params.msgtype,params.text,params.enterChat]);
    if(method==='agentConfig'){
      assert.equal(params.agentid,env.WECOM_AGENT_ID);
      assert.equal(params.corpid,env.WECOM_CORP_ID);
      assert.deepEqual(params.jsApiList,['getContext','getCurExternalContact','sendChatMessage']);
      assert.ok(params.signature && params.timestamp && params.nonceStr);
    }
    const response={err_msg:method+':ok'};
    if(method==='getContext')response.entry=entry;
    if(method==='getCurExternalContact')response.userId=contact;
    callback(response);
  },on(){}};
  const mocks={window:{WeixinJSBridge:bridge,location:url},document:{title:'模拟单聊',addEventListener(){}},
    navigator:{userAgent:'Windows wxwork/4.1.35',platform:'Win32'},location:url};
  for(const [k,v] of Object.entries(mocks)){
    const original=Object.getOwnPropertyDescriptor(globalThis,k);
    Object.defineProperty(globalThis,k,{value:v,configurable:true});
    t.after(()=>original?Object.defineProperty(globalThis,k,original):Reflect.deleteProperty(globalThis,k));
  }
  const sdkURL=new URL('../node_modules/@wecom/jssdk/dist/wecom.prod.js',import.meta.url).href;
  const hooks=registerHooks({resolve(specifier,ctx,next){
    if(specifier==='/wecom-sdk.js')return {url:sdkURL,format:'module',shortCircuit:true};
    return next(specifier,ctx);
  }, load(specifier,ctx,next){
    if(specifier===sdkURL)return {source:readFileSync(new URL(sdkURL)),format:'module',shortCircuit:true};
    return next(specifier,ctx);
  }});
  t.after(()=>hooks.deregister());
  t.mock.method(globalThis,'fetch',async (u,opts)=>{
    const {pathname,searchParams}=new URL(u);
    assert.equal(opts?.body,undefined);
    calls.push(pathname);
    if(pathname.endsWith('/gettoken'))return Response.json({access_token:'sim',errcode:0});
    if(pathname.endsWith('/ticket/get'))return Response.json({ticket:'sim',errcode:0});
    if(pathname.endsWith('/externalcontact/get')){
      if(!grant) return Response.json({errcode:48002});
      assert.equal(searchParams.get('external_userid'),contact);
      return Response.json({errcode:0,external_contact:{external_userid:contact,name:'客户甲',corp_name:'演练'},
         follow_user:[{userid:follow?admin.id:sales.id,remark:'A',description:'内部信息',remark_mobiles:['123456789']}]});
    }
    throw new Error('未预期的出站调用');
  });
  const service=createService({db,domain,wecom:createWeCom(env),appUrl,env,demo:false,appKey:'isolated-fixture',rate(){}});
  const api=(path,data)=>{
    routes.push(path);
    return service.api(data?'POST':'GET',new URL('/api'+path,appUrl),()=>user,async()=>data);
  };
  user=sales;
  await assert.rejects(currentContact(api),{status:403});
  assert.equal(calls.length,0);
  user=admin;
  const first=await currentContact(api);
  assert.ok(first.proof && first.name==='客户甲' && first.proofKey===contact);
  assert.equal(first.nameSource,'display');
  assert.equal(first.company,'演练');
  assert.equal(first.companySource,'short');
  assert.equal(first.alternateName,'A');
  assert.equal(first.alternateSource,'remark');
  assert.doesNotMatch(JSON.stringify(first),/内部信息|123456789/);
  const made=await api('/service/toolbar/bind',{proof:first.proof,action:'create',name:first.name,company:first.company});
  const known=await currentContact(api);
  assert.equal(known.client_id,made.id);
  contact='wmExample002';
  const second=await currentContact(api);
  assert.notEqual(second.proofKey,known.proofKey);
  assert.ok(second.proof && !second.client_id);
  entry='group_chat_tools';
  const count=calls.length;
  await assert.rejects(currentContact(api),/单聊工具栏/);
  assert.equal(calls.length,count);
  entry='single_chat_tools';grant=false;
  await assert.rejects(currentContact(api),{status:502,message:/48002/});
  grant=true;follow=false;
  await assert.rejects(currentContact(api),{status:403});
  const contactCalls=calls.filter(s=>s.endsWith('/externalcontact/get')).length;
  assert.equal(contactCalls,5);
  assert.equal(db.get('SELECT count(*) AS n FROM service_clients').n,1);
  assert.equal(native.filter(m=>m==='getContext').length,6);
  assert.equal(native.filter(m=>m==='getCurExternalContact').length,5);
  assert.ok(!native.includes('sendChatMessage'));
  assert.equal(routes.filter(s=>s.endsWith('/bind')).length,1);
  follow=true;
  const state={page:'assistant',session:{employee:admin}};
  const ui={api,state,render(){},can:key=>admin.permissions.includes(key),
    app:{addEventListener(){}},dialog:{addEventListener(){},contains(){return false}},
    isInquiryPage:()=>false,openInquiryPage(){throw Error('禁止跨客户操作')},
    async navigate(page,params){
      state.page=page;
      desk.enter(page,params);
      state.result=await desk.load();
    }};
  const desk=createServiceDesk(ui);
  contact='wmExample001';
  await desk.identify();
  assert.equal(state.result.client.id,made.id);
  await desk.confirmInquiry(made.id);
  contact='wmExample002';
  await assert.rejects(desk.confirmInquiry(made.id),/不一致/);
  for(const op of ['copy-reply','generate','inquiry','source','search-knowledge','record']){
    await assert.rejects(desk.click({op},{}),/会话已变化/);
  }
  await desk.identify();
  assert.equal(state.result.toolbar,true);
  assert.equal(state.result.client,undefined);
  contact='wmExample001';
  await assert.rejects(desk.confirmInquiry(made.id),/不一致/);
  await assert.rejects(desk.submit({dataset:{op:'contact'}},new Map([['name','客户乙']])),/会话已变化/);
  assert.equal(db.get('SELECT count(*) AS n FROM service_clients').n,1);
  assert.ok(!native.includes('sendChatMessage'));
  assert.equal(routes.filter(s=>s.endsWith('/bind')).length,1);
  await assert.rejects(sendConfirmedText(api,second.proofKey,'不应发出',()=>true),/已变化/);
  await assert.rejects(sendConfirmedText(api,contact,'不应发出',()=>false),/已变化/);
  assert.equal(deliveries.length,0);
  await sendConfirmedText(api,contact,'模拟环境中的已编辑内容',()=>true);
  assert.deepEqual(deliveries,[['text',{content:'模拟环境中的已编辑内容'},true]]);
});

test('单聊资料优先用本人备注，忽略空白备注，企业全称优先于简称', async t => {
  const wecom=createWeCom({WECOM_CORP_ID:'mock',WECOM_AGENT_ID:'123',WECOM_SECRET:'mock'});
  const id='wmExample001';
  const external_contact={external_userid:id,type:2,name:'  外部联系人  ',corp_full_name:'示例有限公司',corp_name:'示例'};
  const staff={userid:'tester',remark:' 自己的备注 ',remark_corp_name:' 自己的公司备注 ',
    description:'内部笔记',remark_mobiles:['123456789']};
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.pathname.endsWith('/gettoken')) return Response.json({access_token:'sim'});
    assert.equal(url.pathname,'/cgi-bin/externalcontact/get');
    return Response.json({errcode:0,external_contact,follow_user:[
      {userid:'other',remark:'他人备注',remark_corp_name:'他人公司'},staff]});
  });
  const read=()=>wecom.contactFor(staff.userid,id);
  assert.deepEqual(await read(),{name:'自己的备注',company:'自己的公司备注',nameSource:'remark',companySource:'remark',
    alternateName:'外部联系人',alternateSource:'display'});
  staff.remark=' ';
  staff.remark_corp_name=' \u200b\uFEFF　';
  assert.deepEqual(await read(),{name:'外部联系人',company:'示例有限公司',nameSource:'display',companySource:'full'});
  external_contact.corp_full_name='\n';
  staff.remark='\u200f\u200d\u2800\u3164';
  assert.deepEqual(await read(),{name:'外部联系人',company:'示例',nameSource:'display',companySource:'short'});
  external_contact.type=1;
  external_contact.corp_name='';
  external_contact.name='  مرحبا 👩‍💼  ';
  assert.deepEqual(await read(),{name:'مرحبا 👩‍💼',company:'',nameSource:'nickname',companySource:''});
  external_contact.name=' ';
  assert.deepEqual(await read(),{name:'',company:'',nameSource:'',companySource:''});
  external_contact.name='x'.repeat(79)+'🚚';
  assert.equal((await read()).name,'x'.repeat(79));
  external_contact.name='A';
  assert.equal((await read()).name,'A');
  assert.equal(await wecom.contactFor('stranger',id),null);
});

test('单聊短代号、标点和有效备注分别处理，昵称和本人的有效备注可独立选择',async t=>{
  const wecom=createWeCom({WECOM_CORP_ID:'mock',WECOM_AGENT_ID:'123',WECOM_SECRET:'mock'});
  const customer={external_userid:'wmTest003',name:'虚构昵称',type:1};
  const staff={userid:'tester',remark_corp_name:'***'};
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.pathname.endsWith('/gettoken'))return Response.json({access_token:'sim'});
    assert.equal(url.pathname,'/cgi-bin/externalcontact/get');
    return Response.json({errcode:0,external_contact:customer,follow_user:[staff]});
  });
  const resolve=async remark=>{
    staff.remark=remark;
    return wecom.contactFor(staff.userid,customer.external_userid);
  };
  const first={name:'虚构昵称',nameSource:'nickname',company:'',companySource:''};
  for(const symbol of ['.','*','-','/','--','＿','。','*\u200b*','~']) assert.deepEqual(await resolve(symbol),first);
  assert.deepEqual(await resolve(customer.name),{...first,nameSource:'remark'});
  for(const code of ['A','0','9']) assert.deepEqual(await resolve(code),{...first,alternateName:code,alternateSource:'remark'});
  for(const label of ['林','Mina','李先生','🦋']) assert.deepEqual(await resolve(label),{...first,name:label,
    nameSource:'remark',alternateName:customer.name,alternateSource:'nickname'});
  customer.name='.';
  assert.equal((await resolve('A')).name,'A');
  assert.equal((await resolve('*')).name,'');
});

test('无有效称呼时仅经本人明确选择按台账编号建档，重复关联和跨人使用均被拒绝',async t=>{
  const {db,domain,admin}=fixture(t);
  let name='';
  const wecom={enabled:true,contactFor:async()=>({name,company:''})};
  const service=createService({db,domain,env:pilot,wecom,demo:false,appKey:'fixture-only',
    appUrl:'https://example.invalid',rate(){}});
  const send=(path,data)=>service.api('POST',new URL('/api/service/'+path,'https://example.invalid'),()=>admin,async()=>data);
  const resolve=()=>send('toolbar/resolve',{entry:'single_chat_tools',userId:'wmPrivateTest001'});
  const bind=proof=>send('toolbar/bind',{action:'numbered',proof,company:'虚构贸易'});
  await assert.rejects(send('clients',{name:'',numbered:true}),{status:400});
  name='已有昵称';
  await assert.rejects(bind((await resolve()).proof),{status:409});
  name='';
  const {proof}=await resolve(),second=await resolve();
  await assert.rejects(service.api('POST',new URL('/api/service/toolbar/bind','https://example.invalid'),
    ()=>({...admin,id:'other-admin'}),async()=>({action:'numbered',proof})),{status:409});
  await assert.rejects(send('toolbar/bind',{action:'create',name:'',proof}),{status:400});
  await assert.rejects(send('toolbar/bind',{action:'numbered',name:'已填入称呼',proof}),{status:409});
  assert.equal(db.get('SELECT count(*) AS n FROM service_clients').n,0);
  const {id}=await bind(proof);
  const profile=db.get('SELECT * FROM service_clients WHERE id=?',id);
  assert.equal(profile.name,'未命名客户 #'+id);
  assert.equal(profile.company,'虚构贸易');
  assert.equal(profile.owner,admin.id);
  assert.doesNotMatch(JSON.stringify(profile),/wmPrivateTest001/);
  await assert.rejects(bind(proof),{status:409});
  await assert.rejects(bind(second.proof),{status:409});
  assert.deepEqual(await resolve(),{client_id:id});
  assert.equal(db.get('SELECT count(*) AS n FROM service_clients').n,1);
});

const pilot = {
  WECOM_CORP_ID:'example-corp', WECOM_AGENT_ID:'1000001', WECOM_SECRET:'mock-demo'.repeat(4),
  SERVICE_ACCESS:'admin', SERVICE_WECOM_TOOLBAR:'1',
};

test('共用原应用授权，侧栏仅允许已有超管登录，其他员工只可从工作台登录',async t=>{
  // 在子进程拦截所有上游请求，只返回测试身份。登录、state、回跳与 HTTP 会话均走真实项目代码。
  const stub=() => {
    globalThis.fetch=async input=>{
      const {pathname,searchParams}=new URL(input);
      if (pathname.endsWith('/gettoken')) {
        return Response.json({access_token:'main'});
      }
      if (pathname.endsWith('/auth/getuserinfo')) {
        const [source,userid]=searchParams.get('code').split('.');
        if(source!==searchParams.get('access_token')) return Response.json({errcode:40029});
        return Response.json({userid});
      }
      throw new Error('unexpected upstream call');
    };
  };
  let db;
  t.after(()=>db?.close());
  const {origin,path}=await startApp(t,{
    ...pilot, NODE_OPTIONS:'--import=data:text/javascript,'+encodeURIComponent('('+stub.toString()+')()'),
    WECOM_BOOTSTRAP_ADMINS:'simUnknown',
  },false);
  db=new DatabaseSync(path);
  const insert=db.prepare('INSERT INTO employees(id,name,roles,active,created_at) VALUES(?,?,?,?,?)');
  for(const [id,role,active] of [['simBoss','admin',1],['simInactive','admin',0],['simSales','sales',1]]) {
    insert.run(id,id,JSON.stringify([role]),active,new Date().toISOString());
  }
  const flow=async (id,viaToolbar,expected)=>{
    const url=origin+'/auth/wecom'+(viaToolbar?'?toolbar=1':'?assistant=1');
    const res=await fetch(url,{redirect:'manual'});
    assert.equal(res.status,303);
    const location=new URL(res.headers.get('location'));
    assert.equal(location.searchParams.get('agentid'),pilot.WECOM_AGENT_ID);
    const state=location.searchParams.get('state');
    const cookie=res.headers.get('set-cookie').split(';')[0];
    const callback=origin+'/auth/wecom/callback?state='+state+'&code=main.'+id;
    const finish=()=>fetch(callback,{headers:{cookie},redirect:'manual'});
    const next=await finish();
    assert.equal(next.headers.get('location'),expected);
    const result=next.headers.getSetCookie().find(line=>line.startsWith('bs_employee='));
    assert.equal(Boolean(result),!expected.includes('login='));
    if(result) {
      const session=await (await fetch(origin+'/api/session',{headers:{cookie:result.split(';')[0]}})).json();
      assert.equal(session.employee.id,id);
      assert.equal(session.serviceMode,id==='simBoss'?'admin':undefined);
    }
    const replay=await finish();
    assert.equal(replay.headers.get('location'),'/?login=expired');
  };
  await flow('simBoss',true,'/?toolbar=1');
  await flow('simSales',true,'/?login=toolbar');
  await flow('simInactive',true,'/?login=toolbar');
  await flow('simUnknown',true,'/?login=toolbar');
  assert.equal(db.prepare('SELECT count(*) AS n FROM employees').get().n,3);
  await flow('simSales',false,'/?assistant=1');
});

test('侧栏检查只核实超管覆盖情况，区分未授权与覆盖不全，不留身份或票据',async()=>{
  const env={...pilot,APP_URL:'https://example.invalid'};
  const staff={admins:[{id:'simBoss1'},{id:'simBoss2'}],others:0};
  const routes=[];
  let contact={errcode:48002};
  const upstream=async path=>{
    routes.push(path);
    const allowed={
      'gettoken':{access_token:'testToken'},
      'agent/get':{agentid:Number(env.WECOM_AGENT_ID),close:0,redirect_domain:'example.invalid',allow_partys:{partyid:[1]}},
      'externalcontact/get_follow_user_list':contact,
      'get_jsapi_ticket':{ticket:'testTicket'},
      'ticket/get':{ticket:'testTicket2'},
    };
    assert.ok(Object.hasOwn(allowed,path));
    return {errcode:0,...allowed[path]};
  };
  const missing=await diagnose(env,staff,upstream);
  assert.equal(missing.serverReady,false);
  assert.equal(missing.contactCode,48002);
  assert.equal(missing.tickets,true);
  contact={follow_user:['simBoss1','simStaff']};
  const partial=await diagnose(env,staff,upstream);
  assert.equal(partial.covered,1);
  assert.equal(partial.serverReady,false);
  contact.follow_user.push('simBoss2');
  const ready=await diagnose(env,staff,upstream);
  assert.equal(ready.serverReady,true);
  assert.equal(ready.departmentScoped,true);
  assert.doesNotMatch(JSON.stringify(ready),/simBoss|simStaff|testToken|testTicket|mock-demo/);
  routes.length=0;
  assert.equal((await diagnose(env,{...staff,others:1},upstream)).serverReady,false);
  assert.equal((await diagnose({...env,SERVICE_ACCESS:'team'},staff,upstream)).serverReady,false);
  assert.deepEqual(routes,[]);
});
