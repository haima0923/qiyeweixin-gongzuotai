import { templates } from '../public/service-templates.js';
import { assert, clean } from './domain.mjs';
import { hasPermission as has } from './permissions.mjs';
import { now } from './store.mjs';
import { pageOf, positiveId, requireRevision, requireRight } from './service-clients.mjs';
import { batch, library, originalKey } from './service-library.mjs';
import { classify, catalogHint } from './service-cargo.mjs';
import { composeReply } from './service-replies.mjs';

const fields = { title: [120, '标题'], question: [1000, '常见问题'], answer: [3000, '推荐回复'],
  limits: [1000, '适用条件与核实边界'], product: [80, '分类'], keywords: [500, '关键词'] };
const normalize = s => s.normalize('NFKC').toLowerCase().trim();
const keywords = s => normalize(s).split(/[\s,;、|]+/).filter(Boolean).slice(0, 60);
const reader = user => assert(has(user, 'serviceAI') || has(user, 'serviceKnowledge'), 403, '没有客服知识库权限');
const columns = "k.id,k.title,k.question,k.answer,k.limits,k.product,k.keywords,k.enabled,k.updated_at,k.revision," +
  "(SELECT json_extract(h.snapshot,'$.libraryKey') FROM service_knowledge_history h WHERE h.knowledge_id=k.id AND h.revision=1) AS library_key";
const stopWords = /请问|帮忙|问题|你好|您好|怎么|需要|什么|可以|多少|一下|我们|客户|货物|摩洛哥|卡萨布兰卡|卡萨|中国|义乌|通用|casablanca|morocco|yiwu|china|maroc|المغرب|الصين/g;
function terms(s) {
  const result = new Set();
  for (const word of normalize(s).replace(stopWords, ' ').match(/[\p{Script=Han}]+|[\p{L}\d]+/gu) || []) {
    if (word.length < 2) continue;
    if (!/[\p{Script=Han}]/u.test(word)) { result.add(word); continue; }
    for (let i=1; i<word.length; i++) result.add(word.slice(i-1,i+1));
  }
  return result;
}
export function rankKnowledge(message, rows, products = '') {
  const question = normalize(message);
  const tokens = terms(question);
  const ranked = [];
  for (const entry of rows) {
    const text = normalize([entry.title, entry.question, entry.product, entry.keywords].join(' '));
    const hits = keywords(entry.keywords).filter(s => s.length > 1 && (/\p{Script=Han}/u.test(s) ?
      question.includes(s) : tokens.has(s)));
    const pairs = [...terms(text)].filter(t => tokens.has(t));
    const product = normalize(entry.product);
    const relevant = product !== '通用' && product.length >= 2 && (/\p{Script=Han}/u.test(product) ? question.includes(product) : tokens.has(product));
    if (!hits.length && pairs.length < 2 && !relevant && (question.length < 2 || !text.includes(question))) continue;
    const score = hits.length * 8 + pairs.length + (relevant ? 5 : 0) +
      (product !== '通用' && normalize(products).includes(product) ? 1 : 0);
    ranked.push({ entry, score });
  }
  return ranked.sort((a,b) => b.score - a.score || b.entry.id - a.entry.id).slice(0, 4).map(r => r.entry);
}

