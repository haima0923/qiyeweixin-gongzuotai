import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

const [databasePath, sourcePath, backupPath, ...extra] = process.argv.slice(2);
assert(databasePath && sourcePath && !extra.length,
  '用法：node deploy/import-morocco-quote-photos.mjs <数据库> <quotes.json> [备份文件路径]');
assert(existsSync(databasePath), '找不到目标数据库');
process.umask(0o077);

const { knowledge_quotes: quotes, image_export: summary } = JSON.parse(readFileSync(sourcePath, 'utf8'));
assert(Array.isArray(quotes) && quotes.length === summary?.source_quotes && summary.missing_image_links === 0,
  '补图清单不完整');
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const jpgSignature = Buffer.from('ffd8ff', 'hex');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceIds = new Set();
const photos = quotes.flatMap(({ product_images: images, ...quote }) => {
  assert(typeof quote.id === 'string' && quote.id && !sourceIds.has(quote.id), '报价编号为空或重复');
  sourceIds.add(quote.id);
  assert(Array.isArray(images) && images.length <= 1, '每条历史报价最多关联一张补图');
  if (!images.length) return [];
  const [image] = images;
  assert(image.quote_id === quote.id && image.link_state === 'confirmed' &&
    quote.links.some(link => link.inquiry_id === image.inquiry_id && link.state === 'confirmed'), '补图未关联到已确认的报价');
  assert(/^[a-f0-9]{64}$/.test(image.sha256), '图片校验码无效');
  assert(image.mime === 'image/png' || image.mime === 'image/jpeg', '补图格式不受支持');
  const png = image.mime === 'image/png';
  assert.equal(image.file, 'images/' + image.sha256 + (png ? '.png' : '.jpg'), '补图路径不符');
  const bytes = readFileSync(join(dirname(sourcePath), image.file));
  const signature = png ? pngSignature : jpgSignature;
  assert(bytes.length <= 8 * 1024 * 1024 && bytes.subarray(0, signature.length).equals(signature) &&
    hash(bytes) === image.sha256, '图片内容校验失败');
  return [{ quote, type: image.mime, sha256: image.sha256, bytes }];
});
assert(photos.length > 0 && photos.length === summary.quotes_with_images && photos.length === summary.quote_image_links &&
  new Set(photos.map(photo => photo.sha256)).size === summary.image_files, '图片数量与清单不符');

const db = new DatabaseSync(databasePath);
try {
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const records = db.prepare(`SELECT q.id,q.source_json,p.type,p.sha256
    FROM morocco_quotes q LEFT JOIN morocco_quote_photos p ON p.quote_id = q.id
    WHERE q.source_id = ? AND q.deleted_batch_id IS NULL`);
  const insert = db.prepare('INSERT INTO morocco_quote_photos (quote_id,type,sha256,bytes) VALUES (?,?,?,?)');
  const saved = db.prepare('SELECT bytes FROM morocco_quote_photos WHERE quote_id = ?');
  if (backupPath) {
    assert(!existsSync(backupPath), '备份路径已存在');
    await backup(db, backupPath);
  }
  db.exec('BEGIN IMMEDIATE');
  let added = 0;
  for (const { quote, type, sha256, bytes } of photos) {
    const row = records.get(quote.id);
    assert(row, '找不到已导入的有效历史报价：' + quote.id);
    assert.deepEqual(quote, JSON.parse(row.source_json), '补图对应的报价信息与原记录不同');
    if (row.sha256 !== null) {
      assert(row.type === type && row.sha256 === sha256 && hash(saved.get(row.id).bytes) === sha256,
        '历史报价已有不同的照片，补图已中止');
    } else {
      insert.run(row.id, type, sha256, bytes);
      added++;
    }
    assert(hash(saved.get(row.id).bytes) === sha256, '保存后的图片校验失败');
  }
  assert.equal(db.prepare('PRAGMA foreign_key_check(morocco_quote_photos)').get(), undefined);
  db.exec(backupPath ? 'COMMIT' : 'ROLLBACK');
  console.log(JSON.stringify({ mode: backupPath ? 'imported' : 'dry-run',
    quotes: quotes.length, matchedPhotos: photos.length, added, existing: photos.length - added }));
} finally {
  if (db.isTransaction) db.exec('ROLLBACK');
  db.close();
}
