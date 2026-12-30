import { chatPeer, sendConfirmedText } from './service-toolbar.js';

const el = id => document.getElementById(id);
const reply = el('reply'), language = el('language'), topics = [...document.querySelectorAll('[data-topic]')];
const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
const states = {
  disabled:['还未开通自动读取','会话存档尚未接入。可点下方需求起草，或直接写回复。'],
  setup:['会话存档配置待核对','暂时读不到原话，可先选需求起草。'],
  outside:['当前账号未在存档范围内','不读取客户原话，可先选需求起草。'],
  scope:['存档范围超出试用人员','已暂停读取，需管理员核对开通成员。'],
  consent:['暂未取得客户同意','不会读取这段对话。可直接写回复。'],
  waiting:['暂未同步到新消息','只读取近 15 分钟的单聊。刚收到的消息可能还在同步。'],
  replied:['最近一条是你发的消息','不再起草旧回复。收到新消息后点刷新。'],
  revoked:['消息已撤回或授权有变','没有使用之前的内容。'],
  media:['最新消息不是文字','暂不解析图片、文件和语音。可选需求起草。'],
  oversize:['最新消息较长','未截取原文，请核对后直接编辑。'],
  empty:['没有可用的文字','可选需求起草，或直接写回复。'],
  busy:['正在核对新消息','请稍等，稍后将自动检查。'],
  catchup:['正在同步会话','同步完成后才会展示最新消息。'],
  version:['存档公钥版本不匹配','已停止读取，请管理员核对密钥版本。'],
};
let current, epoch = 0, submitting = false, watching = false, ready = false;
let refreshTimer, expiryTimer;
const visible = () => !document.hidden && !el('chat').hidden;
const active = ctx => !!ctx && current === ctx && epoch === ctx.number && visible();
const peerData = peer => ({ entry:'single_chat_tools', userId:peer });

