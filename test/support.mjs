import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, seedDemo } from '../server/store.mjs';
import { createDomain } from '../server/domain.mjs';
import { employeeView, roleSettings } from '../server/permissions.mjs';

export function fixture(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  seedDemo(db);
  const employee = id => employeeView(db.get('SELECT * FROM employees WHERE id=?', 'demo-' + id), roleSettings(db));
  const [sales, other, admin, warehouse, quote, exec] = ['sales', 'sales-2', 'admin', 'warehouse', 'quote', 'executive'].map(employee);
  return { db, domain: createDomain(db, true), employee, sales, other, admin, warehouse, quote, exec };
}

export async function startApp(t, overrides = {}, demo = true) {
  const temp = mkdtempSync(join(tmpdir(), 'barsan-tests-'));
  const path = join(temp, 'test.sqlite');
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const root = fileURLToPath(new URL('../', import.meta.url));
  const server = spawn(process.execPath, ['server/index.mjs', ...(demo ? ['--demo'] : [])], {
    cwd: root, windowsHide: true, env: {
      ...process.env, HOST: '127.0.0.1', PORT: port, DEMO_PORT: port, DB_PATH: demo ? join(temp, 'unused.sqlite') : path, DEMO_DB_PATH: demo ? path : join(temp, 'unused.sqlite'),
      DEMO_APP_URL: '', APP_URL: 'https://example.invalid', APP_KEY: 'test-only-'.repeat(4),
      WECOM_CORP_ID: '', WECOM_SECRET: '', SMS_PROVIDER: 'off', TENCENT_SECRET_ID: '',
      SERVICE_AI_URL: '', DEMO_SERVICE_AI_URL: '', ...overrides,
    },
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const done = once(server, 'exit');
      server.kill();
      await done;
    }
    rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  });
  let errors = '';
  server.stderr.on('data', chunk => { errors += chunk; });
  await Promise.race([once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) }),
    once(server, 'exit').then(() => { throw new Error('服务器未启动 ' + errors); })]);
  const client = () => {
    const cookies = new Map();
    return async (route, data, status = 200, method = data === undefined ? 'GET' : 'POST', headers = {}) => {
      const multi = data instanceof FormData;
      const response = await fetch(origin + route, {
        method, redirect: 'manual', headers: { origin: demo ? origin : 'https://example.invalid',
          cookie: [...cookies].map(([k,v]) => k + '=' + v).join('; '),
          ...(!multi && data !== undefined && { 'Content-Type': 'application/json' }), ...headers },
        body: multi ? data : JSON.stringify(data), signal: AbortSignal.timeout(12000),
      });
      for (const setCookie of response.headers.getSetCookie()) {
        const [name, ...value] = setCookie.split(';')[0].split('=');
        cookies.set(name, value.join('='));
      }
      const result = response.headers.get('content-type')?.includes('application/json')
        ? await response.json() : await response.text();
      assert.equal(response.status, status, route + ' ' + JSON.stringify(result).slice(0, 280) + errors.slice(-350));
      return result;
    };
  };
  const login = async id => {
    const request = client();
    await request('/api/demo/login', { id: 'demo-' + id });
    return request;
  };
  return { origin, client, path, login };
}

export function inquiryForm(input) {
  const form = new FormData();
  form.append('inquiry', JSON.stringify(input));
  return form;
}
