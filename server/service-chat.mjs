import { createHmac } from 'node:crypto';
import { assert, clean, HttpError } from './domain.mjs';
import { requireRight, canReadClients } from './service-clients.mjs';
import { chatDraft } from './service-ai.mjs';
import { questionFor } from './service-questions.mjs';
import { token } from './store.mjs';

const expired = '本次接待已失效，请重新识别当前会话';
const changed = '会话有变化，请刷新查看最新消息后再回复';
const lifetime = 10 * 60 * 1000;
const intents = {
  quote:true, track:true, time:true, battery:true, damage:true, warehouse:true,
};

export function chatLanguage(text) {
  if (/\p{Script=Han}/u.test(text)) return 'zh';
  if (/\p{Script=Arabic}/u.test(text)) return 'ar';
  if (/\b(bonjour|bonsoir|salut|merci|je|combien|prix|devis|colis|livraison|pour|vous|svp|quel|quelle|mon|une|tarifs?|peux|chez|poids|marchandise|entrep[oô]t|suivi|douane|frais|d[eé]lais?|fret|batterie|v[eê]tements?|chaussures|cartons de|au maroc|ch7al)\b/i.test(text)) return 'fr';
  if (/\b(package|cost|shipping|how|would|you|where|when|please|can|my|quote|delivery|price|hi|hello|thank|thanks)\b/i.test(text)) return 'en';
  if (/[àâçéèêëîïôûùüœ]|\b(est|des|au|les|sur)\b/i.test(text)) return 'fr';
  return /[a-z]{2,}/i.test(text) ? 'en' : 'zh';
}

function admin(user) {
  requireRight(user,'serviceAI');
  assert(user.roles.includes('admin') && canReadClients(user), 403, '仅向参与试用的超级管理员开放');
  return user;
}

