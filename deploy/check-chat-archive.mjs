// 独立存档凭据只从标准输入或受限文件读取。此检查不拉取会话、不自动激活、不覆盖密钥。
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { createPublicKey } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { localStaff } from './check-toolbar.mjs';

const dir = '/etc/barsan-quote-archive';
const path = dir + '/wx-archive.json';

export async function verifyArchive(env,staff,credentials,fetchImpl=fetch) {
  const {secret,version} = credentials;
  const failed = why => ({ok:false,reason:why});
  if (env.SERVICE_ACCESS !== 'admin' || env.SERVICE_WECOM_TOOLBAR !== '1' || !staff.admins.length ||
      staff.others !== 0 || !env.WECOM_CORP_ID) return failed('pilot');
  if (typeof secret !== 'string' || !/^[a-zA-Z0-9_-]{16,128}$/.test(secret) ||
      secret === env.WECOM_SECRET || !Number.isSafeInteger(version) || version < 1) return failed('credentials');
  async function request(name,params,data) {
    const url=new URL('https://qyapi.weixin.qq.com/cgi-bin/'+name);
    url.search=new URLSearchParams(params);
    const res=await fetchImpl(url,{redirect:'error',signal:AbortSignal.timeout(6500),
      ...(data && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})});
    if (!res.ok) throw new Error();
    return res.json();
  }
  try {
    const auth=await request('gettoken',{corpid:env.WECOM_CORP_ID,corpsecret:secret});
    if (auth.errcode!==0 || !auth.access_token) return failed('token');
    const users=await request('msgaudit/get_permit_user_list',{access_token:auth.access_token},{});
    if (users.errcode!==0 || !Array.isArray(users.ids)) return failed('permit');
    const allowed=new Set(staff.admins.map(a=>a.id));
    if (!users.ids.length || !users.ids.every(id=>allowed.has(id))) return failed('scope');
    return {ok:true,participants:users.ids.length,version};
  } catch { return failed('network'); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  try {
    const stage=process.argv[2]==='--stage';
    if (process.getuid()!==0 || (statSync(dir).mode & 0o077) || (statSync(dir+'/wx-archive.pem').mode & 0o077)) throw new Error();
    if (stage && process.stdin.isTTY) throw new Error();
    const key=createPublicKey(readFileSync(dir+'/wx-archive.pem'));
    if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength !== 2048 ||
        key.export({format:'pem',type:'spki'})!==readFileSync(dir+'/public.pem','utf8')) throw new Error();
    const {secret,version}=JSON.parse(readFileSync(stage ? 0 : path,'utf8'));
    const result=await verifyArchive(process.env,localStaff(process.env),{secret,version});
    if (result.ok && stage) writeFileSync(path,JSON.stringify({secret,version}),{flag:'wx',mode:0o600});
    process.stdout.write(JSON.stringify(result)+'\n');
    if (!result.ok) process.exitCode=2;
  } catch {
    process.stdout.write('{"ok":false,"reason":"local"}\n');
    process.exitCode=1;
  }
}
