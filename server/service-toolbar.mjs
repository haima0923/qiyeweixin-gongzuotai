import { createHmac } from 'node:crypto';
import { assert, clean, HttpError } from './domain.mjs';
import { canReadClients, event, requireRevision, requireRight } from './service-clients.mjs';
import { now, token } from './store.mjs';

export function contactHash(key, corp, externalId) {
  return createHmac('sha256', key).update('wecom-contact:' + corp + ':' + externalId).digest('hex');
}

export function createToolbar({ db, clients, wecom, env, appKey, appUrl }) {
  const enabled = wecom.enabled && env.SERVICE_WECOM_TOOLBAR === '1';
  const corpId = env.WECOM_CORP_ID, agentId = env.WECOM_AGENT_ID;
  const pending = new Map();
  const cleanup = () => {
    for (const [key, p] of pending) if (p.expires <= Date.now()) pending.delete(key);
  };
  const guard = user => {
    requireRight(user, 'serviceAI');
    assert(canReadClients(user), 403, '没有客户台账权限');
    assert(enabled, 503, '未启用企微单聊工具栏，请从工作台选择客户');
  };
  const signingUrl = appUrl + '/?toolbar=1';
  async function sign(user, input) {
    guard(user);
    assert(input.url === signingUrl && ['corp','agent'].includes(input.kind), 400, '签名地址无效，请从企微单聊工具栏重新打开');
    try {
      return await wecom.signature(signingUrl, input.kind === 'agent');
    } catch { throw new HttpError(502, '企微签名失败，请核对可信域名、出口 IP 和应用权限'); }
  }
  async function identify(user, input, authorize) {
    guard(user);
    const value = clean(input.userId, 128, '外部联系人');
    assert(input.entry === 'single_chat_tools' && /^[a-zA-Z0-9_-]{5,128}$/.test(value), 400, '请从客户单聊工具栏打开');
    let contact;
    try { contact = await wecom.contactFor(user.id, value); }
    catch (error) {
      if (error.wecomCode === 48002) throw new HttpError(502, '当前应用未获得企微客户联系接口权限（48002），请核对可调用应用');
      throw new HttpError(502, '企微未能核实客户关系，请检查客户联系权限和可见范围');
    }
    const current = authorize();
    guard(current);
    assert(user.id === current.id && contact, 403, '无法确认当前员工是该客户的跟进人');
    const hash = contactHash(appKey, corpId, value);
    return { contact, hash, external: value, current };
  }
  async function verify(user, input, authorize) {
    const { contact, hash, current } = await identify(user, input, authorize);
    const match = db.get('SELECT id FROM service_clients WHERE external_hash=?', hash);
    if (match) {
      clients.client(current, match.id);
      return { client_id: match.id };
    }
    cleanup();
    const proof = token();
    if (pending.size >= 500) pending.delete(pending.keys().next().value);
    pending.set(proof, { actor: user.id, hash, allowNumber: !contact.name, expires: Date.now() + 180000 });
    return { proof, name: contact.name, company: contact.company,
      nameSource: contact.nameSource, companySource: contact.companySource,
      ...(contact.alternateName && { alternateName: contact.alternateName, alternateSource: contact.alternateSource }) };
  }
  function bind(user, input) {
    guard(user);
    const proof = clean(input.proof, 64, '关联凭证');
    const p = pending.get(proof);
    assert(p && p.actor === user.id && p.expires > Date.now(), 409, '客户关联已失效，请重新识别');
    const numbered = input.action === 'numbered';
    if (numbered) assert(p.allowNumber && !clean(input.name, 80, '客户称呼', false), 409, '称呼已变化，请重新识别并核对后建档');
    const result = input.action === 'create' || numbered
      ? clients.create(user, { name: input.name, company: input.company, source: '企业微信单聊', numbered }, p.hash)
      : db.transaction(() => {
        assert(input.action === 'bind', 400, '请选择新建或关联档案');
        const c = clients.client(user, input.client_id, 'edit');
        requireRevision(c, input.revision);
        assert(!c.linked && c.owner === user.id, 403, '请选择本人负责且尚未绑定的客户');
        assert(!db.get('SELECT 1 FROM service_clients WHERE external_hash=?', p.hash), 409, '客户已经关联，请重新识别');
        const time = now();
        db.run(`UPDATE service_clients SET external_hash=?,linked_at=?,linked_by=?,updated_at=?,revision=revision+1
          WHERE id=?`, p.hash, time, user.id, time, c.id);
        event(db, c.id, user, 'contact', '从企微单聊确认关联联系人');
        return { id: c.id };
      });
    pending.delete(proof);
    return result;
  }
  function unbind(user, id, input) {
    requireRight(user, 'serviceAssign');
    return db.transaction(() => {
      const c = clients.client(user, id, 'edit');
      requireRevision(c, input.revision);
      assert(c.linked, 409, '客户尚未绑定');
      db.run(`UPDATE service_clients SET external_hash=NULL,linked_at=NULL,linked_by=NULL,updated_at=?,revision=revision+1 WHERE id=?`,
        now(), c.id);
      event(db, c.id, user, 'contact', '解除企微联系人关联');
      return { id: c.id };
    });
  }
  function config(user) {
    guard(user);
    return { corpId, agentId };
  }
  return { enabled, sign, identify, verify, bind, unbind, config };
}