async function api(path, data) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(),35000);
  try {
    const res = await fetch('/api' + path, { method:data ? 'POST' : 'GET', cache:'no-store',
      signal:controller.signal, ...(data && { headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) }) });
    if (!res.headers.get('content-type')?.includes('application/json')) throw new Error();
    const value = await res.json();
    if (!res.ok) throw Object.assign(new Error(value.error || '接待暂时不可用'),{ status:res.status });
    return value;
  } catch (error) {
    if (error.status) throw error;
    throw new Error('网络暂时不通，请检查连接后点刷新。');
  } finally { clearTimeout(timer); }
}
const call = (action,ctx,data) => api('/service/chat/' + action, { ...peerData(ctx.peer), turn:ctx.turn, ...data });
function notify(message = '') {
  el('alert').hidden = !message;
  el('alert').textContent = message;
}
function hint(text, busy = false) {
  el('status').classList.toggle('busy',busy);
  el('status').textContent = text;
}
function basis(guide) {
  const box = el('basis');
  box.open = false;
  box.hidden = !guide;
  const items = el('sources');
  items.replaceChildren();
  if (!guide) return;
  el('basis-count').textContent = '· ' + guide.hint.length + ' 条';
  for (const source of guide.hint) {
    const p = document.createElement('p'), small = document.createElement('small');
    p.textContent = source.title;
    small.textContent = source.origin + ' · 版本 ' + source.revision;
    p.append(small);
    items.append(p);
  }
  if (guide.personal) {
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = '追问参考了你的回复习惯。点「换一版」可看标准问法。';
    items.append(note);
  }
  if (guide.historyHit) {
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = '用报价资料库识别了品名，未引用历史价格。';
    items.append(note);
  }
}
function target(name = 'AI接待', company = '企业微信 · 客户单聊') {
  el('name').textContent = name;
  el('initial').textContent = name === 'AI接待' ? 'AI' : Array.from(name)[0];
  el('company').textContent = company;
  el('recipient').textContent = name;
}
function reset() {
  epoch++;
  current = null;
  clearTimeout(refreshTimer);
  clearTimeout(expiryTimer);
  el('conversation').hidden = true;
  el('question').textContent = reply.value = el('intent').value = '';
  el('custom').open = false;
  basis();
  el('send').disabled = true;
  el('send').lastChild.textContent = '确认发送';
  hint('');
  notify();
  target();
}
function gate(title, explanation = '', { busy=false, home=false } = {}) {
  reset();
  el('gate').hidden = false;
  el('headline').textContent = title;
  el('explain').textContent = explanation;
  el('spinner').hidden = !busy;
  el('refresh').disabled = busy || home;
  el('home').hidden = !home;
}
function controls() {
  const ctx = current;
  if (!ctx) return;
  const busy = ctx.generating || submitting || ctx.blocked;
  el('count').textContent = reply.value.length + ' / 1400';
  reply.readOnly = submitting;
  el('send').disabled = submitting || ctx.blocked || !reply.value.trim() || (ctx.generating && !ctx.edited);
  el('redo').disabled = busy || !(ctx.automatic || ctx.intent || ctx.question);
  el('refresh').disabled = submitting;
  el('profile').disabled = submitting;
  el('compose').disabled = busy || !el('intent').value.trim();
  language.disabled = busy;
  for (const button of topics) {
    button.disabled = busy;
    button.setAttribute('aria-pressed', String(button.dataset.topic === ctx.intent));
  }
}
function discard() {
  return !current?.edited || !reply.value.trim() || window.confirm('要放弃刚才编辑的草稿吗？');
}
function changed() { gate('当前会话已切换','旧草稿已关闭。点刷新识别当前客户。'); }
async function samePeer(ctx) {
  if (!active(ctx)) return false;
  if (await chatPeer(api) === ctx.peer) return active(ctx);
  if (active(ctx)) changed();
  return false;
}
function failure(ctx,error) {
  if (!active(ctx)) return;
  if ([401,403].includes(error.status)) return gate('暂时无法接待', error.message);
  if (error.status === 409) {
    ctx.blocked = true;
    basis();
    el('question').textContent = '';
    el('incoming').hidden = true;
    if (!ctx.edited) reply.value = '';
  }
  hint('未发送');
  notify(error.message);
}
async function generate(ctx, source = {}) {
  if (!active(ctx) || submitting || ctx.blocked || ctx.generating || !discard()) return;
  clearTimeout(refreshTimer);
  const previous = reply.value;
  ctx.generating = true;
  ctx.edited = false;
  Object.assign(ctx,source);
  basis();
  notify();
  hint('正在起草，可直接输入修改', true);
  controls();
  try {
    if (!await samePeer(ctx)) return;
    const { job } = await call('draft',ctx,{ language:language.value, intent:ctx.intent, question:ctx.question });
    for (let tries = 0; tries < 68; tries++) {
      if (!ctx.intent || tries) await pause(tries < 3 ? 850 : 1500);
      if (!active(ctx) || submitting || ctx.blocked) return;
      const result = await call('result',ctx,{job});
      if (!active(ctx) || submitting || ctx.blocked) return;
      if (result.pending) continue;
      if (!await samePeer(ctx)) return;
      if (ctx.edited || reply.value !== previous) return hint('保留了你正在编辑的内容');
      reply.value = result.reply;
      basis(result.guide);
      hint(result.guide ? result.guide.reminder : result.quick ? '快捷草稿，可直接修改' : result.guided ? 'AI 识别需求，请核对草稿' : result.clarification ? '通用追问，请核实后发送' : !result.references ? '草稿仅作追问，请核对' :
        result.needsHuman ? '涉及业务细节，请人工核实' : '可直接修改，确认后才发送');
      return;
    }
    throw new Error('生成超时。没有发送任何消息。');
  } catch (error) {
    failure(ctx,error);
  } finally {
    ctx.generating = false;
    if (current === ctx) controls();
  }
}
async function open(attempt = 0) {
  if (!visible() || submitting || !ready) return;
  const prior = attempt ? current : null;
  if (!prior) gate('正在识别当前客户','',{busy:true});
  const number = epoch;
  try {
    const peer = await chatPeer(api);
    if (!visible() || number !== epoch) return;
    if (!prior) el('headline').textContent = '正在核对最新消息';
    const info = await api('/service/chat/open',peerData(peer));
    if (!visible() || number !== epoch) return;
    if (await chatPeer(api) !== peer) {
      if (number === epoch) changed();
      return;
    }
    if (!visible() || number !== epoch) return;
    if (prior && (prior.edited || prior.generating || prior.intent || prior.question || el('custom').open ||
        el('reply').matches(':focus') || submitting || el('intent').value)) return;
    clearTimeout(expiryTimer);
    if (info.state === 'confirmed') return gate('这条消息已确认过','请先检查聊天中的发送结果。收到新消息后可刷新。');
    const ctx = current = { peer, number, turn:info.turn, automatic:info.state === 'text' };
    const name = info.name || info.alternate || '当前客户';
    const other = info.alternate && info.alternate !== name &&
      (info.alternateSource === 'remark' ? '你的备注 ' : '对方昵称 ') + info.alternate;
    target(name,[info.company,other].filter(Boolean).join(' · ') || '当前单聊');
    el('quick').hidden = ctx.automatic;
    el('gate').hidden = true;
    el('conversation').hidden = false;
    el('incoming').hidden = !ctx.automatic;
    language.value = info.language;
    expiryTimer = setTimeout(() => {
      if (current === ctx && !submitting) gate('本次接待已超时','请刷新后查看当前消息。');
    }, 600000);
    if (ctx.automatic) {
      el('question').textContent = info.text;
      el('when').textContent = new Date(info.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
      controls();
      void generate(ctx);
    } else {
      const [title,reason] = states[info.state] || ['暂未读取消息','可先直接编辑回复。'];
      el('availability').textContent = title;
      el('reason').textContent = reason;
      const retry = ['busy','catchup','waiting','replied'].includes(info.state) && attempt < 3;
      hint(retry ? '正在等待新消息' : '仅在你确认后发送', retry);
      controls();
      if (retry) refreshTimer = setTimeout(() => {
        if (active(ctx) && !ctx.edited && !ctx.generating && !el('custom').open && !el('intent').value &&
            !el('reply').matches(':focus')) void open(attempt+1);
        else if (active(ctx) && !ctx.generating) hint('仅在你确认后发送');
      }, 3500 + attempt*1200);
    }
  } catch (error) {
    if (number === epoch && !submitting) {
      if (prior && (prior.edited || prior.generating || prior.intent || prior.question)) return;
      gate('未能读取当前单聊',error.message);
    }
  }
}

async function send(event) {
  const ctx = current, text = reply.value.trim();
  if (!event.isTrusted || !ctx || submitting || el('send').disabled || !text || !active(ctx)) return;
  submitting = true;
  clearTimeout(refreshTimer);
  controls();
  notify();
  el('send').lastChild.textContent = '正在核对…';
  let confirmed = false;
  try {
    if (!await samePeer(ctx)) return;
    const permit = await call('confirm',ctx);
    if (!permit.ok || !active(ctx) || ctx.interrupted || text !== reply.value.trim()) throw new Error('未能确认当前草稿，请刷新。');
    ctx.blocked = true;
    confirmed = true;
    el('send').lastChild.textContent = '正在发送…';
    await sendConfirmedText(api,ctx.peer,text,() => active(ctx) && !ctx.interrupted && reply.value.trim() === text);
    if (current === ctx) gate('已发送给当前客户','可在原会话查看。收到新消息后点刷新。');
  } catch (error) {
    if ((confirmed || ctx.interrupted || !visible()) && current === ctx) gate('请核对当前会话',error.message);
    else failure(ctx,error);
  } finally {
    submitting = false;
    if (current === ctx) {
      el('send').lastChild.textContent = '确认发送';
      controls();
    }
  }
}
async function watch() {
  const ctx = current;
  if (!ctx || watching || submitting || !active(ctx) || ctx.blocked) return;
  watching = true;
  try { await samePeer(ctx); }
  catch { if (active(ctx) && !submitting) gate('无法确认当前客户','请点刷新，重新识别。'); }
  finally { watching = false; }
}
async function profile() {
  if (submitting || !discard()) return;
  reset();
  el('chat').hidden = true;
  el('desk').hidden = false;
  history.replaceState(null,'','#profile');
  for (const source of ['/styles.css','/service.css']) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = source;
    document.head.append(link);
  }
  try { await import('/app.js'); }
  catch { el('app').textContent = '档案未能打开，请返回单聊重试。'; }
}
async function init() {
  try {
    const session = await api('/session');
    if (!session.employee && session.wecom && /wxwork/i.test(navigator.userAgent)) {
      location.replace('/auth/wecom?toolbar=1');
      return;
    }
    const user = session.employee;
    if (!user?.roles.includes('admin') || !user.permissions.includes('serviceAI') ||
        !user.permissions.some(p => p === 'serviceOwn' || p === 'serviceAll')) {
      return gate('当前账号暂未开放','原有工作台功能不受影响。',{home:true});
    }
    if (!/wxwork/i.test(navigator.userAgent)) {
      return gate('请从企业微信打开','进入客户单聊，点击工具栏的「AI接待」。',{home:true});
    }
    ready = true;
    if (location.hash === '#profile') return profile();
    await open();
  } catch (error) { gate('连接失败',error.message); }
}
el('refresh').addEventListener('click',() => {
  if (!discard()) return;
  if (!ready) location.reload();
  else void open();
});
el('reply').addEventListener('input',() => {
  if (!current) return;
  current.edited = true;
  clearTimeout(refreshTimer);
  if (!current.blocked) hint('仅发送框内文字，请核对');
  controls();
});
el('intent').addEventListener('input',controls);
el('basis').addEventListener('toggle',() => {
  const box = el('basis');
  if (!box.open || box.hidden) return;
  const covered = box.getBoundingClientRect().bottom - el('actions').getBoundingClientRect().top + 10;
  if (covered > 0) window.scrollBy(0,covered);
});
for (const button of topics) button.addEventListener('click',() =>
  generate(current,{ intent:button.dataset.topic, question:undefined }));
