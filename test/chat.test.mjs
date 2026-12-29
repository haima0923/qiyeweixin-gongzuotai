import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, startApp } from './support.mjs';
import { createService } from '../server/service.mjs';
import { createChatArchive } from '../server/service-archive.mjs';
import { chatLanguage } from '../server/service-chat.mjs';
import { aiConfig, chatDraft } from '../server/service-ai.mjs';
import { HttpError } from '../server/domain.mjs';

const env = { WECOM_CORP_ID:'mock', WECOM_AGENT_ID:'000', SERVICE_ACCESS:'admin', SERVICE_WECOM_TOOLBAR:'1',
  SERVICE_AI_URL:'http://127.0.0.1:12000/api', SERVICE_AI_MODEL:'demo', SERVICE_AI_FORMAT:'json_schema' };
const input = { entry:'single_chat_tools', userId:'wmDemoClient' };
const source = () => ({ state:'text', text:'Bonjour, quel prix pour ces jouets ?', since:Date.now()-10000,
  id:'only-in-memory', at:Date.now()-2000 });
function setup(t) {
  const {db,domain,admin,sales} = fixture(t);
  const state = { db,admin,sales,user:admin,msg:source(),follow:true,reads:0,calls:0,allowed:true,session:'webview' };
  const wecom = { enabled:true, contactFor:async (actor,peer) => {
    state.onVerify?.();
    return state.follow && actor === admin.id && peer.startsWith('wm') ? { name:'测试客户' } : null;
  }};
  const chatArchive = { enabled:true, async latest(user,peer) {
    assert.equal(user,admin.id); assert.equal(peer,input.userId);
    state.reads++; return state.msg;
  }, async confirm(actor,peer,since) {
    assert.equal(since,state.msg.since);
    if (!state.allowed) throw new HttpError(409,'已撤权');
  }};
  const svc = createService({db,domain,env,wecom,appUrl:'https://example.invalid', appKey:'test',rate(){}, chatArchive,
    chatModel:async options => {
      state.calls++;
      state.prompt = options.question;
      return { reply:'Pouvez-vous préciser le poids ?', needsHuman:true, sources:[] };
    }});
  state.post = (name,data = {}) => svc.api('POST',new URL('https://example.invalid/api/service/chat/'+name),
    ()=>state.user, async()=>({...input,...data}), state.session);
  return state;
}

test('聊天页与工作台分开，未登录、非超管、跨域请求都无法取得消息',async t=>{
  const {client,login} = await startApp(t,{DEMO_SERVICE_ACCESS:'admin'});
  const guest = client();
  const html = await guest('/?toolbar=1');
  assert.match(html,/\/chat\.js/);
  assert.doesNotMatch(html,/\/app\.js|剪贴板|复制回复/);
  assert.match(await guest('/'),/\/app\.js/);
  assert.doesNotMatch(await guest('/customer?toolbar=1'),/\/chat\.js/);
  const path = '/api/service/chat/open';
  await guest(path,input,401);
  const sales = await login('sales');
  await sales(path,input,403);
  const admin = await login('admin');
  await admin(path,input,403,'POST',{origin:'https://bad.invalid'});
  await admin(path,input,503);
});

test('初次联系自动识别原话，可改稿发送，临时内容不落客户、笔记和建议表',async t=>{
  const s=setup(t);
  const data=await s.post('open');
  assert.equal(data.name,'测试客户');
  assert.equal(data.language,'fr');
  assert.equal(data.text,s.msg.text);
  assert.doesNotMatch(JSON.stringify(data),/only-in-memory|wmDemoClient/);
  const {turn}=data;
  const {job}=await s.post('draft',{turn,question:'浏览器伪造的原文',intent:'quote'});
  const result=await s.post('result',{turn,job});
  assert.equal(s.prompt,data.text);
  assert.equal(result.reply,'Pouvez-vous préciser le poids ?');
  assert.deepEqual(await s.post('confirm',{turn}),{ok:true});
  await assert.rejects(s.post('confirm',{turn}),{status:409});
  assert.equal((await s.post('open')).state,'confirmed');
  for (const name of ['clients','notes','suggestions']) {
    assert.equal(s.db.get('SELECT count(*) AS n FROM service_'+name).n,0);
  }
});

test('手机和电脑同时打开，同一条最多确认一次。新消息可再次打开',async t=>{
  const s=setup(t);
  const a=await s.post('open');
  s.session='other-device';
  await assert.rejects(s.post('draft',{turn:a.turn}),{status:409});
  const b=await s.post('open');
  const phone=s.post('confirm',{turn:b.turn});
  s.session='webview';
  const desktop=s.post('confirm',{turn:a.turn});
  const results = await Promise.allSettled([phone,desktop]);
  assert.deepEqual(results.map(r=>r.status).sort(),['fulfilled','rejected']);
  assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
  s.msg={...s.msg,id:'new-msg'};
  assert.equal((await s.post('open')).state,'text');
});

