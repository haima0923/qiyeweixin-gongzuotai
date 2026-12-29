// 仅核查当前企微应用及有资格使用侧栏的员工。不读取任何客户、聊天或消息。
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { employeeView, roleSettings } from '../server/permissions.mjs';
import { createWeCom } from '../server/integrations.mjs';
import { serviceEmployee } from '../server/service.mjs';

export function eligibleStaff(db, env) {
  const roles = roleSettings({ all:(sql,...args) => db.prepare(sql).all(...args) });
  const staff = db.prepare('SELECT * FROM employees WHERE active=1').all()
    .map(row => serviceEmployee(employeeView(row,roles),env.SERVICE_ACCESS || 'admin'));
  const canUse = u => u.permissions.includes('serviceAI') &&
    u.permissions.some(p=>p==='serviceOwn' || p==='serviceAll');
  return {
    admins:staff.filter(u=>u.roles.includes('admin') && canUse(u)).map(({id})=>({id})),
    others:staff.filter(u=>!u.roles.includes('admin') && canUse(u)).length,
  };
}

async function readAPI(route, params) {
  const target = new URL('https://qyapi.weixin.qq.com/cgi-bin/' + route);
  target.search = new URLSearchParams(params);
  const response = await fetch(target,{redirect:'error',signal:AbortSignal.timeout(9000)});
  if (!response.ok) throw new Error('WeCom HTTP');
  return response.json();
}

export async function diagnose(env, staff, upstream = readAPI) {
  const main = createWeCom(env);
  const { admins,others } = staff;
  const status = {
    adminCount:admins.length, otherCount:others,
    pilot:(env.SERVICE_ACCESS || 'admin')==='admin' && admins.length>0 && others===0,
    configured:main.enabled && env.SERVICE_WECOM_TOOLBAR==='1', serverReady:false,
  };
  if (!status.pilot || !status.configured) return status;
  const api = async (key,route,params) => {
    const result = await upstream(route,params);
    status[key] = Number.isInteger(result?.errcode) ? result.errcode : -1;
    return result;
  };
  try {
    const auth = await api('tokenCode','gettoken',{corpid:env.WECOM_CORP_ID,
      corpsecret:env.WECOM_SECRET});
    if (status.tokenCode || !auth.access_token) return status;
    const token = {access_token:auth.access_token};
    const agent = await api('agentCode','agent/get',{...token,agentid:env.WECOM_AGENT_ID});
    if (status.agentCode) return status;
    const origin = new URL(env.APP_URL);
    status.active = String(agent.agentid)===env.WECOM_AGENT_ID && agent.close===0;
    status.domain = origin.protocol==='https:' && agent.redirect_domain===origin.host;
    status.departmentScoped = (agent.allow_partys?.partyid?.length || 0) > 0;
    if (!status.active) return status;
    const list = await api('contactCode','externalcontact/get_follow_user_list',token);
    if (status.contactCode===0 && Array.isArray(list.follow_user)) {
      const people = new Set(list.follow_user);
      status.covered = admins.filter(a=>people.has(a.id)).length;
    }
    const corp = await api('corpTicketCode','get_jsapi_ticket',token);
    const app = await api('appTicketCode','ticket/get',{...token,type:'agent_config'});
    status.tickets = Boolean(status.corpTicketCode===0 && status.appTicketCode===0 && corp.ticket && app.ticket);
    status.serverReady = Boolean(status.pilot && status.active && status.domain && status.tickets &&
      status.covered===admins.length && status.contactCode===0);
    return status;
  } catch {
    return {...status,unreachable:true};
  }
}

export function localStaff(env) {
  const db = new DatabaseSync(resolve(env.DB_PATH || 'data/production.sqlite'),{readOnly:true});
  try {
    return eligibleStaff(db,env);
  } finally { db.close(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  try {
    const report = await diagnose(process.env,localStaff(process.env));
    console.log(JSON.stringify(report));
    if (!report.serverReady) process.exitCode=2;
  } catch {
    console.error('侧栏核对未完成，请检查后台环境文件、工作目录和数据库读权限。');
    process.exitCode=1;
  }
}
