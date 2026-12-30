import { createHash, createHmac, randomUUID } from 'node:crypto';

const request = async (url, options) => {
  const result = await fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
  if (!result.ok) throw new Error('外部服务 HTTP ' + result.status);
  return result.json();
};

export const sha256 = value => createHash('sha256').update(value).digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value);

// 企微备注有时仅为空格或不可见字符。先逐项清理，避免空备注遮住下一项。
function contactText(raw, limit) {
  if (typeof raw !== 'string') return '';
  const value = raw.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/[\u200b\u202a-\u202e\u2066-\u2069\ufeff]/gu, '').trim()
    .slice(0, limit).replace(/[\ud800-\udbff]$/, '').trimEnd();
  // 保留阿拉伯语、组合文字和 emoji 内部的连接符。
  const visible = value.replace(/[\s\p{Default_Ignorable_Code_Point}\u2800]/gu, '');
  // 纯标点（例如 "."、"***"）不能作为称呼或公司。保留单字、字母和表情昵称。
  return visible && !/^[\p{P}~+=|<>^$]+$/u.test(visible) ? value : '';
}

function contactProfile(profile, staff) {
  const remark = contactText(staff.remark, 80);
  const display = contactText(profile.name, 80);
  const companyRemark = contactText(staff.remark_corp_name, 160);
  const full = contactText(profile.corp_full_name, 160);
  const short = contactText(profile.corp_name, 160);
  const displaySource = profile.type === 1 ? 'nickname' : 'display';
  // 单个字母或数字常是排序标记。另有更完整的昵称时优先预填昵称，仍可切回本人备注。
  const useRemark = remark && !(/^[a-z0-9]$/i.test(remark) && display && display !== remark);
  const alternative = remark && display && remark !== display;
  return {
    name: useRemark ? remark : display,
    nameSource: useRemark ? 'remark' : display ? displaySource : '',
    ...(alternative && { alternateName: useRemark ? display : remark,
      alternateSource: useRemark ? displaySource : 'remark' }),
    company: companyRemark || full || short,
    companySource: companyRemark ? 'remark' : full ? 'full' : short ? 'short' : '',
  };
}

