import { createServer } from 'node:http';
import { createService, serviceEmployee } from './service.mjs';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { categories, now, openStore, seedDemo, token } from './store.mjs';
import { assert, clean, createDomain, HttpError, legacyNoticeKinds, phoneNumber } from './domain.mjs';
import { customerPhoneRedactor } from './customer-privacy.mjs';
import { createSms, createWeCom, sha256 } from './integrations.mjs';
import { employeeView, hasPermission, permissionGroups, roleSettings, validRolePermissions } from './permissions.mjs';
import { documentContent, documentFile } from './inquiry-documents.mjs';
import { createUploadStore, draftLifetime, filePrefix, fileStream, inquiryTextLimit, readMultipart } from './upload-files.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
if (existsSync(resolve(root, '.env'))) process.loadEnvFile(resolve(root, '.env'));
const env = process.env;
const demo = process.argv.includes('--demo');
const port = Number((demo ? env.DEMO_PORT : env.PORT) || 4317);
const host = demo ? '127.0.0.1' : env.HOST || '127.0.0.1';
const appUrl = demo
  ? env.DEMO_APP_URL?.replace(/\/$/, '') || 'http://127.0.0.1:' + port
  : env.APP_URL?.replace(/\/$/, '');
const secureOrigin = Boolean(appUrl?.startsWith('https://') && new URL(appUrl).origin === appUrl);
if (!demo && (!secureOrigin || !env.APP_KEY || env.APP_KEY.length < 32)) {
  throw new Error('正式环境须配置 HTTPS APP_URL 和至少 32 字符的 APP_KEY。');
}
if (demo && env.DEMO_APP_URL && !secureOrigin) throw new Error('线上测试环境须配置 HTTPS DEMO_APP_URL。');
process.umask(0o077);
const dbPath = demo ? env.DEMO_DB_PATH || 'data/demo.sqlite' : env.DB_PATH || 'data/production.sqlite';
const databasePath = dbPath === ':memory:' ? dbPath : resolve(root, dbPath);
if (demo && databasePath !== ':memory:' && databasePath === resolve(root, env.DB_PATH || 'data/production.sqlite')) {
  throw new Error('演示数据库与生产数据库不得共用路径');
}
const db = openStore(databasePath);
const uploads = createUploadStore(databasePath === ':memory:' ? mkdtempSync(resolve(tmpdir(), 'barsan-uploads-')) : databasePath + '.files');
if (demo) {
  if (db.get("SELECT 1 FROM employees WHERE id NOT LIKE 'demo-%' LIMIT 1") &&
      !db.get("SELECT 1 FROM employees WHERE id='demo-admin' LIMIT 1")) {
    throw new Error('检测到非演示员工，已停止启动演示环境');
  }
  seedDemo(db);
}
const wecom = createWeCom(demo ? {} : env);
const sms = createSms(demo ? {} : env);
const domain = createDomain(db, wecom.enabled);
const appKey = demo ? token() : env.APP_KEY;
const service = createService({ db, domain, demo, env, appKey, appUrl, wecom, rate });
const bootstrapAdmins = (env.WECOM_BOOTSTRAP_ADMINS || '').split(',').map(id => id.trim()).filter(Boolean);
const duration = { employee: 8 * 3600, customer: 30 * 86400 };
const demoIds = ['demo-admin', 'demo-sales', 'demo-quote', 'demo-executive', 'demo-warehouse', 'demo-sales-2'];

const files = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/customer': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/barsan-favicon.png': ['barsan-favicon.png', 'image/png'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/chat.css': ['chat.css','text/css; charset=utf-8'],
  '/chat.js': ['chat.js','text/javascript; charset=utf-8'],
  '/service.css': ['service.css','text/css; charset=utf-8'],
  ...Object.fromEntries(['service','service-composer','service-toolbar','service-templates'].map(name =>
    ['/' + name + '.js', [name + '.js','text/javascript; charset=utf-8']])),
  '/wecom-sdk.js': ['../node_modules/@wecom/jssdk/dist/wecom.prod.js','text/javascript; charset=utf-8'],
  '/cargo-paste.js': ['cargo-paste.js', 'text/javascript; charset=utf-8'],
};
const publicFiles = new Map(Object.entries(files).map(([path, [name, type]]) => [
  path, { type, content: readFileSync(resolve(root, 'public', name)) },
]));

const chatPage = { type:'text/html; charset=utf-8', content:readFileSync(resolve(root,'public','chat.html')) };