test('拒绝非跟进人、群聊、伪造接收人、角色撤回、会话变化、客户撤回、自己已回复和授权变化',async t=>{
  const s=setup(t);
  s.user=s.sales;
  await assert.rejects(s.post('open'),{status:403});
  s.user=s.admin;
  await assert.rejects(s.post('open',{entry:'group_chat_tools'}),{status:400});
  s.follow=false;
  await assert.rejects(s.post('open'),{status:403});
  assert.equal(s.reads,0);
  s.follow=true;
  const {turn}=await s.post('open');
  s.allowed=false;
  await assert.rejects(s.post('draft',{turn}),{status:409});
  assert.equal(s.calls,0);
  s.allowed=true;
  await assert.rejects(s.post('draft',{turn,userId:'wmAnother'}),{status:409});
  const {job}=await s.post('draft',{turn});
  await assert.rejects(s.post('result',{turn,job:'foreign'}),{status:409});
  await assert.rejects(s.post('confirm',{turn,userId:'wmAnother'}),{status:409});
  const original=s.msg;
  for (const msg of [{...original,id:'new'},{...original,since:original.since+1},{state:'revoked'},
    {state:'replied'},{state:'media'},{state:'consent'}]) {
    s.msg=msg;
    await assert.rejects(s.post('result',{turn,job}),{status:409});
    await assert.rejects(s.post('confirm',{turn}),{status:409});
  }
  s.msg=original;
  s.onVerify=()=>{s.user=s.sales;};
  await assert.rejects(s.post('confirm',{turn}),{status:403});
});

test('未授权时只处理员工选定的意图，不伪造客户原话，仍要求本人跟进',async t=>{
  const s=setup(t);
  s.msg={state:'disabled'};
  const data=await s.post('open');
  assert.equal(data.state,'disabled');
  assert.ok(!Object.hasOwn(data,'text'));
  await assert.rejects(s.post('draft',{turn:data.turn}),{status:400});
  const {job}=await s.post('draft',{turn:data.turn,intent:'track'});
  const quick=await s.post('result',{turn:data.turn,job});
  assert.match(quick.reply,/运单号/);
  assert.equal(quick.quick,true);
  assert.equal(s.calls,0);
  s.follow=false;
  await assert.rejects(s.post('confirm',{turn:data.turn}),{status:403});
});

test('单聊只在本机推理，隐藏电话和邮箱，不发送客户档案，不适用的业务承诺被阻止',async ()=>{
  const config=aiConfig(env);
  const opts={ user:{}, language:'zh', config, question:'查询 13812345678 或 someone@example.com',
    knowledge:{match:()=>[]} };
  const fake = reply => async (url,options) => {
    assert.equal(url,env.SERVICE_AI_URL);
    const body=JSON.parse(options.body);
    if (body.response_format.json_schema.schema.required.includes('intent')) {
      return Response.json({choices:[{message:{content:JSON.stringify({intent:'other',known:[]})}}]});
    }
    assert.deepEqual(body.response_format.json_schema.schema.required,['reply','sourceIds']);
    assert.doesNotMatch(options.body,/13812345678|someone@|customerSummary/);
    assert.match(options.body,/联系方式/);
    return Response.json({choices:[{message:{content:JSON.stringify({reply,sourceIds:[]})}}]});
  };
  await assert.rejects(chatDraft({...opts,config:{...config,loopback:false}}),{status:503});
  await assert.rejects(chatDraft({...opts,fetchImpl:fake('保证到达，只要10元')}),{status:502});
  assert.equal((await chatDraft({...opts,fetchImpl:fake('方便提供运单号吗？')})).reply,'方便提供运单号吗？');
  assert.deepEqual(['运费多少？','combien ?','How much?','كم التكلفة؟'].map(chatLanguage),['zh','fr','en','ar']);
});

