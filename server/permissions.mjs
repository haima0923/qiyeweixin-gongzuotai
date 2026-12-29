const staff = ['ownInquiries', 'quoteLibrary', 'ownOrders', 'viewCargoPhotos', 'readNotices', 'markNotices', 'receiveWecomNotices', 'openCustomerLookup'];
const sales = ['createInquiry', 'confirmOrder', 'advanceOrder', 'editProgressNote', 'addLogisticsInfo', 'addCustomerPhone'];
const serviceOwn = ['serviceOwn', 'serviceEdit', 'serviceAI', 'serviceFollow', 'serviceNotice'];
const serviceManagement = ['serviceAll', 'serviceAssign', 'serviceFollowAll', 'serviceStats'];
const quoteActions = ['deferQuote', 'submitQuote'];
const quote = ['quoteQueue', ...quoteActions];
const warehouse = ['viewCargoPhotos', 'readNotices', 'markNotices', 'receiveWecomNotices', 'warehouseQueue', 'issueWarehouseReceipt', 'completeWarehouseIntake'];
const executive = ['quoteArchive', 'allOrders', 'lookupHistory', 'managementStats'];
const protectedAdmin = ['assignEmployees', 'configureRoles'];
const adminOnly = [...protectedAdmin, 'setEmployeeActive', 'deleteQuotes', 'viewQuoteDeletionLog', 'manageBanner', 'lookupHistory'];
export const customerAccessKeys = new Set(['openCustomerLookup', 'viewCustomerDetails']);
const customerDetailsRoles = ['executive', 'admin'];

export const permissionGroups = [
  { label: '询价与报价', options: {
    ownInquiries: '查看本人询价', createInquiry: '发起询价', allInquiries: '查看全员询价',
    viewCargoPhotos: '查看与下载货物照片', quoteLibrary: '查询报价资料库',
    deleteQuotes: '批量删除报价', viewQuoteDeletionLog: '查看报价删除记录',
  } },
  { label: '报价队列与处理', options: {
    quoteQueue: '查看未报价队列', deferQuote: '暂缓报价', submitQuote: '提交正式报价并备案',
  }, toggle: { label: '进行报价处理', keys: quoteActions } },
  { label: '备案与统计', options: {
    quoteArchive: '查阅管理层备案', managementStats: '查看管理层数据面板',
  } },
  { label: '客服与跟进', options: {
    serviceOwn: '查看本人客户台账', serviceAll: '查看全部客户台账',
    serviceEdit: '新建及编辑本人客户、关联询价', serviceAssign: '分配及维护全员客户',
    serviceAI: '使用 AI 接待及启用的客服知识', serviceKnowledge: '管理客服知识及版本',
    serviceFollow: '管理本人客户的跟进', serviceFollowAll: '管理全员客户的跟进',
    serviceNotice: '接收企微跟进提醒', serviceStats: '查看授权范围内的 AI 使用统计',
  } },
  { label: '客户管理', options: {
    openCustomerLookup: '打开客户查询', viewCustomerDetails: '查看客户详情',
  } },
  { label: '订单与物流', options: {
    ownOrders: '查看本人订单', allOrders: '查看全员订单', confirmOrder: '确认本人订单成交',
    advanceOrder: '更新本人订单状态', editProgressNote: '编辑本人订单物流备注',
    addLogisticsInfo: '添加本人订单物流信息', addCustomerPhone: '补录本人订单缺失的手机号',
    lookupHistory: '查看客户查询手机号记录',
  } },
  { label: '仓库管理', options: {
    warehouseQueue: '查看仓库订单',
    issueWarehouseReceipt: '填写并回执入仓单',
    completeWarehouseIntake: '核对货物并确认入库',
  } },
  { label: '消息提醒', options: {
    readNotices: '查看站内消息', markNotices: '标记站内消息已读', receiveWecomNotices: '接收企微应用提醒',
  } },
  { label: '系统管理', options: {
    viewEmployees: '查看员工列表', importEmployees: '导入企微成员',
    editEmployeeName: '编辑员工姓名', setEmployeeActive: '启用与停用员工账号',
    assignEmployees: '分配员工岗位', configureRoles: '配置岗位权限', manageBanner: '发布与下架客户页横幅',
  } },
];

const recommended = {
  staff,
  sales: [...staff, ...sales, ...serviceOwn],
  quote: [...staff, ...sales, ...quote, ...serviceOwn],
  executive: [...staff, ...executive, ...serviceManagement, 'serviceNotice'],
  warehouse,
  admin: [...staff, 'managementStats', 'viewEmployees', 'importEmployees', 'editEmployeeName', ...adminOnly, ...serviceOwn, ...serviceManagement, 'serviceKnowledge'],
};
const names = { staff: '普通员工', sales: '业务员', quote: '报价管理者', executive: '管理层', warehouse: '仓库管理员', admin: '超级管理员' };
const permissionKeys = new Set(permissionGroups.flatMap(({ options }) => Object.keys(options)));
export const roles = ['sales', 'quote', 'executive', 'warehouse', 'admin'];
const lockedFor = role => role === 'admin' ? protectedAdmin : [];
const unavailableFor = role => {
  if (role === 'admin') return [];
  if (role === 'warehouse') return [...permissionKeys].filter(key => !warehouse.includes(key) && key !== 'openCustomerLookup');
  const restricted = adminOnly.filter(key => key !== 'lookupHistory' || role !== 'executive');
  if (!customerDetailsRoles.includes(role)) restricted.push('viewCustomerDetails', ...serviceManagement);
  return restricted;
};