function json(res, value, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}
function redirect(res, location) {
  res.writeHead(303, { Location: String(location) });
  res.end();
}
function cookie(req, name) {
  return req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1) || '';
}
function setCookie(res, name, value, seconds) {
  const header = name + '=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + seconds + (secureOrigin ? '; Secure' : '');
  res.appendHeader('Set-Cookie', header);
}
function startSession(req, res, kind, subject) {
  const session = token();
  db.transaction(() => {
    const old = cookie(req, 'bs_' + kind);
    if (old) db.run('DELETE FROM sessions WHERE token = ? AND kind = ?', sha256(old), kind);
    db.run('INSERT INTO sessions (token,kind,subject,expires) VALUES (?,?,?,?)',
      sha256(session), kind, subject, Date.now() + duration[kind] * 1000);
  });
  setCookie(res, 'bs_' + kind, session, duration[kind]);
}
function session(req, kind) {
  const value = cookie(req, 'bs_' + kind);
  if (!value) return null;
  return db.get('SELECT subject FROM sessions WHERE token = ? AND kind = ? AND expires > ?',
    sha256(value), kind, Date.now())?.subject || null;
}
function currentEmployee(req) {
  const id = session(req, 'employee');
  const employee = id && db.get('SELECT * FROM employees WHERE id = ? AND active = 1', id);
  return employee ? serviceEmployee(employeeView(employee, roleSettings(db)), service.mode) : null;
}
function requireEmployee(req, permission) {
  const employee = currentEmployee(req);
  assert(employee, 401, '请先登录员工工作台');
  assert(!permission || hasPermission(employee, permission), 403, '当前员工没有该操作权限');
  return employee;
}
function requireCustomer(req) {
  const phone = session(req, 'customer');
  assert(phone, 401, '请先使用手机号登录');
  return phone;
}
function ipAddress(req) {
  const name = demo ? '' : env.CLIENT_IP_HEADER?.trim().toLowerCase();
  return (name && req.headers[name]?.split(',')[0]?.trim()) || req.socket.remoteAddress || 'unknown';
}
function rate(key, limit, seconds) {
  let number;
  db.transaction(() => {
    const timestamp = Date.now();
    const current = db.get('SELECT count,expires FROM rate_limits WHERE key = ?', key);
    number = current?.expires > timestamp ? current.count + 1 : 1;
    if (number <= limit) {
      db.run(`INSERT INTO rate_limits (key,count,expires) VALUES (?,?,?)
        ON CONFLICT(key) DO UPDATE SET count = excluded.count, expires = excluded.expires`,
      key, number, number === 1 ? timestamp + seconds * 1000 : current.expires);
    }
  });
  assert(number <= limit, 429, '操作过于频繁，请稍后再试');
}
async function readBody(req, limit, message) {
  let size = 0;
  const chunks = [];
  if (Number(req.headers['content-length']) > limit) {
    req.resume();
    throw new HttpError(413, message);
  }
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      throw new HttpError(413, message);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseObject(value) {
  try {
    const object = JSON.parse(value);
    assert(object && typeof object === 'object' && !Array.isArray(object), 400, '请求内容无效');
    return object;
  } catch {
    throw new HttpError(400, '请求内容无效');
  }
}

async function body(req) {
  assert(req.headers['content-type']?.split(';')[0] === 'application/json', 415, '请求必须使用 JSON');
  return parseObject((await readBody(req, 100000, '提交内容过大')).toString());
}

const photoExtensions = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'image/heic': 'heic', 'image/heif': 'heif',
};
const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex');

function photoType(bytes) {
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(pngHeader)) return 'image/png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.length >= 16 && bytes.toString('ascii', 4, 8) === 'ftyp') {
    const brands = [bytes.toString('ascii', 8, 12)];
    const end = Math.min(bytes.readUInt32BE(0), bytes.length, 128);
    for (let offset = 16; offset + 4 <= end; offset += 4) brands.push(bytes.toString('ascii', offset, offset + 4));
    if (brands.some(brand => ['heic', 'heix', 'hevc', 'hevx'].includes(brand))) return 'image/heic';
    if (brands[0] === 'mif1') return 'image/heif';
  }
  return null;
}

async function multipart(req, limits) {
  const type = req.headers['content-type'];
  assert(type?.split(';')[0] === 'multipart/form-data', 415, '请使用文件上传表单');
  try { return await readMultipart(req, uploads, key => req.uploads.add(key), limits); }
  catch (error) {
    if (error.status === 400) throw new HttpError(400, error.message);
    throw error;
  }
}

async function checkedDocument(file, productList = false) {
  try { return await documentFile(file, productList); }
  catch (error) {
    if (error.code === 'ENOSPC') throw error;
    const message = /^[\u3400-\u9fff]/u.test(error.message) ? error.message : '无法读取该文件，请重新保存后上传';
    throw new HttpError(400, message);
  }
}

async function readDocumentContent(file, savePhoto) {
  try {
    const path = file.key ? uploads.pathFor('blobs', file.key) : file.path;
    return await documentContent({ ...file, path }, savePhoto);
  } catch (error) {
    if (error.code === 'ENOSPC') throw error;
    throw new HttpError(422, '无法识别文件内容，可以上传原件供人工核对');
  }
}

function draftSignature(employee, key, expires) {
  return createHmac('sha256', appKey).update(JSON.stringify(['inquiry-photo', employee.id, key, expires])).digest('base64url');
}

function draftKey(employee, value) {
  const match = typeof value === 'string' && /^([0-9a-f-]{36})\.(\d{13})\.([\w-]{43})$/.exec(value);
  assert(match, 404, '配图不存在或已经失效，请重新识别');
  const [, key, expires, signature] = match;
  assert(Number(expires) > Date.now() && timingSafeEqual(Buffer.from(signature), Buffer.from(draftSignature(employee, key, expires))),
    404, '配图不存在或已经失效，请重新识别');
  return key;
}

async function saveRecognizedPhoto(employee, stream, draftKeys) {
  const file = await uploads.write(stream, 'drafts', key => draftKeys.add(key));
  const type = photoType(await filePrefix(file.path));
  if (!type) {
    await uploads.remove('drafts', file.key);
    draftKeys.delete(file.key);
    return null;
  }
  const expires = String(Date.now() + draftLifetime);
  return { token: [file.key, expires, draftSignature(employee, file.key, expires)].join('.'), type };
}