el('compose').addEventListener('click',() =>
  generate(current,{ question:el('intent').value.trim(), intent:undefined }));
el('redo').addEventListener('click',() => generate(current));
language.addEventListener('change',() => {
  if (current && !el('redo').disabled) void generate(current);
});
el('send').addEventListener('click',send);
el('profile').addEventListener('click',profile);
el('back').addEventListener('click',event => {
  event.preventDefault();
  history.replaceState(null,'','/?toolbar=1');
  location.reload();
});
window.addEventListener('pagehide',() => { if (!el('chat').hidden) reset(); });
window.addEventListener('pageshow',event => { if (event.persisted && visible()) location.reload(); });
document.addEventListener('visibilitychange',() => {
  if (el('chat').hidden || !ready) return;
  if (document.hidden) {
    if (submitting) {
      if (current) current.interrupted = true;
      return;
    }
    if (current?.edited) {
      el('conversation').hidden = true;
      el('refresh').disabled = true;
    } else if (current || !el('spinner').hidden) gate('正在核对当前会话','',{busy:true});
  } else if (current?.edited && !submitting) {
    const ctx = current;
    void samePeer(ctx).then(ok => {
      if (ok && active(ctx)) { el('conversation').hidden = false; controls(); }
    }).catch(() => { if (active(ctx)) changed(); });
  } else if (!submitting && !current && !el('spinner').hidden) void open();
});
window.addEventListener('focus',watch);
setInterval(watch,4000);
void init();