export function validRolePermissions(role, permissions) {
  return Object.hasOwn(recommended, role) && Array.isArray(permissions) &&
    permissions.every(key => permissionKeys.has(key) && !unavailableFor(role).includes(key));
}

export function employeePermissionRules(assignedRoles) {
  const assigned = assignedRoles.length ? assignedRoles : ['staff'];
  const locked = new Set(assigned.flatMap(lockedFor));
  const unavailable = assigned.map(unavailableFor);
  const excluded = new Set([...permissionKeys].filter(key => unavailable.every(keys => keys.includes(key))));
  return { locked, excluded };
}

export function employeePermissionOverrides(row) {
  return JSON.parse(row.permission_overrides ?? row.customer_access ?? '{}');
}

export function validEmployeePermissionChanges(changes, keys = permissionKeys) {
  return changes && typeof changes === 'object' && !Array.isArray(changes) &&
    Object.entries(changes).every(([key, value]) => keys.has(key) &&
      ['inherit', 'allow', 'deny'].includes(value));
}

export function migrateQuoteRolePermissions(db) {
  if (db.prepare('PRAGMA user_version').get().user_version >= 1) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare('PRAGMA user_version').get().user_version < 1) {
      const previous = db.prepare("SELECT permissions FROM role_permissions WHERE role = 'quote'").get();
      if (previous) {
        const chosen = JSON.parse(previous.permissions);
        const updated = [...new Set([...chosen.filter(key => key !== 'allOrders' && key !== 'allInquiries'), ...sales])];
        if (JSON.stringify(chosen) !== JSON.stringify(updated)) {
          db.prepare("UPDATE role_permissions SET permissions = ?, revision = revision + 1 WHERE role = 'quote'")
            .run(JSON.stringify(updated));
        }
      }
      db.exec('PRAGMA user_version = 1');
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function roleSettings(db) {
  const overrides = Object.fromEntries(db.all('SELECT role,permissions,revision FROM role_permissions').map(row => [row.role, row]));
  return Object.fromEntries(Object.entries(recommended).map(([id, defaults]) => {
    const locked = lockedFor(id);
    const excluded = unavailableFor(id);
    const saved = overrides[id];
    const chosen = saved ? JSON.parse(saved.permissions) : defaults;
    const permissions = [...new Set([...chosen.filter(key => permissionKeys.has(key) && !excluded.includes(key)), ...locked])];
    return [id, { id, name: names[id], permissions, recommended: defaults, locked, excluded, revision: saved?.revision ?? 0 }];
  }));
}

export function migrateCustomerLookupPermission(db) {
  if (db.prepare('PRAGMA user_version').get().user_version >= 2) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare('PRAGMA user_version').get().user_version < 2) {
      const update = db.prepare('UPDATE role_permissions SET permissions = ?, revision = revision + 1 WHERE role = ?');
      for (const { role, permissions } of db.prepare("SELECT role,permissions FROM role_permissions WHERE role != 'warehouse'").all()) {
        const chosen = JSON.parse(permissions);
        if (!chosen.includes('openCustomerLookup')) update.run(JSON.stringify([...chosen, 'openCustomerLookup']), role);
      }
      db.exec('PRAGMA user_version = 2');
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function employeeView(row, settings) {
  const roles = JSON.parse(row.roles);
  const assigned = roles.length ? roles : ['staff'];
  const permissions = new Set(assigned.flatMap(role => settings[role]?.permissions ?? []));
  const { locked, excluded } = employeePermissionRules(roles);
  const permissionOverrides = {};
  for (const [key, value] of Object.entries(employeePermissionOverrides(row))) {
    if (!permissionKeys.has(key) || locked.has(key) || excluded.has(key)) continue;
    if (value === 'allow') permissions.add(key);
    else if (value === 'deny') permissions.delete(key);
    else continue;
    permissionOverrides[key] = value;
  }
  const customerAccess = Object.fromEntries([...customerAccessKeys].filter(key => Object.hasOwn(permissionOverrides, key))
    .map(key => [key, permissionOverrides[key]]));
  return { id: row.id, name: row.display_name ?? row.name, roles, active: Boolean(row.active), customerAccess, permissionOverrides, permissions: [...permissions] };
}

export const hasPermission = (employee, key) => employee.permissions.includes(key);