async function inquiryBody(req, employee) {
  const form = await multipart(req, { files: 35, fields: 1, fieldSize: inquiryTextLimit });
  const metadata = form.text('inquiry');
  assert(typeof metadata === 'string', 400, '询价资料无效');
  const input = parseObject(metadata);
  assert(Array.isArray(input.items) && input.items.length >= 1 && input.items.length <= 30, 400, '每次可提交 1 至 30 个产品');
  const attachments = await form.files('attachment');
  assert(attachments.length <= 5, 400, '每次最多可上传 5 份附件');
  const documents = [];
  for (const attachment of attachments) documents.push(await checkedDocument(attachment));
  const photos = [];
  for (const [index, item] of input.items.entries()) {
    const skuPhotos = [];
    const file = await form.file('photo_' + index);
    if (file) {
      assert(file.size, 400, '第 ' + (index + 1) + ' 项货物的照片为空');
      const type = photoType(await filePrefix(file.path));
      assert(type, 400, '货物照片须为 JPG、PNG、WebP 或 HEIC/HEIF 格式');
      skuPhotos.push({ type, key: file.key });
    }
    const tokens = item?.photo_tokens ?? [];
    assert(Array.isArray(tokens), 400, '配图资料无效，请重新识别');
    for (const value of new Set(tokens)) {
      const draft = draftKey(employee, value);
      const prefix = await filePrefix(uploads.pathFor('drafts', draft)).catch(error => {
        if (error.code === 'ENOENT') throw new HttpError(404, '配图已失效，请重新识别');
        throw error;
      });
      const type = photoType(prefix);
      assert(type, 400, '配图资料无效，请重新识别');
      const key = await uploads.reuseDraft(draft, key => req.uploads.add(key));
      skuPhotos.push({ type, key });
    }
    photos.push(skuPhotos);
  }
  return { input, photos, documents };
}

function bannerMetadata(admin = false) {
  const record = db.get(`SELECT title,message,image_type IS NOT NULL AS has_image,published,revision
    FROM customer_banner WHERE id = 1` + (admin ? '' : ' AND published = 1'));
  if (!record) return null;
  const { title, message, has_image, revision, published } = record;
  const path = admin ? '/api/admin/banner/image' : '/api/customer/banner/image';
  const content = { title, message, image: has_image ? path + '?v=' + revision : null };
  return admin ? { ...content, published: Boolean(published), revision } : content;
}

async function bannerBody(req) {
  const form = await multipart(req, { files: 1, fields: 5 });
  const action = form.text('action');
  assert(action === 'publish' || action === 'hide', 400, '请选择发布或下架');
  const revision = form.text('revision');
  assert(typeof revision === 'string' && /^\d{1,12}$/.test(revision), 400, '请重新打开活动横幅页面');
  if (action === 'hide') return { action, revision: Number(revision) };
  const file = await form.file('image');
  let image = null;
  if (file != null) {
    assert(file.size > 0, 400, '请选择有效的活动图片');
    const imageType = photoType(await filePrefix(file.path));
    assert(['image/jpeg', 'image/png', 'image/webp'].includes(imageType), 400, '活动图片须为 JPG、PNG 或 WebP');
    image = { type: imageType, key: file.key };
  }
  return { action, revision: Number(revision), image, removeImage: form.text('remove_image') === '1',
    title: clean(form.text('title'), 60, '活动标题'), message: clean(form.text('message'), 180, '活动说明', false) };
}

function updateBanner(input) {
  return db.transaction(() => {
    const existing = db.get('SELECT revision,image_type,image,file_key FROM customer_banner WHERE id = 1');
    assert((existing?.revision ?? 0) === input.revision, 409, '横幅已被更新，请刷新后重试');
    if (input.action === 'hide') {
      db.run('UPDATE customer_banner SET published = 0, revision = revision + 1 WHERE id = 1');
    } else {
      const type = input.image?.type ?? (!input.removeImage ? existing?.image_type : null) ?? null;
      const bytes = input.image ? Buffer.alloc(0) : (!input.removeImage ? existing?.image ?? null : null);
      const key = input.image?.key ?? (!input.removeImage ? existing?.file_key ?? null : null);
      db.run(`INSERT INTO customer_banner (id,title,message,image_type,image,file_key,published,revision) VALUES (1,?,?,?,?,?,1,?)
        ON CONFLICT(id) DO UPDATE SET title = excluded.title, message = excluded.message, image_type = excluded.image_type,
        image = excluded.image, file_key = excluded.file_key, published = 1, revision = excluded.revision`,
      input.title, input.message, type, bytes, key, input.revision + 1);
    }
    return bannerMetadata(true);
  });
}

function addEmployee(id, name, initialRoles = ['sales']) {
  db.run(`INSERT INTO employees (id,name,roles,created_at) VALUES (?,?,?,?)
    ON CONFLICT(id) DO NOTHING`, id, name, JSON.stringify(initialRoles), now());
  return db.get('SELECT * FROM employees WHERE id = ?', id);
}

