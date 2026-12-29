import { referenceTranslation } from './service-templates.js';

const languageLabels = { zh:'中文', fr:'法语', en:'英语', ar:'阿拉伯语' };
const confidence = { high:'依据较充分', medium:'建议核对', low:'信息不足' };
const format = row => row.title + ' · v' + row.revision;
export function createComposer(ui) {
  const { esc, icon, api, app, dialog, toast, button, panel, options, action, openModal, modalActions,
    clientForm, taskForm, path, active, loadPage } = ui;
  const drafts = new Map();
  function draft(id) {
    if (!drafts.has(id)) drafts.set(id, { question:'', reply:'', language:'zh', matches:null });
    return drafts.get(id);
  }
  function reset() { drafts.clear(); }
  function source(row, index, op, language) {
    const translated = referenceTranslation(row,language);
    return `<details class="svc-source">
      <summary>${icon('library',15)} ${esc(format(row))}</summary>
      ${translated ? `<small>${esc(languageLabels[language])}参考译文 · 请核对</small><p dir="auto">${esc(translated)}</p><small>中文原文</small>` : ''}
      <p dir="auto">${esc(row.answer)}</p><p class="svc-boundary">${esc(row.limits)}</p>
      ${button(op,translated ? '填入参考译文' : '填入参考回复',index,'text','copy')}</details>`;
  }
  function results(d, s) {
    const a = s.advice;
    let result = s.error ? `<div class="svc-alert" role="alert">${esc(s.error)}</div>` : '';
    if (s.loading) result += `<div class="svc-generating" role="status">${icon('refresh',17)} 正在生成建议，你可以先编辑下方的回复…</div>`;
    if (a) {
      const stale = s.original !== s.question || s.originalLanguage !== s.language;
      result += `<section class="svc-advice" aria-label="建议回复">
        <header><h3>${a.clarification ? '补充资料话术' : '建议回复'}</h3><span class="svc-badge is-${a.needsHuman ? 'quoted':'won'}">${esc(confidence[a.confidence])}</span></header>
        ${stale ? '<div class="svc-alert">问题或语言已改变，请重新生成后再采用。</div>' : ''}
        ${a.needsHuman ? `<div class="svc-alert">${icon('shield',16)} 需要人工核实，请勿直接承诺</div>` : ''}
        <p class="svc-response" dir="auto">${esc(a.reply)}</p>
        <p class="svc-basis">${esc(a.reason)}</p>
        ${a.sources.length ? `<div class="svc-sources"><small>参考知识</small>${a.sources.map((r,i) => source(r,i,'source',s.language)).join('')}</div>` : ''}
        <div class="svc-actions">${!stale && !s.adopted ? button('adopt','采用到回复框','','primary','check') : ''}
        ${s.adopted ? '<span class="svc-inline">已采用，可继续编辑</span>' : ''}${button('ignore','忽略建议','','text')}</div>
        <div class="svc-insight"><strong>建议摘要</strong><p>${esc(a.customerSummary)}</p>
          ${a.extractedProducts.length ? `<p>意向货物　${esc(a.extractedProducts.join('、'))}</p>` : ''}
          ${d.edit && !stale ? button('suggested-profile','核对并更新档案','','text','users') : ''}
          <strong>建议跟进</strong><p>${esc(a.followupSuggestion)}</p>
          ${d.follow && !stale ? button('suggested-task','安排跟进','','text','calendar') : ''}
        </div></section>`;
    }
    if (s.matches && s.matchedQuestion === s.question) {
      const rows = s.matches.flatMap((r,i) => a?.sources.some(item => item.id === r.id && item.revision === r.revision)
        ? [] : [source(r,i,'match',s.language)]);
      if (rows.length || !a) result += `<section class="svc-matches">
        <h3>${a ? '其他参考' : '知识库检索'} · ${rows.length} 条</h3>
        ${rows.join('') || '<p class="svc-caption">没有匹配的已启用条目，请补充关键词或人工核实。</p>'}
      </section>`;
    }
    return result;
  }
  function screen(d, profile) {
    const id = d.client.id, s = draft(id);
    const status = d.status || {};
    const message = `<div class="svc-pad">
      <textarea data-draft="question" aria-label="客户问题" maxlength="4000" dir="auto" rows="4"
        placeholder="粘贴这位客户的问题，例如从义乌发收纳架到卡萨布兰卡，需要提供什么资料？">${esc(s.question)}</textarea>
      ${status.history && d.client.linked ? `<div class="svc-actions">${button('history-chat','读取获授权的最近单聊','','text','clock')}
        ${s.useArchive ? button('remove-chat','取消使用单聊','','text') : ''}</div>
        ${s.useArchive ? `<div class="hint">本次将参考以下授权消息。</div>${s.chat.map(m=>`<p class="svc-chat">${m.direction==='incoming' ? '客户' : '员工'} · ${esc(m.content)}</p>`).join('')}` : ''}` : ''}
      <p class="svc-caption">粘贴前请删去姓名、电话、地址、单号等个人信息。</p>
      <div class="svc-question-actions">
        <label class="svc-language">回复语言<select data-draft="language" aria-label="回复语言">${options(languageLabels,s.language)}</select></label>
        <div class="svc-actions">${button('search-knowledge','查知识','','secondary','search')}
          ${status.configured ? button('generate',s.loading ? '生成中…' : s.advice || s.error ? '重新生成' : '生成 AI 建议','','primary','assistant') : ''}</div>
      </div>
      <p class="svc-caption">${status.configured ? (status.local ? '自托管模型' : '已配置模型') + ' · 仅用于起草，不会自动给客户发消息。' : '尚未配置模型，仍可查知识、编辑回复和安排跟进。'}</p>
      <div data-advice aria-live="polite">${results(d,s)}</div>
    </div>`;
    const editor = `<div class="svc-pad">
      <textarea data-draft="reply" aria-label="回复编辑框" rows="5" dir="auto" maxlength="5000" placeholder="可以直接手写，也可以采用上方建议后修改。">${esc(s.reply)}</textarea>
      <div class="svc-editor-actions"><span class="svc-caption">复制后，请回到企微手动发送。</span>
        <div class="svc-actions">${button('record','记录回复') + button('copy-reply','复制回复','','primary','copy')}</div></div>
    </div>`;
    return `<div class="svc-columns svc-composer" data-composer="${id}">
      <div>${panel('客户问题',message, '<small>手动粘贴</small>')}
        ${panel('我的回复',editor,button('clear-draft','清空草稿','','text'))}</div>
      <aside>${profile}
        ${d.tasks.some(t=>t.status==='pending') ? panel('下一项跟进', `<div class="svc-pad"><p>${esc(d.tasks.find(t=>t.status==='pending').note)}</p></div>`,button('tab','查看','profile','text')) : ''}
      </aside></div>`;
  }
  function update(d) {
    const node = app.querySelector('[data-advice]');
    if (!active(d.client.id) || !node) return;
    const s = draft(d.client.id);
    node.innerHTML = results(d,s);
    const generate = app.querySelector('[data-op="generate"]');
    if (generate) {
      generate.disabled = Boolean(s.loading);
      generate.innerHTML = icon('assistant',17) + (s.loading ? '生成中…' : s.advice || s.error ? '重新生成' : '生成 AI 建议');
    }
  }
  const track = event => {
    const field = event.target;
    if (!field.matches('[data-draft]')) return;
    const id = Number(field.closest('[data-composer]').dataset.composer);
    const s = draft(id);
    s[field.dataset.draft] = field.value;
    if (field.dataset.draft !== 'reply' && !s.loading && active(id) && (s.advice || s.matches)) update(ui.state.result);
  };
  app.addEventListener('input',track);
  app.addEventListener('change',event => { if (event.target.tagName === 'SELECT') track(event); });

  async function requestAdvice(d) {
    const id = d.client.id;
    const s = draft(id);
    if (s.loading) return;
    if (!s.question.trim()) throw new Error('请先粘贴客户问题');
    s.loading = true;
    s.error = '';
    s.advice = null;
    s.pending = null;
    s.adopted = false;
    const { question, language, useArchive } = s;
    update(d);
    try {
      let result = await api(path(id)+'/suggest', { question, language, use_archive:Boolean(useArchive),
        request_id:crypto.randomUUID(), defer:true });
      if (result.pending) {
        const { handle, matches } = result;
        if (drafts.get(id) !== s) return;
        s.matches = matches;
        s.matchedQuestion = question;
        update(d);
        const started = Date.now();
        while (result.pending) {
          await new Promise(resolve => setTimeout(resolve, 1100));
          if (drafts.get(id) !== s) return;
          if (Date.now()-started > 120000) throw new Error('等待时间过长，未重复生成。你的输入已保留。');
          result = await api(path(id)+'/suggestion-result',{ handle });
        }
      }
      if (drafts.get(id) !== s) return;
      Object.assign(s, { advice:result, original:question, originalLanguage:language, adopted:false });
    } catch (error) {
      s.error = error.message;
    } finally {
      s.loading = false;
      if (drafts.get(id) === s) update(d);
    }
  }
  function placeReply(d, text, logId = null) {
    const s = draft(d.client.id);
    if (!s.reply.trim()) return applyReply(d,text,logId,'replace');
    s.pending = { text, logId, previous:s.reply };
    openModal('回复框里已有文字', `<p class="form-intro">保留已有回复并追加，或确认替换原文。</p>
      <div class="modal-actions">${action('close','取消')}${button('replace','替换原文') + button('append','追加到末尾','','primary')}</div>`);
  }
  async function applyReply(d, text, logId, mode) {
    const id = d.client.id, s = draft(id);
    const before = s.reply;
    const value = mode === 'append' ? before + '\n' + text : text;
    if (value.length > 5000) throw new Error('回复超过 5000 字，请先删减文字');
    if (logId) {
      if (s.advice?.id !== logId || s.original !== s.question || s.originalLanguage !== s.language) throw new Error('问题已变化，请重新生成');
      await api(path(id)+'/feedback',{ action:'adopt',suggestion_id: logId });
    }
    if (!active(id) || drafts.get(id) !== s) return;
    if (before !== s.reply) return placeReply(d, text, logId);
    s.adopted = Boolean(logId);
    s.reply = value;
    s.pending = null;
    update(d);
    const editor = app.querySelector('[data-draft="reply"]');
    if (editor) {
      editor.value = value;
      editor.focus();
      editor.setSelectionRange(value.length,value.length);
    }
  }
  async function click(op,ref,d,target,copy) {
    const id = d.client.id, s = draft(id);
    switch (op) {
      case 'generate': return requestAdvice(d);
      case 'search-knowledge': {
        if (!s.question.trim()) throw new Error('请先粘贴问题或输入关键词');
        const question = s.question;
        const { items } = await api('/service/match',{ client_id:id, question });
        s.matches = items;
        s.matchedQuestion = question;
        update(d);
        return;
      }
      case 'adopt': return placeReply(d,s.advice.reply,s.advice.id);
      case 'source': case 'match': {
        const row = (op === 'source' ? s.advice.sources : s.matches)[Number(ref)];
        const language = s.language;
        const verified = await api('/service/knowledge/'+row.id+'?revision='+row.revision);
        if (active(id) && drafts.get(id) === s && language === s.language) {
          return placeReply(d,referenceTranslation({ ...row, answer:verified.answer },language) || verified.answer);
        }
        return;
      }
      case 'append': case 'replace': {
        const p = s.pending;
        dialog.close();
        if (!p || p.previous !== s.reply) throw new Error('回复已经变化，请重新核对');
        return applyReply(d,p.text,p.logId,op);
      }
      case 'ignore':
        await api(path(id)+'/feedback',{action:'ignore',suggestion_id:s.advice.id});
        s.advice=null;
        s.adopted=false;
        update(d);
        return;
      case 'copy-reply':
        if (!s.reply.trim()) throw new Error('请先填写回复内容');
        return copy(s.reply);
      case 'clear-draft':
        return openModal('清空本客户草稿',`<form data-form="service" data-op="clear-confirm"><p>将清空当前问题、建议和未保存的回复。</p>${modalActions('确认清空')}</form>`);
      case 'record':
        if (!s.reply.trim()) throw new Error('请先填写回复内容');
        return openModal('记录回复草稿',`<form data-form="service" data-op="record-confirm">
          <div class="svc-confirm"><p>将客户问题和回复存入 ${esc(d.client.name)} 的档案，供获授权同事查看，保留 30 天。</p>
          <p dir="auto">${esc(s.reply)}</p><small>仅记录草稿，不会向客户发送。</small></div>${modalActions('确认记录')}</form>`);
      case 'suggested-profile': return clientForm(d.client,s.advice);
      case 'suggested-task': return taskForm(null,'new-task',s.advice.followupSuggestion);
      case 'history-chat': {
        const result = await api(path(id)+'/archive',{});
        if (!active(id)) return;
        s.chat=result.messages;
        s.useArchive=Boolean(s.chat.length);
        if (!s.useArchive) return toast('当前暂无可用的授权单聊消息');
        if (!s.question) s.question=s.chat.findLast(m=>m.direction==='incoming')?.content || '';
        ui.render();
        return;
      }
      case 'remove-chat': s.chat=[];s.useArchive=false;ui.render();return;
    }
  }
  async function submit(op,ref,d,close) {
    const id = d.client.id, s = draft(id);
    if (op === 'record-confirm') {
      await api(path(id)+'/feedback',{ action:'record', suggestion_id:s.adopted ? s.advice.id : null,
        question:s.question, reply:s.reply });
      s.advice=null;
      s.adopted=false;
      toast('已记录草稿，尚未发送');
    } else if (op === 'clear-confirm') drafts.delete(id);
    close();
    await loadPage();
  }
  return { screen, click, submit, reset };
}
