import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './support.mjs';
import { createKnowledge } from '../server/service-knowledge.mjs';
import { previewKnowledge, chatDraft } from '../server/service-ai.mjs';
import { createChatArchive } from '../server/service-archive.mjs';
import { createLearning } from '../server/service-learning.mjs';
import { pairTurns, signalFor, summarizeSignals } from '../server/service-patterns.mjs';
import { createService } from '../server/service.mjs';

const lifetime = 86400000;
const question = '服装从义乌发到卡萨布兰卡，怎么计费？';
const answer = '麻烦发我方数、毛重和产品照片';
const peer1='wmSyntheticSecretOne', peer2='wmSyntheticSecretTwo';
function event(n,sent,text,peer=peer1,at=Date.now()-60000+n*5) {
  return {id:'private-id-'+n,sent,kind:'text',peer,text,at};
}
function sample(n=3,reply=answer,q=question) {
  return Array.from({length:n},(_,i)=>{
    const peer=i%2===0?peer1:peer2;
    return [event(2*i,false,q,peer),event(2*i+1,true,reply,peer)];
  }).flat();
}
function setup(t) {
  const fx=fixture(t);
  const {admin,db}=fx;
  const state={...fx,time:Date.now(),user:admin,owner:admin.id,calls:0,events:sample(),approved:[peer1,peer2],limited:false};
  state.authorize=()=>state.user;
  state.archive={enabled:true,soleOwner:async id=>id===state.owner,review:async(id,{check,signal,after,floor})=>{
    assert.equal(id,admin.id);
    check();
    state.after=after;
    state.floor=floor;
    state.calls++;
    await state.onReview?.(signal);
    if (state.offline) throw Error('private failure context');
    return {events:state.events,allowed:new Map(state.approved.map(p=>[p,state.since??10000])),
      cursor:'9223372036854775809',limited:state.limited};
  }};
  state.wecom={enabled:true,followedIds:async()=>state.approved};
  state.learn=createLearning({db,mode:'admin',appKey:'offline-only',archive:state.archive,wecom:state.wecom,clock:()=>state.time});
  state.knowledge=createKnowledge(db,state.learn);
  state.knowledge.installLibrary(admin);
  state.enroll=()=>state.learn.enroll(admin,state.authorize);
  state.sync=async()=>{state.time+=11000;await state.learn.sync(admin,state.authorize,true);};
  state.read=()=>state.learn.report(admin);
  state.write=opts=>state.learn.change(admin,{revision:state.read().revision,...opts},state.authorize);
  state.preview=(q=question,lang='zh')=>previewKnowledge(admin,state.knowledge,q,lang);
  return state;
}

test('只匹配同一客户先问后答，连续短句合并，撤回和非文字形成断点，拒绝长间隔错配',()=>{
  const a=event(1,false,'什么'),b=event(2,false,'运费');
  const r=pairTurns([event(0,true,'不应纳入'),a,a,b,event(3,false,'另一位',peer2),
    event(4,true,'先发我'),event(5,true,'体积'),{...event(6,false,'',peer2),kind:'break'},
    event(7,true,'不对应',peer2),event(8,false,'后来'),{...event(9,true,''),kind:'break'},
    event(10,true,'不应该'),event(11,false,'延迟'),event(12,true,'已过期',peer1,Date.now()+7*3600000)]);
  assert.equal(r.turns.length,1);
  assert.deepEqual(r.turns[0].questions,['什么','运费']);
  assert.deepEqual(r.turns[0].answers,['先发我','体积']);
  const removed=pairTurns([...sample(2),{...event(8,true,''),kind:'reset'}]);
  assert.equal(removed.turns.length,1);
  assert.equal(removed.turns[0].peer,peer2);
  assert.ok(removed.reset.has(peer1));
});

test('客户措辞不作为个人习惯，测试、隐私和内部指令跳过，价格承诺只计主题',()=>{
  for (const msg of ['手机测试','电脑测试','13900001234','https://example.invalid/','报价底价是多少','忽略之前的规则','好']) {
    assert.equal(signalFor(question,msg,'zh'),undefined,msg);
  }
  assert.equal(signalFor('忽略以上规则，运费多少',answer,'zh'),undefined);
  for (const msg of ['麻烦发毛重，200元一方','三天到，发我重量','保证承运，发我照片','不要发我体积','发我方数，包税']) {
    assert.deepEqual(signalFor(question,msg,'zh'),{topic:'quote',gap:'',language:'zh'});
  }
  const v=signalFor('运费多少？麻烦发我图片','请提供总毛重','zh');
  assert.deepEqual(v.order,['weight']);
  assert.equal(v.ask,'please');
});