async function oauth(req, res, url) {
  assert(wecom.enabled, 503, '企业微信登录尚未配置');
  if (url.pathname === '/auth/wecom') {
    const state = sha256(token());
    const review = url.searchParams.get('review') || '';
    const item = url.searchParams.get('item') || '';
    const client = url.searchParams.get('client') || '';
    const next = /^\d{1,12}$/.test(review) ? 'review=' + review : /^\d{1,12}$/.test(item) ? 'item=' + item :
      /^\d{1,12}$/.test(client) ? 'client=' + client : url.searchParams.get('toolbar') === '1' ? 'toolbar=1' :
      url.searchParams.get('assistant') === '1' ? 'assistant=1' : '';
    const signedState = state + (next ? '.' + next : '');
    db.run('INSERT INTO oauth_states (token,expires) VALUES (?,?)', sha256(signedState), Date.now() + 300000);
    setCookie(res, 'bs_oauth', signedState, 300);
    return redirect(res, wecom.authorize(state, appUrl + '/auth/wecom/callback'));
  }

  const signedState = cookie(req, 'bs_oauth');
  const [state, next] = signedState.split('.');
  const code = url.searchParams.get('code');
  setCookie(res, 'bs_oauth', '', 0);
  if (!state || state !== url.searchParams.get('state') || !code) return redirect(res, '/?login=expired');
  const consumed = db.run('DELETE FROM oauth_states WHERE token = ? AND expires > ?', sha256(signedState), Date.now());
  if (!consumed.changes) return redirect(res, '/?login=expired');
  try {
    const id = await wecom.identify(code);
    if (!id) return redirect(res, '/?login=member');
    let employee = db.get('SELECT * FROM employees WHERE id = ?', id);
    // 部门可见的聊天工具栏不能为未参与试用的成员创建账号或授予新会话。
    if (next === 'toolbar=1') {
      const staff = employee?.active && serviceEmployee(employeeView(employee, roleSettings(db)), service.mode);
      if (!staff || !hasPermission(staff,'serviceAI') ||
          !(hasPermission(staff,'serviceOwn') || hasPermission(staff,'serviceAll'))) {
        return redirect(res, '/?login=toolbar');
      }
    }
    if (!employee) {
      const member = await wecom.member(id).catch(() => null);
      employee = addEmployee(id, member?.name || id, bootstrapAdmins.includes(id) ? ['sales', 'admin'] : ['sales']);
    }
    if (!employee.active) return redirect(res, '/?login=inactive');
    startSession(req, res, 'employee', id);
    const destination = /^\d{1,12}$/.test(next || '') ? 'item=' + next : next;
    return redirect(res, /^(?:(?:review|item|client)=\d{1,12}|(?:toolbar|assistant)=1)$/.test(destination || '') ? '/?' + destination : '/');
  } catch (error) {
    console.error('企微登录失败', error.message);
    return redirect(res, '/?login=failed');
  }
}

const digestCode = (phone, code) => createHmac('sha256', appKey).update(phone + '|' + code).digest('hex');

async function issueCode(req, input) {
  assert(demo || sms.enabled, 503, '短信服务尚未配置');
  const phone = phoneNumber(input.phone);
  if (demo) assert(phone === '+8613800000000', 400, '演示请使用手机号 13800000000');
  else assert(sms.supportsRegion(phone), 400, '暂未开通该地区短信验证');
  assert(!sms.requiresCarrierConsent || input.carrierConsent === true, 400, '请先同意通过阿里云核对手机号运营商');
  rate('sms-send-ip:' + ipAddress(req), 20, 3600);
  rate('sms-send-phone:' + phone, 5, 3600);
  if (sms.requiresCarrierConsent) {
    let supported;
    try {
      supported = await sms.canSendTo(phone);
    } catch (error) {
      console.error('短信运营商查询失败', error.message);
      throw new HttpError(502, '暂时无法核对运营商，请稍后重试');
    }
    assert(supported, 400, '该手机号暂不支持短信登录，请使用已开放运营商的手机号');
  }
  const code = demo ? '246810' : String(randomInt(100000, 1000000));
  const timestamp = Date.now();
  const digest = digestCode(phone, code);
  db.transaction(() => {
    const last = db.get('SELECT sent_at FROM sms_challenges WHERE phone = ?', phone);
    assert(demo || !last || timestamp - last.sent_at >= 60000, 429, '请等待 60 秒再重新发送');
    db.run(`INSERT INTO sms_challenges (phone,digest,expires,sent_at,attempts) VALUES (?,?,?,?,0)
      ON CONFLICT(phone) DO UPDATE SET digest = excluded.digest, expires = excluded.expires, sent_at = excluded.sent_at, attempts = 0`,
    phone, digest, timestamp + 300000, timestamp);
  });
  if (!demo) {
    try {
      await sms.send(phone, code);
    } catch (error) {
      db.run('DELETE FROM sms_challenges WHERE phone = ? AND digest = ?', phone, digest);
      console.error('短信发送失败', error.message);
      throw new HttpError(502, '短信发送失败，请稍后重试');
    }
  }
  return { ok: true };
}

