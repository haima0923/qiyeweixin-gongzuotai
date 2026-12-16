import { strict as assert } from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync, backup } from 'node:sqlite';
import { moroccoQuoteRedactor } from '../server/customer-privacy.mjs';
import { guessCategory } from '../server/store.mjs';

const [databasePath, sourcePath, backupPath, ...extra] = process.argv.slice(2);
assert(databasePath && sourcePath && !extra.length,
  '用法：node deploy/import-morocco-quotes.mjs <数据库> <quotes.json> [备份文件路径]');
assert(existsSync(databasePath), '找不到目标数据库');
process.umask(0o077);

const source = JSON.parse(readFileSync(sourcePath, 'utf8'));
const { manifest, customer_quotes: customers, knowledge_quotes: quotes, other_knowledge_links: unlinked } = source;
assert(Array.isArray(quotes) && quotes.length && quotes.length === manifest?.knowledge_quotes, '报价数量与清单不符');
assert(Array.isArray(customers) && customers.length === 0 && manifest?.customer_quotes === 0, '此导入仅支持历史资料报价');
assert(Array.isArray(unlinked) && unlinked.every(link => link.offer_index === null), '存在未能关联的报价');

const keys = new Set();
const rows = quotes.map(quote => {
  const textFields = ['id', 'product', 'price', 'terms', 'sender', 'group_name', 'quote_date', 'quote_time', 'original'];
  assert(quote && textFields.every(field => typeof quote[field] === 'string'), '报价字段格式错误');
  assert(quote.id.trim() && quote.product.trim() && quote.price.trim() && !keys.has(quote.id), '报价缺少必填字段或编号重复');
  keys.add(quote.id);
  assert(Array.isArray(quote.links) && quote.links.length <= 1, '关联询价格式错误');
  const link = quote.links[0];
  if (link) {
    const inquiry = link.inquiry_message;
    assert(typeof link.inquiry_product === 'string' && typeof link.inquiry_specs === 'string' &&
      ['confirmed', 'needs_review'].includes(link.state) && inquiry &&
      ['sender', 'original', 'chinese'].every(field => typeof inquiry[field] === 'string'), '关联询价字段格式错误');
  }
  const redact = moroccoQuoteRedactor(quote);
  const product = redact(quote.product);
  const dateText = [quote.quote_date, quote.quote_time].filter(Boolean).join(' ');
  const day = /^\d{4}-\d{2}-\d{2}$/.test(quote.quote_date) ? quote.quote_date : null;
  return [quote.id, product, guessCategory(product), redact(link?.inquiry_product || ''),
    redact(quote.price), dateText, day, redact(quote.terms), JSON.stringify(quote)];
});

const db = new DatabaseSync(databasePath);
try {
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const find = db.prepare('SELECT source_json,deleted_batch_id FROM morocco_quotes WHERE source_id = ?');
  const insert = db.prepare(`INSERT INTO morocco_quotes (source_id,product,category,related_product,price_text,date_text,quote_day,terms,source_json)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  if (backupPath) {
    assert(!existsSync(backupPath), '备份路径已存在');
    await backup(db, backupPath);
  }
  db.exec('BEGIN IMMEDIATE');
  let added = 0;
  let existing = 0;
  let deleted = 0;
  for (const row of rows) {
    const old = find.get(row[0]);
    if (old) {
      assert.equal(old.source_json === row[8], true, '同编号的历史报价内容不同，导入已中止');
      existing++;
      if (old.deleted_batch_id !== null) deleted++;
    } else {
      insert.run(...row);
      added++;
    }
  }
  assert.equal(added + existing, rows.length, '导入数量校验失败');
  assert.equal(db.prepare('PRAGMA foreign_key_check(morocco_quotes)').get(), undefined, '历史报价关联检查失败');
  db.exec(backupPath ? 'COMMIT' : 'ROLLBACK');
  console.log(JSON.stringify({
    mode: backupPath ? 'imported' : 'dry-run',
    quotes: rows.length, added, existing, deleted,
    missingQuoteTime: rows.filter(row => !row[5]).length,
    missingInquiry: quotes.filter(quote => !quote.links.length).length,
    unlinkedInquiryMetadata: unlinked.length,
  }));
} finally {
  if (db.isTransaction) db.exec('ROLLBACK');
  db.close();
}
