import { assert, HttpError } from './domain.mjs';
import { hasPermission as has } from './permissions.mjs';
import { createClients, canReadClients, pageOf, positiveId, requireRight } from './service-clients.mjs';
import { createKnowledge } from './service-knowledge.mjs';
import { aiConfig, createAssistant } from './service-ai.mjs';
import { createServiceNotices } from './service-notices.mjs';
import { createToolbar } from './service-toolbar.mjs';
import { seedServiceDemo } from './service-demo.mjs';

export function serviceEmployee(user, mode) {
  if (!user || mode === 'team' || (mode === 'admin' && user.roles.includes('admin'))) return user;
  return { ...user, permissions: user.permissions.filter(key => !key.startsWith('service')) };
}

export function createService({ db, domain, demo, env, appKey, appUrl, wecom, rate, history }) {
  const mode = demo ? 'team' : (env.SERVICE_ACCESS || 'admin');
  const clients = createClients(db, domain);
  const knowledge = createKnowledge(db);
  const assistant = createAssistant({ db, clients, knowledge, appKey, history, config: aiConfig(env, demo) });
  const notices = createServiceNotices(db, wecom, demo ? {} : env, appUrl, user => serviceEmployee(user, mode));
  const toolbar = createToolbar({ db, clients, wecom, env, appKey, appUrl });
  if (demo) seedServiceDemo(db, clients, knowledge);
  if (mode !== 'off') assistant.cleanup();
  function summary(user) {
    if (!canReadClients(user)) return;
    return clients.dashboard(user);
  }
  async function api(method, url, authorize, read) {
    const path = url.pathname.slice('/api/service'.length);
    const q = url.searchParams;
    const get = method === 'GET', post = method === 'POST', put = method === 'PUT';
    const before = authorize();
    assert(before.permissions.some(k => k.startsWith('service')), 403, '未开放客服功能');
    const input = post || put ? await read() : null;
    const user = authorize();
    assert(before.id === user.id, 403, '登录身份已变更');
    if (get && path === '/status') return { ...assistant.status(user), toolbar: toolbar.enabled, notices: notices.enabled };
    if (get && path === '/dashboard') return clients.dashboard(user, q.get('focus'), pageOf(q));
    if (get && path === '/clients') return clients.list(user, q);
    if (post && path === '/clients') return clients.create(user, input);
    if (get && path === '/knowledge') return knowledge.list(user, q);
    if (post && path === '/knowledge') return knowledge.save(user, input);
    if (post && path === '/match') {
      requireRight(user, 'serviceAI');
      rate('service-match:' + user.id, 60, 60);
      const c = clients.client(user, positiveId(input.client_id));
      return { items: knowledge.match(user, input.question, c.products) };
    }
    if (path.startsWith('/toolbar/')) {
      rate('service-toolbar:' + user.id, 45, 60);
      if (get && path === '/toolbar/config') return toolbar.config(user);
      if (post && path === '/toolbar/sign') return toolbar.sign(user, input);
      if (post && path === '/toolbar/resolve') return toolbar.verify(user, input, authorize);
      if (post && path === '/toolbar/bind') return toolbar.bind(user, input);
    }
    const article = path.match(/^\/knowledge\/(\d+)(\/history)?$/);
    if (article) {
      const id = positiveId(Number(article[1]));
      if (get && article[2]) return knowledge.history(user, id, q);
      if (put && !article[2]) return knowledge.save(user, input, id);
    }
    const match = path.match(/^\/clients\/(\d+)(?:\/(tasks(?:\/\d+)?|cancel-pending|suggest|feedback|inquiries|unbind|archive))?$/);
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
      if (post && action === 'suggest') return assistant.suggest(user, id, input, authorize, rate);
      if (post && action === 'feedback') return assistant.feedback(user, id, input);
      if (post && action === 'unbind') return toolbar.unbind(user, id, input);
      if (post && action === 'archive' && history?.enabled) {
        requireRight(user, 'serviceAI');
        clients.client(user, id);
        rate('service-archive:' + user.id, 12, 60);
        const messages = await history.recent(user, id);
        const current = authorize();
        assert(current.id === user.id && has(current, 'serviceAI'), 403, '账号状态已变更');
        clients.client(current, id);
        return { messages };
      }
    }
    throw new HttpError(404, '客服接口不存在');
  }
  return { mode, api, clients, summary, notices, cleanup: assistant.cleanup };
}