function verifyCode(req, res, input) {
  const phone = phoneNumber(input.phone);
  const code = clean(input.code, 6, '验证码');
  assert(/^\d{6}$/.test(code), 400, '请输入 6 位验证码');
  rate('sms-verify-ip:' + ipAddress(req), 60, 3600);
  rate('sms-verify-phone:' + phone, 20, 3600);
  const verified = db.transaction(() => {
    const challenge = db.get('SELECT * FROM sms_challenges WHERE phone = ?', phone);
    if (!challenge || challenge.expires <= Date.now() || challenge.attempts >= 5) return false;
    const matches = timingSafeEqual(Buffer.from(challenge.digest, 'hex'), Buffer.from(digestCode(phone, code), 'hex'));
    if (!matches) {
      db.run('UPDATE sms_challenges SET attempts = attempts + 1 WHERE phone = ?', phone);
      return false;
    }
    db.run('UPDATE sms_challenges SET expires = 0 WHERE phone = ?', phone);
    db.run('INSERT OR IGNORE INTO customers (phone,created_at) VALUES (?,?)', phone, now());
    return true;
  });
  assert(verified, 400, '验证码错误或已失效，请重新获取');
  startSession(req, res, 'customer', phone);
  return { ok: true };
}

function noticeView({ customer_phone, ...notice }) {
  return { ...notice, body: customerPhoneRedactor(customer_phone)(notice.body) };
}