// 临时令牌不进入 URL、数据库或客户端持久存储。确认接口只做核对，实际发送由当前页面的原生企微接口完成。
export function createChat({ toolbar, knowledge, config, archive, rate, appKey, draft = chatDraft, learning }) {
  const turns = new Map(), confirmations = new Map(), running = new Set();
  function remember(map, key, value, ttl) {
    if (map.size >= 200) map.delete(map.keys().next().value);
    map.set(key, value);
    setTimeout(() => { if (map.get(key) === value) map.delete(key); }, ttl).unref();
  }
  function fingerprint(hash, msg) {
    return createHmac('sha256', appKey).update(JSON.stringify([hash, msg.id, msg.at, msg.text, msg.since])).digest('hex');
  }
  async function call(action, user, input, authorize, session) {
    admin(user);
    const check = () => {
      const current = admin(authorize());
      assert(current.id === user.id, 403, '登录身份已变化');
      return current;
    };
    const who = () => toolbar.identify(check(), input, check);
    const latest = async external => {
      const message = archive?.enabled ? await archive.latest(user.id, external) : { state:'disabled' };
      check();
      return message;
    };
    if (action === 'open') {
      rate('chat-open:' + user.id, 24, 60);
      const { contact, external, hash } = await who();
      const msg = await latest(external);
      learning?.onOpen(check(),check,msg.state);
      const incoming = msg.state === 'text';
      const key = token();
      const turn = { actor:user.id, session, hash, state:msg.state, until:Date.now()+lifetime,
        mark:incoming ? fingerprint(hash,msg) : null, since:msg.since, question:incoming ? msg.text : '',
        language:incoming ? chatLanguage(msg.text) : 'zh' };
      if (turn.mark && confirmations.has(turn.mark)) return { name:contact.name, state:'confirmed' };
      remember(turns, key, turn, lifetime);
      return { turn:key, name:contact.name, alternate:contact.alternateName, alternateSource:contact.alternateSource, company:contact.company,
        state:msg.state, language:turn.language, ...(incoming && { text:msg.text, at:msg.at }) };
    }
    const key = clean(input.turn, 64, '接待凭证');
    const turn = turns.get(key);
    function valid() {
      check();
      assert(turn && turn === turns.get(key) && turn.actor === user.id && turn.session === session &&
        turn.until > Date.now() && !turn.locked && (!turn.mark || !confirmations.has(turn.mark)), 409, expired);
    }
    valid();
    async function recheck() {
      const { external, hash } = await who();
      valid();
      assert(hash === turn.hash, 409, '客户已切换，请重新识别');
      if (turn.mark) {
        const msg = await latest(external);
        valid();
        assert(msg.state !== 'busy', 503, '会话正在核对中，请稍后重试');
        assert(msg.state === 'text' && fingerprint(hash,msg) === turn.mark, 409, changed);
      } else if (['waiting','replied','media','oversize','empty','revoked'].includes(turn.state)) {
        const msg = await latest(external);
        valid();
        assert(msg.state === turn.state, 409, changed);
      }
      if (turn.job?.result) assert(knowledge.current(turn.job.result.sources), 409, '参考知识已变更，请重新生成');
      if (turn.job?.result?.guide?.historyHit) requireRight(check(),'quoteLibrary');
      const revision=turn.job?.result?.guide?.personal;
      if (revision) assert(learning?.valid(check(),revision),409,'个人回复习惯已更新，请重新生成');
    }
    if (action === 'draft') {
      const language = input.language ?? turn.language;
      assert(['zh','en','ar','fr'].includes(language), 400, '请选择回复语言');
      const quick = !turn.question && typeof input.intent === 'string' && Object.hasOwn(intents,input.intent);
      const question = turn.question || (quick ? '' : clean(input.question, 1000, '想问 AI 的问题'));
      if (quick) rate('chat-quick:' + user.id, 30, 60);
      if (turn.mark) {
        const { external, hash } = await who();
        valid();
        assert(hash === turn.hash, 409, changed);
        await archive.confirm(user.id, external, turn.since);
        valid();
      }
      assert(!running.has(user.id), 429, '已有回复正在生成，请稍后再试');
      // 依据明确的本地问答不占用模型配额，仍限制每位员工的起草次数。
      if (!quick) rate('chat-draft:' + user.id, 24, 60);
      running.add(user.id);
      const job = { id:token(), alternate:!turn.job?.alternate && !!turn.job };
      turn.job = job;
      void (async () => {
        try {
          job.result = quick ? { reply:questionFor({ language, intent:input.intent, manual:true, alternate:job.alternate }),
            quick:true, needsHuman:true, sources:[] } :
            await draft({ user:check(), question, language, knowledge, config, alternate:job.alternate, personal:!!turn.mark,
              reserveModel:()=>rate('service-ai:' + user.id, config.limit, 60) });
        }
        catch (e) { job.error = e instanceof HttpError ? e : new HttpError(502, '暂未生成回复，可直接编辑'); }
        finally { running.delete(user.id); }
      })();
      return { job:job.id };
    }
    if (action === 'result') {
      rate('chat-result:' + user.id, 120, 60);
      const job = turn.job;
      assert(job && job.id === input.job, 409, expired);
      if (job.error) throw job.error;
      if (!job.result) return { pending:true };
      await recheck();
      valid();
      assert(job === turn.job, 409, expired);
      learning?.exclude(check(),job.result.reply);
      return { reply:job.result.reply, needsHuman:job.result.needsHuman, clarification:job.result.clarification,
        quick:job.result.quick, guided:job.result.guided, references:job.result.sources.length, guide:job.result.guide };
    }
    if (action === 'confirm') {
      rate('chat-confirm:' + user.id, 20, 60);
      await recheck();
      valid();
      turn.locked = true;
      turns.delete(key);
      if (turn.mark) remember(confirmations, turn.mark, true, 30 * 60 * 1000);
      return { ok:true };
    }
    throw new HttpError(404, '接待操作不存在');
  }
  return { call };
}
