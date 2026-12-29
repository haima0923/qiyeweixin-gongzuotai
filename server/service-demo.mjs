import { templates } from '../public/service-templates.js';
import { staffById } from './service-clients.mjs';

// 只从 --demo 分支调用。下列问答和档案不写入正式环境。
export function seedServiceDemo(db, clients, knowledge) {
  if (db.get('SELECT 1 FROM service_clients LIMIT 1') || db.get('SELECT 1 FROM service_knowledge LIMIT 1')) return;
  const admin = staffById(db, 'demo-admin');
  if (!admin || !admin.permissions.includes('serviceKnowledge') || !admin.permissions.includes('serviceAssign')) return;
  for (const item of templates) knowledge.save(admin, { ...item, enabled: true });
  const rows = [
    ['林先生','海川家居','sales','收纳架、水龙头','关注海运费用和送货范围，待补充装箱尺寸。','qualified',[1,4],-2,'核对外箱尺寸，确认收货城市'],
    ['陈女士','盛达商贸','sales','蓝牙音箱','咨询内置电池货物，需要核对电池资料。','new',[],3,'请客户补充电池规格和实物照片'],
    ['林先生','顺达日用','sales','便携式保温杯','已完成签收，后续有补货需求。','following',[12]],
    ['何女士','恒通箱包','admin','登机旅行箱','首批样品准备中，确认装箱数量。','new',[5],-1,'确认备货进度及货物数量'],
    ['宋先生','景和电子','admin','快充数据线','客户在比较运输方式，关注打包方案。','qualified',[13],2,'询问报价反馈，核对发货计划'],
    ['钱先生','海岸贸易','sales-2','蓝牙耳机','已出运，留意新的物流节点。','following',[6]],
    ['吴女士','宏远五金','sales-2','卫浴五金','客户本季度暂无采购计划。','lost',[]],
    ['王先生','星洲服饰','admin','服装样品','希望了解发往摩洛哥的询价流程。','new',[]],
  ];
  for (const [name,company,role,products,summary,stage,ids,hours,note] of rows) {
    const owner = 'demo-' + role;
    if (!staffById(db, owner)?.permissions.includes('serviceOwn')) continue;
    const { id } = clients.create(admin, { name, company, owner, products, summary, stage, source: '演示客户',
      lost_reason: stage === 'lost' ? '采购计划暂缓' : '' });
    for (const inquiry of ids) {
      db.run(`INSERT OR IGNORE INTO service_inquiries(inquiry_id,client_id,source,actor,created_at)
        SELECT id,?,'demo',?,created_at FROM inquiries WHERE id=? AND owner=? AND customer_name=?`, id, owner, inquiry, owner, name);
    }
    if (note && admin.permissions.includes('serviceFollowAll')) {
      clients.task(admin, id, { due_at: new Date(Date.now()+hours*3600000).toISOString(), note });
    }
  }
}