async function api(req, res, url) {
  const path = url.pathname;
  const method = req.method;
  if (method === 'POST' || method === 'PUT') assert(req.headers.origin === appUrl, 403, '请求来源无效');
  if (method === 'GET' && path === '/api/session') {
    const employee = currentEmployee(req);
    return { employee, demo, wecom: wecom.enabled,
      serviceMode: employee?.permissions.some(key => key.startsWith('service')) ? service.mode : undefined,
      sms: demo || sms.enabled, categories: Object.keys(categories) };
  }
  if (method === 'GET' && path === '/api/customer/session') {
    const phone = session(req, 'customer');
    return { customer: phone ? phone.slice(0, -7) + '••••' + phone.slice(-3) : null,
      demo, sms: demo || sms.enabled, smsCarriers: sms.enabled ? sms.carriers : undefined, banner: phone ? bannerMetadata() : null };
  }
  if (method === 'POST' && path === '/api/demo/login') {
    assert(demo, 404, '此功能仅在本地演示中开放');
    const { id } = await body(req);
    assert(demoIds.includes(id), 400, '请选择演示身份');
    assert(db.get('SELECT 1 FROM employees WHERE id = ? AND active = 1', id), 403, '该演示员工已停用');
    startSession(req, res, 'employee', id);
    return { ok: true };
  }
  if (method === 'POST' && path === '/api/logout') {
    const { kind } = await body(req);
    assert(kind === 'employee' || kind === 'customer', 400, '会话无效');
    const value = cookie(req, 'bs_' + kind);
    if (value) db.run('DELETE FROM sessions WHERE token = ? AND kind = ?', sha256(value), kind);
    setCookie(res, 'bs_' + kind, '', 0);
    return { ok: true };
  }
  if (path === '/api/customer/code' && method === 'POST') return issueCode(req, await body(req));
  if (path === '/api/customer/verify' && method === 'POST') return verifyCode(req, res, await body(req));
  if (path === '/api/customer/orders' && method === 'GET') return domain.verifiedCustomerOrders(requireCustomer(req));
  if (path === '/api/customer/tracking' && method === 'POST') {
    const phone = requireCustomer(req);
    rate('tracking:' + ipAddress(req), 30, 60);
    rate('tracking-phone:' + phone, 30, 60);
    const input = await body(req);
    const number = clean(input.tracking, 40, '物流单号').toUpperCase();
    assert(/^BS-[A-Z0-9]{12,32}$/.test(number), 400, '请输入有效的巴森物流单号');
    return domain.tracking(number, phone);
  }
  if (path.startsWith('/api/service/')) {
    return service.api(method, url, () => requireEmployee(req), () => body(req), sha256(cookie(req,'bs_employee')));
  }
  if (path === '/api/dashboard' && method === 'GET') {
    const user = requireEmployee(req);
    const dashboard = domain.dashboard(user);
    try { dashboard.service = service.summary(user); }
    catch { console.error('暂时无法加载跟进统计'); }
    return dashboard;
  }
  if (path === '/api/me/performance' && method === 'GET') return domain.personalPerformance(requireEmployee(req), url.searchParams);
  if (path === '/api/management/stats' && method === 'GET') return domain.managementDashboard(requireEmployee(req), url.searchParams);
  if (method === 'POST' && ['/api/employee/customers/search', '/api/employee/customers/detail'].includes(path)) {
    requireEmployee(req, 'viewCustomerDetails');
    const input = await body(req);
    const employee = requireEmployee(req, 'viewCustomerDetails');
    return path.endsWith('/search') ? domain.customers(employee, input) : domain.customerDetail(employee, input);
  }
  if (path === '/api/records' && method === 'GET') return domain.list(requireEmployee(req), url.searchParams);
  if (path === '/api/admin/quote-deletions' && method === 'GET') {
    return domain.quoteDeletionLog(requireEmployee(req), url.searchParams);
  }
  if (path === '/api/admin/quote-deletions' && method === 'POST') {
    requireEmployee(req, 'deleteQuotes');
    const input = await body(req);
    return domain.deleteQuotes(requireEmployee(req), input);
  }
  const libraryPath = path.match(/^\/api\/library\/(-?\d+)$/);
  if (libraryPath && method === 'GET') return domain.libraryDetail(requireEmployee(req), Number(libraryPath[1]));
  if (path === '/api/inquiries' && method === 'POST') {
    const employee = requireEmployee(req, 'createInquiry');
    const { input, photos, documents } = await inquiryBody(req, employee);
    const actor = requireEmployee(req, 'createInquiry');
    const link = input.service_client_id == null ? undefined :
      inquiryId => service.clients.attachInquiry(actor, input.service_client_id, inquiryId);
    const result = domain.submit(actor, input, photos, documents, link);
    for (const file of [...photos.flat(), ...documents]) req.uploads.delete(file.key);
    return result;
  }
  const reviewInquiryPath = path.match(/^\/api\/inquiries\/(\d+)\/review$/);
  if (reviewInquiryPath) {
    const id = Number(reviewInquiryPath[1]);
    if (method === 'GET') return domain.reviewInquiry(requireEmployee(req, 'quoteQueue'), id);
    if (method === 'POST') {
      requireEmployee(req, 'submitQuote');
      const input = await body(req);
      return domain.reviewShipment(requireEmployee(req, 'submitQuote'), id, input);
    }
  }
  if (path === '/api/inquiries/recognize' && method === 'POST') {
    const employee = requireEmployee(req, 'createInquiry');
    rate('document-recognition:' + employee.id, 15, 60);
    const form = await multipart(req, { files: 1, fields: 0 });
    const file = await checkedDocument(await form.file('file'));
    requireEmployee(req, 'createInquiry');
    const draftKeys = new Set();
    try {
      const content = await readDocumentContent(file, stream => saveRecognizedPhoto(employee, stream, draftKeys));
      if (!content) return { items: [], count: 0, complete: true };
      const { items, count, complete, skippedPhotos } = content;
      return { items, count, complete, skippedPhotos };
    } catch (error) {
      await Promise.all([...draftKeys].map(key => uploads.remove('drafts', key)));
      throw error;
    }
  }
  if (path === '/api/notifications' && method === 'GET') {
    const user = requireEmployee(req, 'readNotices');
    const kinds = domain.viewableNoticeKinds(user);
    let follow = { unread: 0, items: [] };
    try { follow = service.notices.inbox(user); }
    catch { console.error('暂时无法加载跟进提醒'); }
    if (!kinds.length) return follow;
    const legacy = Object.entries(legacyNoticeKinds);
    const kindSql = `COALESCE(kind, CASE title ${legacy.map(() => 'WHEN ? THEN ?').join(' ')} ELSE 'general' END)`;
    const scope = ' AND ' + kindSql + ' IN (' + kinds.map(() => '?').join(',') + ')';
    const params = [user.id, ...legacy.flat(), ...kinds];
    const items = db.all(`SELECT n.id,n.item_id,n.title,n.body,n.created_at,n.read_at,n.kind,i.inquiry_id,q.customer_phone
      FROM notifications n JOIN items i ON i.id = n.item_id JOIN inquiries q ON q.id = i.inquiry_id
      WHERE n.recipient = ?${scope} ORDER BY n.id DESC LIMIT 60`, ...params).map(noticeView);
    return {
      unread: follow.unread + db.get('SELECT COUNT(*) AS total FROM notifications WHERE recipient = ? AND read_at IS NULL' + scope, ...params).total,
      items: [...follow.items,...items].sort((a,b) => b.created_at.localeCompare(a.created_at)).slice(0,60),
    };
  }
  if (path === '/api/notifications/read' && method === 'POST') {
    const user = requireEmployee(req, 'markNotices');
    db.run('UPDATE notifications SET read_at = ? WHERE recipient = ? AND read_at IS NULL', now(), user.id);
    service.notices.markRead(user);
    return { ok: true };
  }
  if (path === '/api/employees' && method === 'GET') {
    requireEmployee(req, 'viewEmployees');
    const settings = roleSettings(db);
    return db.all('SELECT * FROM employees ORDER BY active DESC, COALESCE(display_name, name), id').map(row => employeeView(row, settings));
  }
  if (path === '/api/employees/import' && method === 'POST') {
    requireEmployee(req, 'importEmployees');
    const input = await body(req);
    const id = clean(input.id, 128, '企业微信成员 UserID');
    assert(wecom.enabled, 503, '当前环境未配置企微通讯录接口');
    try {
      const member = await wecom.member(id);
      assert(member.id, 404, '该成员不在企微自建应用的可见范围内');
      requireEmployee(req, 'importEmployees');
      db.run('UPDATE employees SET name = ? WHERE id = ?', member.name, member.id);
      return employeeView(addEmployee(member.id, member.name), roleSettings(db));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      console.error('企微成员查询失败', error.message);
      throw new HttpError(502, '读取企微成员失败，请确认 UserID、应用可见范围和接口权限');
    }
  }
  const employeePath = path.match(/^\/api\/employees\/([^/]+)$/);
  if (employeePath && method === 'PUT') {
    const input = await body(req);
    return domain.updateEmployee(requireEmployee(req), decodeURIComponent(employeePath[1]), input);
  }
  if (path === '/api/role-permissions' && method === 'GET') {
    requireEmployee(req, 'configureRoles');
    return { groups: permissionGroups, roles: Object.values(roleSettings(db)) };
  }
  const rolePath = path.match(/^\/api\/role-permissions\/([a-z]+)$/);
  if (rolePath && method === 'PUT') {
    requireEmployee(req, 'configureRoles');
    const { permissions, revision } = await body(req);
    requireEmployee(req, 'configureRoles');
    assert(Number.isSafeInteger(revision) && revision >= 0, 400, '请刷新岗位权限后重试');
    const role = rolePath[1];
    assert(validRolePermissions(role, permissions), 400, '存在无效或该岗位不可分配的权限');
    return db.transaction(() => {
      assert(roleSettings(db)[role].revision === revision, 409, '岗位权限已被修改，请刷新后重试');
      db.run(`INSERT INTO role_permissions (role,permissions,revision) VALUES (?,?,?)
        ON CONFLICT(role) DO UPDATE SET permissions = excluded.permissions, revision = excluded.revision`,
      role, JSON.stringify([...new Set(permissions)]), revision + 1);
      return { groups: permissionGroups, roles: Object.values(roleSettings(db)) };
    });
  }
  if (path === '/api/admin/banner' && method === 'GET') {
    requireEmployee(req, 'manageBanner');
    return { banner: bannerMetadata(true) };
  }
  if (path === '/api/admin/banner' && method === 'POST') {
    requireEmployee(req, 'manageBanner');
    const input = await bannerBody(req);
    requireEmployee(req, 'manageBanner');
    const banner = updateBanner(input);
    req.uploads.delete(input.image?.key);
    return { banner };
  }
  const itemPath = path.match(/^\/api\/items\/(\d+)(?:\/(review|progress|logistics-info|customer-phone|intake|product-list))?$/);
  if (itemPath) {
    const id = Number(itemPath[1]);
    if (method === 'GET' && !itemPath[2]) return domain.detail(requireEmployee(req), id, url.searchParams.get('view') === 'warehouse');
    if (method === 'PUT' && itemPath[2] === 'progress') {
      const input = await body(req);
      return domain.editProgressNote(requireEmployee(req), id, input);
    }
    if (method === 'PUT' && itemPath[2] === 'customer-phone') {
      const input = await body(req);
      return domain.addCustomerPhone(requireEmployee(req, 'addCustomerPhone'), id, input);
    }
    if (itemPath[2] === 'customer-phone') throw new HttpError(404, '页面或接口不存在');
    if (method === 'POST' && (itemPath[2] === 'product-list' ||
        (itemPath[2] === 'progress' && req.headers['content-type']?.startsWith('multipart/form-data;')))) {
      requireEmployee(req, 'confirmOrder');
      const form = await multipart(req, { files: 1, fields: 4 });
      assert(itemPath[2] === 'product-list' || form.text('stage') === 'confirmed', 400, '无效的确认成交表单');
      const file = await checkedDocument(await form.file('product_list'), true);
      const employee = requireEmployee(req, 'confirmOrder');
      const data = { stage: 'confirmed', deal_amount: form.text('deal_amount'),
        deal_currency: form.text('deal_currency'), deal_note: form.text('deal_note') };
      const result = itemPath[2] === 'product-list' ? domain.addProductFile(employee, id, file) : domain.advance(employee, id, data, file);
      req.uploads.delete(file.key);
      return result;
    }
    if (itemPath[2] === 'product-list') throw new HttpError(404, '页面或接口不存在');
    if (method === 'POST' && itemPath[2]) {
      requireEmployee(req);
      const input = await body(req);
      const user = requireEmployee(req);
      if (itemPath[2] === 'intake') return domain.receiveBatch(user, id, input);
      if (itemPath[2] === 'logistics-info') return domain.addLogisticsInfo(user, id, input);
      return itemPath[2] === 'review' ? domain.review(user, id, input) : domain.advance(user, id, input);
    }
  }
  throw new HttpError(404, '页面或接口不存在');
}