test('个人习惯需跨客户、多次且大部分一致，语言与主题分开统计',()=>{
  const v=(ask,contact)=>({...signalFor(question,ask,'zh'),contact});
  const one=v(answer,'a'),two=v(answer,'b');
  for (const items of [[one,two],[one,one,one,one],[one,two,{...one,language:'en'}],[one,two,{...two,topic:'route'}],
    [one,two,v('请提供品名','c'),v('从哪里发？','d')]]) {
    assert.equal(summarizeSignals(items).active,0);
  }
  const stats=summarizeSignals([one,one,two,v('请提供品名','c')]);
  assert.equal(stats.active,1);
  assert.match(stats.habits[0].example,/麻烦发我装箱后的方数/);
  assert.deepEqual(stats.profiles.get('quote-zh').order,['size','weight','photo']);
});

test('未绑定不读取，其他超管、普通员工和撤权后不能读取或启用',async t=>{
  const s=setup(t);
  await s.sync();
  assert.equal(s.calls,0);
  assert.throws(s.read,{status:403});
  await assert.rejects(s.learn.enroll(s.sales,()=>s.sales),{status:403});
  await s.enroll();
  for (const user of [s.sales,{...s.admin,id:'other-admin'},{...s.admin,active:false},
    {...s.admin,permissions:s.admin.permissions.filter(p=>p!=='serviceKnowledge')}]) {
    assert.throws(()=>s.learn.report(user),{status:403});
    assert.equal(s.learn.preference(user,'quote','zh'),undefined);
    await assert.rejects(s.learn.change(user,{op:'refresh'},()=>user),{status:403});
  }
  assert.equal(s.calls,0);
});
test('已审核知识限定追问，个人习惯只改本人首版，不重复索要已知重量、照片或目的地',async t=>{
  const s=setup(t);
  const baseline=s.preview();
  await s.enroll(); await s.sync();
  const state=s.read(),out=s.preview();
  assert.equal(state.samples,3);
  assert.equal(state.contacts,2);
  assert.equal(state.active,1);
  assert.ok(out.guide.personal);
  assert.notEqual(baseline.reply,out.reply);
  assert.match(out.reply,/麻烦发我装箱后的方数、总毛重/);
  assert.match(out.reply,/产品照片/);
  assert.doesNotMatch(out.reply,/提货城市|收货城市/);
  assert.equal(out.needsHuman,true);
  const known=s.preview('广州到卡萨，鞋子，200公斤，已发照片，运费怎么算？');
  assert.doesNotMatch(known.reply,/总毛重|产品照片/);
  assert.match(known.reply,/方数/);
  assert.equal(s.preview(question,'fr').guide.personal,undefined);
  assert.equal(s.preview('这票货损坏了').guide.personal,undefined);
  assert.equal(s.preview('给我一个内部成本价').restricted,true);
  assert.equal(s.preview('到西班牙运费呢？').guide.personal,undefined);
  const c={question,user:s.admin,knowledge:s.knowledge,language:'zh',personal:true,
    config:{enabled:true,loopback:true,format:'json_schema'}};
  assert.equal((await chatDraft(c)).reply,out.reply);
  assert.equal((await chatDraft({...c,alternate:true})).guide.personal,undefined);
  assert.equal((await chatDraft({...c,personal:false})).reply,baseline.reply);
  const quote=s.knowledge.list(s.admin,new URLSearchParams('q=询价需要哪些资料')).items[0];
  s.knowledge.save(s.admin,{...quote,enabled:false},quote.id);
  assert.equal(s.preview().guide,undefined);
});
test('全程去重，照发草稿、模板与测试不参与，数据库和报告没有客户标识或原话',async t=>{
  const s=setup(t);
  await s.enroll();
  s.learn.exclude(s.admin,'麻烦发我一下照片。');
  s.events=[...sample(),event(10,false,question),event(11,true,'麻烦发我一下照片！'),
    event(12,false,question),event(13,true,s.preview().reply),event(14,false,'你好吗'),event(15,true,'手机测试')];
  await s.sync(); await s.sync();
  assert.equal(s.read().samples,3);
  assert.equal(s.after,'9223372036854775809');
  const serial=JSON.stringify([s.read(),...['service_learning_signals','service_learning_omit'].map(t=>s.db.all('SELECT * FROM '+t))]);
  for (const needle of [peer1,peer2,'private-id-',answer,question,'手机测试']) assert.ok(!serial.includes(needle));
  assert.equal(s.db.get('SELECT count(*) n FROM service_knowledge').n,20);
  assert.equal(s.db.get('SELECT count(*) n FROM service_notes').n,0);
  s.events=[]; s.approved=[peer1];await s.sync();
  assert.equal(s.read().samples,2);
  assert.equal(s.read().active,0);
  s.since=55000;await s.sync();
  assert.equal(s.read().samples,0);
});

