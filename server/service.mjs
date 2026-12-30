import { assert, clean, HttpError } from './domain.mjs';
import { hasPermission as has, roleSettings } from './permissions.mjs';
import { createClients, canReadClients, pageOf, positiveId, requireRight } from './service-clients.mjs';
import { createKnowledge } from './service-knowledge.mjs';
import { aiConfig, createAssistant, previewKnowledge } from './service-ai.mjs';
import { createServiceNotices } from './service-notices.mjs';
import { createToolbar } from './service-toolbar.mjs';
import { createChat, chatLanguage } from './service-chat.mjs';
import { createChatArchive } from './service-archive.mjs';
import { createLearning } from './service-learning.mjs';
import { seedServiceDemo } from './service-demo.mjs';

export function serviceEmployee(user, mode) {
  if (!user || mode === 'team' || (mode === 'admin' && user.roles.includes('admin'))) return user;
  return { ...user, permissions: user.permissions.filter(key => !key.startsWith('service')) };
}

// 显式选择试用时，仅补充已自定义超管岗位缺少的客服权限。此后管理员的手动撤权优先。
export function grantAdminPilot(db) {
  return db.transaction(() => {
    const result = db.run('INSERT OR IGNORE INTO service_migrations(name,applied_at) VALUES (?,?)',
      'admin-pilot-v1', new Date().toISOString());
    if (!result.changes) return false;
    const saved = db.get("SELECT permissions FROM role_permissions WHERE role='admin'");
    if (!saved) return false;
    const chosen = JSON.parse(saved.permissions);
    const missing = roleSettings(db).admin.recommended.filter(key => key.startsWith('service') && !chosen.includes(key));
    if (!missing.length) return false;
    db.run("UPDATE role_permissions SET permissions=?,revision=revision+1 WHERE role='admin'",
      JSON.stringify([...chosen, ...missing]));
    return true;
  });
}