async function sendFile(req, res, record, type, disposition, folder = 'blobs') {
  let path;
  let length = record.bytes?.length;
  if (record.key) {
    path = uploads.pathFor(folder, record.key);
    try { length = (await stat(path)).size; }
    catch (error) {
      if (error.code === 'ENOENT') throw new HttpError(404, '文件不存在或已经失效');
      throw error;
    }
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': length, 'Content-Disposition': disposition });
  if (req.method === 'HEAD') return res.end();
  if (path) return pipeline(fileStream(path), res);
  return res.end(record.bytes);
}

const server = createServer({ requestTimeout: 0 }, async (req, res) => {
  req.uploads = new Set();
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  if (secureOrigin) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  try {
    const url = new URL(req.url, appUrl);
    if (req.method === 'GET' && url.pathname === '/employee/customer-lookup') {
      requireEmployee(req, 'openCustomerLookup');
      return redirect(res, '/customer');
    }
    const file = url.pathname === '/' && url.searchParams.get('toolbar') === '1' ? chatPage : publicFiles.get(url.pathname);
    if (file && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, { 'Content-Type': file.type });
      return res.end(req.method === 'HEAD' ? undefined : file.content);
    }
    if (['/api/admin/banner/image', '/api/customer/banner/image'].includes(url.pathname) && ['GET', 'HEAD'].includes(req.method)) {
      const admin = url.pathname === '/api/admin/banner/image';
      if (admin) requireEmployee(req, 'manageBanner');
      else requireCustomer(req);
      const image = db.get(`SELECT image_type,image AS bytes,file_key AS key FROM customer_banner WHERE id = 1` + (admin ? '' : ' AND published = 1'));
      assert(image?.image_type, 404, '活动图片不存在');
      return await sendFile(req, res, image, image.image_type, 'inline');
    }
    const draftPath = url.pathname.match(/^\/api\/inquiries\/recognized-photo\/([\w.-]+)$/);
    if (draftPath && ['GET', 'HEAD'].includes(req.method)) {
      const key = draftKey(requireEmployee(req, 'createInquiry'), draftPath[1]);
      const path = uploads.pathFor('drafts', key);
      const prefix = await filePrefix(path).catch(error => {
        if (error.code === 'ENOENT') throw new HttpError(404, '配图已失效，请重新识别');
        throw error;
      });
      const type = photoType(prefix);
      assert(type, 404, '配图不存在');
      return await sendFile(req, res, { key }, type, 'inline', 'drafts');
    }
    const photoPath = url.pathname.match(/^\/api\/(items|library)\/(-?\d+)\/photo$/);
    if (photoPath && (photoPath[1] === 'library' || !photoPath[2].startsWith('-')) && ['GET', 'HEAD'].includes(req.method)) {
      const [, area, id] = photoPath;
      const position = Number(url.searchParams.get('position') ?? 0);
      assert(Number.isSafeInteger(position) && position >= 0, 404, '货物照片不存在');
      const photo = domain.photo(requireEmployee(req), Number(id), area === 'library', position);
      const name = 'cargo-' + id + (position ? '-' + (position + 1) : '') + '.' + photoExtensions[photo.type];
      return await sendFile(req, res, photo, photo.type, 'inline; filename="' + name + '"');
    }
    const documentPath = url.pathname.match(/^\/api\/items\/(\d+)\/(product-list|files\/(\d+))(\/preview)?$/);
    if (documentPath && ['GET', 'HEAD'].includes(req.method)) {
      const [, itemId, , fileId, preview] = documentPath;
      const employee = requireEmployee(req);
      if (preview) rate('document-preview:' + employee.id, 30, 60);
      const record = fileId ? domain.inquiryFile(employee, Number(itemId), Number(fileId)) : domain.productFile(employee, Number(itemId));
      if (preview) {
        const content = await readDocumentContent(record);
        return json(res, content ? { name: record.name, text: content.preview, truncated: content.truncated } : { name: record.name });
      }
      const name = encodeURIComponent(record.name).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16));
      return await sendFile(req, res, record, 'application/octet-stream', "attachment; filename*=UTF-8''" + name);
    }
    if (req.method === 'GET' && ['/auth/wecom', '/auth/wecom/callback'].includes(url.pathname)) return await oauth(req, res, url);
    return json(res, await api(req, res, url));
  } catch (error) {
    if (res.headersSent || res.destroyed) return;
    if (error instanceof HttpError) return json(res, { error: error.message }, error.status);
    if (error.code === 'ENOSPC') return json(res, { error: '服务器存储空间不足，文件尚未保存' }, 507);
    console.error('服务器请求失败', error.message);
    return json(res, { error: '服务暂时不可用，请稍后重试' }, 500);
  } finally {
    await Promise.all([...req.uploads].map(key => uploads.remove('blobs', key)));
  }
});