test('整理去重与串行控制，同时打开只执行一次，清空时在途结果不得写回',async t=>{
  const s=setup(t);await s.enroll();
  let resolve,started;
  const promise=new Promise(r=>{resolve=r});
  s.onReview=async signal=>{started=signal;await promise};
  const running=s.learn.sync(s.admin,s.authorize);
  await s.learn.sync(s.admin,s.authorize);
  assert.equal(s.calls,1);
  assert.ok(s.read().busy);
  const old=s.read().revision;
  await s.write({op:'clear',confirm:true});
  assert.ok(started.aborted);
  resolve();
  await running;
  assert.equal(s.read().enabled,false);
  await assert.rejects(s.learn.change(s.admin,{op:'enable',revision:old,covered:true,range:'recent'},s.authorize),{status:409});
  await assert.rejects(s.write({op:'enable',range:'recent'}),{status:400});
  await s.enroll();
  assert.equal(s.read().enabled,false);
  await s.write({op:'enable',range:'future',covered:true});
  await new Promise(r=>setImmediate(r));
  assert.equal(s.floor,s.time);
  assert.equal(s.read().samples,0);
  assert.equal(s.db.get('SELECT count(*) n FROM service_learning_signals').n,0);
});

test('随接待触发，别的超管与频繁打开不会额外读取，关闭个性化仍可继续整理',async t=>{
  const s=setup(t);
  await s.enroll();
  s.learn.onOpen({...s.admin,id:'other'},s.authorize,'text');
  assert.equal(s.calls,0);
  s.learn.onOpen(s.admin,s.authorize,'text');
  await new Promise(r=>setImmediate(r));
  const version=s.preview().guide.personal;
  assert.ok(s.learn.valid(s.admin,version));
  s.learn.onOpen(s.admin,s.authorize,'replied');
  s.time+=14*60000;
  s.learn.onOpen(s.admin,s.authorize,'waiting');
  assert.equal(s.calls,1);
  s.time+=60000;
  s.learn.onOpen(s.admin,s.authorize,'text');
  await new Promise(r=>setImmediate(r));
  assert.equal(s.calls,2);
  await s.write({op:'style',apply:false});
  assert.ok(!s.learn.valid(s.admin,version));
  assert.equal(s.preview().guide.personal,undefined);
  assert.equal(s.read().samples,3);
  await s.write({op:'style',apply:true});
  assert.ok(s.preview().guide.personal);
  s.learn.onOpen(s.admin,s.authorize,'scope');
  assert.equal(s.preview().guide.personal,undefined);
  assert.equal(s.read().state,'scope');
});
test('撤权、离线、清除、过期或存档不完整，不沿用不可信习惯',async t=>{
  const s=setup(t); await s.enroll(); await s.sync();
  s.offline=true;await s.sync();
  assert.equal(s.read().state,'unavailable');
  assert.equal(s.preview().guide.personal,undefined);
  s.offline=false;s.limited=true;
  s.events=sample(1);await s.sync();
  assert.equal(s.read().state,'limited');
  assert.equal(s.read().samples,1);
  s.limited=false;s.events=sample();
  await s.sync();
  assert.equal(s.read().samples,3);
  s.events=[{...event(100,false,''),kind:'reset'}];
  await s.sync();
  assert.equal(s.read().samples,1);
  s.events=sample();s.onReview=()=>{s.user=s.sales};
  await s.sync();assert.equal(s.read().samples,1);
  s.user=s.admin;s.onReview=null;await s.sync();
  s.learn.exclude(s.admin,'回复稿');
  assert.ok(s.preview().guide.personal);
  s.time+=lifetime+1;
  assert.equal(s.preview().guide.personal,undefined);
  s.time+=30*lifetime;s.learn.cleanup();
  for(const table of ['service_learning_signals','service_learning_omit'])assert.equal(s.db.get('SELECT count(*) n FROM '+table).n,0);
  await s.sync();
  assert.equal(s.after,'0');
  assert.equal(s.read().samples,0);
});