export function createService({ db, domain, demo, env, appKey, appUrl, wecom, rate, history, chatArchive, chatModel }) {
  const requested = demo ? (env.DEMO_SERVICE_ACCESS || 'team') : (env.SERVICE_ACCESS || 'admin');
  const mode = ['team','admin'].includes(requested) ? requested : 'off';
  if (!demo && mode === 'admin' && env.SERVICE_GRANT_ADMIN === '1') grantAdminPilot(db);
  const scopeUser = user => serviceEmployee(user, mode);
  const clients = createClients(db, domain, scopeUser);
  const archive = chatArchive ?? (!demo && createChatArchive({ env, db }));
  const learning = createLearning({db,mode,archive,wecom,appKey});
  const knowledge = createKnowledge(db,learning);
  const assistant = createAssistant({ db, clients, knowledge, appKey, history, config: aiConfig(env, demo) });
  const notices = createServiceNotices(db, wecom, demo ? {} : env, appUrl, scopeUser);
  const toolbar = createToolbar({ db, clients, wecom, env, appKey, appUrl });
  const chat = createChat({ toolbar, knowledge, archive, rate, appKey, config:aiConfig(env,demo), draft:chatModel, learning });
  if (demo && mode !== 'off' && env.DEMO_SERVICE_SEED !== '0') seedServiceDemo(db, createClients(db, domain), knowledge);
  const cleanup = ()=>{ assistant.cleanup(); learning.cleanup(); };
  if (mode !== 'off') cleanup();
  function summary(user) {
    if (!canReadClients(user)) return;
    return clients.dashboard(user);
  }
  async function api(method, url, authorize, read, session) {
    const path = url.pathname.slice('/api/service'.length);
    const q = url.searchParams;
    const get = method === 'GET', post = method === 'POST', put = method === 'PUT';
    const authorized = () => scopeUser(authorize());
    const before = authorized();
    assert(before.permissions.some(k => k.startsWith('service')), 403, '未开放客服功能');
    const input = post || put ? await read() : null;
    const user = authorized();
    assert(user.permissions.some(k => k.startsWith('service')), 403, '未开放客服功能');
    assert(before.id === user.id, 403, '登录身份已变更');
    const setupNeeded = () => has(user, 'serviceKnowledge') && !db.get('SELECT 1 FROM service_knowledge WHERE enabled=1 LIMIT 1');
    if (get && path === '/status') return { ...assistant.status(user), toolbar: toolbar.enabled, notices: notices.enabled, setupNeeded:setupNeeded() };
    if (get && path === '/dashboard') return { ...clients.dashboard(user, q.get('focus'), pageOf(q)), canTest: notices.canTest(user) };
    if (post && path === '/notices/test') return notices.testSelf(user, input, rate);
    if (get && path === '/clients') return { ...clients.list(user, q), setupNeeded:setupNeeded() };
    if (post && path === '/clients') return clients.create(user, input);
    if (get && path === '/knowledge') return {...knowledge.list(user, q),...(learning.allowed(user) && {learning:true})};
    if (get && path === '/knowledge/learning') return learning.report(user);
    if (post && path === '/knowledge/learning') {
      rate('knowledge-learning:' + user.id, 12, 60);
      return learning.change(user,input,authorized);
    }
    if (post && path === '/knowledge') return knowledge.save(user, input);
    if (post && path === '/knowledge/templates') return knowledge.enableTemplates(user, input);
    if (post && path === '/knowledge/preview') {
      rate('knowledge-preview:' + user.id, 30, 60);
      const question = clean(input.question,1000,'试问内容');
      return previewKnowledge(user,knowledge,question,input.language || chatLanguage(question));
    }
    if (post && path === '/match') {
      requireRight(user, 'serviceAI');
      rate('service-match:' + user.id, 60, 60);
      const c = clients.client(user, positiveId(input.client_id));
      return { items: knowledge.match(user, input.question, c.products) };
    }
    if (post && path.startsWith('/chat/')) return chat.call(path.slice(6), user, input, authorized, session);
    if (path.startsWith('/toolbar/')) {
      rate('service-toolbar:' + user.id, 45, 60);
      if (get && path === '/toolbar/config') return toolbar.config(user);
      if (post && path === '/toolbar/sign') return toolbar.sign(user, input);
      if (post && path === '/toolbar/resolve') return toolbar.verify(user, input, authorized);
      if (post && path === '/toolbar/bind') return toolbar.bind(user, input);
    }
    const article = path.match(/^\/knowledge\/(\d+)(\/history)?$/);
    if (article) {
      const id = positiveId(Number(article[1]));
      if (get && article[2]) return knowledge.history(user, id, q);
      if (get && !article[2]) return knowledge.reference(user, id, Number(q.get('revision')));
      if (put && !article[2]) return knowledge.save(user, input, id);
    }
    const match = path.match(/^\/clients\/(\d+)(?:\/(tasks(?:\/\d+)?|cancel-pending|suggest|suggestion-result|feedback|inquiries|unbind|archive))?$/);
    if (match) {
      const id = positiveId(Number(match[1]));
      const action = match[2];
      if (get && !action) return clients.detail(user, id);
      if (put && !action) return clients.update(user, id, input);
      if (get && action === 'inquiries') return clients.linkable(user, id, q);
      if (post && action === 'inquiries') return clients.link(user, id, input);
      if (post && action === 'tasks') return clients.task(user, id, input);
      if (put && action?.startsWith('tasks/')) return clients.task(user, id, input, positiveId(Number(action.slice(6))));
      if (post && action === 'cancel-pending') return clients.cancelPending(user, id, input);
      if (post && action === 'suggest') {
        return input.defer === true ? assistant.start(user, id, input, authorized, rate) :
          assistant.suggest(user, id, input, authorized, rate);
      }
      if (post && action === 'suggestion-result') {
        rate('service-ai-result:' + user.id, 120, 60);
        return assistant.result(user, id, input.handle);
      }
      if (post && action === 'feedback') return assistant.feedback(user, id, input);
      if (post && action === 'unbind') return toolbar.unbind(user, id, input);
      if (post && action === 'archive' && history?.enabled) {
        requireRight(user, 'serviceAI');
        clients.client(user, id);
        rate('service-archive:' + user.id, 12, 60);
        const messages = await history.recent(user, id);
        const current = authorized();
        assert(current.id === user.id && has(current, 'serviceAI'), 403, '账号状态已变更');
        clients.client(current, id);
        return { messages };
      }
    }
    throw new HttpError(404, '客服接口不存在');
  }
  return { mode, api, clients, summary, notices, cleanup };
}
