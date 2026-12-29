import { createServiceDesk } from './service.js';
import { parseCargoPaste } from './cargo-paste.js';

const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const toasts = document.querySelector('#toasts');
const customerPortal = location.pathname === '/customer';
const requestParams = new URLSearchParams(location.search);
const reviewLink = requestParams.get('review');
const detailLink = requestParams.get('item');
const clientLink = requestParams.get('client');
const toolbarLink = requestParams.get('toolbar') === '1';
const assistantLink = requestParams.get('assistant') === '1';
const validId = value => /^\d{1,12}$/.test(value || '');
const oauthUrl = '/auth/wecom' + (validId(reviewLink) ? '?review=' + reviewLink : validId(detailLink) ? '?item=' + detailLink :
  validId(clientLink) ? '?client=' + clientLink : toolbarLink ? '?toolbar=1' : assistantLink ? '?assistant=1' : '');
const touchDevice = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad/i.test(navigator.userAgent);
const demoPeople = { 'demo-admin': '周宁 · 综合管理', 'demo-sales': '林晓 · 业务员', 'demo-quote': '陈宇 · 报价管理', 'demo-executive': '王宁 · 管理层', 'demo-warehouse': '李仓 · 仓库管理员', 'demo-sales-2': '赵敏 · 业务员' };
const labels = { sales: '业务员', quote: '报价管理者', executive: '管理层', warehouse: '仓库管理员', admin: '超级管理员' };
const quoteStatus = { pending: '待报价', deferred: '暂缓报价', quoted: '已报价', quote_deleted: '报价已删除' };
const quoteSelection = new Map();
const quoteSelectionLimit = 100;
const canDeleteQuotes = () => can('deleteQuotes');
const canViewDeletionLog = () => can('viewQuoteDeletionLog');
const canEditEmployee = () => ['assignEmployees', 'setEmployeeActive', 'editEmployeeName'].some(can);
const quoteReviewable = status => status === 'pending' || status === 'deferred';
const currencies = { CNY: 'CNY 人民币', USD: 'USD 美元', EUR: 'EUR 欧元', MAD: 'MAD 摩洛哥迪拉姆' };
const orderStatus = { confirmed: '询价适合 · 已成交', warehouse_submitted: '已提交入仓单', in_warehouse: '已入仓', in_transit: '运输中', at_destination: '已到达目的地', delivered: '已签收' };
const warehouseFilters = { confirmed: '待开入仓单', warehouse_submitted: '待入库', partial: '分批入仓中', received: '已入库' };
const warehouseActions = { warehouse_submitted: '回执入仓单', in_warehouse: '登记到仓批次' };
const activityLabels = { submitted: '提交了询价', deferred: '暂缓了报价', quoted: '完成了报价', shipment_quoted: '完成了整票报价', progress_note_updated: '更新了物流备注', logistics_info_added: '添加了物流信息', customer_phone_added: '补录了客户手机号', product_file_added: '补交了产品清单', intake_batch_received: '登记了一个到仓批次', ...orderStatus };
const stages = Object.keys(orderStatus);
const state = { page: 'dashboard', managementRange: { period: 'month' }, managementComparison: 'year', managementData: null, filter: 'all', query: '', category: '', pageNumber: 1, result: null, dashboard: null, notices: { unread: 0, items: [] }, session: null, employees: [], policies: null, banner: null, trackingResult: null, requested: false };
state.performance = { period: 'week', view: 'submitted' };
let loadSequence = 0;
let inquiryOrigin;
let inquiryDestination;
const inquiryHash = '#inquiry';
const isInquiryPage = () => !customerPortal && location.hash === inquiryHash;
const canStartInquiry = () => can('createInquiry');

const icons = {
  assistant: '<path d="M19 12v5a2 2 0 0 1-2 2H9l-5 3V7a2 2 0 0 1 2-2h6"/><path d="m18 2 1.5 3.5L23 7l-3.5 1.5L18 12l-1.5-3.5L13 7l3.5-1.5zM8 11h3m-3 4h7"/>',
  book: '<path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1Zm0 0v14M6 9l3 .5M6 13l3 .5M18 9l-3 .5M18 13l-3 .5"/>',
  promotion: '<path d="m3 11 17-6v14L3 15zm0 0v4m4 1 2 5h3l-1-4M20 10l2-1m-2 5 2 1"/>',
  dashboard: '<rect x="3" y="3" width="7" height="8" rx="1.3"/><rect x="14" y="3" width="7" height="5" rx="1.3"/><rect x="3" y="15" width="7" height="6" rx="1.3"/><rect x="14" y="12" width="7" height="9" rx="1.3"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm0 0v6h6M8 13h8m-8 4h6"/>',
  review: '<rect x="5" y="5" width="14" height="16" rx="2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="m9 14 2 2 4-4"/>',
  library: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18m-14 4h3m-3 3h6"/>',
  truck: '<path d="M14 18H9m-4 0H3V6h12v12m5 0h2v-5l-3-4h-4"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9m-9 4h4"/>',
  users: '<circle cx="9" cy="7" r="3"/><path d="M2 20v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2m2-6a4 4 0 0 1 4 4v2m-4-16a3 3 0 0 1 0 6"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  trendUp: '<path class="trend-guide" d="M2 6h20M2 12h20M2 18h20"/><path d="m2 19 5-5 4 2 5-6 2 2 4-7m-5 0h5v5"/>',
  trendDown: '<path class="trend-guide" d="M2 6h20M2 12h20M2 18h20"/><path d="m2 5 5 5 4-2 5 6 2-2 4 7m-5 0h5v-5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  box: '<path d="m12 3 9 5v8l-9 5-9-5V8zm0 9 9-4m-9 4L3 8m9 4v9m-4-15 9 5"/>',
  activity: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
  external: '<path d="M14 3h7v7m0-7-9 9m6 0v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h7"/>',
  x: '<path d="m6 6 12 12M6 18 18 6"/>',
  logout: '<path d="M10 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5m5 5 4 4-4 4m4-4H9"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
  refresh: '<path d="M20 7v5h-5m5 0a8 8 0 1 0-2 6"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 18h2"/>',
  shield: '<path d="M12 22s8-4 8-11V6l-8-3-8 3v5c0 7 8 11 8 11z"/><path d="m8 12 3 3 5-6"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5m-18 4 9 5 9-5"/>',
};