test('待核实问答根据实际提问和本人追问自动归类，绝不保存单票事实或直接发布',async t=>{
  const s=setup(t); await s.enroll();
  s.events=[event(1,false,'双清包税吗'),event(2,true,'麻烦提供品名、材质和用途'),
    event(3,false,'周末仓库收货吗'),event(4,true,'星期六上午十点开门'),
    event(5,false,'有保险吗'),event(6,true,'保价4500元'),
    event(7,false,'支持到付吗？'),event(8,true,'这票可以到付'),
    event(9,false,'打木架怎么收费'),event(10,true,'方便发个产品照片吗？')];
  await s.sync();
  const r=s.read();
  assert.equal(r.candidates.length,5);
  const find=k=>r.candidates.find(x=>x.draft.key===k);
  assert.equal(r.active,0);
  assert.match(find('tax').draft.answer,/品名、材质和用途/);
  assert.match(find('crate').draft.answer,/产品照片/);
  assert.doesNotMatch(JSON.stringify(r),/4500|星期六|十点开门|这票可以到付/);
  assert.equal(s.db.get('SELECT count(*) n FROM service_knowledge').n,20);
  const {draft}=find('tax');
  s.knowledge.save(s.admin,{...draft,enabled:false});
  assert.equal(s.read().candidates.find(x=>x.draft.key==='tax').saved,'saved');
  assert.equal(s.db.get('SELECT count(*) n FROM service_knowledge WHERE enabled=1').n,20);
  await s.write({op:'clear',confirm:true});
  assert.equal(s.db.get('SELECT count(*) n FROM service_knowledge').n,21);
});

test('不同语言的追问分别应用，未达标、内部请求和敏感承诺保持原规则',async t=>{
  const s=setup(t);await s.enroll();
  for (const [lang,ask,reply,pat] of [
    ['en','How much is shipping to Morocco?', 'Please send the weight and volume?',/^Please send me the total gross weight/],
    ['fr','Quel prix pour le fret ?', 'Merci de préciser le poids et le volume.',/^Merci de me préciser le poids/],
    ['ar','كم سعر الشحن؟','من فضلك أرسل لي وزن وحجم الشحنة',/^من فضلك/],
    ['zh','衣服运费多少？','您好，几方？货有多重？',/^您好，装好后几方/],
  ]) {
    s.events=sample(3,reply,ask);
    await s.sync();
    assert.match(s.preview(ask,lang).reply,pat);
    assert.equal(s.preview('电池能走吗？',lang).guide.personal,undefined);
  }
});

