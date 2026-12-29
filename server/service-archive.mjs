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

function runWorker(params) {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/python3', ['-I', worker], {
      stdio:['pipe','ignore','ignore','pipe'], env:{ PATH:'/usr/bin:/bin', LANG:'C.UTF-8' },
      cwd:'/', timeout:18000, killSignal:'SIGKILL',
    });
    const fail = () => reject(new HttpError(503, unavailable));
    const chunks = [];
    let size = 0;
    child.once('error', fail);
    child.stdin.on('error', fail);
    child.stdio[3].on('error', fail);
    child.stdio[3].on('data', chunk => {
      size += chunk.length;
      if (size > 65536) { child.kill('SIGKILL'); return fail(); }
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
  async function permission(actor, peer) {
    if (!bearer || expires <= Date.now()) {
      const auth = await request('gettoken', { corpid:corp, corpsecret:secret });
      assert(auth.access_token, 503, unavailable);
      bearer = auth.access_token;
      expires = Date.now() + Math.max(0, Math.min(7000,Number(auth.expires_in) || 300) - 90)*1000;
    }
    const auth = {access_token:bearer};
    const { ids } = await request('msgaudit/get_permit_user_list', auth, {});
    if (!Array.isArray(ids) || !ids.includes(actor)) return {state:'outside'};
    // 上游按企业推送加密流，若实际范围扩大到非试用人员，整条读取路径关闭。
    const settings = roleSettings(db);
    if (!ids.every(id => {
      const row = db.get('SELECT * FROM employees WHERE id=? AND active=1',id);
      const member = row && employeeView(row, settings);
      return member && member.roles.includes('admin') && member.permissions.includes('serviceAI') && canReadClients(member);
    })) return {state:'scope'};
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
  return { enabled:true, latest, confirm };
}
