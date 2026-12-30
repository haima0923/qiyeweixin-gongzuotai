import { createHmac } from 'node:crypto';
import { assert, HttpError } from './domain.mjs';
import { canReadClients } from './service-clients.mjs';
import { token } from './store.mjs';
import { chatLanguage } from './service-chat.mjs';
import { pairTurns, signalFor, summarizeSignals, normalizedDraft } from './service-patterns.mjs';
import { library } from './service-library.mjs';
import { classify } from './service-cargo.mjs';
import { composeReply } from './service-replies.mjs';
import { questionFor } from './service-questions.mjs';

const day = 86400000;
const refresh = 15*60000;
const changed = '整理状态已经变化，请重新打开「我的回复习惯」';
const required = '仅向已确认范围的存档账号本人开放';
const simpleTopics = ['quote','track','time','battery','damage','warehouse'];
const originals = new Map([...library].map(([k,row],n)=>[k,{...row,library_key:k,id:n+1,revision:1}]));
function generated(question,reply,language) {
  const text=normalizedDraft(reply);
  const facts=classify(question);
  const sources=facts.keys.map(k=>originals.get(k)).filter(Boolean);
  return [false,true].some(alternate=>{
    const checked=composeReply(facts,sources,language,alternate);
    return (checked && normalizedDraft(checked.advice.reply)===text) ||
      simpleTopics.some(intent=>normalizedDraft(questionFor({language,intent,manual:true,alternate}))===text);
  });
}