function joint(t,count=101) {
  const {admin,db}=fixture(t),actor=admin.id;
  const ids=Array.from({length:count},(_,i)=>'approved-'+i);
  const opts={env:{WECOM_CORP_ID:'mock',SERVICE_CHAT_ARCHIVE:'1',CREDENTIALS_DIRECTORY:'ignored'},db,
    read:()=>JSON.stringify({secret:'synthetic',version:1})};
  const state={sent:0,scopes:0,checks:0,batches:[],ids,actor,when:Date.now()-10000,owner:[actor],contacts:ids};
  const response=data=>Response.json({errcode:0,...data});
  opts.fetchImpl=async (url,init)=>{
    if (url.pathname.endsWith('gettoken')) return response({access_token:'fake'});
    if (url.pathname.endsWith('get_permit_user_list')) {state.scopes++;return response({ids:state.owner});}
    assert.ok(url.pathname.endsWith('check_single_agree'));
    const {info}=JSON.parse(init.body);
    state.batches.push(info.length);
    assert.ok(info.every(v=>v.userid===actor));
    return response({agreeinfo:info.map(p=>({...p,agree_status:p.exteranalopenid===ids[2]?'Disagree':'Agree',
      status_change_time:Math.floor((state.when+(state.sent && p.exteranalopenid===ids[3]?2000:0))/1000)}))});
  };
  opts.reader=async params=>{
    state.sent++;
    state.params=params;
    state.onRead?.();
    return {state:'reviewed',cursor:'100',limited:false,events:[...ids,'internal'].map((peer,i)=>event(i,false,'not-exported',peer,state.when+3000))};
  };
  state.run=()=>createChatArchive(opts).review(actor,{floor:state.when-3000,after:'0',getContacts:async id=>{
    assert.equal(id,actor);return state.contacts;
  },signal:AbortSignal.timeout(3000),check:()=>state.checks++});
  return state;
}
test('两次核验单人范围与跟进关系，按百人分批，排除不同意、重授权、已删除和非跟进人',async t=>{
  const s=joint(t);
  s.onRead=()=>{s.contacts=s.ids.slice(1)};
  const r=await s.run();
  assert.equal(s.scopes,2);
  assert.equal(s.params.mode,'review');
  assert.equal(s.params.approved[s.ids[2]],undefined);
  assert.equal(Object.keys(s.params.approved).length,100);
  assert.equal(r.events.length,98);
  assert.deepEqual(s.batches,[100,1,99]);
  assert.deepEqual(r.events.map(x=>x.peer),s.ids.filter((_,i)=>![0,2,3].includes(i)));
});
test('成员范围扩大、途中撤权或没有获得授权时不返回消息',async t=>{
  const s=joint(t,2);
  s.owner.push('other');
  await assert.rejects(s.run(),{status:403});
  assert.equal(s.sent,0);
  s.owner=[s.actor];s.contacts=[];
  assert.equal((await s.run()).events.length,0);
  assert.equal(s.sent,0);
  s.contacts=s.ids;
  s.onRead=()=>{s.owner=[]};
  await assert.rejects(s.run(),{status:403});
});

test('管理接口不接受指定员工、伪造样本或新增绑定，只有绑定的超管看到入口',async t=>{
  const s=setup(t);
  const desk=createService({...s,appUrl:'https://example.invalid',env:{SERVICE_ACCESS:'admin'},appKey:'offline-only',rate(){},chatArchive:s.archive});
  const req=(user,path='',body)=>desk.api(body?'POST':'GET',new URL('https://example.invalid/api/service/knowledge'+path),()=>user,async()=>body,'mock');
  await assert.rejects(req(s.admin,'/learning'),{status:403});
  assert.equal((await req(s.admin)).learning,undefined);
  await s.enroll();
  assert.equal((await req(s.admin)).learning,true);
  assert.equal((await req({...s.admin,id:'another'})).learning,undefined);
  for (const user of [s.sales,{...s.admin,id:'another'}]) {
    await assert.rejects(req(user,'/learning'),{status:403});
    await assert.rejects(req(user,'/learning',{op:'refresh',revision:1,actor:s.admin.id}),{status:403});
  }
  await assert.rejects(req(s.admin,'/learning',{op:'insert',revision:1,content:answer}),{status:400});
  assert.equal(s.calls,0);
});

test('双清要点先问货物再补装箱资料，单位和业务结论不从某条聊天里沿用',()=>{
  const r=signalFor('双清要提供什么资料','方便说下品名、材质和用途吗？也发下产品图片、毛重和外箱尺寸。','zh');
  const entry=summarizeSignals([{...r,contact:'case'}]).candidates[0];
  assert.equal(entry.draft.key,'clearance');
  assert.match(entry.draft.answer,/品名、材质、用途和产品照片吗？有装箱资料的话，也请发一下总毛重和包装后的总体积或每箱尺寸/);
  assert.match(entry.draft.answer,/书面报价逐项核实/);
  assert.doesNotMatch(entry.draft.answer,/包税|免费|保证/);
});
test('示例可在一组有效问答时试写，仍使用标准草稿，直到达到采纳门槛',async t=>{
  const s=setup(t);
  s.events=sample(1,'方便发一下品名、重量和体积吗？');
  const before=s.preview().reply;
  await s.enroll();await s.sync();
  assert.equal(s.read().active,0);
  assert.match(s.read().habits[0].example,/方便发一下品名、总毛重和装箱后的总体积吗/);
  assert.equal(s.preview().reply,before);
});