test('会话存档使用独立凭据，校验实际开通成员和精确同意关系，两次核对间撤权也不返回内容',async t=>{
  const {db,admin,sales}=fixture(t);
  let scope=[admin.id], consent='Agree', at=Math.floor(Date.now()/1000)-120, reads=0, fn=()=>{};
  let pair={userid:admin.id,exteranalopenid:input.userId};
  const payloads=[];
  const opts = { env:{...env,SERVICE_CHAT_ARCHIVE:'1',CREDENTIALS_DIRECTORY:'/test'}, db,
    read:()=>JSON.stringify({secret:'mock-archive',version:3}),
    fetchImpl:async (url,options)=>{
      assert.equal(url.host,'qyapi.weixin.qq.com');
      if (url.pathname.endsWith('/gettoken')) {
        assert.equal(url.searchParams.get('corpsecret'),'mock-archive');
        return Response.json({errcode:0,access_token:'archive-token'});
      }
      assert.equal(url.searchParams.get('access_token'),'archive-token');
      if (url.pathname.endsWith('/get_permit_user_list')) return Response.json({errcode:0,ids:scope});
      assert.ok(url.pathname.endsWith('/check_single_agree'));
      payloads.push(JSON.parse(options.body));
      return Response.json({errcode:0,agreeinfo:[{...pair,agree_status:consent,status_change_time:at}]});
    },
    reader:async params=>{
      assert.equal(params.actor,admin.id); assert.equal(params.peer,input.userId);
      assert.equal(params.earliest,at*1000);
      assert.equal(params.cursor,reads ? '9223372036854775840' : '0');
      reads++;
      fn();
      return {...source(),cursor:'9223372036854775840'};
    } };
  assert.equal(createChatArchive({env:{}}).enabled,false);
  const archive=createChatArchive(opts);
  const read=()=>archive.latest(admin.id,input.userId);
  assert.equal((await archive.latest(sales.id,input.userId)).state,'outside');
  scope.push(sales.id);
  assert.equal((await read()).state,'scope');
  scope=[admin.id];consent='Disagree';
  assert.equal((await read()).state,'consent');
  consent='Agree';pair.userid=sales.id;
  assert.equal((await read()).state,'consent');
  pair.userid=admin.id;
  assert.equal(reads,0);
  const msg=await read();
  assert.equal(msg.text,source().text);
  assert.equal(msg.since,at*1000);
  assert.deepEqual(payloads[0],{info:[{userid:admin.id,exteranalopenid:input.userId}]});
  fn=()=>{consent='Disagree';};
  await assert.rejects(read(),{status:409});
  assert.equal(reads,2);
  const broken=createChatArchive({...opts,fetchImpl:async()=>{throw new Error('mock-archive');}});
  await assert.rejects(broken.latest(admin.id,input.userId),e=>e.status===503 && !e.message.includes('mock-archive'));
});

test('模型抽取只采信原话存在的字段，不能提前承诺或漏掉缺失的目的城市',async()=>{
  const {suppliedFields,questionFor}=await import('../server/service-questions.mjs');
  const text='义乌发到卡萨布兰卡，20箱衣服，运费多少？';
  const known=suppliedFields(text,{pickup:'义乌',destination:'卡萨布兰卡',product:'衣服'});
  const response=questionFor({text,known,intent:'other',language:'zh'});
  assert.match(response,/总毛重/);
  assert.match(response,/总体积/);
  assert.doesNotMatch(response,/城市|品名|天|价格/);
  const question='寄一箱餐具，12kg，0.4立方，多少钱？';
  const reply=questionFor({text:question,known:suppliedFields(question,{product:'餐具',pickup:'北京',destination:'上海'}),
    intent:'quote',language:'zh'});
  assert.match(reply,/提货城市和收货城市/);
  assert.doesNotMatch(reply,/重量|总毛重|体积/);
  assert.match(questionFor({text:'Combien de temps pour arriver ?',known:[],intent:'quote',language:'fr'}),/date/);
  assert.match(questionFor({text:'How do I track my shipment?',intent:'track',language:'en'}),/tracking number/);
  assert.match(questionFor({text:'كم سعر الشحن؟',intent:'quote',language:'ar'}),/الوزن/);
  assert.equal(questionFor({text:'你们有船期表吗？',intent:'greet',language:'zh'}),'');
});

test('独立存档凭据核对不会使用应用密钥、扩大成员、输出密钥或调用存档内容接口',async()=>{
  const {verifyArchive}=await import('../deploy/check-chat-archive.mjs');
  const pilot={...env,WECOM_SECRET:'demo-ordinary-secret'};
  const staff={admins:[{id:'admin'}],others:0};
  const credential={secret:'demo-archive-secret',version:2};
  const calls=[];
  const upstream=async url=>{
    calls.push(url.pathname);
    if (url.pathname.endsWith('gettoken')) return Response.json({errcode:0,access_token:'test-token'});
    return Response.json({errcode:0,ids:['admin']});
  };
  const bad=await verifyArchive(pilot,staff,{...credential,secret:pilot.WECOM_SECRET},upstream);
  assert.equal(bad.reason,'credentials');
  assert.equal(calls.length,0);
  const ok=await verifyArchive(pilot,staff,credential,upstream);
  assert.deepEqual(ok,{ok:true,version:2,participants:1});
  assert.deepEqual(calls,['/cgi-bin/gettoken','/cgi-bin/msgaudit/get_permit_user_list']);
  const denied=await verifyArchive(pilot,{...staff,admins:[{id:'other'}]},credential,upstream);
  assert.equal(denied.reason,'scope');
});
