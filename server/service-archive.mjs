import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assert, HttpError } from './domain.mjs';
import { employeeView, roleSettings } from './permissions.mjs';
import { canReadClients } from './service-clients.mjs';

const worker = fileURLToPath(new URL('./wecom-archive.py', import.meta.url));
const unavailable = '暂时无法核实会话存档，请稍后重新读取';
const consentChanged = '客户授权状态已变化，已停止读取，请刷新';
const age = 15 * 60 * 1000;

function runWorker({signal, ...params}) {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/python3', ['-I', worker], {
      stdio:['pipe','ignore','ignore','pipe'], env:{ PATH:'/usr/bin:/bin', LANG:'C.UTF-8' },
      cwd:'/', timeout:18000, killSignal:'SIGKILL', signal,
    });
    const fail = () => reject(new HttpError(503, unavailable));
    const chunks = [];
    let size = 0;
    child.once('error', fail);
    child.stdin.on('error', fail);
    child.stdio[3].on('error', fail);
    child.stdio[3].on('data', chunk => {
      size += chunk.length;
      if (size > (params.mode === 'review' ? 2*1024*1024 : 65536)) { child.kill('SIGKILL'); return fail(); }
      chunks.push(chunk);
    });
    child.once('close', code => {
      if (code !== 0) return fail();
      try { resolve(JSON.parse(Buffer.concat(chunks).toString())); }
      catch { fail(); }
    });
    child.stdin.end(JSON.stringify(params));
  });
}

