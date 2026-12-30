// 手动部署工具。只写客服知识和导入记录，不改报价、员工、归档设置或联系人。
import { DatabaseSync } from 'node:sqlite';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createKnowledge } from '../server/service-knowledge.mjs';
import { employeeView, roleSettings } from '../server/permissions.mjs';
import { catalogNames } from '../server/service-cargo.mjs';
import { batch, library, originalKey } from '../server/service-library.mjs';
import { eligibleStaff } from './check-toolbar.mjs';

export function libraryStatus(db, admin) {
  const service = createKnowledge(db);
  const count = service.list(admin,new URLSearchParams()).total;
  const rows = db.all("SELECT k.*,json_extract(h.snapshot,'$.libraryKey') AS library_key FROM service_knowledge k JOIN service_knowledge_history h ON h.knowledge_id=k.id AND h.revision=1 WHERE json_extract(h.snapshot,'$.batch')=?",batch);
  const products = db.all("SELECT product FROM morocco_quotes WHERE deleted_batch_id IS NULL UNION ALL SELECT i.product FROM items i JOIN quotes q ON q.item_id=i.id WHERE i.status='quoted' AND q.deleted_batch_id IS NULL");
  const names = products.map(p=>catalogNames(p.product)).filter(list=>list.length);
  return { planned:library.size, total:count, imported:rows.length, intact:rows.filter(r=>r.enabled && originalKey(r)).length,
    enabled:db.get('SELECT count(*) AS n FROM service_knowledge WHERE enabled=1').n,
    records:products.length, matches:names.length, distinctNames:new Set(names.flat()).size };
}

export function libraryCommand(env, mode) {
  if (!['--status','--dry-run','--apply','--disable'].includes(mode) ||
      env.SERVICE_ACCESS!=='admin' || !env.DB_PATH || !statSync(env.DB_PATH).isFile()) throw new Error('scope');
  const raw = new DatabaseSync(resolve(env.DB_PATH),{readOnly:mode==='--status',timeout:3000});
  try {
    raw.exec('PRAGMA foreign_keys=ON');
    const db = {
      all:(q,...p)=>raw.prepare(q).all(...p),
      get:(q,...p)=>raw.prepare(q).get(...p),
      run:(q,...p)=>raw.prepare(q).run(...p),
      transaction:fn=>fn(), // 外层事务同时保护权限、历史和全批次写入。
    };
    raw.exec(mode==='--status' ? 'BEGIN' : 'BEGIN IMMEDIATE');
    const allowed = eligibleStaff(raw,env);
    const owners = (env.WECOM_BOOTSTRAP_ADMINS||'').split(',').map(s=>s.trim()).filter(Boolean);
    if (owners.length!==1 || allowed.others!==0 || !allowed.admins.some(a=>a.id===owners[0])) throw new Error('operator');
    const admin = employeeView(db.get('SELECT * FROM employees WHERE id=? AND active=1',owners[0]),roleSettings(db));
    if (!admin.permissions.includes('serviceKnowledge') || !admin.permissions.includes('quoteLibrary')) throw new Error('permissions');
    const before = libraryStatus(db,admin);
    if (mode==='--status') return before;
    const change = createKnowledge(db).installLibrary(admin,mode==='--disable');
    const after = libraryStatus(db,admin);
    if (after.total!==before.total+change.added || after.records!==before.records ||
        after.enabled!==before.enabled+change.added-change.disabled || db.get('PRAGMA foreign_key_check')) throw new Error('validation');
    if (mode==='--dry-run') raw.exec('ROLLBACK');
    else raw.exec('COMMIT');
    return {mode,before,change,after};
  } finally {
    if (raw.isTransaction) raw.exec('ROLLBACK');
    raw.close();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  try { console.log(JSON.stringify(libraryCommand(process.env,process.argv[2] || '--status'))); }
  catch { console.error('客服知识导入未完成。请核实试用范围、管理权限、数据库路径及完整性。'); process.exitCode=1; }
}
