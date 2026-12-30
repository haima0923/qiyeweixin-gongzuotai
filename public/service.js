import { templates } from './service-templates.js';
import { createComposer } from './service-composer.js';
import { currentContact } from './service-toolbar.js';

const stages = { new: '新咨询', qualified: '需求确认', quoted: '已报价', following: '跟进中', won: '已成单', lost: '未成交' };
const editable = { new: '新咨询', qualified: '需求确认', following: '跟进中', lost: '未成交' };
const dueLabels = { pending: '待跟进', today: '今日到期', overdue: '已逾期' };
const deliveryLabels = { sent:'企微已受理', sending:'企微发送中', queued:'等待企微发送', disabled:'仅站内提醒', failed:'企微提醒失败' };
const taskLabels = { pending: '待处理', done: '已完成', cancelled: '已取消' };
const timeValue = date => new Date(+new Date(date) + 8 * 3600000).toISOString().slice(0,16);
const percentage = (num, base) => base ? Math.round(100 * num / base) + '%' : '—';
const path = id => '/service/clients/' + id;

export function createServiceDesk(ui) {
  const { app, dialog, state, esc, icon, api, toast, can, openModal, modalActions, input, options, action,
    moment, money, quoteAmount, quoteStatus, orderStatus, pageHead, navigate, loadPage, render, openInquiryPage, code } = ui;
  const hasPage = p => ['assistant','clients','followups','knowledge'].includes(p);
  const button = (op, label, ref = '', style = 'secondary', glyph = '') =>
    `<button type="button" class="button ${style}" data-action="service" data-op="${op}" data-ref="${esc(ref)}">${glyph ? icon(glyph,17) : ''}${esc(label)}</button>`;
  const badge = stage => `<span class="svc-badge is-${stage}">${stages[stage]}</span>`;
  const empty = (text, extra = '') => `<div class="empty compact">${esc(text)}${extra}</div>`;
  const panel = (title, content, extra = '', css = '') => `<section class="panel svc-panel ${css}"><header class="panel-header"><h2>${esc(title)}</h2>${extra}</header>${content}</section>`;
  const field = (label, key, value, limit, attrs = '', wide = false) =>
    input(label, `<input name="${key}" value="${esc(value)}" maxlength="${limit}" ${attrs}>`, wide);
  const area = (label, key, value, max, rows, attrs='') =>
    input(label, `<textarea name="${key}" maxlength="${max}" rows="${rows}" ${attrs}>${esc(value)}</textarea>`, true);
  const select = (label, key, obj, value) =>
    `<select name="${key}" aria-label="${label}">${options(obj, value ?? '')}</select>`;
  const search = (value, hint) => `<label class="svc-search">${icon('search',17)}<input type="search" aria-label="${esc(hint)}" maxlength="160" name="q" value="${esc(value)}" placeholder="${esc(hint)}"></label>`;
  const form = (op, content, attrs = '') => `<form data-form="service" data-op="${op}" ${attrs}>${content}</form>`;
  const personOptions = rows => Object.fromEntries((rows ?? []).map(r => [r.id, r.name]));
  const canCreate = () => can('serviceEdit') || can('serviceAssign');
  const addClient = () => canCreate() ? button('new','新建客户','','primary','plus') : '';
  const pagination = ({ total, page, limit }) => total > limit ? `<footer class="svc-pager">
    ${page > 1 ? button('page','上一页',page-1) : ''}<span>第 ${page} / ${Math.ceil(total / limit)} 页</span>
    ${page * limit < total ? button('page','下一页',page+1) : ''}</footer>` : '';
  const filters = { clients: {}, assistant: {}, knowledge: {}, followups: {} };
  let current = null, toolbar = null;
  let tab = 'assist';
  const go = (id, focus='profile') => navigate(focus === 'assist' ? 'assistant' : 'clients', { id: Number(id), tab: focus });
  const composer = createComposer({ ...ui, button, panel, path, clientForm, taskForm,
    active: id => !ui.isInquiryPage() && hasPage(state.page) && current === id && state.result?.client?.id === id });
  function enter(page, args) {
    if (!hasPage(page)) { current = null; toolbar = null; return; }
    current = args?.id ?? null;
    tab = args?.tab || (page === 'assistant' ? 'assist' : 'profile');
    if (!args?.toolbar) toolbar = null;
    if (!current && !args?.preserve) filters[page] = args?.filters || {};
  }
  async function load() {
    const page = state.page;
    const id = current;
    if (id) {
      const [detail, status] = await Promise.all([api(path(id)), can('serviceAI') ?
        api('/service/status').catch(() => ({ configured: false })) : null]);
      return { ...detail, status };
    }
    if (toolbar) return { toolbar: true };
    const route = { knowledge: 'knowledge', followups: 'dashboard' }[page] || 'clients';
    return api('/service/' + route + '?' + new URLSearchParams(filters[page]));
  }

  function taskRow(t, at = Date.now(), compact = false) {
    const overdue = Date.parse(t.due_at) < at;
    return `<div class="svc-queue-row">
      <div class="svc-queue-time${overdue ? ' late' : ''}">${icon('clock',15)} ${moment(t.due_at,true)}
        ${overdue ? '<span>逾期</span>' : ''}</div>
      <div class="svc-queue-body"><button type="button" data-action="service" data-op="profile" data-ref="${t.client_id}">
        <strong>${esc(t.name)}</strong><span>${esc(t.company)}</span></button><p>${esc(t.note)}</p></div>
      <div class="svc-actions"><small>${esc(t.owner_name)}${t.delivery ? ' · ' + esc(deliveryLabels[t.delivery]) : ''}</small>
        ${t.follow ? button('done','填结果',t.id,'secondary','check') : button('profile','查看',t.client_id)}
        ${compact ? '' : button('tasks','跟进记录',t.client_id,'text')}</div></div>`;
  }
  function summary(d) {
    if (!d) return '';
    const queue = d.tasks.slice(0,4).map(t => taskRow(t, Date.parse(d.now), true)).join('');
    const metrics = Object.entries(dueLabels).map(([key, label]) => `<button type="button" class="svc-count ${key}" data-action="service" data-op="queue" data-ref="${key}">
      <span>${label}</span><b>${d.counts[key]}</b></button>`).join('');
    const distribution = Object.entries(stages).map(([key,label]) =>
      `<button type="button" class="svc-stage-line" data-action="service" data-op="stage" data-ref="${key}">
        <span>${label}${key === 'quoted' ? '待成交' : ''}</span><b>${d.stages[key] ?? 0}</b>${icon('right',14)}</button>`).join('');
    const amounts = d.amounts.map(a => `<b>${esc(a.currency)} ${money(a.amount_minor)}</b>`).join('');
    const quotes = d.quotes.map(q => `<button class="svc-recent" type="button" data-action="service" data-op="business" data-ref="${q.client_id}">
      <span>${esc(q.name)}<small>${esc(q.product || '询价货物')}</small></span><b>${esc(quoteAmount(q))}</b></button>`).join('');
    return `<div class="svc svc-home">
      <div>${panel('跟进待办', `<div class="svc-counts">${metrics}</div>${queue || empty('暂无待办，进入客户档案可安排下次跟进。')}`,
        button('queue','全部待办','pending','text','calendar'))}
      ${quotes ? panel('客户最近报价', `<div class="svc-recent-list">${quotes}</div>`, button('list','客户台账','','text')) : ''}</div>
      <div>${panel('客户阶段', `<div class="svc-stages">${distribution}</div>
        <div class="svc-amount"><small>已关联订单的成交总额</small>${amounts || '<span>暂无可见的成交金额</span>'}</div>`,
        button('list','查看客户','','text','users'))}
      ${d.ai && d.ai.requests ? panel('近 30 天 AI 使用', `<div class="svc-usage">
        <span>生成建议 <b>${d.ai.generated}</b></span><span>采用率 <b>${percentage(d.ai.adopted,d.ai.generated)}</b></span>
        <span>采用后修改率 <b>${percentage(d.ai.modified,d.ai.adopted)}</b></span><span>忽略率 <b>${percentage(d.ai.ignored,d.ai.generated)}</b></span>
        <span>请求失败率 <b>${percentage(d.ai.failed,d.ai.requests)}</b></span></div>`) : ''}</div>
    </div>`;
  }

  function queuePage(d) {
    const focus = filters.followups.focus || 'pending';
    return pageHead('跟进待办','按计划时间排序，时间均为北京时间。',`<div class="svc-actions">
      ${d.canTest ? button('test-notice','给自己发测试提醒','','secondary','bell') : ''}${button('list','客户台账','','secondary','users')}</div>`) +
      `<section class="panel"><nav class="svc-tabs" aria-label="任务筛选">${Object.entries(dueLabels).map(([k,v]) =>
        button('queue',v + ' ' + d.counts[k], k, k === focus ? 'svc-chosen' : 'text')).join('')}</nav>
        ${d.tasks.map(t => taskRow(t, Date.parse(d.now))).join('') || empty('当前没有' + dueLabels[focus] + '任务')}
        ${pagination(d)}</section>`;
  }

  function setupPrompt() {
    return `<div class="hint svc-setup"><span>还没有启用的客服知识。核对问答后，AI 才能引用公司的回复。</span>
      ${button('samples','核对物流问答','','secondary','library')}</div>`;
  }
  function clientList(d) {
    const f = filters[state.page];
    const ai = state.page === 'assistant';
    const controls = form('filter', `${search(f.q,'搜索称呼、公司或货物')}
      ${select('客户阶段','stage',{ '': '全部阶段',...stages },f.stage)}
      ${can('serviceAll') ? select('负责人','owner',{ '':'全部负责人', ...personOptions(d.owners) },f.owner) : ''}
      ${select('跟进状态','due',{ '':'全部跟进',overdue:'已逾期', pending:'有待办',none:'无待办' },f.due)}
      <button class="button secondary" type="submit">筛选</button>${button('reset','重置','','text')}`, 'class="svc-filters"');
    const rows = d.items.map(c => `<div class="svc-person">
      <button class="svc-name" type="button" data-action="service" data-op="${ai ? 'assist' : 'profile'}" data-ref="${c.id}">
        <span class="svc-avatar">${esc([...c.name][0])}</span><span><b>${esc(c.name)}</b><small>${esc(c.company || c.source)}</small></span></button>
      <div class="svc-goods">${esc(c.products || '暂未记录货物')}</div><div>${badge(c.stage)}</div>
      <div class="svc-contact"><span>${esc(c.owner_name)}</span><small>${c.last_contact_at ? '联系于 ' + moment(c.last_contact_at,true) : '未记录联系'}</small></div>
      <div class="svc-next"><span class="${Date.parse(c.next_due_at)<Date.now() ? 'late' : ''}">${c.next_due_at ? moment(c.next_due_at,true) : '未安排'}</span>
        ${c.pending ? `<small>${c.pending} 项待办</small>` : ''}</div>
      <div class="svc-actions">${can('serviceAI') ? button('assist',ai ? '开始接待' : '接待',c.id,ai ? 'primary' : 'secondary') : ''}
        ${button('profile','档案',c.id,'text')}</div></div>`).join('');
    const pilot = state.session.serviceMode === 'admin' ? '仅超管试用 · ' : '';
    return pageHead(ai ? 'AI 辅助接待' : '客户跟进', pilot + (ai ? '选择客户，核对档案后再起草回复。' :
      '在客户档案里查看跟进记录、正式报价和成交进展。'), `<div class="svc-actions">${ai ? '' : button('queue','跟进待办','pending','secondary','calendar')}${addClient()}</div>`) +
      (ai && d.setupNeeded ? setupPrompt() : '') +
      `<section class="panel">${controls}<div class="svc-person svc-list-head"><span>客户 · ${d.total} 位</span><span>意向货物</span><span>阶段</span>
        <span>负责人 / 最近联系</span><span>下次跟进</span><span>操作</span></div>
        ${rows || empty('没有匹配的客户。可调整筛选条件或新建客户。', addClient())}${pagination(d)}</section>`;
  }

  function recordInfo(d) {
    const c = d.client;
    const quote = d.items.find(item => item.archived_at);
    const order = d.items.find(item => item.order_status);
    const info = (label,value) => `<div><dt>${label}</dt><dd>${esc(value || '未记录')}</dd></div>`;
    return panel('客户档案', `<dl class="svc-profile">
      ${info('意向货物',c.products)}${info('需求摘要',c.summary)}
      ${info('负责人',c.owner_name)}${info('来源',c.source)}
      ${info('手机号',c.phone)}${info('最近联系',c.last_contact_at && moment(c.last_contact_at,true))}
      ${c.stage === 'lost' ? info('未成交原因',c.lost_reason) : ''}
      ${c.linked ? info('企微联系人','已关联') : ''}</dl>
      <div class="svc-facts">
        <div><span>最近正式报价</span><b>${quote ? esc(quoteAmount(quote)) : '暂无'}</b></div>
        <div><span>订单进展</span><b>${esc(orderStatus[order?.order_status] || '暂无')}</b></div>
        <div><span>下次跟进</span><b class="${Date.parse(c.next_due_at)<Date.now() ? 'late' : ''}">${c.next_due_at ? moment(c.next_due_at,true) : '未安排'}</b></div>
      </div>${c.linked && can('serviceAssign') ? button('unbind','解除企微关联','','text') : ''}`, d.edit ? button('edit','编辑','','text') : '');
  }
  function taskHistory(d) {
    const pending = d.tasks.filter(t => t.status === 'pending');
    const prompt = d.follow && pending.length && ['won','lost'].includes(d.client.stage)
      ? `<div class="svc-alert">当前客户${stages[d.client.stage]}，还有 ${pending.length} 项待办。保留后将继续提醒。
         ${button('cancel-pending','核对并取消待办','','text')}</div>` : '';
    const content = d.tasks.map(t => `<article class="svc-record">
      <header><strong class="${t.status==='pending' && Date.parse(t.due_at)<Date.now() ? 'late' : ''}">${moment(t.due_at,true)}</strong>
        <span class="svc-badge is-${t.status}">${taskLabels[t.status]}</span></header>
      <p>${esc(t.note)}</p>${t.result ? `<div class="svc-result">${esc(t.result)}</div>` : ''}
      <footer><small>${esc(t.owner_name)}${t.finished_at ? ' · ' + moment(t.finished_at,true) : ''}</small>
      ${t.status === 'pending' && d.follow ? `<div class="svc-actions">${button('cancel-task','取消',t.id,'text')}
        ${button('edit-task','调整',t.id)}${button('done','填结果',t.id,'primary','check')}</div>` : ''}</footer>
    </article>`).join('');
    return panel('跟进记录', prompt + (content || empty('还没有跟进任务。')),d.follow ? button('new-task','新建跟进','','text','plus') : '');
  }
  function business(d) {
    const c = d.client;
    const shown = new Set();
    const rows = d.items.map(item => {
      const first = !shown.has(item.inquiry_id);
      shown.add(item.inquiry_id);
      return `<article class="svc-record">
        <header><strong>${esc(item.products.filter(Boolean).join('、') || '未填写货物名称')}</strong>
          <span class="svc-badge is-${item.status}">${esc(quoteStatus[item.status])}</span></header>
        <small>${code(item.inquiry_id)} · ${moment(item.created_at,true)}</small>
        ${item.archived_at ? `<p>${item.shipment_quote_id ? '整票总价' : '正式报价'} <b>${esc(quoteAmount(item))}</b> · ${moment(item.archived_at,true)} 备案</p>` : ''}
        ${item.order_status ? `<p>${esc(orderStatus[item.order_status])} ${item.deal ? ' · 成交 ' + money(item.deal.amount_minor,item.deal.currency) : ''}</p>` : ''}
        <footer>${first && d.edit ? button('unlink','解除关联',item.inquiry_id,'text') : ''}
          <button type="button" class="button secondary" data-action="detail" data-id="${item.id}">${item.order_status ? '订单详情' : item.status === 'pending' && can('quoteQueue') ? '查看并审核' : '查看详情'}${icon('right',15)}</button>
        </footer>
      </article>`;
    }).join('');
    const link = d.edit && (can('allInquiries') || (can('ownInquiries') && c.owner === state.session.employee.id));
    return panel('询价、报价与订单', rows || empty('暂无可查看的关联记录。可从本档案发起询价，或关联已有询价。'),
      link ? button('link','关联已有询价','','text','plus') : '');
  }
  function timeline(d) {
    const rows = [...d.events];
    for (const r of d.items) {
      const product = r.products.join('、') || code(r.inquiry_id);
      if (r.archived_at) rows.push({ created_at:r.archived_at, detail: product + ' · 正式报价已备案' });
      if (r.order_created_at) rows.push({ created_at:r.order_created_at, detail: product + ' · 已确认成交' });
      if (r.order_updated_at && r.order_status !== 'confirmed') rows.push({ created_at:r.order_updated_at, detail: product + ' · ' + orderStatus[r.order_status] });
    }
    const notes = d.notes.map(n => `<article class="svc-record"><small>${esc(n.actor_name)} · ${moment(n.created_at,true)}</small>
      ${n.question ? `<p>客户问题 · ${esc(n.question)}</p>` : ''}<p dir="auto">${esc(n.reply)}</p></article>`).join('');
    return (notes ? panel('最近保存的回复草稿',notes,'<small>保留 30 天</small>') : '') +
      panel('客户时间线', `<ol class="svc-timeline">${rows.sort((a,b) => b.created_at.localeCompare(a.created_at)).map(e =>
        `<li><small>${moment(e.created_at,true)} ${esc(e.actor_name)}</small><p>${esc(e.detail)}</p></li>`).join('')}</ol>`);
  }
  function detailPage(d) {
    const c = d.client;
    const title = `<div class="svc-title"><h1>${esc(c.name)}</h1>${badge(c.stage)}${c.linked ? '<small>已关联企微</small>' : ''}</div>`;
    const tabs = { ...(can('serviceAI') && { assist: 'AI 接待' }), profile: '档案与跟进', business: '报价订单', timeline: '时间线' };
    const next = d.edit && can('createInquiry') && c.owner === state.session.employee.id
      ? button('inquiry','发起询价','','secondary','file') : '';
    const head = `<header class="svc-detail-head">
        <div>${toolbar ? button('identify','重新识别','','text','refresh') : button('back','客户列表','','text','left')}
          ${title}<p>${esc([c.company,c.owner_name+' 负责'].filter(Boolean).join(' · '))}</p></div>
        <div class="svc-actions">${next}${d.follow ? button('new-task','新建跟进','','primary','plus') : ''}</div>
      </header>
      <nav aria-label="客户工作区" class="svc-tabs">${Object.entries(tabs).map(([k,v]) =>
        button('tab',v,k,k === tab ? 'svc-chosen' : 'text')).join('')}</nav>`;
    if (tab === 'assist' && can('serviceAI')) return head + (d.status?.setupNeeded ? setupPrompt() : '') + composer.screen(d, recordInfo(d));
    const main = tab === 'business' ? business(d) : tab === 'timeline' ? timeline(d) : taskHistory(d);
    return head + `<div class="svc-columns"><div>${main}</div><aside>${recordInfo(d)}</aside></div>`;
  }

  function clientForm(c = {}, suggestion = null) {
    const d = state.result;
    const assignable = personOptions(d?.assignable);
    const owner = c.owner || state.session.employee.id;
    if (c.id && !Object.hasOwn(assignable,owner)) assignable[owner] = c.owner_name;
    const products = suggestion ? [...new Set([...(c.products || '').split(/[,，、\n]/), ...suggestion.extractedProducts].map(v => v.trim()).filter(Boolean))].join('、') : c.products;
    const stage = c.stage === 'won' ? 'won' : c.manual_stage || 'new';
    const controls = `${suggestion ? `<div class="hint">请核对 AI 建议的摘要与货物，保存后才会更新档案。</div>
      <details class="svc-original"><summary>查看原摘要</summary><p>${esc(c.summary || '原摘要为空')}</p></details>` : ''}
      <div class="form-grid">
        ${field('客户称呼','name',c.name,80,'required placeholder="姓名或日常称呼"')}
        ${field('公司（选填）','company',c.company,160)}
        ${field('手机号（选填）','phone',c.phone,40,'type="tel" placeholder="境外号码请带国际区号"')}
        ${field('来源','source',c.source || '企业微信',60,'required')}
        ${can('serviceAssign') && Object.keys(assignable).length ? input('负责人', select('负责人','owner',assignable,owner)) : ''}
        ${c.stage === 'won' ? '' : input('跟进阶段',select('跟进阶段','stage',editable,stage))}
        ${stage === 'won' ? '' : `<div class="wide svc-lost" ${stage === 'lost' ? '' : 'hidden'}>${area('未成交原因','lost_reason',c.lost_reason,1000,2,stage === 'lost' ? 'required' : '')}</div>`}
        ${area('意向货物','products',products,1000,2,'placeholder="如水龙头、收纳架"')}
        ${area('需求摘要','summary',suggestion?.customerSummary ?? c.summary,3000,4)}
      </div>
      <p class="svc-caption">已报价和已成单由关联的正式记录确定。变更负责人会移交未完成的跟进。</p>
      ${modalActions(c.id ? '保存档案' : '新建并打开')}`;
    openModal(c.id ? '编辑客户档案' : '新建客户',form('client', controls, c.id ? `data-id="${c.id}" data-revision="${c.revision}"` : ''));
  }

  function taskForm(task, op = 'new-task', note = '') {
    const c = state.result?.client;
    const finish = op === 'done', cancel = op === 'cancel-task';
    const title = finish ? '完成跟进' : cancel ? '取消跟进' : task ? '调整跟进' : '新建跟进';
    const stamp = timeValue(task?.due_at || Date.now()+86400000);
    const content = `<p class="form-intro">${esc(c?.name || task?.name)} · ${esc(c?.owner_name || task?.owner_name)} 负责</p>` +
      (finish || cancel ? `<div class="hint">${esc(task.note)}</div>${area(finish ? '本次跟进结果' : '取消原因（选填）','result','',2000,4,finish?'required':'')}` :
        input('跟进时间（北京时间）', `<input type="datetime-local" name="due" value="${stamp}" required>`) +
        area('跟进事项','note',task?.note || note,1000,4,'required placeholder="如核对箱规，询问报价反馈"')) +
      modalActions(finish ? '保存结果并完成' : cancel ? '确认取消' : '保存跟进');
    openModal(title,form('task',content,`data-ref="${task?.id || ''}" data-id="${c?.id || task.client_id}" data-mode="${op}" data-revision="${task?.revision || ''}"`));
  }

  function articleForm(row = {}) {
    const content = `<div class="form-grid">
      ${field('标题','title',row.title,120,'required',true)}
      ${field('适用货物或分类','product',row.product || '通用',80,'required')}
      ${field('关键词','keywords',row.keywords,500,'placeholder="用逗号分隔"')}
      ${area('客户常见问法','question',row.question,1000,2,'required')}
      ${area('推荐回复','answer',row.answer,3000,5,'required')}
      ${area('适用条件和人工核实边界','limits',row.limits,1000,3,'required placeholder="适用情形、例外、禁止承诺的事项"')}
      <label class="svc-check wide"><input type="checkbox" name="enabled" ${row.enabled ? 'checked' : ''}>已核对内容，允许员工和 AI 引用</label>
      </div>${modalActions(row.id ? '保存新版本' : '保存知识')}`;
    openModal(row.id ? '编辑客服知识' : '新增客服知识', form('article', content, row.id ? `data-id="${row.id}" data-revision="${row.revision}"` : ''));
  }
  const articleBody = row => `<p><b>常见问法</b>　${esc(row.question)}</p><p class="svc-answer">${esc(row.answer)}</p>
    <p class="svc-boundary">${icon('shield',15)} ${esc(row.limits)}</p>${row.origin ? `<p class="svc-basis">依据　${esc(row.origin)}</p>` : ''}
    ${row.keywords ? `<small>关键词　${esc(row.keywords)}</small>` : ''}`;
  const learningPath='/service/knowledge/learning';
  let experience;
  function learningPage(data) {
    experience=data;
    const title='我的回复习惯';
    const rev=`data-revision="${data.revision}"`;
    if (!data.enabled) {
      openModal(title,form('learn-enable',`<div class="svc-learn">
        <p>自动整理已关闭。已有客服知识和正常接待不受影响。</p>
        ${data.configured ? `<p>仅整理你本人跟进、已同意存档的客户单聊。由公司服务器提炼主题和追问习惯，不保存原话，不自动发送或修改公司规则。</p>
          ${input('从何时开始',select('整理范围','range',{future:'从现在开始',recent:'包括企微仍可提供的近 5 天'},'future'))}
          <label class="svc-check"><input type="checkbox" name="covered" required>已确认公司的告知和授权覆盖改进客服与整理内部知识库</label>
          ${modalActions('开启自动整理')}` : '<p>会话存档暂不可用，请先核对配置。</p>'}
        </div>`,rev));
      return;
    }
    const labels = {new:'等待首次整理', ready:'最近一次整理完成', limited:'消息量较多，本轮仅整理最近一部分',
      unavailable:'暂未核实存档，已暂停应用个人习惯',scope:'存档成员范围有变化，已暂停应用个人习惯'};
    const observe = row=>row.observed?.length ?
      `<small>回复中提到过${row.observed.map(v=>esc(v.label)+'（'+v.count+'）').join('、')}</small>`:'';
    const summary = data.habits.map(row=>`<div class="svc-learn-row">
        <div class="svc-learn-title"><b>${esc(row.label)}</b><span>${row.active?(data.applying?'草稿已采用':'暂未使用'):'积累中'}</span></div>
        <small>${row.count} 组追问，来自 ${row.contacts} 位客户</small>
        ${row.detail?`<p>${esc(row.detail)}</p>`:''}
        ${row.example?`<small>${row.active?'问法示例':'根据一次追问试写，尚未采用'}</small>
          <p class="svc-answer" dir="auto">${esc(row.example)}</p>`:''}</div>`).join('');
    const topics=data.frequent.map((row,i)=>`<div class="svc-learn-row">
        <div class="svc-learn-title"><b>${esc(row.label)} · ${row.count} 组</b>
        ${row.trial?button('learn-trial','试问',i,'text'):''}</div>${observe(row)}</div>`).join('');
    const gaps=data.candidates.map((r,i)=>`<details class="svc-learn-row">
        <summary>${esc(r.draft.title)} · ${r.count} 组${r.saved?' · 已存':''}</summary>
        ${observe(r)}
        <p>${esc(r.draft.question)}</p><p class="svc-answer">${esc(r.draft.answer)}</p>
        <p class="svc-boundary">${esc(r.draft.limits)}</p>
        ${r.saved?`<small>知识库已有同名条目，${r.saved==='active'?'已启用':'暂未启用'}。</small>`:
          button('learn-add','核对并编辑',i)}</details>`).join('');
    openModal(title,`<div class="svc svc-learn">
      <div class="svc-learn-summary">
        <div><strong>${data.samples}</strong>有效问答</div><div><strong>${data.contacts}</strong>客户人数</div>
        <div><strong>${data.applying?data.active:0}</strong>采用的习惯</div>
      </div>
      <div class="svc-learn-title">
        <div><b role="status">${data.busy?'正在整理…':esc(labels[data.state])}</b>
          <small>${data.checked?moment(data.checked,true)+' 更新':'等待有效的问答'} · 仅自己可见</small></div>
        ${data.busy?button('learning','查看进度'):data.configured?button('learn-refresh','立即整理','','secondary','refresh'):''}
      </div>
      <section><h3>我的追问习惯</h3>
        <small>同类追问至少 3 组、来自 2 位客户，且至少三分之二的问法一致，才会用于首版草稿。点「换一版」可看标准问法。</small>
        ${summary || '<p>还没有足够的追问记录。继续正常接待即可。</p>'}</section>
      ${topics?`<section><h3>客户常问什么</h3>${topics}</section>`:''}
      <section><h3>待核实的问答${gaps?' · '+data.candidates.length:''}</h3>
        <small>${gaps?'根据问题类型和回复要点整理，以下均为建议。只有你核对、勾选并保存后才会供团队引用。':'暂时没有需要补充的问答。'}</small>${gaps}</section>
      <details class="svc-learn-controls"><summary>整理范围与设置</summary>
        <p>只看你本人跟进且已同意存档的外部客户单聊。打开「AI接待」时顺带整理，每 15 分钟最多自动整理一次。超过 5 天未使用，部分较早的问答可能无法补回。</p>
        <p>仅在公司服务器处理文字。保留近 30 天的分类、追问特征和去重标记，不保存聊天原文。具体报价、时效和赔偿由人工核实。</p>
        <p>${data.personalized?'草稿可以采用稳定的追问习惯。':'只整理习惯，当前草稿使用标准问法。'}</p>
        <div class="svc-actions">${button('learn-style',data.personalized?'只整理，不改草稿':'在草稿中使用习惯')}
          ${button('learn-stop','关闭并清空','','text')}</div>
      </details>
      <p class="svc-learn-feedback" role="status"></p>
    </div>`);
    dialog.querySelector('.dialog-content').scrollTop=0;
  }
  async function learningAction(op,target) {
    const box=dialog.open && dialog.contains(target) ? dialog.querySelector('.svc-learn') : null;
    const note=box?.querySelector('.svc-learn-feedback');
    const row=experience;
    if (op==='refresh') {
      target.textContent='核对授权中…';
      box.querySelector('[role=status]').textContent='正在整理，关掉页面也可以';
    }
    try {
      const result=await api(learningPath,op==='show'?undefined:{
        op,revision:row.revision,...(op==='style' && {apply:!row.personalized})});
      if (state.page==='knowledge' && state.result?.learning && target.isConnected &&
          (!box || dialog.open && box.isConnected)) learningPage(result);
    } catch(error) {
      if (!note?.isConnected) throw error;
      const show=box.querySelector('[role=status]');
      show.textContent=error.message;
      if (op==='refresh') target.textContent='立即整理';
    }
  }
  function previewForm(initial='20 箱衣服到卡萨布兰卡，询价还需要什么资料？') {
    openModal('知识库试问',form('preview',`
      <p class="form-intro">只用已启用的知识试答。无需选择客户，不保存试问，也不会发送消息。</p>
      ${area('模拟客户消息','question',initial,1000,3,'required dir="auto"')}
      <div class="svc-actions">${select('回复语言','language',{'':'自动识别语言',zh:'中文',fr:'法语',en:'英语',ar:'阿拉伯语'})}
        <button class="button primary" type="submit">试问一下</button></div>
      <div class="svc-preview" role="status" aria-live="polite"></div>`));
    const field = dialog.querySelector('textarea');
    field.addEventListener('focus',()=>field.select(),{once:true});
    const clear = () => dialog.querySelector('.svc-preview')?.replaceChildren();
    field.addEventListener('input',clear);
    dialog.querySelector('select').addEventListener('change',clear);
  }
  function previewResult(data) {
    const refs = data.guide?.hint || data.matched;
    const note = data.guide?.reminder || (data.restricted ? '涉及内部资料或异常要求，请人工核实。' :
      refs.length ? '找到了相关的自定义知识。单聊中还会由模型结合问法起草。' : '没有匹配到已启用的知识。可新增问答或调整关键词。');
    return `${data.reply ? `<div class="svc-answer" dir="auto">${esc(data.reply)}</div>` : ''}
      <p class="svc-boundary">${icon('shield',15)} ${esc(note)}</p>
      ${data.guide?.personal ? '<p class="svc-basis">问法参考了你个人的回复习惯。</p>' : ''}
      ${data.guide?.historyHit ? '<p class="svc-basis">品名与报价资料库匹配，未使用历史价格。</p>' : ''}
      ${refs.map(r=>`<div class="svc-basis">${esc(r.title)} · 版本 ${r.revision}${r.origin ? ' · ' + esc(r.origin) : ''}</div>`).join('')}`;
  }
  function knowledgePage(d) {
    const f = filters.knowledge, manage = can('serviceKnowledge');
    const preview = manage && can('serviceAI') && state.session.employee.roles.includes('admin');
    const controls = form('filter',`${search(f.q,'搜索问法、关键词或答案')}
      ${select('知识分类','product',{ '':'所有分类', ...Object.fromEntries(d.products.map(p => [p,p])) },f.product)}
      ${manage ? select('启停状态','enabled',{ '':'所有状态','1':'已启用','0':'已停用' },f.enabled) : ''}
      <button type="submit" class="button secondary">搜索</button>${button('reset','重置','','text')}`, 'class="svc-filters"');
    const rows = d.items.map(r => `<article class="svc-record svc-article">
      <header><div class="svc-actions"><span class="svc-badge is-qualified">${esc(r.product)}</span>
        <h2>${esc(r.title)}</h2></div><span class="svc-badge is-${r.enabled ? 'won' : 'lost'}">${r.enabled ? '已启用' : '已停用'}</span></header>
      ${articleBody(r)}
      <footer><small>版本 ${r.revision}　${esc(r.editor)} ${moment(r.updated_at,true)}</small>
        <div class="svc-actions">${r.enabled ? button('copy-answer','复制参考',r.id,'text','copy') : ''}
        ${manage ? button('history','版本',r.id,'text') + button('edit-article','编辑',r.id) +
          button('toggle',r.enabled ? '停用' : '启用',r.id,r.enabled ? 'secondary' : 'primary') : ''}</div>
      </footer></article>`).join('');
    return pageHead('客服知识库',`共 ${d.total} 条匹配知识。历史价格仅供内部核价。 `, manage ?
      `<div class="svc-actions">${d.learning ? button('learning','我的回复习惯') : ''}${preview ? button('preview','试问','','secondary') : ''}${button('samples','物流问答模板','','secondary','library')}${button('article','新增知识','','primary','plus')}</div>` : '') +
      `<section class="panel">${controls}${rows || empty(manage ? '暂无匹配的知识。可以从物流问答模板开始，核对后启用。' : '没有可供参考的已启用知识。')}
        ${pagination(d)}</section>`;
  }

  async function history(id, page = 1) {
    const data = await api('/service/knowledge/' + id + '/history?page=' + page);
    openModal('知识版本记录',data.items.map(({ revision, actor, created_at, snapshot:r }) =>
      `<details class="svc-version"><summary>版本 ${revision} · ${esc(actor)} · ${moment(created_at,true)} · ${r.enabled ? '启用' : '停用'}</summary>
        <article class="svc-record svc-article"><strong>${esc(r.title)} · ${esc(r.product)}</strong>${articleBody(r)}</article></details>`).join('') +
      `<div class="svc-actions">${page > 1 ? button('history','较新记录',id + '/' + (page - 1)) : ''}${data.more ? button('history','较早记录',id + '/' + (page + 1)) : ''}</div>`);
  }
  async function linkForm(q = '') {
    const c = state.result.client;
    const rows = await api(path(c.id)+'/inquiries?q=' + encodeURIComponent(q));
    const content = `<p class="form-intro">仅显示同一负责人尚未关联的询价，请确认属于 ${esc(c.name)}。</p>` +
      form('find-inquiry', search(q,'输入询价单号、客户或货物') + '<button type="submit" class="button secondary">搜索</button>','class="svc-filters"') +
      (rows.map(r => `<div class="svc-choice"><span><b>${code(r.id)} · ${esc(r.customer_name || '未填写客户')}</b><small>${esc(r.products)} · ${moment(r.created_at,true)}</small></span>
        ${button('confirm-link','关联',r.id)}</div>`).join('') || empty('没有匹配的询价'));
    openModal('关联已有询价',content);
  }
  function confirm(title, content, op, data = '') {
    openModal(title,form(op, `<div class="svc-confirm">${content}</div>${modalActions('确认')}`, `data-ref="${esc(data)}"`));
  }
  const contactSources = { remark:'你的备注', nickname:'微信昵称', display:'对外名称', full:'企业全称', short:'企业简称' };
  function nameChoices() {
    if (!toolbar.name) return '<small>企微没有提供可用称呼。可填写称呼，或先按客户编号建档，之后再改名。</small>';
    return ['name','alternateName'].filter(key=>toolbar[key]).map(key=>{
      const source = key === 'name' ? toolbar.nameSource : toolbar.alternateSource;
      return `<button type="button" class="svc-name-choice" data-action="service" data-op="pick-name"
        data-ref="${key}" aria-pressed="${key === 'name'}"><span>${esc(contactSources[source] || '企微资料')}</span>
        <bdi>${esc(toolbar[key])}</bdi>${icon('check',16)}</button>`;
    }).join('');
  }
  function toolbarScreen() {
    if (toolbar?.error) return panel('企微单聊接待',`<div class="svc-pad" role="alert"><p>${esc(toolbar.error)}</p>
      <div class="svc-actions">${button('identify','重新识别','','primary','refresh')}${button('reset','手动选择客户')}</div></div>`);
    if (!toolbar?.proof) return empty('正在核对当前单聊客户…');
    const entry = (key, title, limit, hint) => {
      const value = toolbar[key];
      const source = value ? contactSources[toolbar[key+'Source']] || '企微资料' : '企微未提供';
      return input(`${title}<em>${esc(source)}</em>`,
        `<input name="${key}" aria-label="${title}" dir="auto" maxlength="${limit}" value="${esc(value)}" placeholder="${hint}" ${key === 'name' && value ? 'required' : ''}>`);
    };
    return panel('确认当前客户', `<div class="svc-pad svc-contact-confirm">
      <p role="status">${icon('check',17)}已识别当前单聊，尚未关联档案</p>
      <div class="svc-name-options" role="group" aria-label="选用企微称呼">${nameChoices()}</div>
      ${form('contact',entry('name','客户称呼',80,toolbar.name ? '请填写便于识别的称呼' : '可填称呼或按编号建档') +
        entry('company','公司（选填）',160,'可留空，稍后补充') +
        `<button type="submit" class="button primary">${toolbar.name ? '新建并关联' : '用编号建档并关联'}</button>`, 'autocomplete="off"')}
      ${button('choose-contact','关联本人已有客户','','secondary','users')}
      <small>不会修改企微备注，也不会向客户发消息。</small></div>`,
      button('identify','重新识别','','text','refresh'));
  }
  async function chooseContact(q = '') {
    const response = await api('/service/clients?' + new URLSearchParams({ q, owner: state.session.employee.id }));
    const rows = response.items.filter(c => !c.linked);
    openModal('选择本人客户', form('find-contact', search(q,'搜索客户或公司') + '<button type="submit" class="button secondary">搜索</button>','class="svc-filters"') +
      (rows.map(c => `<div class="svc-choice"><span>${esc(c.name)}<small>${esc(c.company || c.products)}</small></span>
        ${button('bind','关联', c.id + '/' + c.revision)}</div>`).join('') || empty('未找到可关联的客户，请换个关键词。')));
  }
  async function identify() {
    const hold = {};
    toolbar = hold;
    await navigate('assistant', { toolbar: true });
    try {
      const result = await currentContact(api);
      if (toolbar !== hold || state.page !== 'assistant') return;
      toolbar = result;
      if (result.client_id) await navigate('assistant', { id:result.client_id, tab:'assist', toolbar:true });
      else render();
    } catch (error) {
      if (toolbar === hold && state.page === 'assistant') {
        toolbar = { error: error.message };
        render();
      }
    }
  }

  async function confirmContext(c) {
    if (!toolbar || !c) return;
    const active = toolbar;
    const result = await currentContact(api);
    if (active !== toolbar || result.proofKey !== active.proofKey || result.client_id !== c.id ||
        current !== c.id || state.result?.client?.id !== c.id) {
      throw new Error('当前会话已变化，已停止操作。请先重新识别客户');
    }
  }

  async function confirmInquiry(id) {
    const result = await currentContact(api);
    if (!result.client_id || result.client_id !== id || (toolbar && toolbar.proofKey !== result.proofKey)) {
      throw new Error('当前单聊与询价客户不一致。已保留填写内容，请切回原单聊再提交。');
    }
  }

  function page() {
    const d = state.result;
    if (!d) return '<div class="empty" role="status">正在加载…</div>';
    if (d.error) return empty(d.error, button('retry','重新加载','','secondary','refresh') + button('reset','返回列表','','text'));
    const content = d.toolbar ? toolbarScreen() : d.client ? detailPage(d) : state.page === 'knowledge'
      ? knowledgePage(d) : state.page === 'followups' ? queuePage(d) : clientList(d);
    return `<div class="svc">${content}</div>`;
  }

  async function samples() {
    const used = state.result.used || (await api('/service/knowledge')).used || [];
    const rows = templates.map((row,i) => `<article class="svc-record">
      <header><strong>${esc(row.title)}</strong>${button('template','编辑后另存',i,'text')}</header>
      ${articleBody(row)}
      ${used.includes(i) ? '<small>已有同名知识，启用和编辑请返回知识库。</small>' :
        `<label class="svc-check"><input type="checkbox" name="template" value="${i}">已核对，启用这条问答</label>`}
      </article>`).join('');
    openModal('物流问答模板',form('templates',`<p class="form-intro">仅勾选符合公司实际的问答。启用后员工和 AI 可引用，已有同名知识将保留。</p>
      ${rows}${used.length < templates.length ? modalActions('启用已核对的问答') : action('close','返回知识库')}`));
  }
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast('已复制，请在企业微信中核对后手动发送'); }
    catch {
      openModal('请长按或按 Ctrl+C 复制', `<textarea class="svc-copy" rows="8" readonly dir="auto">${esc(text)}</textarea>${action('close','关闭')}`);
      dialog.querySelector('textarea').select();
    }
  }
  async function click({ op, ref }, target) {
    const d = state.result;
    const c = d?.client;
    const task = (state.page === 'dashboard' ? state.dashboard.service?.tasks : d?.tasks)?.find(t => t.id === Number(ref));
    const article = () => d.items.find(r => r.id === Number(ref));
    target.disabled = true;
    try {
      if (toolbar && c && ['generate','adopt','append','replace','copy-reply','inquiry','source','match','history-chat',
        'search-knowledge','suggested-profile','suggested-task','record','link','new-task','edit','unbind'].includes(op)) {
        await confirmContext(c);
      }
      switch (op) {
        case 'reset': return await navigate(state.page);
        case 'back': return await navigate(state.page,{ preserve:true });
        case 'list': return await navigate('clients');
        case 'page': filters[state.page].page = ref; await loadPage(); window.scrollTo(0,0); return;
        case 'stage': return await navigate('clients',{ filters: { stage:ref } });
        case 'queue': return await navigate('followups',{ filters:{ focus:ref } });
        case 'assist': return await go(ref,'assist');
        case 'profile': return await go(ref);
        case 'tasks': return await go(ref,'profile');
        case 'business': return await go(ref,'business');
        case 'tab': tab = ref; render(); app.querySelector('.svc-tabs .svc-chosen')?.focus({preventScroll:true}); return;
        case 'test-notice':
          return confirm('确认给自己发提醒', '将通过巴森报价系统给当前登录的企微账号发送一条测试消息。只有你本人会收到，半小时内可测试一次。','test-notice');
        case 'new': return clientForm();
        case 'edit': return clientForm(c);
        case 'new-task': return taskForm(null);
        case 'edit-task': case 'done': case 'cancel-task':
          if (!task) throw new Error('跟进任务已变化，请刷新页面');
          return taskForm(task,op);
        case 'cancel-pending':
          return confirm('取消以下待办',d.tasks.filter(t=>t.status==='pending').map(t =>
            `<p>${moment(t.due_at,true)} · ${esc(t.note)}</p>`).join(''),'cancel-pending');
        case 'inquiry': return openInquiryPage({ id:c.id, name:c.name, fromToolbar:Boolean(toolbar) });
        case 'link': return await linkForm();
        case 'confirm-link':
          return confirm('确认关联询价', `将 ${code(ref)} 关联至 ${esc(c.name)}，档案中的阶段和成交统计将按原始报价、订单更新。`,'link',ref);
        case 'unlink':
          return confirm('解除关联',`从 ${esc(c.name)} 的档案解除 ${code(ref)}，原询价及订单会保留。`,'unlink',ref);
        case 'article': return articleForm();
        case 'preview': return previewForm();
        case 'learning': return await learningAction('show',target);
        case 'learn-refresh': return await learningAction('refresh',target);
        case 'learn-style': return await learningAction('style',target);
        case 'learn-trial': return previewForm(experience.frequent[Number(ref)].trial);
        case 'learn-add': return articleForm(experience.candidates[Number(ref)].draft);
        case 'learn-stop': return openModal('关闭并清空个人习惯',form('learn-clear',
          '<p>停止整理，清除在线系统中的个人习惯、去重标记和待核实建议。原有知识、单独保存的问答和企微存档不受影响。</p>'+
          modalActions('确认关闭并清空'),`data-revision="${experience.revision}"`));
        case 'edit-article': return articleForm(article());
        case 'toggle':
          return confirm(article().enabled ? '停用知识' : '启用知识',`《${esc(article().title)}》将${article().enabled ? '停止用于接待' : '成为员工和 AI 可参考的回答'}。`,'toggle',ref);
        case 'history': return await history(...ref.split('/').map(Number));
        case 'copy-answer': {
          const row = article();
          const verified = await api('/service/knowledge/'+row.id+'?revision='+row.revision);
          return await copy(verified.answer);
        }
        case 'samples': return await samples();
        case 'template': return articleForm(templates[Number(ref)]);
        case 'retry': return await loadPage();
        case 'identify': return await identify();
        case 'pick-name': {
          if (!toolbar?.proof || !['name','alternateName'].includes(ref) || !toolbar[ref]) return;
          const name = target.closest('.svc-contact-confirm').querySelector('input[name="name"]');
          name.value = toolbar[ref];
          name.dispatchEvent(new Event('input',{bubbles:true}));
          return;
        }
        case 'choose-contact': return await chooseContact();
        case 'bind': return confirm('关联当前联系人',`请确认已核对此客户，关联后将打开所选档案。`,'bind',ref);
        case 'unbind': return confirm('解除企微关联','后续单聊不再自动打开该客户，业务记录将保留。','unbind');
        default: return await composer.click(op,ref,d,target,copy);
      }
    } finally { target.disabled = false; }
  }

  async function submit(el, fields) {
    const { op, ref, revision, mode } = el.dataset;
    const id = Number(el.dataset.id);
    const values = Object.fromEntries(fields);
    const d = state.result;
    const c = d?.client;
    const close = () => { if (dialog.contains(el)) dialog.close(); };
    const revisionData = revision ? { revision: Number(revision) } : {};
    if (toolbar && c && !['clear-confirm','find-inquiry','templates'].includes(op)) await confirmContext(c);
    let message;
    switch (op) {
      case 'test-notice':
        await api('/service/notices/test',{confirm:true});
        message = '企微已受理，请查看本人企微应用消息';
        break;
      case 'learn-enable': case 'learn-clear': {
        const result=await api(learningPath,{...revisionData,...(op==='learn-clear'?
          {op:'clear',confirm:true}:{op:'enable',covered:fields.has('covered'),range:values.range})});
        if (el.isConnected && dialog.open && state.page==='knowledge') learningPage(result);
        return;
      }
      case 'filter': filters[state.page] = values; return loadPage();
      case 'preview': {
        const out = el.querySelector('.svc-preview');
        out.textContent = '正在核对知识…';
        try {
          const result = await api('/service/knowledge/preview',values);
          if (el.isConnected && el.elements.question.value === values.question && el.elements.language.value === values.language) {
            out.innerHTML = previewResult(result);
          }
        } catch (error) { out.textContent = ''; throw error; }
        return;
      }
      case 'find-inquiry': return linkForm(values.q);
      case 'find-contact': return chooseContact(values.q);
      case 'client': {
        const result = await api(id ? path(id) : '/service/clients', { ...values,...revisionData },id?'PUT':'POST');
        close();
        toast(id ? '档案已更新' : '客户已建档');
        if (!id) return go(result.id, state.page === 'assistant' ? 'assist' : 'profile');
        if (values.stage === 'lost' || values.owner && values.owner !== c.owner) tab = 'profile';
        return loadPage();
      }
      case 'task': {
        const done = mode === 'done', cancel = mode === 'cancel-task';
        const payload = done || cancel ? { status:done?'done':'cancelled', result:values.result }
          : { due_at:new Date(values.due + ':00+08:00').toISOString(), note:values.note };
        await api(path(id) + '/tasks' + (ref ? '/' + ref : ''),{ ...payload,...revisionData },ref?'PUT':'POST');
        message = done ? '已完成跟进' : cancel ? '已取消跟进' : '跟进计划已保存';
        break;
      }
      case 'cancel-pending': {
        const tasks = d.tasks.filter(t=>t.status==='pending').map(({id,revision})=>({id,revision})).sort((a,b)=>a.id-b.id);
        await api(path(c.id)+'/cancel-pending',{tasks});
        message = '已取消选中的待办';
        break;
      }
      case 'link': case 'unlink':
        await api(path(c.id)+'/inquiries',{ action:op, inquiry_id:Number(ref), revision:c.revision });
        message = op === 'link' ? '询价已关联' : '已解除关联';
        break;
      case 'templates': {
        const entries = fields.getAll('template').map(index => templates[Number(index)]);
        if (!entries.length) throw new Error('请先核对并勾选需要启用的问答');
        const result = await api('/service/knowledge/templates',{ entries });
        filters.knowledge = {};
        message = result.added ? `已启用 ${result.added} 条客服知识` : '知识库已有同名条目，未重复加入';
        break;
      }
      case 'article':
        await api('/service/knowledge' + (id ? '/'+id : ''),{ ...values,enabled:fields.has('enabled'),...revisionData },id?'PUT':'POST');
        message='知识已保存';
        break;
      case 'toggle': {
        const row = d.items.find(r=>r.id===Number(ref));
        await api('/service/knowledge/'+ref,{ enabled:!row.enabled,revision:row.revision },'PUT');
        message = row.enabled ? '已停用' : '已启用';
        break;
      }
      case 'contact': case 'bind': {
        const [clientId,version] = (ref || '').split('/');
        const active = toolbar;
        if (!active?.proof) throw new Error('会话已变化，请重新识别客户');
        const useNumber = op === 'contact' && !active.name && !values.name?.trim();
        const contact = await currentContact(api);
        if (active !== toolbar || contact.client_id || contact.proofKey !== active.proofKey) throw new Error('会话已变化，请重新识别客户');
        const result = await api('/service/toolbar/bind',{ ...values,proof:contact.proof,
          ...(op === 'bind' ? { action:'bind',client_id:Number(clientId),revision:Number(version) } : { action:useNumber ? 'numbered' : 'create' }) });
        close();
        if (active !== toolbar) return;
        return navigate('assistant',{ id:result.id,tab:'assist',toolbar:true });
      }
      case 'unbind':
        await api(path(c.id)+'/unbind',{ revision:c.revision });
        message = '已解除企微关联';
        toolbar=null;
        break;
      default: return composer.submit(op,ref,d,close);
    }
    close();
    toast(message);
    await loadPage();
    await ui.refreshNotices().catch(() => {});
  }

  app.addEventListener('input', event => {
    const field = event.target;
    if (field.form?.dataset.op !== 'contact' || !toolbar?.proof) return;
    const label = field.closest('label').querySelector('em');
    const initial = field.value === field.defaultValue;
    const alternate = field.name === 'name' && field.value === toolbar.alternateName;
    const source = alternate ? toolbar.alternateSource : toolbar[field.name+'Source'];
    label.textContent = initial || alternate ? contactSources[source] || '企微未提供' : field.value ? '手动填写' : '未填写';
    if (field.name === 'name') {
      if (!toolbar.name) field.form.querySelector('[type="submit"]').textContent = field.value.trim() ? '新建并关联' : '用编号建档并关联';
      for (const choice of app.querySelectorAll('.svc-name-choice')) {
        choice.setAttribute('aria-pressed',String(toolbar[choice.dataset.ref] === field.value));
      }
    }
  });
  dialog.addEventListener('change', event => {
    const field = event.target;
    if (field.form?.dataset.op !== 'client' || field.name !== 'stage') return;
    const lost = field.value === 'lost';
    field.form.querySelector('.svc-lost').hidden = !lost;
    field.form.elements.lost_reason.required = lost;
  });
  function reset() {
    composer.reset();
    experience=undefined;
    current = null;
    toolbar = null;
    for (const page of Object.keys(filters)) filters[page] = {};
  }
  return { hasPage, enter, load, page, click, submit, summary, identify, confirmInquiry, reset };
}
