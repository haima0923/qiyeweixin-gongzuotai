const labels = [
  ['sku', /^(?:SKU(?:[ \t]*(?:编码|编号))?|货号)/i],
  ['customs_code', /^(?:(?:货物)?海关编码|报关编码|商品编码|HS(?:\s*(?:Code|编码))?)/i],
  ['product', /^(?:(?:货物|产品|商品)名称|品名|货名)/],
  ['material', /^(?:(?:货物|产品)材质|材质)/],
  ['destination', /^(?:目的地国家|目的国家|目的国|目的地)/],
  ['purpose', /^(?:(?:货物|产品)(?:照片的?)?用途|用途)/],
  ['weight_kg', /^(?:(?:货物)?(?:总重量|重量|毛重))(?:[ \t]*[（(]([^()（）]+)[）)])?/],
  ['volume_m3', /^(?:(?:货物)?(?:总体积|体积|尺寸)|长宽高)(?:[ \t]*[（(]([^()（）]+)[）)])?/],
  ['total_value', /^(?:(?:货物)?(?:总货值|总价值|总金额|货值))(?:[ \t]*[（(]([^()（）]+)[）)])?/],
  ['value_currency', /^(?:货值币种|币种)/],
  ['quantity_text', /^(?:(?:货物)?(?:总数量|数量))(?:[ \t]*[（(]([^()（）]+)[）)])?/],
  ['quantity_text', /^(?:件数|箱数|个数)/],
  ['spec', /^(?:(?:货物|产品)?规格|型号)/],
  ['note', /^(?:询价备注|备注|补充说明)/],
  ['photo_note', /^(?:(?:货物|产品)?照片|货物图片|产品图片)/],
  ['category', /^(?:产品分类|货物分类|品类)/],
  ['customer_name', /^(?:客户名称|客户姓名|客户公司)/],
  ['customer_phone', /^(?:客户手机号码|客户手机号|客户手机|客户电话|客户联系方式|联系电话|联系人电话|联系手机|手机号码|手机号|(?:customer\s+)?(?:phone|mobile)(?:\s+number)?\b|tel\b)/i],
];

const numberText = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const unitValue = /^([\d,.]+)\s*(\S*)$/;
const weightUnits = new Map([['kg', 1], ['公斤', 1], ['千克', 1], ['g', .001], ['克', .001], ['t', 1000], ['吨', 1000]]);
const volumeUnits = new Map([['m3', 1], ['m^3', 1], ['立方米', 1], ['方', 1], ['cbm', 1], ['l', .001], ['升', .001]]);
const currencyNames = new Map([
  ['cny', 'CNY'], ['rmb', 'CNY'], ['人民币', 'CNY'], ['元', 'CNY'], ['¥', 'CNY'],
  ['usd', 'USD'], ['美元', 'USD'], ['美金', 'USD'], ['us$', 'USD'],
  ['eur', 'EUR'], ['欧元', 'EUR'], ['€', 'EUR'],
  ['mad', 'MAD'], ['摩洛哥迪拉姆', 'MAD'],
]);
const normalize = value => value.normalize('NFKC').trim().toLowerCase();

function measurement(value, units) {
  const match = normalize(value).match(unitValue);
  if (!match || !numberText.test(match[1])) return null;
  const amount = Number(match[1].replaceAll(',', '')) * (match[2] ? units.get(match[2]) : 1);
  return Number.isFinite(amount) && amount > 0 ? Number(amount.toPrecision(15)) : null;
}

