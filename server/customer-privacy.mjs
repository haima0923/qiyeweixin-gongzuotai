import { parseCargoPaste } from '../public/cargo-paste.js';

const digits = '0-9０-９';
const separators = '[\\s()（）.．\\-‐‑–—]*';
const sensitiveLabel = /手机|电话|联系方式|\b(?:phone|mobile|tel)\b/i;
const phoneToken = /[+＋]?[（(]?[0-9０-９](?:[ \t\u00a0\u3000()（）.．\-‐‑–—]*[0-9０-９]){6,19}/gu;

export function canReadCustomerPhone(employee, item) {
  return employee.id === item.owner || employee.roles.includes('executive') || employee.roles.includes('admin');
}

function phoneVariants(values) {
  const variants = new Set();
  for (const value of values) {
    for (const match of String(value ?? '').match(phoneToken) || []) {
      const original = match.normalize('NFKC').replace(/\D/g, '');
      const national = original.replace(/^00/, '').replace(/^86(?=1[3-9]\d{9}$)/, '');
      variants.add(original);
      variants.add(national);
      if (/^1[3-9]\d{9}$/.test(national)) {
        variants.add('86' + national);
        variants.add('0086' + national);
      } else if (/^[+＋]/.test(match) || original.startsWith('00')) {
        variants.add('00' + national);
      }
    }
  }
  return [...variants].filter(number => number.length >= 7).sort((a, b) => b.length - a.length);
}

function phonePattern(variants) {
  if (!variants.length) return null;
  const alternatives = variants.map(number =>
    Array.from(number, digit => '[' + digit + String.fromCharCode(0xff10 + Number(digit)) + ']').join(separators));
  return new RegExp('(?<![' + digits + '])(?:[+＋]' + separators + '|[（(])?(?:' +
    alternatives.join('|') + ')[)）]?(?![' + digits + '])', 'gu');
}

export function customerPhoneRedactor(...privateValues) {
  const known = phoneVariants(privateValues.flat());
  const knownPattern = phonePattern(known);
  return text => {
    if (typeof text !== 'string' || !text) return text;
    const labeled = sensitiveLabel.test(text) ? parseCargoPaste(text).customer_phone : '';
    const pattern = labeled ? phonePattern([...new Set([...known, ...phoneVariants([labeled])])]
      .sort((a, b) => b.length - a.length)) : knownPattern;
    return pattern ? text.replace(pattern, '［手机号已隐藏］') : text;
  };
}

export function redactPhoneFields(record, redact) {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, redact(value)]));
}

export function moroccoQuoteRedactor(source) {
  const link = source.links[0];
  const inquiry = link?.inquiry_message;
  const texts = [source.product, source.price, source.terms, source.original,
    link?.inquiry_product, link?.inquiry_specs, inquiry?.original, inquiry?.chinese];
  return customerPhoneRedactor(...texts.map(text => parseCargoPaste(text || '').customer_phone));
}