export function createKnowledge(db,learning) {
  function list(user, query) {
    reader(user);
    const manage = has(user, 'serviceKnowledge');
    const enabled = !manage || query.get('enabled') === '1' ? 'k.enabled=1' :
      query.get('enabled') === '0' ? 'k.enabled=0' : '1=1';
    const product = clean(query.get('product'), 80, '分类', false);
    const text = clean(query.get('q'), 160, '关键词', false);
    const from = `FROM service_knowledge k WHERE ${enabled}
      AND (?='' OR k.product=?) AND instr(lower(k.title||' '||k.product||' '||k.keywords||' '||k.question||' '||k.answer),lower(?))>0`;
    const values = [product,product,text];
    const total = db.get('SELECT count(*) AS n ' + from, ...values).n;
    const limit = 15;
    const page = Math.min(pageOf(query), Math.max(1, Math.ceil(total / limit)));
    const actors = manage ? `,(SELECT coalesce(display_name,name) FROM employees WHERE id=k.created_by) AS creator,
      (SELECT coalesce(display_name,name) FROM employees WHERE id=k.updated_by) AS editor` : '';
    const items = db.all(`SELECT ${columns} ${actors} ${from} ORDER BY k.enabled DESC,k.updated_at DESC,k.id DESC LIMIT ? OFFSET ?`,
      ...values, limit, (page-1)*limit);
    for (const row of items) {
      const key = originalKey(row);
      if (row.library_key) {
        if (key) row.origin = library.get(key).origin;
        if (manage) {
          row.creator = '系统导入';
          if (row.revision === 1) row.editor = row.creator;
        }
      }
    }
    const products = db.all(`SELECT DISTINCT product FROM service_knowledge k WHERE ${manage ? '1=1' : 'k.enabled=1'} ORDER BY product`)
      .map(r => r.product);
    const used = manage ? templates.flatMap(({ title }, i) =>
      db.get('SELECT 1 FROM service_knowledge WHERE title=?', title) ? [i] : []) : undefined;
    return { items, products, total, page, limit, used };
  }
  function save(user, input, id = null) {
    requireRight(user, 'serviceKnowledge');
    return db.transaction(() => saveVersion(user, input, id));
  }
  function enableTemplates(user, input) {
    requireRight(user, 'serviceKnowledge');
    const choices = input.entries;
    assert(Array.isArray(choices) && choices.length && choices.length <= templates.length, 400, '请选择已核对的模板');
    return db.transaction(() => {
      let added = 0;
      for (const row of choices) {
        const template = templates.find(t => row && Object.keys(fields).every(key => t[key] === row[key]));
        assert(template, 409, '模板内容已更新，请刷新后重新核对');
        if (db.get('SELECT 1 FROM service_knowledge WHERE title=?', template.title)) continue;
        saveVersion(user, { ...template, enabled: true }, null);
        added++;
      }
      return { added };
    });
  }
  function saveVersion(user, input, id, system = {}) {
    const current = id && db.get('SELECT * FROM service_knowledge WHERE id=?', positiveId(id));
    if (id) {
      assert(current, 404, '知识条目不存在');
      requireRevision(current, input.revision);
    }
    assert(typeof input.enabled === 'boolean', 400, '请选择启停状态');
    const data = { ...current, ...input };
    const values = Object.fromEntries(Object.entries(fields).map(([k,[max,label]]) =>
      [k, clean(data[k], max, label, k !== 'keywords')]));
    const time = now();
    const revision = id ? current.revision + 1 : 1;
    const args = [...Object.values(values), Number(input.enabled), user.id, time, revision];
    if (id) {
      db.run(`UPDATE service_knowledge SET title=?,question=?,answer=?,limits=?,product=?,keywords=?,enabled=?,
        updated_by=?,updated_at=?,revision=? WHERE id=?`, ...args, id);
    } else {
      id = db.run(`INSERT INTO service_knowledge (title,question,answer,limits,product,keywords,enabled,
        updated_by,updated_at,revision,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        ...args, user.id, time).lastInsertRowid;
    }
    db.run(`INSERT INTO service_knowledge_history(knowledge_id,revision,actor,created_at,snapshot) VALUES(?,?,?,?,?)`,
      id, revision, user.id, time, JSON.stringify({ ...values, enabled: input.enabled, ...system }));
    return { id, revision };
  }
  // 部署工具专用，不经 HTTP 暴露。历史快照记录导入批次，后续编辑保留其本人的署名。
  function installLibrary(user, rollback = false) {
    requireRight(user, 'serviceKnowledge');
    assert(user.active && user.roles.includes('admin'), 403, '需指定在职超管负责此次导入');
    return db.transaction(() => {
      const result = { added:0, disabled:0, preserved:0 };
      if (rollback) {
        const originals = db.all(`SELECT ${columns} FROM service_knowledge k
          JOIN service_knowledge_history s ON s.knowledge_id=k.id AND s.revision=1
          WHERE json_extract(s.snapshot,'$.batch')=?`, batch);
        for (const row of originals) {
          if (row.revision !== 1 || !row.enabled || !originalKey(row)) { result.preserved++; continue; }
          saveVersion(user, { revision:1,enabled:false }, row.id, { rollback:batch });
          result.disabled++;
        }
      } else {
        const saved = db.run('INSERT OR IGNORE INTO service_migrations(name,applied_at) VALUES (?,?)', batch, now());
        if (!saved.changes) return { ...result, preserved:library.size };
        for (const [key, row] of library) {
          if (db.get('SELECT 1 FROM service_knowledge WHERE title=?', row.title)) { result.preserved++; continue; }
          saveVersion(user, { ...row,enabled:true }, null, { libraryKey:key, batch, origin:row.origin });
          result.added++;
        }
      }
      return result;
    });
  }
  function history(user, id, query) {
    requireRight(user, 'serviceKnowledge');
    const limit = 10, page = pageOf(query);
    const rows = db.all(`SELECT h.revision,h.created_at,coalesce(e.display_name,e.name) AS actor,h.snapshot
      FROM service_knowledge_history h JOIN employees e ON e.id=h.actor WHERE knowledge_id=?
      ORDER BY revision DESC LIMIT ? OFFSET ?`, positiveId(id), limit, (page-1)*limit);
    return { items: rows.map(r => {
      const snapshot = JSON.parse(r.snapshot);
      const actor = snapshot.batch ? '系统导入' : snapshot.rollback ? '系统停用' : r.actor;
      return { ...r, actor, snapshot };
    }), page,
      more: (rows.at(-1)?.revision ?? 0) > 1 };
  }
  function lookup(user, message, products = '', language, alternate, personal=false) {
    requireRight(user, 'serviceAI');
    const question = clean(message, 5000, '客户问题');
    const rows = db.all('SELECT ' + columns + ' FROM service_knowledge k WHERE k.enabled=1');
    const ready = new Map(), other = [];
    for (const row of rows) {
      const key = originalKey(row);
      if (key) ready.set(key,row);
      else other.push(row);
    }
    let facts = classify(question);
    if (facts.topic === 'internal') return { sources:[], restricted:true };
    if (ready.size && ['','quote','route','special','customs','delivery'].includes(facts.topic)) {
      const name = catalogHint(db,user,question);
      if (name) facts = classify(question,name);
    }
    const custom = rankKnowledge(question,other,products);
    const primary = ready.has(facts.topic);
    const matched = primary ? facts.keys.map(k=>ready.get(k)).filter(Boolean) : [];
    // 对相同问题有人工编辑的条目时不套用预置回答，保留原有引用与生成流程。
    const revised = custom.some(r => facts.keys.includes(r.library_key) || normalize(r.question) === normalize(question));
    const guide = language && primary && !revised ? composeReply(facts,matched,language,alternate,
      personal && !alternate ? learning?.preference(user,facts.topic,language) : undefined) : undefined;
    const sources = (revised ? [...custom, ...matched] : [...matched, ...custom]).slice(0,4);
    return { sources, guide };
  }
  function match(user, message, products = '') {
    return lookup(user,message,products).sources;
  }
  function reference(user, id, revision) {
    reader(user);
    const row = db.get('SELECT answer,revision FROM service_knowledge WHERE id=? AND enabled=1', positiveId(id));
    assert(row?.revision === revision && Number.isSafeInteger(revision), 409, '参考知识已停用或更新，请刷新后重新核对');
    return { answer: row.answer };
  }
  function current(sources) {
    return sources.every(({ id, revision }) =>
      db.get('SELECT 1 FROM service_knowledge WHERE id=? AND revision=? AND enabled=1', id, revision));
  }
  return { list, save, enableTemplates, history, match, lookup, reference, current, installLibrary };
}