// 没有常驻拉取任务。只允许本人在使用接待时整理，或在知识库中主动整理。首次绑定走本机部署命令。
export function createLearning({db, mode, archive, wecom, appKey, clock=Date.now}) {
  const configured = mode==='admin' && archive?.enabled && !!archive.review && !!archive.soleOwner &&
    wecom?.enabled && !!wecom.followedIds && !!appKey;
  const eligible = u=>u?.active && u.roles.includes('admin') && canReadClients(u) &&
    u.permissions.includes('serviceAI') && u.permissions.includes('serviceKnowledge');
  const current = u=>eligible(u) && db.get('SELECT * FROM service_learning WHERE actor=?',u.id);
  const allowed = u=>!!current(u);
  const today = ()=>Math.floor(clock()/day);
  let running;
  function mark(row,tag,...values) {
    return createHmac('sha256',appKey).update(JSON.stringify(['personal-service-v1',row.actor,row.generation,tag,...values])).digest('hex');
  }
  function cleanup() {
    db.run('DELETE FROM service_learning_signals WHERE day<?',today()-29);
    db.run('DELETE FROM service_learning_omit WHERE day<?',today()-5);
  }
  function summary(row) {
    const records=db.all('SELECT features,contact FROM service_learning_signals WHERE actor=? AND day>=?',row.actor,today()-29);
    return summarizeSignals(records.map(r=>({...JSON.parse(r.features),contact:r.contact})));
  }
  const usable = row=>configured && row?.enabled_at && row.personalized &&
    ['ready','limited'].includes(row.state) && clock()-row.checked<=day;
  function report(user) {
    const row=current(user);
    assert(row,403,required);
    const base={enabled:!!row.enabled_at,revision:row.revision,configured:!!configured};
    if (!base.enabled) return base;
    const {profiles,...stats}=summary(row);
    for (const topic of stats.frequent) {
      const article=library.get(topic.key);
      if (article) topic.trial=article.question;
    }
    for (const item of stats.candidates) {
      const saved=db.get('SELECT enabled FROM service_knowledge WHERE title=? LIMIT 1',item.draft.title);
      if (saved) item.saved=saved.enabled?'active':'saved';
    }
    return {...base,...stats,personalized:!!row.personalized,applying:!!usable(row),state:row.state,
      busy:!!running,checked:row.checked,enabledAt:row.enabled_at,earliest:row.earliest};
  }
  function preference(user,topic,language) {
    const row=current(user);
    if (!usable(row)) return;
    const style=summary(row).profiles.get(topic+'-'+language);
    if (style) return {...style,revision:row.revision};
  }
  function valid(user,revision) {
    const row=current(user);
    return !!usable(row) && revision===row.revision;
  }
  function exclude(user,reply) {
    const row=current(user);
    if (!configured || !row?.enabled_at || typeof reply!=='string' || !reply) return;
    db.run('INSERT OR REPLACE INTO service_learning_omit(actor,fingerprint,day) VALUES(?,?,?)',
      user.id,mark(row,'draft',normalizedDraft(reply)),today());
  }
  function collect(row,{allowed,events,cursor,limited}) {
    const muted=new Set(db.all('SELECT fingerprint FROM service_learning_omit WHERE actor=?',row.actor).map(r=>r.fingerprint));
    const desk=new Set(db.all("SELECT reply_hash FROM service_suggestions WHERE actor=? AND status='ok' AND created_at>=?",
      row.actor,new Date(clock()-5*day).toISOString()).map(r=>r.reply_hash));
    const suggested=s=>muted.has(mark(row,'draft',normalizedDraft(s))) ||
      desk.has(createHmac('sha256',appKey).update('svc-reply:'+s).digest('hex'));
    const contacts=new Map([...allowed].map(([peer,since])=>[peer,mark(row,'consent',peer,since)]));
    const {turns,reset}=pairTurns(events);
    const values=[];
    for (const turn of turns) {
      const contact=contacts.get(turn.peer);
      if (!contact || turn.at<Math.max(allowed.get(turn.peer),row.earliest,clock()-5*day) || turn.at>clock()) continue;
      const question=turn.questions.join(' '), reply=turn.answers.join(' ');
      const language=chatLanguage(reply);
      const fingerprint=mark(row,'turn',turn.peer,turn.id);
      const omitted=[reply,...turn.answers].some(suggested);
      const features=omitted ? undefined : signalFor(question,reply,language);
      const approved=features && !generated(question,reply,language);
      values.push({contact,fingerprint,at:turn.at,features:approved ? JSON.stringify(features) : null});
    }
    db.transaction(()=>{
      const prior=db.get('SELECT generation,attempted FROM service_learning WHERE actor=?',row.actor);
      assert(prior?.generation===row.generation && prior.attempted===row.attempted,409,changed);
      cleanup();
      const valid=new Set(contacts.values());
      for (const peer of reset) valid.delete(contacts.get(peer));
      for (const {contact} of db.all('SELECT DISTINCT contact FROM service_learning_signals WHERE actor=?',row.actor)) {
        if (limited || !valid.has(contact)) db.run('DELETE FROM service_learning_signals WHERE actor=? AND contact=?',row.actor,contact);
      }
      for (const item of values) {
        if (!item.features) {
          db.run('DELETE FROM service_learning_signals WHERE actor=? AND fingerprint=?',row.actor,item.fingerprint);
          continue;
        }
        db.run('INSERT OR REPLACE INTO service_learning_signals(actor,contact,fingerprint,day,features) VALUES(?,?,?,?,?)',
          row.actor,item.contact,item.fingerprint,Math.floor(item.at/day),item.features);
      }
      db.run('UPDATE service_learning SET cursor=?,checked=?,state=? WHERE actor=?',
        cursor,clock(),limited?'limited':'ready',row.actor);
    });
  }
  async function sync(user,authorize,manual=false) {
    const row=current(user);
    if (!row?.enabled_at || !configured || running || row.attempted &&
        clock()-row.attempted<(manual?10000:refresh)) return;
    const ctrl=new AbortController();
    const signal=AbortSignal.any([ctrl.signal,AbortSignal.timeout(65000)]);
    const check=()=>{
      signal.throwIfAborted();
      const u=authorize();
      const saved=current(u);
      assert(u.id===row.actor && saved?.generation===row.generation && saved.attempted===row.attempted,409,changed);
    };
    const stamp=clock();
    const updated=db.run('UPDATE service_learning SET attempted=? WHERE actor=? AND generation=? AND attempted=?',
      stamp,row.actor,row.generation,row.attempted);
    if (!updated.changes) return;
    row.attempted=stamp;
    running=ctrl;
    try {
      check();
      const batch=await archive.review(user.id,{getContacts:actor=>wecom.followedIds(actor),signal,check,
        floor:row.earliest,after:row.checked && clock()-row.checked<5*day?row.cursor:'0'});
      check();
      collect(row,batch);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      const state=err instanceof HttpError && err.status===403?'scope':'unavailable';
      db.run('UPDATE service_learning SET state=? WHERE actor=? AND generation=? AND attempted=?',state,row.actor,row.generation,stamp);
    } finally {
      if (running===ctrl) running=undefined;
    }
  }
  function onOpen(user,authorize,state) {
    if (!configured || !allowed(user)) return;
    if (['scope','outside'].includes(state)) {
      running?.abort();
      db.run("UPDATE service_learning SET state='scope' WHERE actor=? AND enabled_at>0",user.id);
    } else if (['text','replied','waiting','media','oversize','empty','revoked','consent'].includes(state)) {
      void sync(user,authorize).catch(()=>{});
    }
  }
  async function enroll(user,authorize) {
    assert(configured && eligible(user) && await archive.soleOwner(user.id),403,required);
    const u=authorize();
    assert(u.id===user.id && eligible(u),403,required);
    const at=clock();
    db.run('INSERT OR IGNORE INTO service_learning(slot,actor,generation,enabled_at,earliest) VALUES(1,?,?,?,?)',
      user.id,token(),at,at-5*day);
    assert(allowed(user),403,required);
  }
  async function change(user,input,authorize) {
    const row=current(user);
    assert(row,403,required);
    assert(input.revision===row.revision,409,changed);
    const checked=()=>{
      const later=authorize();
      assert(later.id===user.id && eligible(later),403,required);
      return later;
    };
    if (input.op==='clear' && input.confirm===true) {
      running?.abort();
      db.transaction(()=>{
        const result=db.run("UPDATE service_learning SET generation=?,enabled_at=0,earliest=0,cursor='0',"+
          "attempted=0,checked=0,state='new',personalized=1,revision=revision+1 WHERE actor=? AND revision=?",
          token(),user.id,row.revision);
        assert(result.changes,409,changed);
        db.run('DELETE FROM service_learning_signals WHERE actor=?',user.id);
        db.run('DELETE FROM service_learning_omit WHERE actor=?',user.id);
      });
    } else if (input.op==='style' && row.enabled_at && typeof input.apply==='boolean') {
      db.run('UPDATE service_learning SET personalized=?,revision=revision+1 WHERE actor=?',Number(input.apply),user.id);
    } else if (input.op==='enable' && !row.enabled_at && input.covered===true && ['future','recent'].includes(input.range)) {
      assert(configured && await archive.soleOwner(user.id),403,required);
      checked();
      const at=clock();
      const result=db.run('UPDATE service_learning SET generation=?,enabled_at=?,earliest=?,revision=revision+1 WHERE actor=? AND revision=?',
        token(),at,input.range==='recent'?at-5*day:at,user.id,row.revision);
      assert(result.changes,409,changed);
      void sync(user,checked).catch(()=>{});
    } else if (input.op==='refresh' && row.enabled_at) {
      assert(configured,503,'存档连接不可用，整理已暂停');
      assert(!running && (!row.attempted || clock()-row.attempted>=10000),429,'刚刚整理过，请稍后再试');
      await sync(user,checked,true);
    } else throw new HttpError(400,'请核对整理操作与授权选项');
    return report(checked());
  }
  return {allowed,enroll,report,preference,valid,exclude,sync,onOpen,change,cleanup};
}
