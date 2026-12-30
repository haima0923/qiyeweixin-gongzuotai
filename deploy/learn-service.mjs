// 仅在企业主确认用途覆盖后，使用现有服务身份和单独的会话存档凭据执行。
// 不接受客户端指定成员、联系人或消息。标准输出仅含预定义分类及汇总计数。
import { openStore } from '../server/store.mjs';
import { employeeView, roleSettings } from '../server/permissions.mjs';
import { createChatArchive } from '../server/service-archive.mjs';
import { createWeCom } from '../server/integrations.mjs';
import { createLearning } from '../server/service-learning.mjs';
import { localStaff } from './check-toolbar.mjs';

const env=process.env;
const op=process.argv[2];
let db;
try {
  if (env.SERVICE_ACCESS!=='admin' || env.SERVICE_CHAT_ARCHIVE!=='1' || env.SERVICE_WECOM_TOOLBAR!=='1' ||
      !env.APP_KEY || !env.DB_PATH || !['--enable-confirmed','--refresh','--status'].includes(op)) throw new Error();
  const staff=localStaff(env);
  if (staff.others || !staff.admins.length) throw new Error();
  db=openStore(env.DB_PATH);
  const archive=createChatArchive({env,db});
  let actor;
  for (const {id} of staff.admins) if (await archive.soleOwner(id)) {
    if (actor) throw new Error();
    actor=id;
  }
  if (!actor) throw new Error();
  const user=()=>employeeView(db.get('SELECT * FROM employees WHERE id=? AND active=1',actor),roleSettings(db));
  const learning=createLearning({db,mode:'admin',archive,wecom:createWeCom(env),appKey:env.APP_KEY});
  if (op==='--enable-confirmed') await learning.enroll(user(),user);
  const report=()=>learning.report(user());
  if (op!=='--status' && report().enabled) await learning.sync(user(),user,true);
  const data=report();
  console.log(JSON.stringify({enabled:data.enabled,state:data.state,contacts:data.contacts,samples:data.samples,
    active:data.active,habits:data.habits?.map(v=>({label:v.label,count:v.count,active:v.active})),
    topics:data.frequent,gaps:data.candidates?.map(v=>({topic:v.draft.key,count:v.count}))}));
  if (op!=='--status' && (!data.enabled || !['limited','ready'].includes(data.state))) process.exitCode=2;
} catch {
  console.error('未完成。请检查单人存档范围、超管权限、凭据和已确认的启用状态。');
  process.exitCode=1;
} finally { db?.close(); }