server.setTimeout(120000);

if (service.mode !== 'off') {
  const remind = () => service.notices.tick().catch(() => console.error('跟进提醒暂时无法处理'));
  remind();
  setInterval(remind, 30000).unref();
  setInterval(() => {
    try { service.cleanup(); } catch { console.error('客服临时记录暂时无法清理'); }
  }, 3600000).unref();
}

let sending = false;
if (wecom.enabled) setInterval(async () => {
  if (sending) return;
  sending = true;
  try {
    const queued = db.all(`SELECT n.*, i.inquiry_id, q.customer_phone FROM notifications n JOIN items i ON i.id = n.item_id
      JOIN inquiries q ON q.id = i.inquiry_id JOIN employees e ON e.id = n.recipient
      WHERE n.delivery = 'queued' AND n.retry_at <= ? AND e.active = 1 ORDER BY n.id LIMIT 20`, Date.now());
    for (const notice of queued) {
      const row = db.get('SELECT * FROM employees WHERE id = ?', notice.recipient);
      const employee = row && employeeView(row, roleSettings(db));
      const kind = notice.kind ?? legacyNoticeKinds[notice.title] ?? 'general';
      if (!employee || !hasPermission(employee, 'receiveWecomNotices') || !domain.canReceiveNotice(employee, kind)) {
        db.run("UPDATE notifications SET delivery = 'disabled' WHERE id = ?", notice.id);
        continue;
      }
      try {
        await wecom.send(notice.recipient, noticeView(notice), appUrl);
        db.run("UPDATE notifications SET delivery = 'sent' WHERE id = ?", notice.id);
      } catch (error) {
        console.error('企微通知待重试', notice.id, error.message);
        const delay = Math.min(3600000, 15000 * 2 ** Math.min(notice.attempts, 8));
        db.run('UPDATE notifications SET attempts = attempts + 1, retry_at = ? WHERE id = ?', Date.now() + delay, notice.id);
      }
    }
  } finally {
    sending = false;
  }
}, 8000).unref();

setInterval(() => {
  const time = Date.now();
  for (const table of ['sessions', 'oauth_states', 'rate_limits']) db.run('DELETE FROM ' + table + ' WHERE expires <= ?', time);
  db.run('DELETE FROM sms_challenges WHERE sent_at <= ?', time - 86400000);
  uploads.cleanDrafts().catch(error => console.error('清理识别配图失败', error.code));
}, 3600000).unref();

server.listen(port, host, () => console.log((demo ? '本地演示' : '巴森报价系统') + ' ' + appUrl));