const icon = (name, size = 20) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${icons[name] || icons.file}</svg>`;
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const n = value => new Intl.NumberFormat('zh-CN').format(value ?? 0);
const moment = (date, withTime = false) => date ? new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', ...(withTime ? { year: 'numeric' } : {}), month: '2-digit', day: '2-digit', ...(withTime ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}),
}).format(new Date(date)) : '—';
const fullDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }).format(new Date());
const money = (minor, currency) => {
  if (minor == null) return '—';
  const format = currency
    ? { style: 'currency', currency, currencyDisplay: currency === 'MAD' ? 'code' : 'symbol' }
    : { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  return new Intl.NumberFormat('zh-CN', format).format(minor / 100);
};
const productName = product => esc(product || '未填写货物名称');
const quantityText = ({ quantity, unit }) => quantity == null ? '—' : (n(quantity) + ' ' + esc(unit)).trim();
const priceUnitSuffix = ({ price_unit, unit }) => {
  const value = price_unit ?? unit;
  return value ? ' / ' + value : '';
};
const quotePriceLabel = item => item.shipment_quote_id ? '整票总价' : '报价单价';
const quoteAmount = item => money(item.price_minor, item.currency) + (item.shipment_quote_id ? ' / 票' : priceUnitSuffix(item));
const can = permission => state.session?.employee?.permissions?.includes(permission);
const avatar = name => esc([...name].slice(-1)[0] || '员');
const code = id => 'XQ-' + String(id).padStart(5, '0');
const badge = (value, type = 'quote') => `<span class="badge badge-${esc(value)}"><i></i>${esc((type === 'warehouse' ? { ...orderStatus, ...warehouseFilters } : type === 'order' ? orderStatus : quoteStatus)[value] || value)}</span>`;
const orderBadge = (item, type) => item.partial_intake ? badge('partial', 'warehouse') : badge(item.order_status, type);
const action = (name, caption, symbol = '', style = 'secondary') =>
  `<button type="button" class="button ${style}" data-action="${name}">${symbol ? icon(symbol, 17) : ''}${caption}</button>`;

async function api(path, data, method = data === undefined ? 'GET' : 'POST') {
  const response = await fetch('/api' + path, {
    method,
    ...(data instanceof FormData ? { body: data } : data !== undefined && {
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    }),
  });
  if (response.status === 413) throw Object.assign(new Error('上传内容过大，请减少文件后重试'), { status: 413 });
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error || '操作失败，请重试'), { status: response.status });
  return value;
}

function toast(text, error = false) {
  const element = document.createElement('div');
  element.className = 'toast' + (error ? ' toast-error' : '');
  element.textContent = text;
  toasts.append(element);
  setTimeout(() => element.remove(), 4200);
}

const nav = {
  dashboard: ['工作台', 'dashboard'],
  mine: ['我的询价', 'file', 'ownInquiries'],
  performance: ['我的业绩', 'activity', 'ownInquiries', 'ownOrders'],
  queue: ['报价审核', 'review', 'quoteQueue'],
  managed: ['全部询价', 'file', 'allInquiries'],
  library: ['报价资料库', 'library', 'quoteLibrary'],
  orders: ['订单追踪', 'truck', 'ownOrders', 'allOrders'],
  warehouse: ['仓库管理', 'box', 'warehouseQueue'],
  deals: ['已成交', 'box', 'ownOrders', 'allOrders'],
  archive: ['管理层备案', 'archive', 'quoteArchive'],
  management: ['数据面板', 'activity', 'managementStats'],
  clients: ['客户跟进', 'users', 'serviceOwn', 'serviceAll'],
  assistant: ['AI 接待', 'assistant', 'serviceAI'],
  knowledge: ['客服知识库', 'book', 'serviceKnowledge','serviceAI'],
  followups: ['跟进待办', 'calendar','serviceOwn','serviceAll'],
  customers: ['客户详情', 'users', 'viewCustomerDetails'],
  employees: ['员工权限', 'users', 'viewEmployees', 'importEmployees'],
  policies: ['岗位权限', 'shield', 'configureRoles'],
  banner: ['活动横幅', 'promotion', 'manageBanner'],
  notices: ['消息中心', 'bell', 'readNotices'],
};
const pageAllowed = page => Boolean(Object.hasOwn(nav, page) && (page !== 'assistant' || can('serviceOwn') || can('serviceAll')) && (page === 'performance'
  ? !warehouseAccount() && nav[page].slice(2).every(can)
  : nav[page].length === 2 || nav[page].slice(2).some(can)));
const canProcessQuote = () => can('deferQuote') || can('submitQuote');
const pageTitle = page => page === 'queue' && !canProcessQuote() ? '未报价队列' : nav[page][0];

const warehouseAccount = () => {
  const roles = state.session?.employee?.roles;
  return roles?.length === 1 && roles.includes('warehouse');
};

const orderPages = new Set(['orders', 'deals', 'warehouse']);
const workbenchGroups = [
  { title: '询价与报价', pages: ['inquiry', 'mine', 'queue', 'library', 'managed', 'performance'] },
  { title: '客服与跟进', pages: ['assistant', 'clients', 'followups', 'knowledge'] },
  { title: '订单与管理', pages: ['orders', 'warehouse', 'archive', 'management', 'employees', 'policies', 'banner', 'customer', 'customers'] },
];
const appColors = { assistant: 'jade', clients: 'blue', followups: 'sand', knowledge: 'lilac', mine: 'jade', queue: 'sand', library: 'blue', managed: 'aqua', performance: 'aqua', orders: 'lilac', warehouse: 'sand', archive: 'blue', management: 'aqua', employees: 'jade', policies: 'lilac', banner: 'sand', customer: 'aqua', customers: 'blue' };

const brandMark = '<img class="brand-mark" src="/barsan-favicon.png" width="40" height="40" alt="">';

function brand() {
  return `<div class="brand">${brandMark}<div><strong>巴森报价系统</strong><small>BARSAN WORKSPACE</small></div></div>`;
}

function appTile(key) {
  if (key === 'inquiry') {
    return canStartInquiry()
      ? `<button class="app-tile" type="button" data-action="new"><span class="app-glyph jade">${icon('plus', 23)}</span><span>发起询价</span></button>`
      : '';
  }
  if (key === 'customer') {
    if (!can('openCustomerLookup')) return '';
    return `<a class="app-tile" href="/employee/customer-lookup" target="_blank" rel="noopener"><span class="app-glyph ${appColors.customer}">${icon('external', 23)}</span><span>客户查询</span></a>`;
  }
  if (!pageAllowed(key)) return '';
  const glyph = nav[key][1];
  const current = state.page === key;
  return `<button class="app-tile${current ? ' selected' : ''}" type="button" data-action="navigate" data-page="${key}" ${current ? 'aria-current="page"' : ''}><span class="app-glyph ${appColors[key]}">${icon(glyph, 23)}</span><span>${pageTitle(key)}</span></button>`;
}

function appGroups() {
  return workbenchGroups.map(({ title, pages }) => {
    const tiles = pages.map(appTile).join('');
    return tiles ? `<section class="app-group"><h2>${title}</h2><div class="app-grid">${tiles}</div></section>` : '';
  }).join('');
}

function workbenchTab(page, title) {
  const current = page === 'dashboard' ? state.page !== 'notices' : state.page === page;
  const notices = page === 'notices';
  return `<button type="button" class="workbench-tab${current ? ' selected' : ''}${notices ? ' notification-button' : ''}" data-action="navigate" data-page="${page}" ${current ? 'aria-current="page"' : ''}${notices ? ` aria-label="${noticeLabel()}"` : ''}>
    ${icon(nav[page][1], 22)}<span>${title}</span>${notices && state.notices.unread ? '<b class="notification-dot"></b>' : ''}
  </button>`;
}

function noticeLabel() {
  return '消息中心' + (state.notices.unread ? '，有' + state.notices.unread + '条未读' : '');
}

function shell(content) {
  const user = state.session.employee;
  const title = pageTitle(state.page);
  const role = ['admin', 'quote', 'executive', 'warehouse', 'sales'].find(key => user.roles.includes(key));
  return `<div class="employee-layout">
    <aside class="sidebar">
      ${brand()}
      <nav aria-label="工作台导航">
        <button type="button" class="sidebar-home${state.page === 'dashboard' ? ' selected' : ''}" data-action="navigate" data-page="dashboard" ${state.page === 'dashboard' ? 'aria-current="page"' : ''}>${icon('dashboard', 19)}<span>工作台</span></button>
        ${appGroups()}
      </nav>
      ${state.session.demo ? `<div class="sidebar-bottom"><button type="button" data-action="profiles" class="demo-button"><span class="demo-dot"></span><span>演示模式</span><span class="switch">切换身份 ${icon('chevron', 13)}</span></button></div>` : ''}
    </aside>
    <div class="workspace">
      <header class="topbar">
        <div class="breadcrumbs"><span>巴森国际</span>${icon('right', 15)}<strong>${title}</strong></div>
        <div class="header-actions">
          ${can('readNotices') ? `<button type="button" class="icon-button notification-button" data-action="navigate" data-page="notices" aria-label="${noticeLabel()}">${icon('bell', 21)}${state.notices.unread ? '<b class="notification-dot"></b>' : ''}</button><div class="top-divider"></div>` : ''}
          <button type="button" class="identity" data-action="profiles"><span class="avatar">${avatar(user.name)}</span><span class="identity-info"><strong>${esc(user.name)}</strong><small>${labels[role] || '企业员工'}</small></span>${icon('chevron', 15)}</button>
        </div>
      </header>
      <header class="mobile-bar">
        ${state.page === 'dashboard'
          ? `<span class="mobile-company">${brandMark}巴森国际</span><span class="mobile-date">${fullDate}</span>`
          : `<button type="button" class="mobile-back" data-action="navigate" data-page="dashboard" aria-label="返回工作台">${icon('left', 19)}工作台</button>`}
      </header>
      <main class="main" id="workspace-main" tabindex="-1">${content}</main>
    </div>
    <nav class="workbench-dock" aria-label="手机导航">
      ${workbenchTab('dashboard', '工作台')}
      ${can('readNotices') ? workbenchTab('notices', '消息') : ''}
      <button type="button" class="workbench-tab" data-action="profiles">${icon('users', 22)}<span>我的</span></button>
    </nav>
  </div>`;
}

const pageHead = (title, desc, trailing = '') => `<div class="page-heading"><div><h1>${title}</h1>${desc ? `<p>${desc}</p>` : ''}</div>${trailing}</div>`;

function greeting() {
  const hour = Number(new Intl.DateTimeFormat('en', { timeZone: 'Asia/Shanghai', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  if (hour < 11) return '早上好';
  if (hour < 14) return '中午好';
  if (hour < 19) return '下午好';
  return '晚上好';
}

function dashboardStatCard([title, key, symbol, color, page], stats) {
  const content = `<div class="stat-top"><span class="tile-icon ${color}">${icon(symbol, 21)}</span>${page ? icon('right', 16) : ''}</div>
    <strong>${stats[key] == null ? '—' : n(stats[key])}</strong><span>${title}</span>`;
  return page ? `<button type="button" class="stat-card" data-action="navigate" data-page="${page}" data-stat="${key}">${content}</button>`
    : `<div class="stat-card">${content}</div>`;
}

function dashboard() {
  const { stats, inquiryScope } = state.dashboard || { stats: {} };
  const company = inquiryScope === 'company' || (!state.dashboard && pageAllowed('management'));
  const inquiriesPage = ['managed', 'mine', 'queue'].find(pageAllowed);
  const pendingPage = ['queue', 'managed', 'mine'].find(pageAllowed);
  const quotedPage = ['managed', 'mine'].find(pageAllowed);
  const targets = [
    [company ? '全员询价产品' : '询价产品', 'total', 'file', 'jade', company && inquiriesPage !== 'managed' ? null : inquiriesPage],
    ['未报价', 'pending', 'clock', 'sand', company && pendingPage === 'mine' ? null : pendingPage ?? (company ? null : undefined)],
    ['已报价', 'quoted', 'check', 'blue', company && quotedPage !== 'managed' ? (pageAllowed('archive') ? 'archive' : null) : quotedPage],
    ['进行中订单', 'orders', 'truck', 'lilac', 'orders'],
    ['已成交', 'deals', 'box', 'aqua', 'deals'],
  ].filter(([, , , , page]) => page === null || pageAllowed(page));
  return `<div class="dashboard-heading">${pageHead('工作台', warehouseAccount() ? '处理入仓单和到仓核对。' : '集中处理询价、报价与订单进度。', `<span class="date-pill">${icon('calendar', 17)}${fullDate}</span>`)}</div>
    <section class="hero"><div class="hero-pattern" aria-hidden="true"><i></i><i></i><i></i><i></i><b></b><b></b><b></b></div>
      <h2>${greeting()}，${esc(state.session.employee.name)}</h2>
    </section>
    <nav class="mobile-apps" aria-label="工作台应用">${appGroups()}</nav>
    ${targets.length ? `<section class="stats-grid" aria-label="业务统计">
      ${targets.map(target => dashboardStatCard(target, stats)).join('')}
    </section>` : ''}${desk.summary(state.dashboard?.service)}`;
}

const managementPeriods = { month: '近一月', week: '近一周', today: '今日', custom: '自定义时间' };
const managementComparisons = { year: '去年同期', previous: '上一周期' };
const formatComparison = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const formatRate = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });
const managementMetrics = [
  ['已提交询价数量', 'total', 'file', 'jade'],
  ['未报价数量', 'pending', 'clock', 'sand'],
  ['已报价数量', 'quoted', 'review', 'blue'],
  ['已报价比例', 'quoteRate', 'activity', 'blue'],
  ['成交数量', 'deals', 'box', 'aqua'],
  ['成交比例', 'dealRate', 'activity', 'aqua'],
];

function metricComparison(key, stats, baseline) {
  const rate = key.endsWith('Rate');
  const before = baseline.stats[key];
  const change = stats[key] - before;
  const previous = rate ? formatRate.format(before) : n(before) + ' 条';
  let detail;
  let trend = '';
  if (rate && (!stats.total || !baseline.stats.total)) {
    detail = '<span>其中一期无询价，比例无法比较</span>';
  } else if (!change) {
    detail = '<b>持平</b>';
  } else {
    const rising = change > 0;
    trend = rising ? 'increase' : 'decrease';
    const direction = rate
      ? (rising ? '上升' : '下降')
      : (rising ? '增加' : '减少');
    const magnitude = rate ? Math.abs(change * 100) : Math.abs(change);
    const difference = rate
      ? (magnitude < .1 ? '不足 0.1' : formatComparison.format(magnitude)) + ' 个百分点'
      : n(magnitude) + ' 条';
    const relative = Math.abs(change / before);
    const relativeLabel = before
      ? (rising ? '+' : '−') + (relative < .001 ? '&lt;0.1%' : formatRate.format(relative))
      : '对比值为 0，无法计算增减幅';
    detail = `<b class="${trend}">${direction} ${difference}</b><span>${before && rate ? '相对变化 ' : ''}${relativeLabel}</span>`;
  }
  return { trend, detail: `<div class="metric-comparison"><span>对比值 ${previous}</span>${detail}</div>` };
}

const employeeRankLabels = { submitted: '提交量', deals: '成交量' };

function employeeRankings(employees) {
  const order = state.managementSort || 'submitted';
  const sorted = [...employees].sort((a, b) => b[order] - a[order]);
  let rank = 1;
  return `<section class="panel employee-rankings" aria-labelledby="employee-rank-title">
    <div class="ranking-heading"><h2 id="employee-rank-title">员工排名</h2>
      <div class="ranking-sort" role="group" aria-label="排名指标">${Object.entries(employeeRankLabels).map(([key, label]) =>
        `<button type="button" class="button ${key === order ? 'primary' : 'secondary'}" data-action="management-sort"
          data-metric="${key}" aria-pressed="${key === order}">${label}</button>`).join('')}</div></div>
    ${sorted.length ? `<table class="ranking-table"><thead><tr><th scope="col">排名</th><th scope="col">员工</th>
      <th scope="col" aria-sort="descending">${employeeRankLabels[order]}</th></tr></thead>
      <tbody>${sorted.map((row, index) => {
        if (index > 0 && row[order] !== sorted[index - 1][order]) rank = index + 1;
        return `<tr><td>${n(rank)}</td><th scope="row">${esc(row.name)}</th><td>${n(row[order])}</td></tr>`;
      }).join('')}</tbody></table>` : '<p class="empty compact">本期暂无提交或成交记录</p>'}
    <p class="management-note">按本期提交时间和确认成交时间分别统计。每项询价产品、每笔订单各计一条。</p>
  </section>`;
}

function managementPage() {
  const { managementRange: selection, managementData: data } = state;
  const { range, stats, comparisons, employees, error } = data || {};
  const selectedComparison = state.managementComparison;
  const baseline = comparisons?.[selectedComparison];
  return `${pageHead('管理层数据面板', '查看全员询价、报价和成交。')}
    <section class="panel management-controls" aria-label="统计周期">
      <div class="management-presets">${Object.entries(managementPeriods).map(([period, title]) =>
        `<button type="button" class="button ${selection.period === period ? 'primary' : 'secondary'}" data-action="management-period"
          data-period="${period}" aria-pressed="${selection.period === period}">${title}</button>`).join('')}</div>
      ${selection.period === 'custom' ? `<form class="management-dates" data-form="management-range">
        ${input('开始日期', `<input type="date" name="from" value="${esc(selection.from || '')}" required>`)}
        ${input('结束日期', `<input type="date" name="to" value="${esc(selection.to || '')}" required>`)}
        <button type="submit" class="button primary">${icon('search', 17)}查询</button>
      </form>` : ''}
      <p class="management-range" aria-live="polite">${error ? esc(error) : range ? esc('本期 ' + range.from + ' 至 ' + range.to + ' · 北京时间')
        : selection.period === 'custom' ? '选择日期后查询。' : '正在读取统计…'}</p>
      <div class="management-compare" role="group" aria-label="对比周期">
        ${Object.entries(managementComparisons).map(([key, label]) => `<button type="button" class="button ${key === selectedComparison ? 'primary' : 'secondary'}"
          data-action="management-comparison" data-comparison="${key}" aria-pressed="${key === selectedComparison}">${label}</button>`).join('')}
        ${baseline ? `<p class="management-range" aria-live="polite">对比 ${esc(baseline.range.from)} 至 ${esc(baseline.range.to)}</p>` : ''}
      </div>
    </section>
    ${stats ? `<section class="management-grid" aria-label="管理层统计">
      ${managementMetrics.map(([label, key, glyph, color]) => {
        const rate = key.endsWith('Rate');
        const comparison = baseline ? metricComparison(key, stats, baseline) : null;
        const trend = comparison?.trend;
        return `<article class="stat-card management-metric"><span class="tile-icon ${color}">${icon(glyph, 21)}</span>
          <span class="management-metric-title">${label}</span>
          <div class="management-metric-reading">
            <strong>${rate ? formatRate.format(stats[key]) : n(stats[key])}</strong>
            ${trend ? `<span class="management-trend ${trend}">${icon(trend === 'increase' ? 'trendUp' : 'trendDown', 36)}</span>` : ''}
          </div>
          ${rate ? `<meter min="0" max="1" value="${stats[key]}" aria-label="${label}"></meter>` : ''}
          ${comparison?.detail || ''}
        </article>`;
      }).join('')}
    </section>
    <p class="management-note">按提交日期筛选，每项询价产品计为一条。比例均以已提交询价数量为基数，报价及成交按查询时的状态统计。${stats.removed ? ' 其中已删除报价 ' + n(stats.removed) + ' 条。' : ''}</p>
    ${employees ? employeeRankings(employees) : ''}` : ''}`;
}

function selectManagementPeriod(period) {
  if (state.page !== 'management' || !Object.hasOwn(managementPeriods, period)) return;
  if (period === 'custom') {
    ++loadSequence;
    const { from, to } = state.managementData?.range || state.managementRange;
    state.managementRange = { period, from, to };
    render();
    app.querySelector('.management-dates input')?.focus();
    return;
  }
  state.managementRange = { period };
  return reloadManagementPage();
}

function reloadManagementPage() {
  state.managementData = null;
  render();
  return loadPage();
}

const tableField = (title, content, className = '') =>
  `<td class="row-field ${className}" role="cell"><span class="row-label" aria-hidden="true">${title}</span><div>${content}</div></td>`;

const performancePeriods = { yesterday: '昨天', three_days: '近 3 天', week: '近 7 天', month: '近一月' };
const performanceMetrics = { submitted: ['提交询价单', 'file', 'jade', '张'], deals: ['成交订单', 'box', 'aqua', '笔'] };

function performanceRecords(items, deals) {
  if (!items.length) return `<div class="empty compact">本期暂无${deals ? '成交订单' : '提交的询价单'}</div>`;
  const timeLabel = deals ? '成交时间' : '提交时间';
  const statusLabel = deals ? '订单进度' : '报价状态';
  const columns = [deals ? '成交产品' : '询价产品', '客户', timeLabel, statusLabel, '<span class="sr-only">操作</span>'];
  return `<div class="table-wrap"><table class="responsive-table" role="table"><thead role="rowgroup"><tr role="row">${columns.map(column => `<th scope="col" role="columnheader">${column}</th>`).join('')}</tr></thead>
    <tbody role="rowgroup">${items.map(row => {
      const reference = code(row.inquiry_id);
      const multiple = row.item_count > 1;
      const status = deals ? badge(row.order_status, 'order') : row.pending_count === row.item_count ? badge('pending')
        : row.quoted_count === row.item_count ? badge('quoted')
        : `<span class="muted">${n(row.quoted_count)} 项已报价 · ${n(row.pending_count)} 项未报价${row.item_count > row.quoted_count + row.pending_count ? ' · 含已删除报价' : ''}</span>`;
      return `<tr role="row"><td class="row-heading" role="cell"><span class="product-name">${productName(row.product)}${multiple ? ' 等 ' + n(row.item_count) + ' 项' : ''}</span><span class="product-sub">${reference}</span></td>
        ${tableField('客户', esc(row.customer_name || '—'))}${tableField(timeLabel, moment(row.occurred_at, true))}${tableField(statusLabel, status)}
        <td class="row-action" role="cell"><button type="button" class="table-link" data-action="${multiple ? 'performance-inquiry' : 'detail'}" data-id="${multiple ? row.inquiry_id : row.item_id}" aria-label="查看${deals ? '订单' : '询价'} ${reference} ${productName(row.product)}">查看</button></td></tr>`;
    }).join('')}</tbody></table></div>`;
}

function performancePage() {
  const { performance: { period, view }, result } = state;
  const { range, stats, error } = result || {};
  return `${pageHead('我的业绩', '')}
    <section class="panel management-controls" aria-label="统计周期">
      <div class="management-presets performance-presets" role="group" aria-label="选择统计周期">${Object.entries(performancePeriods).map(([key, label]) =>
        `<button type="button" class="button ${key === period ? 'primary' : 'secondary'}" data-action="performance-period" data-period="${key}" aria-pressed="${key === period}">${label}</button>`).join('')}</div>
      ${range ? `<p class="management-range">${esc(range.from)}${range.from === range.to ? '' : ' 至 ' + esc(range.to)} · 北京时间</p>` : ''}
    </section>
    <div class="stats-grid performance-metrics" role="group" aria-label="查看业绩明细">${Object.entries(performanceMetrics).map(([key, [label, glyph, color, unit]]) =>
      `<button type="button" class="stat-card" data-action="performance-view" data-view="${key}" aria-pressed="${key === view}">
        <span class="tile-icon ${color}">${icon(glyph, 19)}</span><span>${label}</span><strong>${stats ? n(stats[key]) + '<small>' + unit + '</small>' : '—'}</strong>
      </button>`).join('')}</div>
    <section class="panel" aria-label="${performanceMetrics[view][0]}明细" aria-busy="${!result}">
      ${error ? `<div class="empty compact">${esc(error)}${action('performance-retry', '重试', '', 'text')}</div>` : !result ? '<div class="empty compact">正在加载业绩…</div>'
        : performanceRecords(result.items, view === 'deals') + (result.total > result.limit ? pagination(result, '条记录') : '')}
    </section>`;
}

async function selectPerformance(key, value) {
  if (state.page !== 'performance' || state.performance[key] === value) return;
  const allowed = key === 'period' ? performancePeriods : performanceMetrics;
  if (!Object.hasOwn(allowed, value)) return;
  state.performance[key] = value;
  state.pageNumber = 1;
  return loadPage();
}

function pagination({ total, page, limit }, unit) {
  const pages = Math.max(1, Math.ceil(total / limit));
  return `<div class="pagination"><span>共 ${n(total)} ${unit}</span><div><button class="icon-button" aria-label="上一页" data-action="paginate" data-offset="-1" ${page <= 1 ? 'disabled' : ''}>${icon('left', 17)}</button><span>${page} / ${pages}</span><button class="icon-button" aria-label="下一页" data-action="paginate" data-offset="1" ${page >= pages ? 'disabled' : ''}>${icon('right', 17)}</button></div></div>`;
}

function itemTable(items, page) {
  if (!items.length && page === 'deals') return `<div class="empty">${icon('box', 29)}<strong>暂无成交记录</strong></div>`;
  if (!items.length) return `<div class="empty">${icon('layers', 29)}<strong>暂无记录</strong><span>提交询价或调整筛选条件后，记录将在这里显示。</span></div>`;
  const libraryMode = page === 'library';
  const archiveMode = page === 'archive';
  const quoteMode = libraryMode || archiveMode;
  const selectable = libraryMode && canDeleteQuotes();
  const selectHeader = selectable ? '<th class="quote-select-cell" scope="col" role="columnheader"><input type="checkbox" data-quote-select-all aria-label="全选本页报价"></th>' : '';
  const orderMode = orderPages.has(page);
  const warehouseMode = page === 'warehouse';
  const queueMode = page === 'queue';
  const showPhotos = can('viewCargoPhotos') && items.some(item => item.has_photo);
  const fields = quoteMode ? ['产品信息', '分类', '报价金额', '报价日期'] :
    warehouseMode ? ['货物名称', '分类', '提交人', '提交时间', '入仓状态'] :
    orderMode ? ['产品信息', '客户', '物流单号', '当前进度'] : ['产品信息', '客户', '提交人', '提交时间', '报价状态'];
  const columns = [...fields, ...(showPhotos ? ['货物照片'] : []), ''];
  return `<div class="table-wrap"><table class="responsive-table" role="table"><thead role="rowgroup"><tr role="row">${selectHeader}${columns.map(column => `<th scope="col" role="columnheader">${column || '<span class="sr-only">操作</span>'}</th>`).join('')}</tr></thead>
    <tbody role="rowgroup">${items.map(item => {
      const category = `<span class="category-chip">${esc(item.category)}</span>`;
      const secondary = item.id < 0 ? '摩洛哥历史报价' : [
        item.sku && 'SKU ' + item.sku, item.shipment_size > 1 && '整票 · ' + n(item.shipment_size) + ' 项产品',
        !warehouseMode && (item.spec || (item.inquiry_id && code(item.inquiry_id))),
      ].filter(Boolean).join(' · ');
      const groupLabel = queueMode && item.item_count > 1 ? code(item.inquiry_id) + ' · ' + n(item.item_count) + ' 项产品' : '';
      const shipmentCaption = item.shipment_quote_id && quoteMode ? '整票报价 · ' : '';
      const product = `<span class="product-name">${groupLabel ? esc(groupLabel) : shipmentCaption + productName(item.product)}</span>
        ${groupLabel || secondary ? `<span class="product-sub">${groupLabel ? productName(item.product) + ' 等' : esc(secondary)}</span>` : ''}`;
      const customer = esc(item.customer_name || '—');
      const cells = quoteMode ? [category, item.id < 0 ? `<strong class="price historical-price">${esc(item.price_text)}</strong>`
        : `<strong class="price">${esc(quoteAmount(item))}</strong>`,
        item.id < 0 ? esc(item.date_text || '未记录') : moment(item.archived_at)] :
        warehouseMode ? [category, esc(item.owner_name), moment(item.created_at, true), orderBadge(item, 'warehouse')] :
        orderMode ? [customer, item.tracking ? `<span class="tracking-cell">${esc(item.tracking)}</span>` : '待入仓', orderBadge(item, 'order')] :
        [customer, esc(item.owner_name), moment(item.created_at, true),
          groupLabel && state.filter !== 'quoted' ? `<span class="muted">${n(item.pending_count)} 项未报价</span>` : badge(item.status)];
      const checkbox = selectable ? `<td class="quote-select-cell" role="cell"><input type="checkbox" data-quote-select="${item.id}" aria-label="选择报价 ${productName(item.product)}" ${quoteSelection.has(item.id) ? 'checked' : ''}></td>` : '';
      const hasPhoto = showPhotos && item.has_photo;
      const photo = showPhotos ? `<td class="row-photo" role="cell">${hasPhoto ?
        `<button type="button" class="quote-photo-thumb" data-action="quote-photo" data-id="${item.id}" aria-label="放大${productName(item.product)}的货物照片">
          ${icon('search', 17)}<img data-quote-photo src="${itemPhotoUrl(item.id, libraryMode)}" alt="" width="72" height="72" loading="lazy" decoding="async">
        </button>` : ''}</td>` : '';
      const viewAction = libraryMode ? 'quote-view' : queueMode ? 'review-group' : 'detail';
      const accessibleName = groupLabel ? '查看 ' + esc(groupLabel) : '查看' + productName(item.product);
      return `<tr role="row"${hasPhoto ? ' class="has-row-photo"' : ''}>${checkbox}<td class="row-heading" role="cell">${product}</td>${cells.map((cell, index) => tableField(columns[index + 1], cell)).join('')}${photo}<td class="row-action" role="cell"><button type="button" class="table-link" data-action="${viewAction}" data-id="${queueMode ? item.inquiry_id : item.id}" aria-label="${accessibleName}">${warehouseMode || (queueMode && canProcessQuote() && item.pending_count) ? '处理' : '查看'}</button></td></tr>`;
    }).join('')}</tbody></table></div>`;
}

const descriptions = {
  mine: '查看已提交的产品询价、报价回复与后续成交流程。',
  queue: '按询价单查看货物，可逐项报价或合并为一票报价。',
  managed: '查看全部提交的询价产品及报价状态。',
  library: '按产品名称、规格或分类查找历史报价。',
  orders: '跟进成交订单、入仓及后续物流进度。',
  warehouse: '为成交订单回执入仓单，并核对实际到仓货物。',
  deals: '查看从确认成交到签收的所有订单。',
  archive: '查看全部正式报价及备案记录。',
};

function quoteDeleteToolbar() {
  return `<div class="quote-delete-toolbar">
    ${canDeleteQuotes() ? `<div>
      <label class="quote-mobile-select"><input type="checkbox" data-quote-select-all>全选本页</label>
      <span data-quote-selection-count aria-live="polite">已选 ${n(quoteSelection.size)} 条</span>
      <button type="button" class="text-button" data-action="quote-clear-selection" ${quoteSelection.size ? '' : 'hidden'}>取消选择</button>
    </div>` : ''}
    <div>
      ${canViewDeletionLog() ? action('quote-deletion-log', '删除操作记录', 'clock') : ''}
      ${canDeleteQuotes() ? `<button type="button" class="button danger-outline" data-action="quote-delete" ${quoteSelection.size ? '' : 'disabled'}>删除所选</button>` : ''}
    </div>
  </div>`;
}

function syncQuoteSelection() {
  const count = app.querySelector('[data-quote-selection-count]');
  if (!count) return;
  const ids = state.result?.items.map(item => item.id) || [];
  const selectedOnPage = ids.filter(id => quoteSelection.has(id)).length;
  count.textContent = '已选 ' + n(quoteSelection.size) + ' 条';
  app.querySelector('[data-action="quote-delete"]').disabled = !quoteSelection.size;
  app.querySelector('[data-action="quote-clear-selection"]').hidden = !quoteSelection.size;
  for (const box of app.querySelectorAll('[data-quote-select-all]')) {
    box.disabled = !ids.length;
    box.checked = Boolean(ids.length) && selectedOnPage === ids.length;
    box.indeterminate = selectedOnPage > 0 && selectedOnPage < ids.length;
  }
  for (const box of app.querySelectorAll('[data-quote-select]')) {
    box.checked = quoteSelection.has(Number(box.dataset.quoteSelect));
  }
}

function changeQuoteSelection(field) {
  if (state.page !== 'library' || !canDeleteQuotes()) return;
  const matches = state.result?.items.filter(item => field.hasAttribute('data-quote-select-all') ||
    item.id === Number(field.dataset.quoteSelect)) || [];
  if (!field.checked) {
    for (const item of matches) quoteSelection.delete(item.id);
  } else {
    const added = matches.filter(item => !quoteSelection.has(item.id));
    if (quoteSelection.size + added.length > quoteSelectionLimit) {
      toast('每次最多选择 100 条报价', true);
    } else {
      for (const item of added) quoteSelection.set(item.id, item.product);
    }
  }
  syncQuoteSelection();
}

function recordPage() {
  const { page, result, filter, query, category } = state;
  const categories = state.session.categories;
  const filters = page === 'warehouse' ? warehouseFilters : orderPages.has(page) ? { open: '进行中', ...orderStatus } :
    page === 'queue' ? { pending: '待报价', deferred: '暂缓报价', ...(can('submitQuote') ? { quoted: '已报价' } : {}) } :
    ['mine', 'managed'].includes(page) ? { unquoted: '未报价', ...quoteStatus } : {};
  const quotePage = page === 'library' || page === 'archive';
  return `${pageHead(pageTitle(page), descriptions[page], page === 'mine' && canStartInquiry() ? action('new', '发起询价', 'plus', 'primary') : '')}
    <section class="panel">
     <form class="filters" data-form="search">
      <label class="search-input">${icon('search', 18)}<input name="q" aria-label="搜索记录" maxlength="100" value="${esc(query)}" placeholder="${quotePage ? '搜索产品、五金、鞋类等' : page === 'warehouse' ? '搜索货物、SKU 或提交人' : '搜索产品、SKU、客户或编号'}"></label>
      ${Object.keys(filters).length ? `<select name="status" aria-label="筛选状态">${options({ all: page === 'queue' ? '全部未报价' : '全部状态', ...filters }, filter)}</select>` : ''}
      ${quotePage ? `<select name="category" aria-label="筛选产品分类">${options({ '': '全部分类', ...Object.fromEntries(categories.map(value => [value, value])) }, category)}</select>` : ''}
      <button class="button primary" type="submit">${icon('search', 16)}查询</button>
      ${(query || category || filter !== 'all') ? action('reset-filters', '重置', '', 'text') : ''}
     </form>
     ${page === 'library' && (canDeleteQuotes() || canViewDeletionLog()) ? quoteDeleteToolbar() : ''}
     ${result ? itemTable(result.items, page) : '<div class="empty">正在载入记录…</div>'}
     ${result ? pagination(result, page === 'queue' ? '张询价单' : '条记录') : ''}
    </section>`;
}

function employeePage() {
  const head = pageHead('员工权限', '为企微员工分配岗位。', `<div class="employee-actions">
    ${can('configureRoles') ? '<button type="button" class="button secondary" data-action="navigate" data-page="policies">配置岗位权限</button>' : ''}
    ${state.session.wecom && can('importEmployees') ? action('import', '导入企微成员', 'plus', 'primary') : ''}
  </div>`);
  if (!can('viewEmployees')) return head;
  return `${head}<section class="panel"><div class="panel-header"><div><span class="section-icon">${icon('users', 20)}</span><h2>员工列表</h2></div><span class="muted">${state.employees.length} 位员工</span></div>
    <div class="table-wrap"><table class="responsive-table" role="table"><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">企业微信员工</th><th scope="col" role="columnheader">成员 UserID</th><th scope="col" role="columnheader">角色</th><th scope="col" role="columnheader">状态</th><th scope="col" role="columnheader"><span class="sr-only">操作</span></th></tr></thead>
    <tbody role="rowgroup">${state.employees.map(employee => `<tr role="row"><td class="row-heading" role="cell"><span class="employee-name"><span class="avatar">${avatar(employee.name)}</span>${esc(employee.name)}${employee.id === state.session.employee.id ? '（本人）' : ''}</span></td>
      ${tableField('成员 UserID', esc(employee.id), 'muted')}
      ${tableField('角色', `<div class="role-list">${employee.roles.length ? employee.roles.map(role => `<span class="category-chip">${labels[role]}</span>`).join('') : '企业员工'}</div>`, 'row-roles')}
      ${tableField('状态', badge(employee.active ? 'quoted' : 'deferred').replace(employee.active ? '已报价' : '暂缓报价', employee.active ? '正常' : '已停用'))}
      <td class="row-action" role="cell">${canEditEmployee() ? `<button type="button" data-action="employee-edit" data-id="${esc(employee.id)}" class="table-link">编辑员工</button>` : ''}</td></tr>`).join('')}</tbody></table></div></section>`;
}

function permissionGroup({ label, options, toggle }, role) {
  const row = (key, caption, member = false) => {
    const locked = role.locked.includes(key);
    const excluded = role.excluded.includes(key);
    const note = locked ? '超管固定' : excluded ? '此岗位不可分配' : role.recommended.includes(key) ? '系统推荐' : '';
    return `<label class="permission-row"><input type="checkbox" name="permissions" value="${esc(key)}"
      ${role.permissions.includes(key) ? 'checked' : ''} ${locked || excluded ? 'disabled' : ''} ${member ? 'data-permission-member' : ''}>
      <span>${esc(caption)}</span>${note ? `<small>${note}</small>` : ''}</label>`;
  };
  const separate = Object.entries(options).filter(([key]) => !toggle?.keys.includes(key));
  return `<fieldset class="permission-group"><legend>${esc(label)}</legend>
    ${separate.map(([key, caption]) => row(key, caption)).join('')}
    ${toggle ? `<label class="permission-row"><input type="checkbox" data-permission-toggle>
      <span>${esc(toggle.label)}</span></label>
      <div class="permission-suboptions">${toggle.keys.map(key => row(key, options[key], true)).join('')}</div>` : ''}
  </fieldset>`;
}

function syncPermissionToggle(form, changed = null) {
  const toggle = form?.querySelector('[data-permission-toggle]');
  if (!toggle) return;
  const fields = [...form.querySelectorAll('[data-permission-member]:enabled')];
  if (changed === toggle) {
    for (const field of fields) field.checked = toggle.checked;
  }
  toggle.disabled = fields.length === 0;
  toggle.checked = fields.length > 0 && fields.every(field => field.checked);
  toggle.indeterminate = !toggle.checked && fields.some(field => field.checked);
}

function policiesPage() {
  const head = pageHead('岗位权限', '勾选后保存，权限对该岗位所有成员生效。员工兼任多个岗位时，可以使用各岗位授予的权限。');
  if (!state.policies) return head;
  const { groups, roles } = state.policies;
  const role = roles.find(row => row.id === state.policyRole) || roles.find(row => row.id === 'sales');
  return `${head}${pilotNote()}<section class="panel settings-panel">
    ${input('选择岗位', `<select data-policy-role>${options(Object.fromEntries(roles.map(row => [row.id, row.name])), role.id)}</select>`)}
    <form data-form="policy" data-role="${role.id}" data-revision="${role.revision}">
      <div class="permissions-grid">${groups.map(group => permissionGroup(group, role)).join('')}</div>
      <div class="settings-actions">${action('recommended-policy', '套用推荐权限', 'refresh')}<button type="submit" class="button primary">保存岗位权限</button></div>
    </form></section>`;
}

function bannerStrip(banner) {
  if (!banner) return '';
  return `<aside class="offer-strip${banner.image ? ' has-image' : ''}" aria-label="巴森活动">
    ${banner.image ? `<img src="${esc(banner.image)}" alt="">` : `<span class="offer-icon">${icon('promotion', 22)}</span>`}
    <div class="offer-copy"><strong>${esc(banner.title)}</strong>${banner.message ? `<p>${esc(banner.message)}</p>` : ''}</div>
  </aside>`;
}

function bannerPage() {
  const banner = state.banner;
  return `${pageHead('活动横幅', '在客户端「订单与物流查询」标题下方展示活动。')}
    <div class="banner-editor"><section class="panel settings-panel">
      <div class="settings-heading"><h2>横幅内容</h2><span class="badge ${banner?.published ? 'badge-quoted' : 'badge-pending'}"><i></i>${banner?.published ? '展示中' : '未展示'}</span></div>
      <form data-form="banner" data-image="${esc(banner?.image || '')}">
        <input name="revision" type="hidden" value="${banner?.revision ?? 0}">
        ${input('活动标题', `<input name="title" required maxlength="60" value="${esc(banner?.title || '')}" placeholder="例如 本月运费优惠">`)}
        ${input('活动说明（选填）', `<textarea name="message" rows="3" maxlength="180" placeholder="填写活动时间或优惠内容">${esc(banner?.message || '')}</textarea>`)}
        ${input('活动图片（选填）', '<input name="image" type="file" accept="image/jpeg,image/png,image/webp">')}
        <p class="muted input-note">建议使用横版图片，支持 JPG、PNG、WebP。</p>
        ${banner?.image ? '<label class="toggle-line"><input type="checkbox" name="remove_image" value="1">移除当前图片</label>' : ''}
        <div class="settings-actions">${banner?.published ? '<button type="submit" name="action" value="hide" formnovalidate class="button secondary">下架横幅</button>' : ''}
          <button type="submit" name="action" value="publish" class="button primary">${banner?.published ? '更新横幅' : '发布横幅'}</button></div>
      </form>
    </section><section class="panel settings-panel"><div class="settings-heading"><h2>客户页预览</h2></div>
      <div data-banner-preview>${bannerStrip(banner || { title: '活动标题', message: '' })}</div>
    </section></div>`;
}

function customerPagination({ page, total, limit }) {
  const pages = Math.max(1, Math.ceil(total / limit));
  const button = (label, target, glyph, disabled) =>
    `<button type="button" class="icon-button" aria-label="${label}" data-action="customer-list-page" data-page="${target}"
      ${disabled ? 'disabled' : ''}>${icon(glyph, 17)}</button>`;
  return `<div class="pagination"><span>共 ${n(total)} 笔已成交订单</span><div>
    ${button('上一页', page - 1, 'left', page <= 1)}<span>${page} / ${pages}</span>
    ${button('下一页', page + 1, 'right', page >= pages)}</div></div>`;
}

function customerDirectoryPage() {
  const { result, query, filter } = state;
  const matchedOnly = filter === 'matched';
  return `${pageHead('客户详情', '查看已成交订单及客户物流查询记录。')}
    <section class="panel">
      <form class="filters" data-form="search">
        <label class="search-input">${icon('search', 18)}<input name="q" aria-label="搜索订单" maxlength="100" autocomplete="off"
          value="${esc(query)}" placeholder="客户、货物、手机号或物流单号"></label>
        <input type="hidden" name="status" value="${matchedOnly ? 'matched' : 'all'}">
        <button class="button primary" type="submit">${icon('search', 16)}查询</button>
        <button type="button" class="button ${matchedOnly ? 'primary' : 'secondary'}" data-action="customer-match"
          aria-pressed="${matchedOnly}">已匹配手机号</button>
        ${query || matchedOnly ? action('reset-filters', '重置', '', 'text') : ''}
      </form>
      ${result ? (result.error ? `<p class="empty compact" role="alert">${esc(result.error)}</p>` :
        `${result.items.length ? `<ul class="customer-directory">${result.items.map(order => `<li>
          <button type="button" class="customer-directory-row" data-action="customer-detail" data-id="${order.id}">
            <span><strong>${productName(order.product)}</strong><small>${esc(order.customer_name || '客户未填写')}</small>
              <small>${esc(order.tracking || '待生成物流单号')}</small></span>
            <span><strong>${order.matched_phones ? `已匹配 ${n(order.matched_phones)} 个手机号` : '未匹配手机号'}</strong>
              <small>${order.last_lookup ? '最近查询 ' + moment(order.last_lookup, true) : esc(orderStatus[order.status])}</small></span>
            ${icon('right', 17)}
          </button></li>`).join('')}</ul>` :
          `<p class="empty compact">${query ? '未找到符合条件的订单' : matchedOnly ? '暂无已匹配手机号的订单' : '暂无已成交订单'}</p>`}
        ${result.total ? customerPagination(result) : ''}`) : '<p class="empty compact">正在载入订单…</p>'}
    </section>`;
}

let customerDetailSequence = 0;
async function showCustomerDetail(id) {
  if (state.page !== 'customers' || !can('viewCustomerDetails')) return;
  const sequence = ++customerDetailSequence;
  const version = loadSequence;
  const { order, lookupHistory, events } = await api('/employee/customers/detail', { id });
  if (sequence !== customerDetailSequence || version !== loadSequence) return;
  openModal(order.product || '订单详情', `
    ${detailPairs([['客户名称', esc(order.customer_name || '—')], ['订单状态', badge(order.status, 'order')],
      ['物流单号', order.tracking ? trackingLine(order.tracking) : '待生成物流单号'], ['产品分类', esc(order.category)],
      ['提交人', esc(order.owner_name)], ['货物数量', quantityText(order)], ['目的地国家', esc(order.destination || '—')],
      ['提交时间', moment(order.created_at, true)], ['订单更新时间', moment(order.updated_at, true)]])}
    ${customerLookupSection(lookupHistory, '已匹配手机号')}
    ${events.length ? `<section class="detail-section"><h3>订单进度</h3>${timeline(events)}</section>` : ''}`, true);
  dialog.scrollTop = 0;
}

function customerLookupSection(rows, title) {
  return `<section class="detail-section"><h3>${title}</h3>
    ${rows.length ? `<ul class="lookup-list">${rows.map(row => `<li>
      <strong>${esc(row.phone)}</strong><span>首次查询 ${moment(row.first_at, true)}</span>
      <span>最近查询 ${moment(row.last_at, true)}</span><span>共 ${n(row.lookup_count)} 次</span></li>`).join('')}</ul>`
      : '<p class="muted">该订单暂无客户查询记录。</p>'}</section>`;
}

function noticesPage() {
  const { unread, items } = state.notices;
  return `${pageHead('消息中心', warehouseAccount() ? '查看待开入仓单的通知。' : '查看已返回的报价、暂缓说明和备案提醒。', unread && can('markNotices') ? action('mark-read', '全部标为已读', 'check') : '')}
    <section class="panel notice-panel">${items.length ? items.map(notice => `<button type="button" class="notice-row" data-action="${notice.kind === 'service_followup' ? 'service' : notice.kind === 'inquiry_received' ? 'review-inquiry' : 'detail'}" data-op="profile" data-ref="${notice.client_id || ''}" data-id="${notice.kind === 'inquiry_received' ? notice.inquiry_id : notice.item_id}"><span class="tile-icon ${notice.read_at ? 'blue' : 'jade'}">${icon('bell', 19)}</span><span><strong>${esc(notice.title)}${notice.read_at ? '' : '<i class="unread-mark"></i>'}</strong><span>${esc(notice.body)}</span></span><time>${moment(notice.created_at, true)}</time></button>`).join('') : '<div class="empty">暂无消息</div>'}</section>`;
}

function options(values, selected) {
  return Object.entries(values).map(([key, label]) => `<option value="${esc(key)}" ${key === selected ? 'selected' : ''}>${esc(label)}</option>`).join('');
}

function render() {
  const oldBanner = app.querySelector('[data-form="banner"]');
  const oldPreview = oldBanner && bannerPreviews.get(oldBanner);
  if (oldPreview) URL.revokeObjectURL(oldPreview);
  if (customerPortal) return renderCustomer();
  if (!state.session.employee) return renderLogin();
  if (isInquiryPage()) {
    if (canStartInquiry()) return renderInquiryPage();
    history.replaceState(null, '', location.pathname + location.search);
  }
  const pages = { dashboard, performance: performancePage, management: managementPage, customers: customerDirectoryPage, employees: employeePage, policies: policiesPage, banner: bannerPage, notices: noticesPage };
  const content = desk.hasPage(state.page) ? desk.page() : (pages[state.page] || recordPage)();
  app.innerHTML = shell(content);
  if (state.page === 'policies') syncPermissionToggle(app.querySelector('[data-form="policy"]'));
  syncQuoteSelection();
}

async function refreshNotices() {
  if (customerPortal || !can('readNotices')) return;
  state.notices = await api('/notifications');
  if (state.page === 'notices' && !dialog.open) return render();
  for (const button of app.querySelectorAll('.notification-button')) {
    button.querySelector('.notification-dot')?.remove();
    if (state.notices.unread) button.insertAdjacentHTML('beforeend', '<b class="notification-dot"></b>');
    button.setAttribute('aria-label', noticeLabel());
  }
}

async function loadPage() {
  const page = state.page;
  const sequence = ++loadSequence;
  if (page === 'dashboard') {
    const value = await api('/dashboard');
    if (sequence !== loadSequence) return;
    state.dashboard = value;
  } else if (desk.hasPage(page)) {
    const value = await desk.load().catch(error => ({ error:error.message }));
    if (sequence !== loadSequence) return;
    state.result = value;
  } else if (page === 'performance') {
    const params = new URLSearchParams({ ...state.performance, page: state.pageNumber });
    const value = await api('/me/performance?' + params).catch(error => ({ error: error.message }));
    if (sequence !== loadSequence) return;
    state.result = value;
    state.pageNumber = value.page || 1;
    const active = document.activeElement?.dataset;
    render();
    if (active?.action === 'performance-period' || active?.action === 'performance-view') {
      app.querySelector(`[data-action="${active.action}"][aria-pressed="true"]`)?.focus({ preventScroll: true });
    }
    return;
  } else if (page === 'management') {
    const params = new URLSearchParams(Object.entries(state.managementRange).filter(([, value]) => value));
    const value = await api('/management/stats?' + params).catch(error => ({
      error: error.message || '统计暂时无法加载，请重新选择日期。',
    }));
    if (sequence !== loadSequence) return;
    state.managementData = value;
  } else if (page === 'customers') {
    const value = await api('/employee/customers/search', { q: state.query, page: state.pageNumber, matchedOnly: state.filter === 'matched' })
      .catch(error => ({ error: error.message }));
    if (sequence !== loadSequence) return;
    state.result = value;
  } else if (page === 'employees' && can('viewEmployees')) {
    const value = await api('/employees');
    if (sequence !== loadSequence) return;
    state.employees = value;
  } else if (page === 'policies') {
    const value = await api('/role-permissions');
    if (sequence !== loadSequence) return;
    state.policies = value;
  } else if (page === 'banner') {
    const value = await api('/admin/banner');
    if (sequence !== loadSequence) return;
    state.banner = value.banner;
  } else if (page === 'employees') {
    state.employees = [];
  } else if (page === 'notices') {
    await refreshNotices();
  } else {
    const mode = page !== 'warehouse' && orderPages.has(page) ? 'orders' : page;
    const params = new URLSearchParams({ mode, q: state.query, category: state.category, status: state.filter, page: state.pageNumber });
    const value = await api('/records?' + params);
    if (sequence !== loadSequence) return;
    state.result = value;
  }
  if (sequence === loadSequence) render();
}

async function navigate(page, stat, query = '') {
  if (!pageAllowed(page)) return;
  quoteSelection.clear();
  desk.enter(page,stat);
  state.page = page;
  state.query = query;
  state.category = '';
  const initialFilters = { 'mine:pending': 'unquoted', 'mine:quoted': 'quoted', 'managed:pending': 'unquoted', 'managed:quoted': 'quoted', 'orders:orders': 'open' };
  state.filter = initialFilters[page + ':' + stat] || 'all';
  state.pageNumber = 1;
  state.result = null;
  if (page === 'management') {
    state.managementData = null;
    if (state.managementRange.period === 'custom' && !state.managementRange.from) state.managementRange = { period: 'month' };
  }
  render();
  window.scrollTo(0, 0);
  document.querySelector('#workspace-main')?.focus({ preventScroll: true });
  await loadPage();
}

async function openReviewInquiry(id) {
  if (!pageAllowed('queue')) throw new Error('当前账号没有查看待报价队列的权限');
  if (!validId(String(id))) return;
  await navigate('queue', undefined, code(id));
  await showReviewGroup(id);
}

function openModal(title, content, wide = false) {
  dialog.className = wide ? 'dialog-wide' : '';
  dialog.innerHTML = `<div class="dialog-header"><h2 id="dialog-title">${title}</h2><button type="button" class="icon-button" data-action="close" aria-label="关闭">${icon('x', 21)}</button></div><div class="dialog-content">${content}</div>`;
  if (!dialog.open) dialog.showModal();
  fitDialogToViewport();
}

function fitDialogToViewport() {
  const viewport = window.visualViewport;
  if (!viewport || !dialog.open) return;
  dialog.style.setProperty('--visible-height', viewport.height + 'px');
  dialog.style.setProperty('--keyboard-inset', Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + 'px');
}

function quoteDeleteModal() {
  if (!canDeleteQuotes() || !quoteSelection.size) return;
  const entries = [...quoteSelection];
  openModal('删除报价', `<form data-form="quote-delete">
    <p class="form-intro">将删除 ${n(entries.length)} 条报价。对应询价和已成交订单可继续查看。</p>
    <ul class="quote-delete-list">${entries.map(([id, product]) => `<li>${productName(product)} <span class="muted">· ${id < 0 ? '摩洛哥历史报价 #' + -id : '产品 #' + id}</span></li>`).join('')}</ul>
    ${input('请输入「确认删除」', '<input name="confirmation" required pattern="确认删除" maxlength="4" autocomplete="off" spellcheck="false">')}
    <div class="modal-actions">${action('close', '取消')}<button type="submit" class="button danger" disabled>确认删除所选</button></div>
  </form>`);
}

async function showQuoteDeletionLog(page = 1) {
  if (!canViewDeletionLog()) return;
  const result = await api('/admin/quote-deletions?' + new URLSearchParams({ page }));
  const last = Math.max(1, Math.ceil(result.total / result.limit));
  openModal('报价删除记录', `${result.items.length ? `<ul class="quote-deletion-log">${result.items.map(row => `<li>
    <strong>${productName(row.product)}</strong>
    <span>${row.quote_id < 0 ? '摩洛哥历史报价 #' + -row.quote_id : '报价 #' + row.quote_id + ' · ' + code(row.inquiry_id)} · 删除批次 #${row.batch_id}</span>
    <span>${esc(row.actor_name)}（${esc(row.actor)}） · ${moment(row.occurred_at, true)}</span>
  </li>`).join('')}</ul>` : '<div class="empty">暂无删除记录</div>'}
  <div class="pagination">
    <span>共 ${n(result.total)} 条记录</span>
    <div>
      <button type="button" class="icon-button" aria-label="上一页删除记录" data-action="quote-deletion-log" data-page="${result.page - 1}" ${result.page <= 1 ? 'disabled' : ''}>${icon('left', 17)}</button>
      <span>${result.page} / ${last}</span>
      <button type="button" class="icon-button" aria-label="下一页删除记录" data-action="quote-deletion-log" data-page="${result.page + 1}" ${result.page >= last ? 'disabled' : ''}>${icon('right', 17)}</button>
    </div>
  </div>`, true);
}

const modalActions = (submit, extra = '') => `<div class="modal-actions">${extra}${action('close', '取消')}<button type="submit" class="button primary">${submit}</button></div>`;
const input = (title, inputTag, wide = false) => `<label class="field${wide ? ' wide' : ''}"><span>${title}</span>${inputTag}</label>`;
const categoryOptions = (selected = '', auto = false) => options({
  ...(auto && { '': '按产品名称自动识别' }), ...Object.fromEntries(state.session.categories.map(category => [category, category])),
}, selected);

function inquiryRow(number = 1) {
  return `<fieldset class="product-fields"><legend>SKU ${number}</legend>
    <div class="cargo-paste">
      ${input('粘贴货物信息', '<textarea name="source_text" data-cargo-paste rows="3" placeholder="粘贴企微里的货物资料"></textarea>')}
      <div class="cargo-paste-actions">
        <p class="cargo-paste-status" role="status">识别后自动填表，原文随询价保存。</p>
        ${action('parse-cargo', '识别并填表')}
      </div>
    </div>
    <div class="form-grid">
      ${input('SKU 编号（选填）', '<input name="sku" maxlength="120" placeholder="填写 SKU 或货号">', true)}
      ${input('货物名称', '<textarea name="product" rows="1" placeholder="如 不锈钢水龙头"></textarea>')}
      ${input('货物海关编码', '<textarea name="customs_code" rows="1" placeholder="申报用商品编码"></textarea>')}
      ${input('货物材质', '<textarea name="material" rows="1" placeholder="例如 304 不锈钢"></textarea>')}
      ${input('目的地国家', '<textarea name="destination" rows="1" placeholder="例如 摩洛哥"></textarea>')}
      ${input('货物重量', '<textarea name="weight_kg" rows="2" placeholder="如 356 kg，或按箱填写"></textarea>')}
      ${input('货物体积', '<textarea name="volume_m3" rows="3" placeholder="立方米、长宽高或尺寸明细"></textarea>')}
      ${input('货物总货值', '<textarea name="total_value" rows="1" placeholder="例如 2000 美元"></textarea>')}
      ${input('货值币种', '<textarea name="value_currency" rows="1" placeholder="例如 USD"></textarea>')}
      ${input('货物数量', '<textarea name="quantity_text" rows="2" placeholder="例如 3 件 / 12 个，或填写数量说明"></textarea>', true)}
      <p class="field-note wide">能明确识别件数和个数时，两者都有则按个报价。</p>
      ${input('货物用途', '<textarea name="purpose" rows="2" placeholder="说明货物的实际用途"></textarea>', true)}
      ${input('货物照片', '<input name="photo" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif">', true)}
      <p class="field-note wide">支持 JPG、PNG、WebP、HEIC/HEIF。</p>
      <div class="wide" data-recognized-photos hidden></div>
      ${input('货物照片说明（选填）', '<textarea name="photo_note" rows="1" placeholder="例如 照片稍后补发"></textarea>', true)}
    </div>
    <details class="inquiry-extra"><summary>补充信息（选填）</summary><div class="form-grid">
      ${input('产品分类', '<select name="category">' + categoryOptions('', true) + '</select>')}
      ${input('询价备注', '<textarea name="note" rows="2" placeholder="交期、采购要求等"></textarea>', true)}
    </div></details>
    <button type="button" class="text-button remove-item" data-action="remove-item">移除此 SKU</button>
  </fieldset>`;
}

function renderInquiryPage() {
  if (app.querySelector('.inquiry-page')) return;
  inquiryOrigin = history.state?.inquiryOrigin;
  app.innerHTML = `<main class="inquiry-page">
    <header class="inquiry-page-header"><div class="inquiry-page-toolbar">
      <button type="button" class="inquiry-back" data-action="inquiry-back">${icon('left', 22)}返回</button>
      <h1 tabindex="-1">发起询价</h1>
    </div></header>
    <div class="inquiry-page-content"><form class="panel inquiry-form" data-form="inquiry">
    ${input('客户名称（选填）', '<textarea name="customer_name" rows="1" placeholder="客户姓名或公司"></textarea>')}
    <section class="inquiry-documents">
      ${input('询价附件（选填）', '<input type="file" name="attachments" multiple accept=".xlsx,.xls,.csv,.docx,.doc,.pdf,.txt">')}
      <p class="field-note">支持 Excel、CSV、Word、PDF、TXT。请选择可供报价人员查看的文件，附件随询价提交。</p>
      <div class="cargo-paste-actions">
        <p class="document-status field-note" data-document-status role="status">可识别 XLSX、CSV、DOCX 和 TXT。表格及 Word 的配图会填入对应的 SKU。</p>
        ${action('recognize-documents', '识别文件并填表', 'file')}
      </div>
    </section>
    <div class="inquiry-products">${inquiryRow()}</div>
    ${action('add-item', '添加 SKU 询价', 'plus')}
    <div class="modal-actions">
      ${action('inquiry-back', '取消')}
      <button type="submit" class="button primary">提交询价</button>
    </div>
    </form></div></main>`;
  const page = app.querySelector('.inquiry-page');
  const link = history.state?.serviceClient;
  if (link && link.employee === state.session.employee.id && pageAllowed('clients')) {
    const form = page.querySelector('.inquiry-form');
    form.dataset.client = link.id;
    if (link.fromToolbar) form.dataset.fromToolbar = '1';
    form.elements.customer_name.value = link.name;
    const tick = document.createElement('p');
    tick.className = 'hint';
    tick.textContent = '本单将关联至客户档案「' + link.name + '」。若客户有误，请返回后重新选择。';
    form.prepend(tick);
  }
  enableInquirySwipeBack(page);
  window.scrollTo(0, 0);
  page.querySelector('h1').focus({ preventScroll: true });
}

function openInquiryPage(contact = null) {
  if (!canStartInquiry() || isInquiryPage()) return;
  const { page, query, category, filter, pageNumber } = state;
  const origin = { page, query, category, filter, pageNumber, scroll: window.scrollY };
  const serviceClient = contact?.id ? { ...contact, employee:state.session.employee.id } : null;
  history.pushState({ inquiryOrigin: origin, serviceClient }, '', inquiryHash);
  renderInquiryPage();
}

async function restoreInquiryOrigin() {
  const destination = inquiryDestination;
  const origin = inquiryOrigin;
  inquiryDestination = undefined;
  inquiryOrigin = undefined;
  if (destination) return navigate(destination);
  if (!origin || !pageAllowed(origin.page)) return navigate('dashboard');

  const { scroll, ...listState } = origin;
  if (state.page !== listState.page) state.result = null;
  Object.assign(state, listState);
  render();
  try {
    await loadPage();
  } finally {
    if (!isInquiryPage()) {
      window.scrollTo(0, scroll);
      app.querySelector('#workspace-main')?.focus({ preventScroll: true });
    }
  }
}

function leaveInquiryPage(destination = null) {
  if (!isInquiryPage() || inquiryDestination !== undefined) return;
  inquiryDestination = destination;
  if (history.state?.inquiryOrigin) {
    history.back();
  } else {
    history.replaceState(null, '', location.pathname + location.search);
    return restoreInquiryOrigin();
  }
}

function enableInquirySwipeBack(page) {
  let start;
  const toRight = (touch, minimum) => {
    if (!start || !touch) return false;
    const dx = touch.clientX - start.x;
    const dy = Math.abs(touch.clientY - start.y);
    return dx >= minimum && dx > dy * 1.35;
  };
  page.addEventListener('touchstart', event => {
    const touch = event.touches[0];
    start = event.touches.length === 1 && touch.clientX <= 24
      ? { x: touch.clientX, y: touch.clientY }
      : undefined;
  }, { passive: true });
  page.addEventListener('touchmove', event => {
    if (!start) return;
    if (event.touches.length !== 1) {
      start = undefined;
      return;
    }
    const touch = event.touches[0];
    const dx = touch.clientX - start.x;
    const dy = Math.abs(touch.clientY - start.y);
    if (dy >= 14 && dy >= Math.abs(dx)) start = undefined;
    if (toRight(touch, 12) && event.cancelable) event.preventDefault();
  }, { passive: false });
  page.addEventListener('touchend', event => {
    const shouldReturn = toRight(event.changedTouches[0], 68);
    start = undefined;
    if (shouldReturn) Promise.resolve(leaveInquiryPage()).catch(error => toast(error.message, true));
  }, { passive: true });
  page.addEventListener('touchcancel', () => { start = undefined; }, { passive: true });
}

window.addEventListener('popstate', () => {
  if (customerPortal || !state.session?.employee) return;
  if (isInquiryPage()) render();
  else if (app.querySelector('.inquiry-page')) {
    restoreInquiryOrigin().catch(error => toast(error.message, true));
  }
});

const cargoAutofill = new WeakMap();
const cargoRecognized = new WeakMap();
const importedDocuments = new WeakMap();
const recognizedPhotos = new WeakMap();
const skuFields = row => [...row.querySelectorAll('input[name]:not([type="file"]), select[name], textarea[name]')];
const emptySku = row => !skuFields(row).some(field => field.value.trim()) &&
  !row.querySelector('[name="photo"]').files.length && !recognizedPhotos.get(row)?.length;
const imagePreviewTypes = ['image/jpeg', 'image/png', 'image/webp'];

function renderRecognizedPhotos(row) {
  const target = row.querySelector('[data-recognized-photos]');
  const photos = recognizedPhotos.get(row) ?? [];
  target.hidden = !photos.length;
  target.innerHTML = photos.length ? `<p class="field-note">从文件识别的配图</p><ul class="recognized-photos">
    ${photos.map((photo, index) => `<li>
      ${imagePreviewTypes.includes(photo.type) ? `<img src="/api/inquiries/recognized-photo/${esc(photo.token)}" alt="识别配图 ${index + 1}" loading="lazy">` : ''}
      <button type="button" class="text-button" data-action="remove-recognized-photo" data-position="${index}">移除配图 ${index + 1}</button>
    </li>`).join('')}
  </ul>` : '';
}

function appendSku(list) {
  list.insertAdjacentHTML('beforeend', inquiryRow(list.children.length + 1));
  return list.lastElementChild;
}

async function recognizeDocuments(form, button) {
  const files = [...form.elements.attachments.files];
  if (!files.length) throw new Error('请先选择要识别的询价文件');
  if (files.length > 5) throw new Error('每次最多可上传 5 份附件');
  if (form.dataset.busy || form.dataset.recognizing) return;
  const list = form.querySelector('.inquiry-products');
  const status = form.querySelector('[data-document-status]');
  const submit = form.querySelector('button[type="submit"]');
  const added = importedDocuments.get(form) ?? new Set();
  importedDocuments.set(form, added);
  form.dataset.recognizing = 'true';
  submit.disabled = true;
  button.disabled = true;
  const feedback = [];
  try {
    for (const file of files) {
      const key = JSON.stringify([file.name, file.lastModified, file.size]);
      if (added.has(key)) {
        feedback.push(file.name + ' 已填表');
        continue;
      }
      status.textContent = '正在识别 ' + file.name;
      const upload = new FormData();
      upload.append('file', file);
      let result;
      try { result = await api('/inquiries/recognize', upload); }
      catch (error) {
        feedback.push(file.name + '：' + error.message);
        continue;
      }
      if (!form.isConnected) return;
      if (!result.complete) {
        feedback.push(file.name + '：识别到 ' + result.count + ' 项，超过单次填表上限，可保留原件提交');
        continue;
      }
      if (!result.items.length) {
        feedback.push(file.name + '：未找到可填表的 SKU 或货物名称，可保留原件提交');
        continue;
      }
      const blank = [...list.children].filter(emptySku);
      if (list.children.length - blank.length + result.items.length > 30) {
        feedback.push(file.name + '：当前表单无法容纳全部 SKU，可分次提交');
        continue;
      }
      for (const { source, photos } of result.items) {
        const row = blank.shift() ?? appendSku(list);
        const area = row.querySelector('[data-cargo-paste]');
        area.value = source;
        fillPastedCargo(area);
        recognizedPhotos.set(row, photos);
        renderRecognizedPhotos(row);
      }
      added.add(key);
      const pictures = result.items.reduce((sum, item) => sum + item.photos.length, 0);
      feedback.push(file.name + '：已填写 ' + result.items.length + ' 个 SKU，带入 ' + pictures + ' 张配图，请核对' +
        (result.skippedPhotos ? '。有 ' + result.skippedPhotos + ' 张配图请查看原件。' : ''));
    }
    status.textContent = feedback.join('\n');
  } finally {
    delete form.dataset.recognizing;
    submit.disabled = false;
    button.disabled = false;
  }
}

function fillPastedCargo(area) {
  const row = area.closest('.product-fields');
  const status = row.querySelector('.cargo-paste-status');
  const source = area.value;
  cargoRecognized.set(area, source);
  if (!source.trim()) {
    status.textContent = '请先粘贴货物信息。';
    return;
  }
  const values = parseCargoPaste(source);
  let filled = 0;
  let preserved = 0;
  for (const [name, value] of Object.entries(values)) {
    const customerField = name === 'customer_name';
    const field = customerField ? area.form.elements.namedItem(name) : row.querySelector('[name="' + name + '"]');
    if (!field || (field instanceof HTMLSelectElement && !Array.from(field.options).some(option => option.value === value))) continue;
    if (field.value === value) continue;
    if ((customerField && field.value) || field.value !== (cargoAutofill.get(field) ?? '')) {
      preserved++;
    } else {
      field.value = value;
      cargoAutofill.set(field, field.value);
      const supplemental = field.closest('.inquiry-extra');
      if (supplemental) supplemental.open = true;
      filled++;
    }
  }

  const message = filled ? '已按原文填写 ' + filled + ' 项。' : '当前字段无需更新。';
  status.textContent = message + (preserved ? ' 已保留 ' + preserved + ' 项手填内容。' : '') + ' 完整原文将随询价保存。';
}

function detailPairs(pairs) {
  return `<dl class="detail-grid">${pairs.map(([name, value]) => `<div><dt>${name}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
}

const itemPhotoUrl = (id, fromLibrary = false) => '/api/' + (fromLibrary ? 'library' : 'items') + '/' + id + '/photo';

function showQuotePhoto(id) {
  if (!can('viewCargoPhotos')) return;
  const item = state.result?.items?.find(item => item.id === Number(id) && item.has_photo);
  if (!item) return;
  const url = itemPhotoUrl(item.id, state.page === 'library');
  openModal('货物照片', `
    <div class="quote-photo-view">
      <img data-quote-photo src="${url}" alt="${productName(item.product)}的货物照片">
      <p class="muted quote-photo-error" hidden>当前浏览器无法预览这张照片，可以下载原图。</p>
      <a class="button secondary" href="${url}" download>下载原图</a>
    </div>`, true);
}

function cargoSection(cargo, item, photoUrl = itemPhotoUrl(item.id), warehouseOnly = false) {
  if (!cargo && !warehouseOnly) return '';
  cargo ??= {};
  const raw = cargo.raw || {};
  const quantity = [cargo.package_count && n(cargo.package_count) + ' 件', cargo.piece_count && n(cargo.piece_count) + ' 个'].filter(Boolean).join(' / ');
  const measure = (value, unit) => value == null ? '—' : value.toLocaleString('zh-CN', { maximumFractionDigits: 20 }) + ' ' + unit;
  const pictures = [
    ...(cargo.photo_type ? [{ type: cargo.photo_type, url: photoUrl }] : []),
    ...(cargo.extra_photos || []).map(photo => ({ ...photo, url: photoUrl + '?position=' + photo.position })),
  ];
  return `<section class="detail-section"><h3>货物资料</h3>${detailPairs([
    ['货物名称', productName(item.product)],
    ...(!warehouseOnly ? [['货物海关编码', esc(cargo.customs_code || '—')]] : []),
    ['货物材质', esc(cargo.material || '—')], ['目的地国家', esc(cargo.destination || '—')],
    ['货物重量', raw.weight_kg ? esc(raw.weight_kg) : measure(cargo.weight_kg, 'kg')],
    ['货物体积', raw.volume_m3 ? esc(raw.volume_m3) : measure(cargo.volume_m3, 'm³')],
    ...(!warehouseOnly ? [
      ['货物总货值', raw.total_value ? esc(raw.total_value) : money(cargo.value_minor, cargo.value_currency)],
      ['货值币种', esc(raw.value_currency || cargo.value_currency || '—')],
    ] : []),
    ['货物数量', raw.quantity_text || quantity ? esc(raw.quantity_text || quantity) : warehouseOnly ? quantityText(item) : '—'],
    ...(!warehouseOnly ? [['货物用途', esc(cargo.purpose || '—')]] : []),
    ...(!warehouseOnly && raw.photo_note ? [['货物照片说明', esc(raw.photo_note)]] : []),
  ])}
    ${can('viewCargoPhotos') ? pictures.map(({ url, type }, index) => `<div class="cargo-photo">
      ${imagePreviewTypes.includes(type) ? `<img src="${url}" alt="${productName(item.product)}的货物照片 ${index + 1}" loading="lazy">` : ''}
      <a class="button secondary" href="${url}" download>下载货物照片${pictures.length > 1 ? ' ' + (index + 1) : ''}</a>
    </div>`).join('') : ''}
    ${warehouseOnly && !cargo.photo_type ? '<p class="muted">暂无货物照片</p>' : ''}
    ${!warehouseOnly && cargo.source_text ? `<details class="cargo-original"><summary>查看粘贴原文</summary><pre><span>${esc(cargo.source_text)}</span></pre></details>` : ''}
  </section>`;
}

function cargoShareText({ item, cargo }) {
  const { customs_code, material, weight_kg, volume_m3, value_minor, value_currency, package_count, piece_count,
    purpose, destination, photo_type } = cargo ?? {};
  const raw = cargo?.raw || {};
  const measure = (value, unit) => value == null ? '' : value + ' ' + unit;
  const quantity = raw.quantity_text || [measure(package_count, '件'), measure(piece_count, '个')].filter(Boolean).join(' / ') ||
    measure(item.quantity, item.unit).trimEnd();
  const value = value_minor == null ? '' : (value_minor / 100).toLocaleString('en-US', {
    useGrouping: false, maximumFractionDigits: 2,
  });
  const fields = [
    ['货物海关编码', customs_code], ['货物材质', material],
    ['货物重量', raw.weight_kg || measure(weight_kg, 'kg')], ['货物体积', raw.volume_m3 || measure(volume_m3, 'm³')],
    ['货物名称', item.product],
    ...(item.spec ? [['货物规格', item.spec]] : []),
    ['货物总货值', raw.total_value || [value, value_currency].filter(Boolean).join(' ')],
    ...(raw.value_currency ? [['货值币种', raw.value_currency]] : []),
    ['货物数量', quantity], ['货物用途', purpose], ['目的地国家', destination],
    ['货物照片', [raw.photo_note, photo_type ? '另附' : ''].filter(Boolean).join('\n')],
  ];
  return ['麻烦提供以下信息：', ...fields.map(([label, value]) => label + '：' + (value ?? ''))].join('\n');
}

function quoteResultFields(item) {
  return [
    [quotePriceLabel(item), quoteAmount(item)],
    ['报价人', item.reviewer_name || '—'],
    ['备案时间', moment(item.archived_at, true)],
    ['报价说明', item.terms || '—'],
  ];
}

async function copyDetailText(text, label, button, back = detailBack(activeDetail.item.id)) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return toast('已复制' + label);
    } catch {
      if (!button.isConnected) return;
    }
  }

  const buffer = document.createElement('textarea');
  buffer.className = 'sr-only';
  buffer.tabIndex = -1;
  buffer.readOnly = true;
  buffer.value = text;
  dialog.append(buffer);
  buffer.select();
  let copied;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    buffer.remove();
    button.focus({ preventScroll: true });
  }
  if (copied) return toast('已复制' + label);

  openModal('复制' + label, `
    <p class="form-intro">长按下方文字，选择全选并复制。</p>
    ${input(label, `<textarea rows="13" readonly>${esc(text)}</textarea>`)}
    <div class="modal-actions">${back}</div>`);
  dialog.querySelector('textarea').select();
}

function timeline(events, internal = false) {
  if (!events.length) return '';
  return `<ol class="timeline">${events.map(event => {
    const title = internal ? (event.actor_name || '') + (activityLabels[event.kind] || event.kind)
      : event.kind === 'logistics_info' ? '物流信息' : orderStatus[event.stage];
    const description = internal ? event.detail : event.note;
    return `<li><span></span><div><strong>${esc(title)}</strong>${description ? `<p>${esc(description)}</p>` : ''}<time>${moment(event.occurred_at, true)}</time></div></li>`;
  }).join('')}</ol>`;
}

function trackingLine(tracking) {
  return `<span class="tracking-line"><code>${esc(tracking)}</code><button type="button" class="icon-button" data-action="copy" data-value="${esc(tracking)}" aria-label="复制物流单号">${icon('copy', 16)}</button></span>`;
}

let activeDetail = null;
let activeReviewGroup = null;
const currentProgress = ({ item, events }) => events.find(event => event.kind === 'progress' && event.stage === item.order_status);
const progressLabel = stage => warehouseActions[stage] || (stage === 'confirmed' ? '确认成交' : orderStatus[stage]);
const detailBack = id => `<button type="button" class="button text" data-action="detail" data-id="${id}">返回详情</button>`;
const productListUrl = id => '/api/items/' + id + '/product-list';
const canPreviewDocument = name => /\.(?:xlsx|csv|docx|txt)$/i.test(name);
const documentActions = (name, url) => `<div class="document-actions">
  ${canPreviewDocument(name) ? `<button type="button" class="button secondary" data-action="preview-document" data-url="${url}" aria-expanded="false">查看文件</button>` : ''}
  <a class="button secondary" href="${url}" download>下载原件</a>
</div>`;
const documentRow = (name, url) => `<li class="document-row"><span>${esc(name)}</span>${documentActions(name, url)}
  <div class="document-view" hidden></div></li>`;
const reviewGroupBack = id => `<button type="button" class="button text" data-action="review-group" data-id="${id}">返回整张询价单</button>`;

function groupProductTitle(item) {
  return `<strong>${productName(item.product)}</strong>${item.sku ? `<span class="muted">SKU ${esc(item.sku)}</span>` : ''}`;
}

function shipmentCargo(products, fromLibrary = false, warehouseOnly = false) {
  return products.length ? `<section class="detail-section"><h3>整票产品 · ${n(products.length)} 项</h3>
    <ul class="review-products">${products.map(({ item, cargo }) => `<li><details>
      <summary>${groupProductTitle(item)}</summary>
      <div>${cargoSection(cargo, item, itemPhotoUrl(item.id, fromLibrary), warehouseOnly)}</div>
    </details></li>`).join('')}</ul></section>` : '';
}

async function showReviewGroup(id) {
  const group = await api('/inquiries/' + id + '/review');
  activeReviewGroup = group;
  const pending = group.products.filter(({ item }) => quoteReviewable(item.status));
  const productCards = group.products.map(({ item, cargo }) => `<li class="review-product">
    <div class="review-product-line"><div class="review-product-name">${groupProductTitle(item)}</div>${badge(item.status)}</div>
    ${item.status === 'quoted' ? `<p class="review-product-price">${quotePriceLabel(item)} ${esc(quoteAmount(item))}</p>` : ''}
    ${item.status === 'deferred' && item.review_note ? `<p class="muted review-product-price">${esc(item.review_note)}</p>` : ''}
    <div class="review-product-controls">
      <details><summary>货物资料${cargo?.photo_type ? '和照片' : ''}</summary>
        <div>${cargoSection(cargo, item)}${item.request_note ? detailPairs([['询价备注', esc(item.request_note)]]) : ''}</div>
      </details>
      ${quoteReviewable(item.status) && can('deferQuote') ?
        `<button type="button" class="button secondary" data-action="review-group-item" data-kind="defer" data-id="${item.id}">暂缓报价</button>` : ''}
      ${quoteReviewable(item.status) && can('submitQuote') ?
        `<button type="button" class="button primary" data-action="review-group-item" data-kind="quote" data-id="${item.id}">单独报价</button>` : ''}
      ${canProcessQuote() ? `<button type="button" class="button text" data-action="review-group-copy" data-id="${item.id}">复制货物资料</button>` : ''}
    </div>
  </li>`).join('');
  openModal(code(group.id) + ' · 询价单', `
    ${detailPairs([['提交人', esc(group.owner_name)], ['提交时间', moment(group.created_at, true)],
      ['客户名称', esc(group.customer_name || '—')], ['产品数量', n(group.products.length) + ' 项']])}
    ${group.files.length ? `<section class="detail-section"><h3>询价附件</h3><ul class="document-list">
      ${group.files.map(file => documentRow(file.name, '/api/items/' + group.file_item_id + '/files/' + file.id)).join('')}
    </ul></section>` : ''}
    <ul class="review-products review-group-products">${productCards}</ul>
    ${pending.length >= 2 && can('submitQuote') ? `<div class="modal-actions">
      ${action('shipment-quote', '多产品合并报价', 'review', 'primary')}
    </div>` : ''}`, true);
  dialog.scrollTop = 0;
}

function shipmentQuoteModal() {
  if (!can('submitQuote') || !activeReviewGroup) return;
  const { id, products } = activeReviewGroup;
  const items = products.filter(({ item }) => quoteReviewable(item.status));
  if (items.length < 2) return;
  openModal('多产品合并报价', `<form data-form="shipment-quote" data-id="${id}">
    <p class="form-intro">所选产品共用一个整票总价，业务员可按这票货一起确认成交。</p>
    <fieldset class="product-fields"><legend>选择本票产品</legend>
      ${items.map(({ item }) => `<label class="toggle-line shipment-option"><input type="checkbox" name="item_ids" value="${item.id}" checked><span>${groupProductTitle(item)}</span></label>`).join('')}
    </fieldset>
    <div class="form-grid">
      ${input('整票报价总价', '<input name="price" required inputmode="decimal" pattern="[0-9]{1,12}(\\.[0-9]{1,2})?" placeholder="0.00">')}
      ${input('币种', '<select name="currency">' + options(currencies, 'CNY') + '</select>')}
      ${input('报价说明', '<textarea name="terms" rows="3" maxlength="500" placeholder="费用包含项、交期或报价有效期"></textarea>', true)}
    </div>
    ${modalActions('提交整票报价并备案', reviewGroupBack(id))}
  </form>`);
}

async function showDocument(url, button) {
  const view = button.closest('.document-row').querySelector('.document-view');
  if (!view.dataset.loaded) {
    button.disabled = true;
    try {
      const preview = await api(url.slice('/api'.length) + '/preview');
      view.innerHTML = `${preview.text ? `<pre class="document-preview" tabindex="0">${esc(preview.text)}</pre>` : '<p class="muted">文件暂无可预览的文字。</p>'}
        ${preview.truncated ? '<p class="field-note">仅展示部分内容，下载原件可查看完整文件。</p>' : ''}`;
      view.dataset.loaded = 'true';
    } finally {
      button.disabled = false;
    }
  }
  view.hidden = !view.hidden;
  button.textContent = view.hidden ? '查看文件' : '收起预览';
  button.setAttribute('aria-expanded', String(!view.hidden));
}

function intakeDetails({ item, productList, batches }, canUpload) {
  if (!item.order_status) return '';
  return `${productList || canUpload || warehouseActions[item.order_status] || item.order_status === 'confirmed' ? `
    <section class="detail-section"><h3>产品清单</h3>
      ${productList ? `<ul class="document-list">${documentRow(productList.name, productListUrl(item.id))}</ul>` :
        `<p class="muted">等待业务员上传用于核对入仓的产品清单。</p>
          ${canUpload ? `<div class="detail-actions">${action('add-product-list', '补交产品清单', 'plus')}</div>` : ''}`}
    </section>` : ''}
    ${batches?.length ? `<section class="detail-section"><h3>到仓批次</h3>
      <ol class="intake-batches">${batches.map((batch, index) => `<li>
        <div class="progress-heading"><strong>第 ${index + 1} 批${batch.is_final ? ' · 最后一批' : ''}</strong>
          <span class="muted">${esc(batch.actor_name)} · ${moment(batch.created_at, true)}</span></div>
        <p>${esc(batch.quantity)}</p>${batch.note ? `<p class="muted">${esc(batch.note)}</p>` : ''}
      </li>`).join('')}</ol>
    </section>` : ''}`;
}

async function showDetail(id) {
  const data = await api('/items/' + id + (state.page === 'warehouse' ? '?view=warehouse' : ''));
  activeDetail = data;
  const { item, cargo, events, history, lookupHistory, warehouseOnly, warehouseReceipt, deal, productList, shipmentProducts = [], files = [] } = data;
  const shipmentMember = item.shipment_quote_id && item.shipment_quote_id !== item.id;
  const isOwner = item.owner === state.session.employee.id;
  const next = stages[stages.indexOf(item.order_status) + 1];
  const formalQuote = !warehouseOnly && item.status === 'quoted';
  const price = formalQuote ? `<section class="formal-quote" aria-label="正式报价">
    <div class="formal-quote-heading"><h3>${item.shipment_quote_id ? '正式整票报价' : '正式报价'}</h3>${action('copy-quote', '一键复制报价', 'copy')}</div>
    ${detailPairs(quoteResultFields(item).map(([label, value]) => [label, esc(value)]))}
  </section>` : '';
  const reviewActions = (can('deferQuote') ? action('defer', '暂缓报价', 'clock') : '') +
    (can('submitQuote') ? action('quote', '填写报价', 'review', 'primary') : '');
  const reviewButtons = reviewActions ? `<div class="detail-actions">${action('copy-cargo', '一键复制客户资料', 'copy')}${quoteReviewable(item.status) ? reviewActions : ''}</div>` : '';
  const allowedAdvance = warehouseActions[next]
    ? can('warehouseQueue') && can(next === 'warehouse_submitted' ? 'issueWarehouseReceipt' : 'completeWarehouseIntake')
    : isOwner && (item.status === 'quoted' || item.order_id) && can(next === 'confirmed' ? 'confirmOrder' : 'advanceOrder');
  const canAdvance = allowedAdvance && !shipmentMember && (next !== 'in_warehouse' || productList);
  const advanceButton = next && canAdvance
    ? `<div class="detail-actions">${action('progress', progressLabel(next), next === 'confirmed' ? 'check' : 'truck', 'primary')}</div>` : '';
  const progressActions = isOwner && item.order_id ? `<div class="progress-actions">
    ${!warehouseActions[item.order_status] && can('editProgressNote') && currentProgress(data) ? action('progress-note', '编辑当前备注') : ''}
    ${can('addLogisticsInfo') ? action('logistics-info', '添加物流信息', 'plus') : ''}
    ${can('addCustomerPhone') && !item.customer_phone ? action('customer-phone', '补录客户手机号', 'phone') : ''}
  </div>` : '';
  const lookupSection = lookupHistory ? customerLookupSection(lookupHistory, '客户查询记录') : '';
  const productDetails = `
    ${detailPairs([...(item.sku ? [['SKU', esc(item.sku)]] : []), ['分类', esc(item.category)], ['提交人', esc(item.owner_name)], ['提交时间', moment(item.created_at, true)],
      ...(!warehouseOnly ? [
        ...(item.spec ? [['产品规格', esc(item.spec)]] : []),
        ...(!cargo ? [['需求数量', quantityText(item)]] : []),
        ['客户名称', esc(item.customer_name || '—')],
        ...(item.customer_phone || cargo?.raw?.customer_phone ? [
          ['客户手机号', esc(item.customer_phone || cargo.raw.customer_phone)],
          ...(item.customer_phone && cargo?.raw?.customer_phone && item.customer_phone !== cargo.raw.customer_phone ?
            [['客户手机号原文', esc(cargo.raw.customer_phone)]] : []),
        ] : []),
        ['询价备注', esc(item.request_note || '—')],
      ] : [])])}
    ${cargoSection(cargo, item, undefined, warehouseOnly)}`;
  const title = item.shipment_quote_id || warehouseOnly && shipmentProducts.length
    ? '整票货物 · ' + n(shipmentProducts.length) + ' 项产品' : productName(item.product);
  openModal(title, `
    ${price}
    ${deal ? `<section class="formal-quote">${detailPairs([
      ['最终成交总价', esc(money(deal.amount_minor, deal.currency))],
      ...(deal.note ? [['成交备注', esc(deal.note)]] : []),
    ])}</section>` : ''}
    ${warehouseOnly ? '' : `<div class="detail-meta"><span>${code(item.inquiry_id)} · 产品 ${item.id}</span>${badge(item.status)}</div>`}
    ${formalQuote ? `<details class="quote-product-details">
      <summary>产品信息${icon('chevron', 17)}</summary>
      <div class="quote-product-content">${productDetails}</div>
    </details>` : productDetails}
    ${shipmentCargo(shipmentProducts, false, warehouseOnly)}
    ${shipmentMember && (isOwner || can('allOrders')) ? `<div class="detail-actions">
      <button type="button" class="button secondary" data-action="detail" data-id="${item.shipment_quote_id}">查看整票订单</button>
    </div>` : ''}
    ${files.length ? `<section class="detail-section"><h3>询价附件</h3>
      <ul class="document-list">${files.map(file => documentRow(file.name, '/api/items/' + item.id + '/files/' + file.id)).join('')}</ul></section>` : ''}
    ${!warehouseOnly && item.status === 'deferred' ? `<div class="hint">暂缓原因：${esc(item.review_note)}</div>` : ''}
    ${warehouseOnly ? '' : reviewButtons}
    ${warehouseReceipt ? `<section class="detail-section"><div class="progress-heading">
      <div><h3>仓库入仓单</h3>${warehouseOnly ? '' : `<span class="muted">${esc(warehouseReceipt.actor_name)} · ${moment(warehouseReceipt.created_at, true)}</span>`}</div>
      ${action('copy-warehouse-receipt', '复制入仓单', 'copy')}</div>
      <p class="warehouse-receipt-text">${esc(warehouseReceipt.note)}</p>
    </section>` : ''}
    ${warehouseOnly ? `<div class="detail-meta"><span>入仓状态</span>${orderBadge(item, 'warehouse')}</div>` : ''}
    ${!warehouseOnly && item.order_status ? `<section class="detail-section"><div class="progress-heading">
      <div><h3>订单进度</h3>${orderBadge(item, 'order')}</div>${progressActions}</div>
      ${item.tracking ? `<div class="tracking-wrap"><span>物流单号</span>${trackingLine(item.tracking)}</div>` : ''}
      ${timeline(events)}</section>` : ''}
    ${intakeDetails(data, isOwner && !productList && can('confirmOrder') && ['confirmed', 'warehouse_submitted'].includes(item.order_status))}
    ${advanceButton}${lookupSection}
    ${warehouseOnly ? '' : `<section class="detail-section"><h3>询价记录</h3>${timeline(history, true)}</section>`}`, true);
  if (formalQuote) dialog.scrollTop = 0;
}

function reviewModal(kind, item = activeDetail.item, inquiryId = null) {
  if (!can(kind === 'defer' ? 'deferQuote' : 'submitQuote')) throw new Error('当前账号没有该报价处理权限');
  const reopen = inquiryId ? reviewGroupBack(inquiryId) : detailBack(item.id);
  const group = inquiryId ? ` data-inquiry="${inquiryId}"` : '';
  if (kind === 'defer') {
    openModal('暂缓报价', `<form data-form="defer" data-id="${item.id}"${group}>
      <p class="form-intro">产品会保留在未报价队列，提交人可查看暂缓原因。</p>
      ${input('暂缓原因', '<textarea name="reason" rows="4" required maxlength="500" placeholder="例如 供应商仍在确认库存"></textarea>')}
      ${modalActions('提交暂缓', reopen)}</form>`);
    return;
  }
  openModal('填写正式报价', `<form data-form="quote" data-id="${item.id}"${group}>
    <p class="form-intro">${productName(item.product)}${item.quantity == null ? '' : ' · ' + quantityText(item)}</p>
    <div class="form-grid">
    ${input('报价单价', '<input name="price" required inputmode="decimal" pattern="[0-9]{1,8}(\\.[0-9]{1,2})?" placeholder="0.00">')}
    ${input('报价单位', '<select name="price_unit" required><option value="">请选择单位</option><option value="个">个</option><option value="kg">kg</option><option value="立方">立方</option></select>')}
    ${input('币种', '<select name="currency">' + options(currencies, 'CNY') + '</select>')}
    ${input('产品分类', '<select name="category">' + categoryOptions(item.category) + '</select>')}
    ${input('报价说明', '<textarea name="terms" rows="3" maxlength="500" placeholder="交期、税费或报价有效期"></textarea>', true)}
    </div>${modalActions('提交报价并备案', reopen)}</form>`);
}

const progressNoteInput = (note = '', required = false) => input(required ? '物流信息' : '物流备注（选填）',
  `<textarea name="note" rows="4" maxlength="1000" placeholder="填写要同步给客户的说明"${required ? ' required' : ''}>${esc(note)}</textarea>`);

function progressModal() {
  const { item, productList } = activeDetail;
  const next = stages[stages.indexOf(item.order_status) + 1];
  const label = progressLabel(next);
  const reopen = detailBack(item.id);
  if (next === 'in_warehouse' && productList) return intakeModal();
  if (next === 'confirmed') {
    openModal(label, `<form data-form="progress" data-id="${item.id}">
      <input type="hidden" name="stage" value="confirmed">
      <p class="form-intro">${productName(item.product)} · 成交后，仓库将收到核对所用的产品清单。</p>
      <div class="form-grid">
        ${input('最终成交总价', '<input name="deal_amount" required inputmode="decimal" pattern="[0-9]{1,12}(\\.[0-9]{1,2})?" placeholder="0.00">')}
        ${input('成交币种', '<select name="deal_currency" required>' + options(currencies, item.currency || 'CNY') + '</select>')}
      </div>
      ${input('成交备注（选填）', '<textarea name="deal_note" rows="3" maxlength="1000" placeholder="如 客户确认的价格调整或成交约定"></textarea>')}
      ${productListInput()}
      ${modalActions('确认成交', reopen)}
    </form>`);
    return;
  }
  const receipt = next === 'warehouse_submitted';
  openModal(label, `<form data-form="progress" data-id="${item.id}">
    <input type="hidden" name="stage" value="${next}">
    <p class="form-intro">${receipt ? '回执后，业务员会收到提醒并可复制备注发给客户。' : '提交后，客户可查看此物流进度。'}</p>
    ${receipt ? input('入仓单备注', '<textarea name="note" rows="6" required maxlength="3000"></textarea>') : progressNoteInput()}
    ${modalActions(warehouseActions[next] || '提交进度', reopen)}
  </form>`);
}

const productListInput = () => `<div class="product-list-input">
  ${input('完整产品清单', '<input type="file" name="product_list" accept=".xlsx,.csv" required>')}
  <p class="field-note">上传 XLSX 或 CSV。请使用仓库核对版，移除价格和客户联系方式。</p>
</div>`;

function intakeModal() {
  const { item, productList, batches } = activeDetail;
  const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  openModal('登记到仓批次', `<form data-form="intake" data-id="${item.id}" data-request-id="${requestId}" data-previous="${batches.at(-1)?.id ?? 0}">
    <ul class="document-list">${documentRow(productList.name, productListUrl(item.id))}</ul>
    ${input('本批到仓数量', '<textarea name="quantity" required rows="2" maxlength="500" placeholder="如 SKU A01 到仓 10 箱"></textarea>')}
    ${input('本批到仓备注（选填）', '<textarea name="note" rows="2" maxlength="1000" placeholder="如 发货地、来货运单号或差异说明"></textarea>')}
    ${input('本批是否为最后一批', '<select name="is_final" required><option value="">请选择</option><option value="0">还有货物待到仓</option><option value="1">全部货物已到齐，完成入库</option></select>')}
    <label class="toggle-line batch-check"><input type="checkbox" name="warehouse_verified" value="1" required>已按产品清单核对本批货物</label>
    ${modalActions('登记本批', detailBack(item.id))}
  </form>`);
}

function progressNoteModal() {
  const { item } = activeDetail;
  const current = currentProgress(activeDetail);
  openModal('编辑当前备注', `<form data-form="progress-note" data-id="${item.id}" data-event-id="${current.id}">
    <p class="form-intro">${productName(item.product)} · ${orderStatus[current.stage]}</p>
    ${progressNoteInput(current.note)}
    <p class="field-note progress-note-hint">客户查询订单时可查看备注。留空保存可清除备注。</p>
    ${modalActions('保存备注', `<button type="button" class="button text" data-action="detail" data-id="${item.id}">返回询价详情</button>`)}
  </form>`);
  dialog.querySelector('form').dataset.previousNote = current.note;
}

function logisticsInfoModal() {
  const { item } = activeDetail;
  const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  openModal('添加物流信息', `<form data-form="logistics-info" data-id="${item.id}" data-request-id="${requestId}">
    <p class="form-intro">${productName(item.product)} · ${orderStatus[item.order_status]}</p>
    ${progressNoteInput('', true)}
    <p class="field-note progress-note-hint">保存后，客户可在物流时间轴上查看。</p>
    ${modalActions('保存物流信息', `<button type="button" class="button text" data-action="detail" data-id="${item.id}">返回询价详情</button>`)}
  </form>`);
}

let libraryDetailSequence = 0;

async function showLibraryQuote(id) {
  const sequence = ++libraryDetailSequence;
  const { item, cargo, historical, shipmentProducts = [] } = await api('/library/' + id);
  if (sequence !== libraryDetailSequence || state.page !== 'library') return;
  if (historical) {
    const inquiry = historical.inquiry;
    const photoUrl = itemPhotoUrl(item.id, true);
    openModal(productName(item.product), `
      <div class="detail-meta"><span class="category-chip">${esc(item.category)}</span><span class="category-chip">摩洛哥历史报价</span></div>
      ${detailPairs([
        ['报价原文', esc(item.price_text)], ['报价说明', esc(item.terms || '—')],
        ['报价人', esc(item.reviewer_name || '—')], ['报价时间', esc(item.date_text || '未记录')],
        ['来源群', esc(historical.group || '—')],
      ])}
      ${can('viewCargoPhotos') && item.has_photo ? `<section class="detail-section"><h3>货物照片</h3>
        <div class="cargo-photo">
          <button type="button" class="historical-photo-preview" data-action="quote-photo" data-id="${item.id}" aria-label="放大${productName(item.product)}的货物照片">
            <img src="${photoUrl}" alt="" loading="lazy">
          </button>
          <a class="button secondary" href="${photoUrl}" download>下载原图</a>
        </div></section>` : ''}
      ${historical.original && historical.original !== item.price_text ? `<section class="detail-section">${detailPairs([['原始报价消息', esc(historical.original)]])}</section>` : ''}
      ${inquiry ? `<section class="detail-section"><h3>${inquiry.confirmed ? '关联询价' : '关联询价（待核实）'}</h3>
        ${detailPairs([['询价人', esc(inquiry.sender || '—')], ['询价产品', esc(inquiry.product || '—')],
          ...(inquiry.specs ? [['规格原文', esc(inquiry.specs)]] : []),
          ...(inquiry.original ? [['询价内容', esc(inquiry.original)]] : []),
        ])}</section>` : ''}`, true);
    return;
  }
  openModal(item.shipment_quote_id ? '整票报价 · ' + n(shipmentProducts.length) + ' 项产品' : productName(item.product), `
    <div class="detail-meta"><span class="category-chip">${esc(item.category)}</span>${badge('quoted')}</div>
    ${detailPairs([
      [quotePriceLabel(item), esc(quoteAmount(item))],
      ['报价说明', esc(item.terms || '—')],
      ['报价人', esc(item.reviewer_name || '—')], ['报价时间', moment(item.archived_at, true)],
      ['询价人', esc(item.owner_name || '—')], ['询价时间', moment(item.created_at, true)],
      ...(item.spec ? [['产品规格', esc(item.spec)]] : []),
      ...(!cargo ? [['货物数量', quantityText(item)]] : []),
    ])}
    ${shipmentProducts.length ? shipmentCargo(shipmentProducts, true) : cargoSection(cargo, item, itemPhotoUrl(item.id, true))}`, true);
}

function pilotNote() {
  return state.session.serviceMode === 'admin' ? '<p class="hint">客服与跟进目前仅超管试用。其他岗位的客服权限即使勾选，试用期间也不生效。</p>' : '';
}

function employeePermissionEditor(groups, overrides) {
  return `<details class="employee-permission-editor">
    <summary>权限管理</summary>${pilotNote()}
    <div class="employee-permission-tools">
      <p class="muted">勾选为允许，取消勾选为禁止。</p>
      <button type="button" class="button text" data-reset-employee-permissions>恢复岗位权限</button>
    </div>
    <div class="permissions-grid">${groups.map(({ label, options: permissions }) =>
      `<fieldset class="permission-group"><legend>${esc(label)}</legend>
        ${Object.entries(permissions).map(([key, caption]) => {
          const original = overrides[key] || 'inherit';
          return `<label class="permission-row employee-permission-row">
            <input type="checkbox" name="${esc(key)}" data-permission-override data-original="${esc(original)}" data-choice="${esc(original)}">
            <span>${esc(caption)}</span><small data-permission-note hidden></small></label>`;
        }).join('')}</fieldset>`).join('')}</div>
  </details>`;
}

function syncEmployeePermissions(form, roles) {
  const selected = [...form.querySelectorAll('[name="roles"]:checked')].map(field => field.value);
  const assigned = roles.filter(role => (selected.length ? selected : ['staff']).includes(role.id));
  for (const field of form.querySelectorAll('[data-permission-override]')) {
    const locked = assigned.some(role => role.locked.includes(field.name));
    const excluded = assigned.every(role => role.excluded.includes(field.name));
    const inherited = assigned.some(role => role.permissions.includes(field.name));
    const choice = field.dataset.choice;
    field.disabled = locked || excluded;
    field.checked = locked || (!excluded && (choice === 'inherit' ? inherited : choice === 'allow'));
    field.dataset.inherited = String(inherited);
    const note = field.parentElement.querySelector('[data-permission-note]');
    note.textContent = locked ? '超管固定' : excluded ? '岗位不可分配' : '';
    note.hidden = !note.textContent;
  }
}

async function employeeModal(employee) {
  const self = employee.id === state.session.employee.id;
  const policies = can('assignEmployees') ? await api('/role-permissions') : null;
  openModal('编辑员工', `<form data-form="employee" data-id="${esc(employee.id)}">
    <div class="employee-edit-fields">
      ${input('成员 UserID', `<input value="${esc(employee.id)}" readonly>`)}
      ${input('员工姓名', `<input name="name" value="${esc(employee.name)}" maxlength="80" required ${can('editEmployeeName') ? '' : 'readonly'}>`)}
    </div>
    <fieldset class="role-fields"><legend>岗位</legend>${Object.entries(labels).map(([key, name]) => `
      <label><input type="checkbox" name="roles" value="${key}" ${employee.roles.includes(key) ? 'checked' : ''} ${!can('assignEmployees') || (self && key === 'admin') ? 'disabled' : ''}>${name}</label>`).join('')}</fieldset>
    ${policies ? employeePermissionEditor(policies.groups, employee.permissionOverrides || employee.customerAccess || {}) : ''}
    <label class="toggle-line"><input type="checkbox" name="active" ${employee.active ? 'checked' : ''} ${self || !can('setEmployeeActive') ? 'disabled' : ''}>启用员工</label>
    ${modalActions('保存修改')}</form>`, Boolean(policies));
  if (policies) {
    const form = dialog.querySelector('form[data-form="employee"]');
    syncEmployeePermissions(form, policies.roles);
    form.addEventListener('change', event => {
      const field = event.target;
      if (field.name === 'roles') return syncEmployeePermissions(form, policies.roles);
      if (!field.matches('[data-permission-override]') || field.disabled) return;
      const { inherited, original } = field.dataset;
      const defaultChecked = inherited === 'true';
      const originalChecked = original === 'inherit' ? defaultChecked : original === 'allow';
      field.dataset.choice = field.checked === originalChecked ? original :
        field.checked === defaultChecked ? 'inherit' : field.checked ? 'allow' : 'deny';
    });
    form.querySelector('[data-reset-employee-permissions]').addEventListener('click', () => {
      for (const field of form.querySelectorAll('[data-permission-override]')) field.dataset.choice = 'inherit';
      syncEmployeePermissions(form, policies.roles);
    });
  }
}

function profiles() {
  const user = state.session.employee;
  openModal('个人工作台', `<div class="profile-summary"><span class="avatar big">${avatar(user.name)}</span><div><strong>${esc(user.name)}</strong><small>${user.roles.map(role => labels[role]).join(' · ') || '企业员工'}</small></div></div>
    ${state.session.demo ? `<form data-form="profile">${input('切换演示身份', '<select name="id">' + options(demoPeople, user.id) + '</select>')}
      <div class="modal-actions">${action('logout-employee', '退出登录', 'logout', 'text')}<button type="submit" class="button primary">切换身份</button></div></form>` :
      `<div class="modal-actions">${action('logout-employee', '退出登录', 'logout')}</div>`}`);
}

const loginMessages = { expired: '授权已失效，请重新登录。', member: '请使用应用可见范围内的企业微信账号。', inactive: '该员工已停用，请联系管理员。', failed: '企微授权未完成，请重试或联系管理员。' };

function showToolbarUnavailable() {
  app.innerHTML = `<div class="public-layout"><header class="public-header">${brand()}</header>
    <main class="login-main"><section class="panel login-card" role="status">
      <span class="tile-icon jade">${icon('shield', 23)}</span><h1>当前账号暂未开放</h1>
      <p>聊天工具栏正在小范围试用。你可以继续在工作台使用原有功能。</p>
      <a class="button secondary" href="/">打开工作台</a>
    </section></main></div>`;
}

function renderLogin() {
  const message = loginMessages[new URLSearchParams(location.search).get('login')];
  app.innerHTML = `<div class="public-layout"><header class="public-header">${brand()}<a class="button secondary" href="/customer">客户查询</a></header>
    <main class="login-main"><section class="panel login-card">
      <span class="tile-icon jade">${icon('shield', 23)}</span><h1>员工工作台</h1><p>登录后发起询价、查询报价和跟进订单。</p>
      ${message ? `<div class="hint error-hint">${message}</div>` : ''}
      ${state.session.demo ? `<form data-form="profile">${input('演示身份', '<select name="id">' + options(demoPeople, 'demo-admin') + '</select>')}<button type="submit" class="button primary">进入演示工作台</button></form>` :
        state.session.wecom ? `<a class="button primary" href="${oauthUrl}">使用企业微信登录</a><p class="muted">请在企业微信客户端内打开。</p>` :
          '<div class="hint">本服务尚未配置企业微信登录。</div>'}
    </section></main></div>`;
}

let customerVersion = 0;
const smsRetryKey = 'barsan-customer-sms-retry-at';
const smsRetrySeconds = 60;
let smsRetryAt = customerPortal ? Number(sessionStorage.getItem(smsRetryKey)) || 0 : 0;
let smsCountdownTimer;
let smsRequestPending = false;

function updateCustomerCodeButton() {
  clearTimeout(smsCountdownTimer);
  const button = app.querySelector('[data-customer-code-button]');
  if (!button) return;
  const { phone, carrierConsent } = button.form.elements;
  const prefix = button.form.querySelector('.signin-prefix');
  if (prefix) prefix.hidden = /^(?:\+|00|86)/.test(phone.value.trim().normalize('NFKC'));
  const canRequest = phone.value.trim() && (!carrierConsent || carrierConsent.checked);
  const remaining = Math.max(0, Math.ceil((smsRetryAt - Date.now()) / 1000));
  button.disabled = !state.session.sms || !canRequest || smsRequestPending || remaining > 0;
  button.textContent = smsRequestPending ? '正在获取…' : remaining > 0 ? `${remaining} 秒后重新获取`
    : button.dataset.customerCodeButton;
  if (remaining > 0) smsCountdownTimer = setTimeout(updateCustomerCodeButton, 1000);
}

async function requestCustomerCode(phone, carrierConsent) {
  if (smsRequestPending || !state.session.sms || Date.now() < smsRetryAt) return;
  const version = customerVersion;
  smsRequestPending = true;
  updateCustomerCodeButton();
  try {
    await api('/customer/code', { phone, carrierConsent });
    smsRetryAt = Date.now() + smsRetrySeconds * 1000;
    sessionStorage.setItem(smsRetryKey, String(smsRetryAt));
    if (version !== customerVersion) return;
    state.customerPhone = phone;
    state.customerCarrierConsent = carrierConsent;
    state.requested = true;
    render();
    app.querySelector('[name="code"]')?.focus();
    if (state.session.demo) toast('演示验证码已就绪');
  } finally {
    smsRequestPending = false;
    updateCustomerCodeButton();
  }
}

function customerLogin() {
  const { demo, sms, smsCarriers } = state.session;
  const verifying = state.requested;
  return `<div class="customer-signin">
    <header class="signin-header">
      <div class="signin-brand">${brandMark}<strong>巴森国际</strong></div>
      <span>物流查询</span>
    </header>
    <main class="signin-main">
      <h1>${verifying ? '验证手机号' : '欢迎登录'}</h1>
      <p class="signin-intro"${verifying ? ' role="status"' : ''}>${verifying ? '验证码已提交发送，请查收短信。' : '验证手机号后，即可按物流单号查询。'}</p>
      <form class="signin-form" data-form="${verifying ? 'verify' : 'send-code'}">
        ${demo ? '<p class="hint">演示手机号 13800000000，验证码 246810</p>' : ''}
        ${!sms ? '<p class="hint error-hint" role="status">短信服务暂不可用，请联系业务员。</p>' : ''}
        <label class="signin-field">
          ${smsCarriers ? '<span class="signin-prefix" aria-hidden="true">+86</span>' : ''}
          <input name="phone" aria-label="手机号" autocomplete="tel" type="tel" required maxlength="40"
            value="${esc(state.customerPhone || '')}" placeholder="${smsCarriers ? '请输入手机号' : '手机号（境外号码请带区号）'}" ${verifying ? 'readonly' : ''}>
        </label>
        ${verifying ? `<label class="signin-field"><input name="code" aria-label="短信验证码" autocomplete="one-time-code"
          inputmode="numeric" pattern="[0-9]{6}" required maxlength="6" placeholder="请输入 6 位验证码"></label>` : ''}
        ${smsCarriers && !verifying ? `<label class="signin-consent"><input type="checkbox" name="carrierConsent" required>
          <span>我同意通过阿里云核对本号码的运营商，用于短信登录。</span></label>` : ''}
        <button type="submit" class="button primary signin-submit"${verifying ? '' : ' data-customer-code-button="获取短信验证码" disabled'}>${verifying ? '登录并查询' : '获取短信验证码'}</button>
        ${verifying ? `<div class="signin-actions">
          <button type="button" class="button text" data-action="resend-customer-code" data-customer-code-button="重新获取">重新获取</button>
          ${action('reset-phone', '更换手机号', '', 'text')}
        </div>` : ''}
      </form>
      ${smsCarriers ? `<p class="signin-carriers">短信验证支持${smsCarriers.map(esc).join('、')}</p>` : ''}
      <details class="signin-help">
        <summary>收不到验证码？</summary>
        <p>请核对手机号，等倒计时结束后点「重新获取」。仍未收到时，可联系业务员查询物流。</p>
      </details>
    </main>
  </div>`;
}

function renderCustomer() {
  const { customer: phone, banner } = state.session;
  if (!phone) {
    app.innerHTML = customerLogin();
    updateCustomerCodeButton();
    return;
  }
  const result = state.trackingResult;
  app.innerHTML = `<div class="public-layout customer-layout">
    <header class="public-header">${brand()}<div class="customer-account"><span>${esc(phone)}</span>${action('logout-customer', '退出登录', '', 'text')}</div></header>
    <main class="customer-main">
      <section class="customer-hero"><div><h1>订单与物流查询</h1><p>输入物流单号，查看入仓后的物流进度和最新备注。</p></div><span class="customer-hero-icon">${icon('box', 42)}</span></section>
      <div class="customer-banner-slot" data-customer-banner>${bannerStrip(banner)}</div>
        <section class="panel customer-panel">
          <div class="customer-panel-title"><span class="tile-icon jade">${icon('truck', 21)}</span><div><h2>按物流单号查询</h2><p>使用业务员提供的巴森物流单号。</p></div></div>
          <form class="tracking-form" data-form="tracking">
            ${input('物流单号', `<input name="tracking" value="${esc(state.trackingQuery || '')}" required maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="BS-…">`)}
            <button type="submit" class="button primary">${icon('search', 16)}查询物流</button>
          </form>
          ${state.trackingError ? `<p class="hint error-hint tracking-error" role="alert">${esc(state.trackingError)}</p>` : ''}
          ${result ? `<section class="tracking-result" aria-label="物流查询结果"><div class="tracking-result-heading"><h3>物流进度</h3>${badge(result.status, 'order')}</div>
            ${trackingLine(result.tracking)}${timeline(result.events)}</section>` : ''}
        </section>
    </main>
  </div>`;
  updateCustomerCodeButton();
}

function clearCustomerResult() {
  state.trackingQuery = '';
  state.trackingResult = null;
  state.trackingError = '';
}

async function refreshCustomerSession() {
  const version = customerVersion;
  const current = await api('/customer/session');
  if (version !== customerVersion) return;
  const expired = state.session.customer && !current.customer;
  const bannerChanged = JSON.stringify(state.session.banner) !== JSON.stringify(current.banner);
  state.session = current;
  if (expired) {
    customerVersion += 1;
    clearCustomerResult();
    state.requested = false;
    render();
  } else if (bannerChanged) {
    const slot = app.querySelector('[data-customer-banner]');
    if (slot) slot.innerHTML = bannerStrip(current.banner);
  }
}

const desk = createServiceDesk({ app, dialog, state, esc, icon, api, toast, can, openModal, modalActions, input, options, action,
  moment, money, quoteAmount, quoteStatus, orderStatus, pageHead, navigate, loadPage, render, openInquiryPage, code, refreshNotices, isInquiryPage });

const clickHandlers = {
  service: desk.click,
  'performance-period': ({ period }) => selectPerformance('period', period),
  'performance-view': ({ view }) => selectPerformance('view', view),
  'performance-inquiry': ({ id }) => navigate('mine', undefined, code(id)),
  'performance-retry': () => loadPage(),
  'management-period': data => selectManagementPeriod(data.period),
  'management-sort': ({ metric }) => {
    if (state.page !== 'management' || !Object.hasOwn(employeeRankLabels, metric)) return;
    state.managementSort = metric;
    render();
    app.querySelector(`[data-action="management-sort"][data-metric="${metric}"]`)?.focus({ preventScroll: true });
  },
  'management-comparison': ({ comparison }) => {
    if (!Object.hasOwn(managementComparisons, comparison)) return;
    state.managementComparison = comparison;
    render();
    app.querySelector('.management-compare button[aria-pressed="true"]')?.focus();
  },
  'quote-delete': quoteDeleteModal,
  'quote-deletion-log': data => showQuoteDeletionLog(Number(data.page) || 1),
  'quote-clear-selection': () => {
    quoteSelection.clear();
    syncQuoteSelection();
    app.querySelector('.quote-delete-toolbar [data-action="quote-deletion-log"]')?.focus();
  },
  navigate: data => navigate(data.page, data.stat),
  'reset-filters': () => navigate(state.page),
  paginate: data => { state.pageNumber += Number(data.offset); return loadPage(); },
  'customer-list-page': data => { state.pageNumber = Number(data.page); return loadPage(); },
  'customer-detail': data => showCustomerDetail(Number(data.id)),
  'customer-match': async (_data, button) => {
    state.query = button.form.elements.q.value.trim();
    state.filter = state.filter === 'matched' ? 'all' : 'matched';
    state.pageNumber = 1;
    state.result = null;
    render();
    app.querySelector('[data-action="customer-match"]')?.focus({ preventScroll: true });
    await loadPage();
    app.querySelector('[data-action="customer-match"]')?.focus({ preventScroll: true });
  },
  new: () => openInquiryPage(),
  'inquiry-back': () => leaveInquiryPage(),
  'recognize-documents': (_data, button) => recognizeDocuments(button.form, button),
  'remove-recognized-photo': (data, button) => {
    const row = button.closest('.product-fields');
    const pictures = recognizedPhotos.get(row);
    pictures.splice(Number(data.position), 1);
    renderRecognizedPhotos(row);
    (row.querySelector('[data-action="remove-recognized-photo"]') ?? row.querySelector('[name="photo"]')).focus();
  },
  'preview-document': (data, button) => showDocument(data.url, button),
  'add-product-list': () => {
    const { item } = activeDetail;
    openModal('补交产品清单', `<form data-form="product-list" data-id="${item.id}">
      ${productListInput()}${modalActions('上传清单', detailBack(item.id))}
    </form>`);
  },
  'parse-cargo': (_data, button) => fillPastedCargo(button.closest('.product-fields').querySelector('[data-cargo-paste]')),
  detail: data => showDetail(data.id),
  'review-inquiry': data => openReviewInquiry(data.id),
  'review-group': data => showReviewGroup(data.id),
  'review-group-item': data => {
    const product = activeReviewGroup?.products.find(row => row.item.id === Number(data.id));
    if (product && quoteReviewable(product.item.status)) reviewModal(data.kind, product.item, activeReviewGroup.id);
  },
  'review-group-copy': (data, button) => {
    const product = activeReviewGroup?.products.find(row => row.item.id === Number(data.id));
    if (product) return copyDetailText(cargoShareText(product), '货物资料', button, reviewGroupBack(activeReviewGroup.id));
  },
  'shipment-quote': shipmentQuoteModal,
  quote: () => reviewModal('quote'),
  defer: () => reviewModal('defer'),
  progress: progressModal,
  'progress-note': progressNoteModal,
  'logistics-info': logisticsInfoModal,
  'customer-phone': () => {
    const { item } = activeDetail;
    openModal('补录客户手机号', `<form data-form="customer-phone" data-id="${item.id}">
      <p class="form-intro">使用客户确认的手机号，作为本次询价的客户联系方式保存。</p>
      ${input('客户手机号', '<input name="phone" type="tel" autocomplete="off" maxlength="40" required placeholder="境外号码请带国际区号">')}
      ${modalActions('保存手机号')}</form>`);
  },
  'quote-view': data => showLibraryQuote(data.id),
  close: () => dialog.close(),
  'add-item': (_data, button) => {
    if (button.form.dataset.recognizing || button.form.dataset.busy) return;
    const list = button.form.querySelector('.inquiry-products');
    if (list.children.length >= 30) return toast('每次最多提交 30 个 SKU', true);
    appendSku(list).querySelector('[name="sku"]').focus();
  },
  'remove-item': (_data, button) => {
    if (button.form.dataset.recognizing || button.form.dataset.busy) return;
    const list = button.form.querySelector('.inquiry-products');
    if (list.children.length === 1) return toast('请至少保留一个 SKU', true);
    button.closest('fieldset').remove();
    [...list.children].forEach((row, index) => { row.querySelector('legend').textContent = 'SKU ' + (index + 1); });
  },
  profiles,
  import: () => openModal('导入企微成员', `<form data-form="import">${input('企业微信成员 UserID', '<input name="id" required maxlength="128" placeholder="填写企微通讯录中的成员账号">')}${modalActions('查询并导入')}</form>`),
  'employee-edit': data => employeeModal(state.employees.find(employee => employee.id === data.id)),
  'recommended-policy': (_data, button) => {
    const form = button.closest('form');
    const role = state.policies.roles.find(row => row.id === form.dataset.role);
    for (const checkbox of form.querySelectorAll('input[name="permissions"]:not(:disabled)')) {
      checkbox.checked = role.recommended.includes(checkbox.value);
    }
    syncPermissionToggle(form);
  },
  'mark-read': async () => { await api('/notifications/read', {}); await refreshNotices(); toast('已标为已读'); },
  'copy-cargo': (_data, button) => copyDetailText(cargoShareText(activeDetail), '货物资料', button),
  'copy-quote': (_data, button) => copyDetailText(quoteAmount(activeDetail.item), '报价结果', button),
  'quote-photo': data => showQuotePhoto(data.id),
  'copy-warehouse-receipt': (_data, button) => copyDetailText(activeDetail.warehouseReceipt.note, '入仓单', button),
  copy: async data => {
    await navigator.clipboard.writeText(data.value);
    toast('已复制物流单号');
  },
  'resend-customer-code': () => requestCustomerCode(state.customerPhone, state.customerCarrierConsent),
  'reset-phone': () => {
    if (smsRequestPending) return;
    state.requested = false;
    render();
    app.querySelector('[name="phone"]')?.focus();
  },
  'logout-employee': async () => {
    await api('/logout', { kind: 'employee' });
    sessionStorage.setItem('barsan-logged-out', '1');
    desk.reset();
    state.session.employee = null;
    dialog.close();
    render();
  },
  'logout-customer': async () => {
    customerVersion += 1;
    await api('/logout', { kind: 'customer' });
    customerVersion += 1;
    state.session.customer = null;
    state.session.banner = null;
    clearCustomerResult();
    state.customerPhone = '';
    state.requested = false;
    render();
  },
};

const formHandlers = {
  service: desk.submit,
  'management-range': (_form, fields) => {
    const from = fields.get('from');
    const to = fields.get('to');
    if (from > to) throw new Error('开始日期不能晚于结束日期');
    state.managementRange = { period: 'custom', from, to };
    return reloadManagementPage();
  },
  async 'quote-delete'(_form, fields) {
    let result;
    try {
      result = await api('/admin/quote-deletions', {
        item_ids: [...quoteSelection.keys()], confirmation: fields.get('confirmation'),
      });
    } catch (error) {
      if (error.status === 409) {
        quoteSelection.clear();
        await loadPage();
      }
      throw error;
    }
    quoteSelection.clear();
    dialog.close();
    toast('已删除 ' + n(result.deleted) + ' 条报价');
    if (state.page !== 'library') return;
    await loadPage();
    if (state.page !== 'library' || !state.result) return;
    const last = Math.max(1, Math.ceil(state.result.total / state.result.limit));
    if (state.pageNumber > last) {
      state.pageNumber = last;
      await loadPage();
    }
  },
  async search(_form, fields) {
    state.query = fields.get('q').trim();
    state.filter = fields.get('status') || 'all';
    state.category = fields.get('category') || '';
    state.pageNumber = 1;
    await loadPage();
  },
  async inquiry(form) {
    const upload = new FormData();
    const files = [...form.elements.attachments.files];
    if (files.length > 5) throw new Error('每次最多可上传 5 份附件');
    for (const file of files) {
      if (!file.size) throw new Error(file.name + ' 为空');
      upload.append('attachment', file);
    }
    const rows = [...form.querySelectorAll('.product-fields')].filter(row => !emptySku(row));
    if (!rows.length && !files.length) throw new Error('请填写货物资料或上传询价附件');
    const items = rows.map((row, index) => {
      const source = row.querySelector('[data-cargo-paste]');
      if (source.value && cargoRecognized.get(source) !== source.value) fillPastedCargo(source);
      const photo = row.querySelector('[name="photo"]').files[0];
      const item = Object.fromEntries(skuFields(row).map(field => [field.name, field.value]));
      item.photo_tokens = (recognizedPhotos.get(row) ?? []).map(value => value.token);
      if (!photo) return item;
      if (!photo.size) throw new Error('第 ' + (index + 1) + ' 项货物的照片为空');
      upload.append('photo_' + index, photo);
      return item;
    });
    upload.append('inquiry', JSON.stringify({
      customer_name: form.elements.namedItem('customer_name').value,
      ...(form.dataset.client && { service_client_id: Number(form.dataset.client) }),
      items: items.length ? items : [{}],
    }));
    if (form.dataset.fromToolbar === '1') {
      await desk.confirmInquiry(Number(form.dataset.client));
      if (!form.isConnected) return;
    }
    const result = await api('/inquiries', upload);
    if (form.isConnected) await leaveInquiryPage(form.dataset.client ? null : pageAllowed('mine') ? 'mine' : 'dashboard');
    toast('已提交 ' + n(result.item_ids.length) + ' 项询价');
  },
  async quote(form, fields) {
    const result = await api('/items/' + form.dataset.id + '/review', { ...Object.fromEntries(fields), action: 'quote' });
    await loadPage();
    if (form.dataset.inquiry) await showReviewGroup(form.dataset.inquiry);
    else if (result.visible) await showDetail(form.dataset.id);
    else dialog.close();
    await refreshNotices();
    toast('报价已返回，备案已生成');
  },
  async defer(form, fields) {
    await api('/items/' + form.dataset.id + '/review', { ...Object.fromEntries(fields), action: 'defer' });
    await loadPage();
    if (form.dataset.inquiry) await showReviewGroup(form.dataset.inquiry);
    else await showDetail(form.dataset.id);
    await refreshNotices();
    toast('已暂缓，记录保留在未报价队列');
  },
  async 'shipment-quote'(form, fields) {
    const item_ids = fields.getAll('item_ids').map(Number);
    if (item_ids.length < 2) throw new Error('合并报价请至少勾选 2 项产品');
    const { id } = form.dataset;
    await api('/inquiries/' + id + '/review', {
      item_ids, price: fields.get('price'), currency: fields.get('currency'), terms: fields.get('terms'),
    });
    await loadPage();
    await showReviewGroup(id);
    await refreshNotices();
    toast('整票报价已返回并备案');
  },
  async progress(form, fields) {
    const stage = fields.get('stage');
    await api('/items/' + form.dataset.id + '/progress', stage === 'confirmed' ? fields : Object.fromEntries(fields));
    await loadPage();
    await showDetail(form.dataset.id);
    toast(stage === 'confirmed' ? '已确认成交并提交产品清单' : stage === 'warehouse_submitted' ? '入仓单已回执' : '订单进度已更新');
  },
  async 'product-list'(form, fields) {
    await api('/items/' + form.dataset.id + '/product-list', fields);
    await showDetail(form.dataset.id);
    toast('产品清单已提交仓库');
  },
  async intake(form, fields) {
    const { id, requestId, previous } = form.dataset;
    const result = await api('/items/' + id + '/intake', {
      ...Object.fromEntries(fields), request_id: requestId, previous_batch_id: previous,
    });
    await loadPage();
    await showDetail(id);
    toast(result.complete ? '入库已完成' : '本批已登记，等待其余货物');
  },
  async 'progress-note'(form, fields) {
    const { id, eventId, previousNote } = form.dataset;
    await api('/items/' + id + '/progress', { event_id: Number(eventId), previous_note: previousNote, note: fields.get('note') }, 'PUT');
    await loadPage();
    await showDetail(id);
    toast('物流备注已保存');
  },
  async 'logistics-info'(form, fields) {
    const { id, requestId } = form.dataset;
    await api('/items/' + id + '/logistics-info', { request_id: requestId, note: fields.get('note') });
    await loadPage();
    await showDetail(id);
    toast('物流信息已同步到客户查询页');
  },
  async 'customer-phone'(form, fields) {
    const { id } = form.dataset;
    await api('/items/' + id + '/customer-phone', { phone: fields.get('phone') }, 'PUT');
    await loadPage();
    await showDetail(id);
    toast('客户手机号已补录');
  },
  async profile(_form, fields) {
    await api('/demo/login', { id: fields.get('id') });
    sessionStorage.removeItem('barsan-logged-out');
    desk.reset();
    state.session = await api('/session');
    state.notices = { unread: 0, items: [] };
    state.dashboard = null;
    state.managementData = null;
    state.managementRange = { period: 'month' };
    if (dialog.open) dialog.close();
    await navigate('dashboard');
    await refreshNotices();
    toast('当前身份已切换');
  },
  async import(_form, fields) {
    const employee = await api('/employees/import', { id: fields.get('id') });
    await loadPage();
    if (canEditEmployee()) await employeeModal(employee);
    else dialog.close();
    toast('已读取企微成员');
  },
  async employee(form) {
    const id = form.dataset.id;
    const name = form.elements.namedItem('name');
    const active = form.elements.namedItem('active');
    const roles = Array.from(form.querySelectorAll('[name="roles"]'));
    const updates = {};
    if (name.value !== name.defaultValue) updates.name = name.value;
    if (active.checked !== active.defaultChecked) updates.active = active.checked;
    if (roles.some(role => role.checked !== role.defaultChecked)) {
      updates.roles = roles.filter(role => role.checked).map(role => role.value);
    }
    const permissions = [...form.querySelectorAll('[data-permission-override]:enabled')].filter(field => field.dataset.choice !== field.dataset.original);
    if (permissions.length) updates.permissionOverrides = Object.fromEntries(permissions.map(field => [field.name, field.dataset.choice]));
    if (!Object.keys(updates).length) return dialog.close();
    const employee = await api('/employees/' + encodeURIComponent(id), updates, 'PUT');
    if (id === state.session.employee.id) state.session.employee = employee;
    dialog.close();
    if (pageAllowed(state.page)) await loadPage();
    else await navigate('dashboard');
    toast('员工资料已保存');
  },
  async policy(form, fields) {
    const { role, revision } = form.dataset;
    state.policies = await api('/role-permissions/' + role, { permissions: fields.getAll('permissions'), revision: Number(revision) }, 'PUT');
    state.session = await api('/session');
    render();
    toast('岗位权限已保存');
  },
  async banner(_form, fields, submit) {
    const command = submit?.value || 'publish';
    fields.set('action', command);
    if (command === 'hide' || !fields.get('image')?.name) fields.delete('image');
    const value = await api('/admin/banner', fields);
    state.banner = value.banner;
    if (state.page === 'banner') render();
    toast(command === 'hide' ? '活动横幅已下架' : '活动横幅已发布');
  },
  'send-code': (_form, fields) => requestCustomerCode(fields.get('phone'), fields.has('carrierConsent')),
  async verify(_form, fields) {
    await api('/customer/verify', Object.fromEntries(fields));
    customerVersion += 1;
    state.session = await api('/customer/session');
    state.requested = false;
    state.customerPhone = '';
    render();
    app.querySelector('[name="tracking"]')?.focus({ preventScroll: true });
    toast('已登录');
  },
  async tracking(_form, fields) {
    const version = customerVersion;
    state.trackingQuery = fields.get('tracking').trim();
    state.trackingResult = null;
    state.trackingError = '';
    app.querySelector('.tracking-result')?.remove();
    app.querySelector('.tracking-error')?.remove();
    try {
      const result = await api('/customer/tracking', { tracking: state.trackingQuery });
      if (version !== customerVersion) return;
      state.trackingResult = result;
    } catch (error) {
      if (version !== customerVersion) return;
      if (error.status === 401) {
        await refreshCustomerSession();
        return toast('登录已过期，请重新验证手机号', true);
      }
      state.trackingError = error.message;
    }
    render();
  },
};

const bannerPreviews = new WeakMap();
function previewBanner(form) {
  const fields = new FormData(form);
  const target = app.querySelector('[data-banner-preview]');
  if (!target) return;
  target.innerHTML = bannerStrip({
    title: fields.get('title').trim() || '活动标题',
    message: fields.get('message').trim(),
    image: bannerPreviews.get(form) || (fields.has('remove_image') ? '' : form.dataset.image),
  });
}

app.addEventListener('change', event => {
  const field = event.target;
  if (field.matches('[data-policy-role]')) {
    state.policyRole = field.value;
    return render();
  }
  if (field.matches('[data-permission-toggle], [data-permission-member]')) return syncPermissionToggle(field.form, field);
  if (!field.matches('form[data-form="banner"] input[type="file"]')) return;
  const form = field.form;
  const previous = bannerPreviews.get(form);
  if (previous) URL.revokeObjectURL(previous);
  bannerPreviews.delete(form);
  const file = field.files[0];
  if (file && imagePreviewTypes.includes(file.type)) bannerPreviews.set(form, URL.createObjectURL(file));
  previewBanner(form);
});
app.addEventListener('input', event => {
  const field = event.target;
  if (field.form?.matches('.signin-form') && ['phone', 'carrierConsent'].includes(field.name)) updateCustomerCodeButton();
  if (field.form?.matches('[data-form="banner"]') && ['title', 'message', 'remove_image'].includes(field.name)) previewBanner(field.form);
});

app.addEventListener('change', event => {
  if (event.target.matches('[data-quote-select], [data-quote-select-all]')) changeQuoteSelection(event.target);
});

dialog.addEventListener('input', event => {
  const form = event.target.form;
  if (form?.dataset.form === 'quote-delete' && event.target.name === 'confirmation') {
    form.querySelector('button[type="submit"]').disabled = Boolean(form.dataset.busy) || !quoteSelection.size || event.target.value !== '确认删除';
  }
});

app.addEventListener('paste', event => {
  const area = event.target.closest('[data-cargo-paste]');
  if (area) requestAnimationFrame(() => { if (area.isConnected) fillPastedCargo(area); });
});

document.addEventListener('error', event => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || !image.hasAttribute('data-quote-photo')) return;
  const fallback = image.parentElement.querySelector('.quote-photo-error');
  if (fallback) fallback.hidden = false;
  image.remove();
}, true);

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) return;
  const handler = clickHandlers[button.dataset.action];
  if (!handler) return;
  try { await handler(button.dataset, button); }
  catch (error) { toast(error.message, true); }
});

document.addEventListener('submit', async event => {
  const form = event.target;
  const handler = formHandlers[form.dataset.form];
  if (!handler) return;
  event.preventDefault();
  if (form.dataset.busy || form.dataset.recognizing) return;
  form.dataset.busy = 'true';
  const fields = new FormData(form);
  const submit = event.submitter || form.querySelector('button[type="submit"]');
  form.querySelector('.form-error')?.remove();
  if (submit) submit.disabled = true;
  try { await handler(form, fields, submit); }
  catch (error) {
    if (form.isConnected && (dialog.contains(form) || ['inquiry', 'policy', 'banner'].includes(form.dataset.form))) {
      const message = document.createElement('p');
      message.className = 'hint error-hint form-error';
      message.setAttribute('role', 'alert');
      message.textContent = error.message;
      form.querySelector('.modal-actions, .settings-actions')?.before(message);
      if (!message.isConnected) form.append(message);
      message.scrollIntoView({ block: 'nearest' });
    } else toast(error.message, true);
  }
  finally {
    delete form.dataset.busy;
    if (form.dataset.form === 'send-code') updateCustomerCodeButton();
    else if (submit) submit.disabled = form.dataset.form === 'quote-delete' &&
      (!quoteSelection.size || form.elements.namedItem('confirmation').value !== '确认删除');
  }
});

async function initialize() {
  state.session = await api(customerPortal ? '/customer/session' : '/session');
  if (customerPortal) return render();
  if (state.session.demo && !state.session.employee && !sessionStorage.getItem('barsan-logged-out')) {
    await api('/demo/login', { id: 'demo-admin' });
    state.session = await api('/session');
  }
  if (requestParams.get('login') === 'toolbar' ||
      (toolbarLink && state.session.employee && !pageAllowed('assistant'))) {
    return showToolbarUnavailable();
  }
  if (!state.session.employee) {
    if (state.session.wecom && /wxwork/i.test(navigator.userAgent) && !new URLSearchParams(location.search).has('login')) {
      return location.replace(oauthUrl);
    }
    return render();
  }
  if (isInquiryPage() && canStartInquiry()) {
    render();
    await refreshNotices();
    return;
  }
  if (toolbarLink && pageAllowed('assistant')) {
    await Promise.all([desk.identify(),refreshNotices()]);
    return;
  }
  if (validId(clientLink) && pageAllowed('clients')) {
    await Promise.all([navigate('clients',{ id:Number(clientLink),tab:'profile' }),refreshNotices()]);
    return;
  }
  if (assistantLink && pageAllowed('assistant')) {
    await Promise.all([navigate('assistant'), refreshNotices()]);
    return;
  }
  if (validId(reviewLink) && pageAllowed('queue')) {
    await Promise.all([openReviewInquiry(reviewLink), refreshNotices()]);
    return;
  }
  await Promise.all([loadPage(), refreshNotices()]);
  if (validId(reviewLink)) toast('当前账号没有查看待报价队列的权限', true);
  else if (validId(detailLink)) await showDetail(detailLink);
}

if (touchDevice) {
  const suppressPinch = event => {
    if ((!event.touches || event.touches.length > 1) && event.cancelable) event.preventDefault();
  };
  for (const type of ['touchstart', 'touchmove', 'gesturestart', 'gesturechange']) {
    document.addEventListener(type, suppressPinch, { capture: true, passive: false });
  }
}
window.visualViewport?.addEventListener('resize', fitDialogToViewport);
window.visualViewport?.addEventListener('scroll', fitDialogToViewport);

document.addEventListener('visibilitychange', () => {
  if (!customerPortal && !document.hidden && state.session?.employee && state.page === 'dashboard' && !dialog.open && !isInquiryPage()) {
    loadPage().catch(() => {});
  }
});

initialize().catch(error => {
  if (state.session) render();
  else app.innerHTML = '<div class="loading">服务连接失败，请刷新重试。</div>';
  toast(error.message, true);
});
if (customerPortal) {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.session?.customer) refreshCustomerSession().catch(() => {});
  });
  setInterval(() => {
    if (!document.hidden && state.session?.customer) refreshCustomerSession().catch(() => {});
  }, 60000);
} else {
  setInterval(() => { if (!document.hidden) refreshNotices().catch(() => {}); }, 15000);
}