// 独立的会话存档 Secret，不接受普通应用凭据；只有配置了凭据的生产试用才启动按需读取。
export function createChatArchive({ env, db, fetchImpl = fetch, reader = runWorker, read = readFileSync }) {
  if (env.SERVICE_CHAT_ARCHIVE !== '1') return { enabled:false };
  const directory = env.CREDENTIALS_DIRECTORY;
  const corp = env.WECOM_CORP_ID;
  let credentials;
  try {
    credentials = JSON.parse(read(join(directory,'wx-archive.json'),'utf8'));
    if (!corp || !credentials?.secret || credentials.secret === env.WECOM_SECRET ||
        !Number.isSafeInteger(credentials.version) || credentials.version < 1) throw new Error();
  } catch {
    return { enabled:true, latest:async () => ({state:'setup'}) };
  }
  const { secret, version } = credentials;
  let bearer = '', expires = 0, cursor = '0', reading = false;
  async function request(path, params, data) {
    try {
      const url = new URL('https://qyapi.weixin.qq.com/cgi-bin/' + path);
      url.search = new URLSearchParams(params).toString();
      const response = await fetchImpl(url, {
        redirect:'error', signal:AbortSignal.timeout(4500),
        ...(data && { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(data) }),
      });
      if (!response.ok) throw new Error();
      const value = await response.json();
      if (value.errcode !== 0) { bearer = ''; throw new Error(); }
      return value;
    } catch { throw new HttpError(503, unavailable); }
  }
  async function permit(actor, single = false) {
    if (!bearer || expires <= Date.now()) {
      const auth = await request('gettoken', { corpid:corp, corpsecret:secret });
      assert(auth.access_token, 503, unavailable);
      bearer = auth.access_token;
      expires = Date.now() + Math.max(0, Math.min(7000,Number(auth.expires_in) || 300) - 90)*1000;
    }
    const auth = {access_token:bearer};
    const { ids } = await request('msgaudit/get_permit_user_list', auth, {});
    if (!Array.isArray(ids) || !ids.includes(actor)) return {state:'outside'};
    if (single && ids.length !== 1) return {state:'scope'};
    // 上游按企业推送加密流，若实际范围扩大到非试用人员，整条读取路径关闭。
    const settings = roleSettings(db);
    if (!ids.every(id => {
      const row = db.get('SELECT * FROM employees WHERE id=? AND active=1',id);
      const member = row && employeeView(row, settings);
      return member && member.roles.includes('admin') && member.permissions.includes('serviceAI') && canReadClients(member);
    })) return {state:'scope'};
    return {state:'granted',auth};
  }
  async function permission(actor, peer) {
    const scope = await permit(actor);
    if (scope.state !== 'granted') return scope;
    const {auth} = scope;
    // exteranalopenid 为企微 check_single_agree 接口使用的实际拼写。
    const pair = { userid:actor, exteranalopenid:peer };
    const result = await request('msgaudit/check_single_agree', auth, { info:[pair] });
    const matches = Array.isArray(result.agreeinfo) && result.agreeinfo.filter(x =>
      x.userid === actor && x.exteranalopenid === peer);
    if (!matches || matches.length !== 1 || matches[0].agree_status !== 'Agree') return {state:'consent'};
    const since = Number(matches[0].status_change_time) * 1000;
    if (!Number.isSafeInteger(since) || since <= 0 || since > Date.now()) return {state:'consent'};
    return {state:'granted',since};
  }
  async function confirm(actor, peer, since) {
    const current = await permission(actor, peer);
    assert(current.state === 'granted' && current.since === since, 409, consentChanged);
  }
  async function latest(actor, peer) {
    const access = await permission(actor,peer);
    if (access.state !== 'granted') return access;
    if (reading) return {state:'busy'};
    reading = true;
    try {
      const result = await reader({ corp, secret, version, pem:join(directory,'wx-archive.pem'),
        actor, peer, cursor, earliest:Math.max(access.since, Date.now()-age) });
      if (typeof result.cursor === 'string' && /^\d{1,20}$/.test(result.cursor)) cursor = result.cursor;
      if (['waiting','replied','revoked','media','catchup','version','oversize','empty'].includes(result.state)) {
        return {state:result.state};
      }
      assert(result.state === 'text' && typeof result.id === 'string' && result.id.length > 0 &&
        typeof result.text === 'string' && result.text.trim() && result.text.length <= 4000 &&
        Number.isSafeInteger(result.at) && result.at >= Math.max(access.since, Date.now()-age) &&
        result.at <= Date.now()+5000, 503, unavailable);
      await confirm(actor, peer, access.since);
      return {state:'text', id:result.id, text:result.text, at:result.at, since:access.since};
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(503,unavailable);
    } finally { reading = false; }
  }
  // 整理回复须另外启用。仅允许唯一开启存档的超管，服务端确定成员和客户，浏览器不能指定。
  async function soleOwner(actor) {
    return (await permit(actor,true)).state === 'granted';
  }
  async function approved(actor, getContacts, signal, prior) {
    const scope = await permit(actor,true);
    assert(scope.state === 'granted',403,'存档范围已变化，已停止整理');
    signal.throwIfAborted();
    const raw = await getContacts(actor);
    assert(Array.isArray(raw) && raw.length <= 10000,503,unavailable);
    const peers = [...new Set(raw)].filter(p=>typeof p === 'string' && p !== actor && /^[\w-]{3,128}$/.test(p));
    const wanted = prior ? peers.filter(p=>prior.has(p)) : peers;
    const result = new Map();
    async function batch(start) {
      signal.throwIfAborted();
      const ids = new Set(wanted.slice(start,start+100));
      const info = [...ids].map(exteranalopenid=>({userid:actor,exteranalopenid}));
      const { agreeinfo } = await request('msgaudit/check_single_agree',scope.auth,{info});
      assert(Array.isArray(agreeinfo),503,unavailable);
      for (const row of agreeinfo) {
        const peer = row.exteranalopenid;
        assert(row.userid === actor && ids.delete(peer),503,unavailable);
        const since = Number(row.status_change_time)*1000;
        if (row.agree_status === 'Agree' && Number.isSafeInteger(since) && since > 0 && since <= Date.now()) {
          result.set(peer,since);
        }
      }
    }
    for (let start=0; start<wanted.length; start+=400) {
      await Promise.all([0,100,200,300].filter(k=>start+k<wanted.length).map(k=>batch(start+k)));
    }
    return result;
  }
  async function review(actor,{ getContacts, floor, after, signal, check }) {
    try {
      const before = await approved(actor,getContacts,signal);
      signal.throwIfAborted();
      check();
      if (!before.size) return { allowed:before, events:[], cursor:'0', limited:false };
      const from = Math.max(floor,Date.now()-5*86400000);
      const approvedSince = Object.fromEntries([...before].map(([p,t])=>[p,Math.max(from,t)]));
      const result = await reader({ corp, secret, version, pem:join(directory,'wx-archive.pem'),
        mode:'review', actor, approved:approvedSince, cursor:after, signal });
      assert(result.state === 'reviewed' && /^\d{1,20}$/.test(result.cursor) &&
        typeof result.cursor === 'string' && typeof result.limited === 'boolean' &&
        Array.isArray(result.events) && result.events.length <= 600,503,unavailable);
      signal.throwIfAborted();
      check();
      const final = await approved(actor,getContacts,signal,before);
      for (const [peer,time] of before) if (final.get(peer) !== time) before.delete(peer);
      const events = result.events.filter(e => before.has(e.peer) && Number.isSafeInteger(e.at) &&
        e.at >= approvedSince[e.peer] && e.at <= Date.now()+5000);
      signal.throwIfAborted();
      check();
      return {allowed:before,events,cursor:result.cursor,limited:result.limited};
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(503,unavailable);
    }
  }
  return { enabled:true, latest, confirm, soleOwner, review };
}
