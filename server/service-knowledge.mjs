import { templates } from '../public/service-templates.js';
import { assert, clean } from './domain.mjs';
import { hasPermission as has } from './permissions.mjs';
import { now } from './store.mjs';
import { pageOf, positiveId, requireRevision, requireRight } from './service-clients.mjs';

const fields = { title: [120, '标题'], question: [1000, '常见问题'], answer: [3000, '推荐回复'],
  limits: [1000, '适用条件与核实边界'], product: [80, '分类'], keywords: [500, '关键词'] };
const normalize = s => s.normalize('NFKC').toLowerCase().trim();
const keywords = s => normalize(s).split(/[\s,;、|]+/).filter(Boolean).slice(0, 60);
const reader = user => assert(has(user, 'serviceAI') || has(user, 'serviceKnowledge'), 403, '没有客服知识库权限');
const columns = 'k.id,k.title,k.question,k.answer,k.limits,k.product,k.keywords,k.enabled,k.updated_at,k.revision';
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
    const hits = keywords(entry.keywords).filter(s => s.length > 1 && question.includes(s));
    const pairs = [...terms(text)].filter(t => tokens.has(t));
    const product = normalize(entry.product);
    const relevant = product !== '通用' && product.length >= 2 && question.includes(product);
    if (!hits.length && pairs.length < 2 && !relevant && (question.length < 2 || !text.includes(question))) continue;
    const score = hits.length * 8 + pairs.length + (relevant ? 5 : 0) +
      (product !== '通用' && normalize(products).includes(product) ? 1 : 0);
    ranked.push({ entry, score });
  }
  return ranked.sort((a,b) => b.score - a.score || b.entry.id - a.entry.id).slice(0, 4).map(r => r.entry);
}

export function createKnowledge(db) {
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
  function saveVersion(user, input, id) {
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
      id, revision, user.id, time, JSON.stringify({ ...values, enabled: input.enabled }));
    return { id, revision };
  }
  function history(user, id, query) {
    requireRight(user, 'serviceKnowledge');
    const limit = 10, page = pageOf(query);
    const rows = db.all(`SELECT h.revision,h.created_at,coalesce(e.display_name,e.name) AS actor,h.snapshot
      FROM service_knowledge_history h JOIN employees e ON e.id=h.actor WHERE knowledge_id=?
      ORDER BY revision DESC LIMIT ? OFFSET ?`, positiveId(id), limit, (page-1)*limit);
    return { items: rows.map(r => ({ ...r, snapshot: JSON.parse(r.snapshot) })), page,
      more: (rows.at(-1)?.revision ?? 0) > 1 };
  }
  function match(user, message, products = '') {
    requireRight(user, 'serviceAI');
    return rankKnowledge(clean(message, 5000, '客户问题'),
      db.all('SELECT ' + columns + ' FROM service_knowledge k WHERE k.enabled=1'), products);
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
  return { list, save, enableTemplates, history, match, reference, current };
}