function declaredValue(value, selectedCurrency) {
  const currency = currencyNames.get(normalize(selectedCurrency)) || '';
  const match = normalize(value).match(/^([^\d.,]*?)\s*([\d,.]+)\s*([^\d.,]*)$/);
  if (!match || !numberText.test(match[2])) return { value_minor: null, value_currency: currency };
  const amount = match[2].replaceAll(',', '');
  const units = [match[1].trim(), match[3].trim()].filter(Boolean);
  const codes = units.map(unit => currencyNames.get(unit));
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(amount) || Number(amount) <= 0 ||
      (selectedCurrency && !currency) || codes.some(code => !code || code !== (currency || codes[0]))) {
    return { value_minor: null, value_currency: currency };
  }
  const [whole, decimal = ''] = amount.split('.');
  return { value_minor: Number(whole) * 100 + Number(decimal.padEnd(2, '0')), value_currency: currency || codes[0] || '' };
}

function count(value) {
  const number = /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(number) && number >= 1 && number <= 100000000 ? number : null;
}

function counts(quantity) {
  const result = {};
  for (const line of normalize(quantity).split('\n')) {
    if (!line.trim()) continue;
    const heading = line.match(/^\s*(件数|箱数|个数)\s*[:=]\s*/);
    const parts = line.slice(heading?.[0].length || 0).trim().replace(/([件箱个]),/g, '$1/').split(/\s*[/、]\s*|\s+(?=\d)/);
    for (const part of parts) {
      const token = part.trim();
      if (/^(?:件|个|箱)$/.test(token)) continue;
      const match = token.match(unitValue);
      const number = match && count(match[1].replaceAll(',', ''));
      if (!number || !numberText.test(match[1])) return {};
      const unit = match[2] || ({ 件数: '件', 箱数: '箱', 个数: '个' })[heading?.[1]] || '';
      const key = /^(?:件|箱|ctns?|cartons?)$/.test(unit) ? 'package_count' : /^(?:个|pcs?)$/.test(unit) ? 'piece_count' : '';
      if (!key || (key in result && result[key] !== number)) return {};
      result[key] = number;
    }
  }
  return result;
}

export function readCargoNumbers(text) {
  return {
    weight_kg: measurement(text.weight_kg, weightUnits),
    volume_m3: measurement(text.volume_m3, volumeUnits),
    ...declaredValue(text.total_value, text.value_currency),
    package_count: null,
    piece_count: null,
    ...counts(text.quantity_text),
  };
}

function readHeading(line) {
  const text = line.trimStart().replace(/^(?:[-*•·][ \t]*)?(?:\d{1,2}[.、)][ \t]*)?/, '');
  for (const [key, pattern] of labels) {
    const match = text.match(pattern);
    if (!match) continue;
    const rest = text.slice(match[0].length);
    if (rest && !/^[\s:：=＝]/.test(rest) && !match[1]) continue;
    return { key, title: match[0], unit: match[1], value: rest.replace(/^[ \t]*(?:[:：=＝][ \t]*)?/, '') };
  }
  return null;
}

export function parseCargoPaste(source) {
  const values = {};
  let field = null;
  function save() {
    if (!field) return;
    let value = field.lines.join('\n').trim();
    if (!value) return;
    if (field.unit && numberText.test(normalize(value))) value += ' ' + field.unit.trim();
    if (/^(?:件数|箱数|个数)$/.test(field.title)) value = field.title + '：' + value;
    if (values[field.key] === value) return;
    values[field.key] = values[field.key] ? values[field.key] + '\n' + value : value;
  }
  for (const line of source.split(/\r\n|\n|\r/)) {
    const fragments = line.split(/([;；\t]+)/);
    let fragment = fragments[0];
    for (let index = 1; index < fragments.length; index += 2) {
      const following = fragments[index + 1];
      if (readHeading(following)) {
        consume(fragment);
        fragment = following;
      } else {
        fragment += fragments[index] + following;
      }
    }
    consume(fragment);
  }
  save();
  return values;

  function consume(line) {
    const heading = readHeading(line);
    if (heading || /^[ \t]*[\p{L}][\p{L} _/-]{0,24}[ \t]*[:：=＝]/u.test(line)) {
      save();
      field = heading ? { ...heading, lines: [heading.value] } : null;
    } else {
      field?.lines.push(line);
    }
  }
}