export function createWeCom(config) {
  const { WECOM_CORP_ID: corpId, WECOM_AGENT_ID: agentId, WECOM_SECRET: secret } = config;
  const enabled = Boolean(corpId && agentId && secret);
  let token = null;
  let refresh = null;

  async function getToken() {
    if (token?.expires > Date.now()) return token.value;
    if (!refresh) {
      const url = new URL('https://qyapi.weixin.qq.com/cgi-bin/gettoken');
      url.search = new URLSearchParams({ corpid: corpId, corpsecret: secret });
      refresh = request(url).then(data => {
        if (data.errcode || !data.access_token) throw new Error('企微 access_token ' + Number(data.errcode));
        token = { value: data.access_token, expires: Date.now() + (Number(data.expires_in || 7200) - 120) * 1000 };
        return token.value;
      }).finally(() => { refresh = null; });
    }
    return refresh;
  }

  async function call(path, params = {}, body = null, retry = true) {
    const url = new URL('https://qyapi.weixin.qq.com/cgi-bin/' + path);
    url.search = new URLSearchParams({ ...params, access_token: await getToken() });
    const result = await request(url, body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (retry && [40014, 42001].includes(result.errcode)) {
      token = null;
      return call(path, params, body, false);
    }
    if (result.errcode) {
      const error = new Error('企微 ' + path + ' ' + Number(result.errcode));
      error.wecomCode = Number(result.errcode);
      throw error;
    }
    return result;
  }

  const tickets = new Map();
  async function getTicket(agent) {
    const current = tickets.get(agent);
    if (current?.expires > Date.now()) return current.value;
    if (current?.pending) return current.pending;
    const pending = (agent ? call('ticket/get', { type: 'agent_config' }) : call('get_jsapi_ticket'))
      .then(result => {
        if (!result.ticket) throw new Error('企微票据不可用');
        tickets.set(agent, { value: result.ticket, expires: Date.now() + (Number(result.expires_in || 7200) - 120) * 1000 });
        return result.ticket;
      }).catch(error => { tickets.delete(agent); throw error; });
    tickets.set(agent, { pending });
    return pending;
  }

  return {
    enabled,
    async signature(url, agent) {
      const ticket = await getTicket(agent);
      const timestamp = Math.floor(Date.now() / 1000);
      const nonceStr = randomUUID().replaceAll('-', '');
      const signature = createHash('sha1')
        .update('jsapi_ticket=' + ticket + '&noncestr=' + nonceStr + '&timestamp=' + timestamp + '&url=' + url)
        .digest('hex');
      return { timestamp, nonceStr, signature };
    },
    async followedIds(userId) {
      const result = await call('externalcontact/list', { userid:userId });
      if (!Array.isArray(result.external_userid) || result.next_cursor) throw new Error('无法核实完整的客户范围');
      return result.external_userid;
    },
    async contactFor(userId, externalId) {
      let cursor = '';
      for (let page = 0; page < 10; page++) {
        const data = await call('externalcontact/get', { external_userid: externalId, ...(cursor && { cursor }) });
        if (data.external_contact?.external_userid !== externalId) return null;
        const staff = data.follow_user?.find(r => r.userid === userId);
        if (staff) return contactProfile(data.external_contact, staff);
        cursor = data.next_cursor;
        if (!cursor) break;
      }
      return null;
    },
    authorize(state, callback) {
      const url = new URL('https://open.weixin.qq.com/connect/oauth2/authorize');
      url.search = new URLSearchParams({
        appid: corpId, agentid: agentId, redirect_uri: callback, response_type: 'code', scope: 'snsapi_base', state,
      });
      url.hash = 'wechat_redirect';
      return url;
    },
    async identify(code) {
      const result = await call('auth/getuserinfo', { code });
      return result.userid || result.UserId || null;
    },
    async member(id) {
      const result = await call('user/get', { userid: id });
      return { id: result.userid, name: result.name || result.userid };
    },
    async send(recipient, notice, appUrl) {
      const isReview = notice.kind === 'inquiry_received';
      const followup = notice.kind === 'service_followup';
      if (followup && (!Number.isSafeInteger(notice.client_id) || notice.client_id <= 0)) throw new Error('无效的客户记录编号');
      const test = notice.kind === 'service_test';
      const target = test ? 'assistant=1' : followup ? 'client=' + notice.client_id : isReview ? 'review=' + notice.inquiry_id : 'item=' + notice.item_id;
      const result = await call('message/send', {}, {
        touser: recipient,
        msgtype: 'textcard',
        agentid: Number(agentId),
        textcard: {
          title: notice.title,
          description: notice.body.replace(/[<>&]/g, ''),
          url: appUrl + '/?' + target,
          btntxt: test ? '查看接待' : followup ? '去跟进' : isReview ? '去报价' : '查看详情',
        },
        enable_duplicate_check: 1,
        duplicate_check_interval: 1800,
      });
      if (result.invaliduser || result.unlicenseduser) throw new Error('企微消息接收成员不可用');
    },
  };
}

function createTencentSms(config) {
  const enabled = Boolean(config.TENCENT_SECRET_ID && config.TENCENT_SECRET_KEY &&
    config.TENCENT_SMS_APP_ID && config.TENCENT_SMS_TEMPLATE_ID && config.TENCENT_SMS_SIGN_NAME);
  return {
    enabled,
    requiresCarrierConsent: false,
    supportsRegion: phone => phone.startsWith('+86') || Boolean(config.TENCENT_SMS_INTL_TEMPLATE_ID),
    async send(phone, code) {
      const host = 'sms.tencentcloudapi.com';
      const isDomestic = /^\+861[3-9]\d{9}$/.test(phone);
      const template = isDomestic ? config.TENCENT_SMS_TEMPLATE_ID : config.TENCENT_SMS_INTL_TEMPLATE_ID;
      const signName = isDomestic ? config.TENCENT_SMS_SIGN_NAME : config.TENCENT_SMS_INTL_SIGN_NAME;
      if (!template) throw new Error('对应地区的短信模板未配置');
      const body = JSON.stringify({
        PhoneNumberSet: [phone],
        SmsSdkAppId: config.TENCENT_SMS_APP_ID,
        TemplateId: template,
        ...(signName && { SignName: signName }),
        TemplateParamSet: [code],
      });
      const timestamp = Math.floor(Date.now() / 1000);
      const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
      const contentType = 'application/json; charset=utf-8';
      const canonicalRequest = ['POST', '/', '', 'content-type:' + contentType + '\nhost:' + host + '\n', 'content-type;host', sha256(body)].join('\n');
      const scope = date + '/sms/tc3_request';
      const textToSign = ['TC3-HMAC-SHA256', timestamp, scope, sha256(canonicalRequest)].join('\n');
      const dateKey = hmac('TC3' + config.TENCENT_SECRET_KEY, date).digest();
      const serviceKey = hmac(dateKey, 'sms').digest();
      const signingKey = hmac(serviceKey, 'tc3_request').digest();
      const signature = hmac(signingKey, textToSign).digest('hex');
      const result = await request('https://' + host + '/', {
        method: 'POST',
        headers: {
          'Content-Type': contentType,
          Authorization: 'TC3-HMAC-SHA256 Credential=' + config.TENCENT_SECRET_ID + '/' + scope +
            ', SignedHeaders=content-type;host, Signature=' + signature,
          'X-TC-Action': 'SendSms',
          'X-TC-Timestamp': String(timestamp),
          'X-TC-Version': '2021-01-11',
          'X-TC-Region': config.TENCENT_SMS_REGION || 'ap-guangzhou',
        },
        body,
      });
      const status = result.Response?.SendStatusSet?.[0]?.Code;
      if (status !== 'Ok') throw new Error('短信服务 ' + (status || result.Response?.Error?.Code || '未知错误'));
    },
  };
}

const aliyunCarriers = { mobile: '中国移动', unicom: '中国联通', telecom: '中国电信' };
const aliyunEncode = value => encodeURIComponent(value).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
const aliyunErrorCode = code => typeof code === 'string' && /^[\w.-]{1,80}$/.test(code) ? code : '未知错误';

async function aliyunCall(config, host, action, version, params) {
  // Both APIs accept RPC parameters in a form body, keeping phone numbers and codes out of URLs.
  const body = Object.entries(params).map(([name, value]) => `${aliyunEncode(name)}=${aliyunEncode(value)}`).join('&');
  const bodyHash = sha256(body);
  const headers = {
    'content-type': 'application/x-www-form-urlencoded', host,
    'x-acs-action': action, 'x-acs-version': version,
    'x-acs-date': new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    'x-acs-signature-nonce': randomUUID(), 'x-acs-content-sha256': bodyHash,
  };
  if (config.ALIBABA_CLOUD_SECURITY_TOKEN) headers['x-acs-security-token'] = config.ALIBABA_CLOUD_SECURITY_TOKEN;
  const names = Object.keys(headers).sort();
  const canonical = ['POST', '/', '', names.map(name => `${name}:${headers[name]}\n`).join(''), names.join(';'), bodyHash].join('\n');
  const algorithm = 'ACS3-HMAC-SHA256';
  const signature = hmac(config.ALIBABA_CLOUD_ACCESS_KEY_SECRET, algorithm + '\n' + sha256(canonical)).digest('hex');
  headers.authorization = `${algorithm} Credential=${config.ALIBABA_CLOUD_ACCESS_KEY_ID},SignedHeaders=${names.join(';')},Signature=${signature}`;
  const response = await fetch(`https://${host}/`, { method: 'POST', headers, body, signal: AbortSignal.timeout(8000), redirect: 'error' });
  const result = await response.json();
  if (!response.ok && result.Code === 'OK') throw new Error(action + ' HTTP ' + response.status);
  return result;
}

function createAliyunSms(config) {
  const carrierCodes = (config.ALIYUN_SMS_CARRIERS ?? 'mobile,unicom').split(',').map(code => code.trim());
  const carriers = [...new Set(carrierCodes.filter(code => Object.hasOwn(aliyunCarriers, code)).map(code => aliyunCarriers[code]))];
  const codeVariable = config.ALIYUN_SMS_CODE_VARIABLE || 'code';
  const enabled = Boolean(config.ALIBABA_CLOUD_ACCESS_KEY_ID && config.ALIBABA_CLOUD_ACCESS_KEY_SECRET &&
    config.ALIYUN_SMS_SIGN_NAME && config.ALIYUN_SMS_TEMPLATE_CODE && config.ALIYUN_CPNS_AUTH_CODE &&
    carrierCodes.every(code => Object.hasOwn(aliyunCarriers, code)) && /^[A-Za-z][A-Za-z0-9_]*$/.test(codeVariable));
  return {
    enabled,
    carriers,
    requiresCarrierConsent: true,
    supportsRegion: phone => /^\+861[3-9]\d{9}$/.test(phone),
    async canSendTo(phone) {
      const result = await aliyunCall(config, 'dytnsapi.aliyuncs.com', 'DescribePhoneNumberOperatorAttribute', '2020-02-17', {
        AuthCode: config.ALIYUN_CPNS_AUTH_CODE, InputNumber: sha256(phone.slice(3)).toUpperCase(), Mask: 'SHA256',
      });
      if (result.Code === 'PhoneNumberNotfound') return false;
      if (result.Code !== 'OK') throw new Error('阿里云运营商查询 ' + aliyunErrorCode(result.Code));
      return carriers.includes(result.Data?.Carrier);
    },
    async send(phone, code) {
      const result = await aliyunCall(config, 'dysmsapi.aliyuncs.com', 'SendSms', '2017-05-25', {
        PhoneNumbers: phone.slice(3), SignName: config.ALIYUN_SMS_SIGN_NAME, TemplateCode: config.ALIYUN_SMS_TEMPLATE_CODE,
        TemplateParam: JSON.stringify({ [codeVariable]: code }),
      });
      if (result.Code !== 'OK') throw new Error('阿里云短信发送 ' + aliyunErrorCode(result.Code));
    },
  };
}

export function createSms(config) {
  if (config.SMS_PROVIDER === 'aliyun') return createAliyunSms(config);
  if (!config.SMS_PROVIDER || config.SMS_PROVIDER === 'tencent') return createTencentSms(config);
  return { enabled: false };
}
