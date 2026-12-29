import { staffById } from './service-clients.mjs';

// 只从 --demo 分支调用。下列问答和档案不写入正式环境。
export function seedServiceDemo(db, clients, knowledge) {
  if (db.get('SELECT 1 FROM service_clients LIMIT 1') || db.get('SELECT 1 FROM service_knowledge LIMIT 1')) return;
  const admin = staffById(db, 'demo-admin');
  if (!admin || !admin.permissions.includes('serviceKnowledge') || !admin.permissions.includes('serviceAssign')) return;
  const seed = [
    ['询价需要哪些资料', '从中国发货到摩洛哥，怎么询价？', '请发一下货物品名、照片、件数、总毛重、包装尺寸或总体积、提货城市和目的城市。如果有电池、液体或品牌标识，也请提前说明，方便同事核对运输方案。', '仅用于收集资料。价格和运输方案须经报价人员确认。', '海运询价', '询价，海运，报价，运费，多少钱，资料，发货，价格，prix，tarif，documents'],
    ['时效如何核实', '多久能到卡萨布兰卡？', '请告诉我预计备货时间、起运地和收货城市，我会请同事核对可用班次和预计时效。', '不承诺到货日期或固定运输时长。', '运输时效', '多久，时效，时间，几天，到货，交期，délai，livraison'],
    ['含电产品的运输确认', '含电池的产品能发吗？', '麻烦提供产品照片和用途，并说明电池类型、容量、数量及是否装在设备内。有电池资料也请一并发来，方便同事核实。', '需人工审核，不能直接承诺可运输、清关或费用。', '特殊货物', '电池，带电，含电，锂电，batterie，battery'],
    ['查询运输进度', '怎样查物流进度？', '如果已有巴森物流单号，可在客户查询页用手机号登录后输入单号查看进度。没有单号时，请提供货物名称和发货日期，便于核实。', '不要披露其他客户的订单、手机号或单号，进度仅以系统记录为准。', '订单查询', '物流单号，物流进度，查物流，跟踪，查货，tracking，suivi'],
    ['货损反馈与售后', '签收发现破损怎么办？', '很抱歉给您带来不便。请先保留外包装和货物，并提供外箱、受损位置和签收凭证的照片，方便同事核查。', '转人工核查，不承诺责任、赔偿金额、退款或处理期限。', '售后', '破损，货损，赔偿，投诉，损坏，退款，remboursement，cassé'],
  ];
  for (const [title,question,answer,limits,product,keywords] of seed) {
    knowledge.save(admin, { title, question, answer, limits, product, keywords, enabled: true });
  }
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
