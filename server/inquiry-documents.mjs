import { extname, posix } from 'node:path';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parse as csvParser } from 'csv-parse';
import { parse as parseCsv } from 'csv-parse/sync';
import { SaxesParser } from 'saxes';
import yauzl from 'yauzl';
import { parseCargoPaste } from '../public/cargo-paste.js';
import { filePrefix } from './upload-files.mjs';

const officeMarker = { '.xlsx': 'xl/workbook.xml', '.docx': 'word/document.xml' };
const oleHeader = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const expandedLimit = 16 * 1024 * 1024;
const rowLimit = 10000;
const previewLimit = 60000;
const warehousePrivateHeadings = [
  /^(?:客户|联系人|收件人)?(?:手机号(?:码)?|联系电话|手机|电话|联系方式|邮箱|电子邮件)$/,
  /^(?:正式|原始|最终)?(?:报价|成交价|成交总价|单价|总价|货值|总货值|金额)$/,
  /^(?:(?:customer)?(?:phone(?:number)?|mobile(?:number)?|contactnumber|email)|(?:quote|unit|total|deal|final|purchase)?price(?:perunit)?|(?:total)?amount)$/i,
];

function readableText(bytes) {
  if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
  if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
}

async function officeArchive(file, marker, read) {
  const options = { strictFileNames: true, autoClose: false };
  const zip = file.path ? await yauzl.openPromise(file.path, options) :
    await yauzl.fromBufferPromise(Buffer.from(file.bytes), options);
  try {
    if (read && zip.entryCount > 20000) throw new Error('Office 文件内容过多，无法自动解析');
    const entries = new Map();
    for await (const entry of zip.eachEntry()) {
      if (entries.has(entry.fileName)) throw new Error('Office 文件包含重复项目');
      entries.set(entry.fileName, entry);
    }
    if (!entries.has(marker) || !entries.has('[Content_Types].xml')) throw new Error('Office 文件结构无效');
    if (!read) return;
    let remaining = expandedLimit;
    const entryStream = path => {
      if (!entries.has(path)) throw new Error('Office 文件缺少内容');
      return zip.openReadStreamPromise(entries.get(path));
    };
    return await read(async path => {
      remaining -= entries.get(path)?.uncompressedSize ?? 0;
      if (remaining < 0) throw new Error('文件中的文字内容过多');
      return Buffer.concat(await (await entryStream(path)).toArray());
    }, entries, entryStream);
  } finally {
    zip.close();
  }
}

export async function documentFile(file, productList = false) {
  if (!file?.name || !file.size) throw new Error('请上传有效的文件');
  const name = file.name.normalize('NFC').replace(/[\/\\\u0000-\u001f\u007f]/g, '_').trim();
  if (!name || name.length > 180) throw new Error('文件名过长或无效');
  const ext = extname(name).toLowerCase();
  const allowed = productList ? ['.xlsx', '.csv'] : ['.xlsx', '.xls', '.csv', '.docx', '.doc', '.pdf', '.txt'];
  if (!allowed.includes(ext)) throw new Error(productList ? '产品清单须为 Excel 或 CSV 表格' : '附件支持 Excel、CSV、Word、PDF 或 TXT');
  const prefix = file.path ? await filePrefix(file.path, 8192) : Buffer.from(file.bytes).subarray(0, 8192);
  if (productList) {
    if (ext === '.xlsx') await officeArchive(file, officeMarker[ext], checkWarehouseWorkbook);
    else await checkWarehouseCsv(file, prefix);
  } else if (Object.hasOwn(officeMarker, ext)) {
    await officeArchive(file, officeMarker[ext]);
  } else if (ext === '.xls' || ext === '.doc') {
    if (!prefix.subarray(0, 8).equals(oleHeader)) throw new Error('文件内容与后缀不符，请重新保存后上传');
  } else if (ext === '.pdf') {
    if (prefix.toString('ascii', 0, 5) !== '%PDF-') throw new Error('PDF 文件无效');
  } else if (textDecoder(prefix).decode(prefix, { stream: true }).includes('\0')) {
    throw new Error('文本文件格式无效');
  }
  return { ...file, name };
}

function officeParser(handlers) {
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', () => { throw new Error('Office XML 不能包含文档类型声明'); });
  if (handlers.open) parser.on('opentag', handlers.open);
  if (handlers.close) parser.on('closetag', handlers.close);
  if (handlers.text) parser.on('text', handlers.text);
  return parser;
}

function officeXml(bytes, handlers) { officeParser(handlers).write(readableText(bytes)).close(); }

async function streamXml(stream, handlers) {
  const parser = officeParser(handlers);
  const reader = stream[Symbol.asyncIterator]();
  const first = await reader.next();
  if (first.done) throw new Error('Office 文件内容为空');
  const decoder = textDecoder(first.value);
  try {
    parser.write(decoder.decode(first.value, { stream: true }));
    for await (const chunk of reader) parser.write(decoder.decode(chunk, { stream: true }));
    parser.write(decoder.decode()).close();
  } finally {
    stream.destroy();
  }
}

function textDecoder(prefix) {
  if (prefix[0] === 255 && prefix[1] === 254) return new TextDecoder('utf-16le', { fatal: true });
  if (prefix[0] === 254 && prefix[1] === 255) return new TextDecoder('utf-16be', { fatal: true });
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(prefix, { stream: true });
    return new TextDecoder('utf-8', { fatal: true });
  } catch {
    return new TextDecoder('gb18030', { fatal: true });
  }
}

const attr = (tag, name) => tag.attributes[name]?.value;
const relId = (tag, local = 'id') => Object.values(tag.attributes)
  .find(attribute => attribute.local === local && attribute.uri.endsWith('/relationships'))?.value;

async function relationshipsFor(part, read, entries) {
  const folder = posix.dirname(part);
  const path = posix.join(folder, '_rels', posix.basename(part) + '.rels');
  const relationships = new Map();
  if (!entries.has(path)) return relationships;
  officeXml(await read(path), {
    open(tag) {
      if (tag.local !== 'Relationship' || attr(tag, 'TargetMode') === 'External') return;
      const target = attr(tag, 'Target');
      const type = attr(tag, 'Type');
      if (!target || !type) return;
      const destination = posix.resolve('/', folder, target).slice(1);
      if (entries.has(destination)) relationships.set(attr(tag, 'Id'), { path: destination, type: type.split('/').at(-1) });
    },
  });
  return relationships;
}

function sharedStrings(xml) {
  const strings = [];
  let value = null;
  let insideText = false;
  let phonetic = false;
  officeXml(xml, {
    open({ local }) {
      if (local === 'si') value = '';
      if (local === 'rPh') phonetic = true;
      if (local === 't') insideText = true;
    },
    close({ local }) {
      if (local === 'si') {
        strings.push(value);
        value = null;
      }
      if (local === 'rPh') phonetic = false;
      if (local === 't') insideText = false;
    },
    text(text) { if (insideText && !phonetic && value !== null) value += text; },
  });
  return strings;
}

function worksheet(xml, strings, wpsImages, excelImages) {
  const rows = [];
  let row;
  let cell;
  let reading = '';
  let rowNo = 0;
  officeXml(xml, {
    open(tag) {
      if (tag.local === 'row') {
        row = [];
        rowNo = Number(attr(tag, 'r')) || rowNo + 1;
        row.number = rowNo;
        row.photos = [];
      }
      if (tag.local === 'c' && row) {
        const columnName = attr(tag, 'r')?.match(/^[A-Z]{1,3}/)?.[0];
        let column = row.length;
        if (columnName) {
          column = 0;
          for (const letter of columnName) column = column * 26 + letter.charCodeAt(0) - 64;
          column--;
        }
        if (column >= 256) throw new Error('表格列数过多');
        cell = { column, type: attr(tag, 't'), value: '', formula: '', metadata: Number(attr(tag, 'vm')) };
      }
      if (tag.local === 'f') reading = 'formula';
      if (tag.local === 'v' || (tag.local === 't' && cell?.type === 'inlineStr')) reading = 'value';
    },
    close({ local }) {
      if (local === 'f' || local === 'v' || local === 't') reading = '';
      if (local === 'c' && cell) {
        const formula = /(?:^|\.)DISPIMG\(\s*"([^"]+)"/i.exec(cell.formula || cell.value);
        const image = formula ? wpsImages.get(formula[1]) : excelImages[cell.metadata - 1];
        if (image) row.photos.push(image);
        row[cell.column] = formula || image || cell.type === 'e' ? '' :
          cell.type === 's' ? strings[Number(cell.value)] ?? '' : cell.value;
        cell = null;
      }
      if (local === 'row') {
        if (row?.some(value => value?.trim())) rows.push(row);
        if (rows.length > rowLimit) throw new Error('表格行数过多');
        row = null;
      }
    },
    text(text) { if (reading && cell) cell[reading] += text; },
  });
  return rows;
}

async function workbookSheets(read, entries, includeHidden = false) {
  const relationships = await relationshipsFor('xl/workbook.xml', read, entries);
  const sheets = [];
  officeXml(await read('xl/workbook.xml'), {
    open(tag) {
      if (tag.local !== 'sheet' || (!includeHidden && /hidden$/i.test(attr(tag, 'state') || ''))) return;
      const link = relationships.get(relId(tag));
      if (link?.type === 'worksheet') sheets.push({ path: link.path, title: attr(tag, 'name') || '' });
    },
  });
  return sheets;
}

function picturePart(links, id) {
  const link = links.get(id);
  return link?.type === 'image' ? link.path : undefined;
}

async function wpsCellImages(read, entries) {
  const part = 'xl/cellimages.xml';
  const images = new Map();
  if (!entries.has(part)) return images;
  const links = await relationshipsFor(part, read, entries);
  let name;
  let image;
  officeXml(await read(part), {
    open(tag) {
      if (tag.local === 'pic') { name = undefined; image = undefined; }
      if (tag.local === 'cNvPr') name = attr(tag, 'name');
      if (tag.local === 'blip') image = picturePart(links, relId(tag, 'embed'));
    },
    close({ local }) { if (local === 'pic' && name && image) images.set(name, image); },
  });
  return images;
}

async function excelCellImages(read, entries) {
  const meta = 'xl/metadata.xml';
  const structure = 'xl/richData/rdrichvaluestructure.xml';
  const values = 'xl/richData/rdrichvalue.xml';
  const rel = 'xl/richData/richValueRel.xml';
  if (![meta, structure, values, rel].every(path => entries.has(path))) return [];
  const links = await relationshipsFor(rel, read, entries);
  const imagePaths = [];
  officeXml(await read(rel), {
    open(tag) { if (tag.local === 'rel') imagePaths.push(picturePart(links, relId(tag))); },
  });
  const structures = [];
  let keys;
  let isImage;
  officeXml(await read(structure), {
    open(tag) {
      if (tag.local === 's') {
        keys = [];
        isImage = attr(tag, 't') === '_localImage';
      }
      if (tag.local === 'k' && keys) keys.push(attr(tag, 'n'));
    },
    close({ local }) {
      if (local === 's') {
        structures.push(isImage ? keys.indexOf('_rvRel:LocalImageIdentifier') : -1);
        keys = null;
      }
    },
  });
  const richImages = [];
  let relationIndex;
  let valueIdx;
  let value;
  let capture = false;
  officeXml(await read(values), {
    open(tag) {
      if (tag.local === 'rv') {
        relationIndex = structures[Number(attr(tag, 's'))];
        valueIdx = 0;
        value = undefined;
      }
      if (tag.local === 'v' && valueIdx === relationIndex) { capture = true; value = ''; }
    },
    close({ local }) {
      if (local === 'v') {
        capture = false;
        valueIdx++;
      }
      if (local === 'rv') richImages.push(value ? imagePaths[Number(value)] : undefined);
    },
    text(text) { if (capture) value += text; },
  });
  const bindings = [];
  let inValues = false;
  let inRichValues = false;
  let richType;
  let typeIndex = 0;
  let richIndexes = [];
  let current;
  officeXml(await read(meta), {
    open(tag) {
      if (tag.local === 'metadataType' && attr(tag, 'name') === 'XLRICHVALUE') richType = typeIndex + 1;
      if (tag.local === 'metadataType') typeIndex++;
      if (tag.local === 'futureMetadata') inRichValues = attr(tag, 'name') === 'XLRICHVALUE';
      if (inRichValues && tag.local === 'rvb') richIndexes.push(Number(attr(tag, 'i')));
      if (tag.local === 'valueMetadata') inValues = true;
      if (inValues && tag.local === 'bk') current = undefined;
      if (inValues && tag.local === 'rc' && Number(attr(tag, 't')) === richType) {
        current = richImages[richIndexes[Number(attr(tag, 'v'))]];
      }
    },
    close({ local }) {
      if (local === 'futureMetadata') inRichValues = false;
      if (inValues && local === 'bk') bindings.push(current);
      if (local === 'valueMetadata') inValues = false;
    },
  });
  return bindings;
}

async function sheetDrawings(part, read, entries) {
  const images = new Map();
  for (const drawing of (await relationshipsFor(part, read, entries)).values()) {
    if (drawing.type !== 'drawing') continue;
    const links = await relationshipsFor(drawing.path, read, entries);
    let anchorRow;
    let from = false;
    let rowText = '';
    let readingRow = false;
    let media = [];
    officeXml(await read(drawing.path), {
      open(tag) {
        if (tag.local.endsWith('CellAnchor')) { anchorRow = undefined; media = []; }
        if (tag.local === 'from') from = true;
        if (from && tag.local === 'row') { readingRow = true; rowText = ''; }
        if (tag.local === 'blip') {
          const picture = picturePart(links, relId(tag, 'embed'));
          if (picture) media.push(picture);
        }
      },
      close({ local }) {
        if (local === 'from') from = false;
        if (local === 'row' && readingRow) {
          readingRow = false;
          if (/^\d+$/.test(rowText.trim())) anchorRow = Number(rowText) + 1;
        }
        if (local.endsWith('CellAnchor') && anchorRow && media.length) {
          images.set(anchorRow, [...(images.get(anchorRow) ?? []), ...media]);
        }
      },
      text(text) { if (readingRow) rowText += text; },
    });
  }
  return images;
}

async function spreadsheet(read, entries, includePhotos) {
  const sheets = await workbookSheets(read, entries);
  const strings = entries.has('xl/sharedStrings.xml') ? sharedStrings(await read('xl/sharedStrings.xml')) : [];
  const wps = includePhotos ? await wpsCellImages(read, entries) : new Map();
  const excel = includePhotos ? await excelCellImages(read, entries) : [];
  const blocks = [];
  for (const { path, title } of sheets) {
    const rows = worksheet(await read(path), strings, wps, excel);
    if (includePhotos) {
      const images = await sheetDrawings(path, read, entries);
      for (const row of rows) row.photos.push(...(images.get(row.number) ?? []));
    }
    blocks.push({ title, rows });
  }
  return blocks;
}

function csvTable(bytes) {
  const rows = parseCsv(readableText(bytes), {
    bom: true, relax_column_count: true, skip_empty_lines: true, max_record_size: 150000, to: rowLimit + 1,
  });
  if (rows.length > rowLimit) throw new Error('表格行数过多');
  return { rows };
}

function privateHeading(value) {
  const heading = value.normalize('NFKC').split(':', 1)[0].replace(/\s+/g, '').replace(/\([^)]*\)$/, '');
  return warehousePrivateHeadings.some(pattern => pattern.test(heading));
}

function assertPublicCargo(value) {
  if (privateHeading(value)) throw new Error('产品清单含价格或联系方式字段，请移除后再上传');
}

async function checkWarehouseCsv(file, prefix) {
  const stream = file.path ? createReadStream(file.path) : Readable.from([Buffer.from(file.bytes)]);
  const decoder = textDecoder(prefix);
  let hasContent = false;
  await pipeline(stream, async function* (chunks) {
    for await (const chunk of chunks) yield decoder.decode(chunk, { stream: true });
    yield decoder.decode();
  }, csvParser({ bom: true, relax_column_count: true, skip_empty_lines: true, max_record_size: 1048576 }),
  async rows => {
    for await (const row of rows) {
      if (row.some(value => value.trim())) hasContent = true;
      for (const value of row) assertPublicCargo(value);
    }
  });
  if (!hasContent) throw new Error('请上传含有产品资料的表格');
}

async function checkWarehouseWorkbook(read, entries, entryStream) {
  const privateStrings = new Set();
  let text = '';
  let capturing = false;
  let sharedIndex = -1;
  if (entries.has('xl/sharedStrings.xml')) {
    await streamXml(await entryStream('xl/sharedStrings.xml'), {
      open({ local }) {
        if (local === 'si') { text = ''; sharedIndex++; }
        if (local === 't') capturing = true;
      },
      close({ local }) {
        if (local === 't') capturing = false;
        if (local === 'si' && privateHeading(text)) privateStrings.add(sharedIndex);
      },
      text(chunk) { if (capturing && text.length < 1024) text += chunk.slice(0, 1024 - text.length); },
    });
  }
  let hasContent = false;
  for (const { path } of await workbookSheets(read, entries, true)) {
    let cellType;
    await streamXml(await entryStream(path), {
      open(tag) {
        if (tag.local === 'c') { cellType = attr(tag, 't'); text = ''; }
        if (tag.local === 'v' || tag.local === 't') capturing = true;
      },
      close({ local }) {
        if (local === 't' || local === 'v') capturing = false;
        if (local !== 'c' || !text.trim()) return;
        hasContent = true;
        if (cellType !== 's') assertPublicCargo(text);
        else if (privateStrings.has(Number(text))) assertPublicCargo('报价');
      },
      text(chunk) { if (capturing && text.length < 1024) text += chunk.slice(0, 1024 - text.length); },
    });
  }
  if (!hasContent) throw new Error('请上传含有产品资料的表格');
}

function wordDocument(xml, links) {
  const blocks = [];
  let paragraphs = [];
  let paragraph = null;
  let paragraphPhotos = [];
  let tableDepth = 0;
  let table;
  let row;
  let cell;
  let reading = false;
  function saveParagraphs() {
    if (paragraphs.length) blocks.push({ lines: paragraphs });
    paragraphs = [];
  }
  officeXml(xml, {
    open(tag) {
      const { local, uri } = tag;
      if (paragraph !== null && (local === 'blip' || local === 'imagedata')) {
        const image = picturePart(links, relId(tag, local === 'blip' ? 'embed' : 'id'));
        if (image) paragraphPhotos.push(image);
      }
      if (!uri.endsWith('/wordprocessingml/2006/main') && !uri.endsWith('/wordprocessingml/main')) return;
      if (local === 'tbl' && ++tableDepth === 1) {
        saveParagraphs();
        table = [];
      }
      if (tableDepth === 1 && local === 'tr') row = [];
      if (tableDepth === 1 && local === 'tc') cell = [];
      if (local === 'p') { paragraph = ''; paragraphPhotos = []; }
      if (local === 't') reading = true;
      if (paragraph !== null && (local === 'br' || local === 'cr' || local === 'tab')) {
        paragraph += local === 'tab' ? '\t' : '\n';
      }
    },
    close({ local, uri }) {
      if (!uri.endsWith('/wordprocessingml/2006/main') && !uri.endsWith('/wordprocessingml/main')) return;
      if (local === 't') reading = false;
      if (local === 'p' && paragraph !== null) {
        if (paragraph.trim() || paragraphPhotos.length) (cell ?? paragraphs).push({ text: paragraph, photos: paragraphPhotos });
        paragraph = null;
      }
      if (tableDepth === 1 && local === 'tc' && row && cell) {
        row.push(cell.map(part => part.text).filter(Boolean).join('\n'));
        row.photos = [...(row.photos ?? []), ...cell.flatMap(part => part.photos)];
        cell = null;
      }
      if (tableDepth === 1 && local === 'tr' && row) {
        table.push(row);
        row = null;
      }
      if (local === 'tbl' && --tableDepth === 0) blocks.push({ rows: table });
    },
    text(text) { if (reading && paragraph !== null) paragraph += text; },
  });
  saveParagraphs();
  return blocks;
}

const columns = [
  ['SKU', /^(?:sku(?:编码|编号)?|货号|itemcode|modelnumber)$/],
  ['货物名称', /^(?:(?:中英|中文|英文)?(?:(?:货物|产品|商品)(?:名称|品名)|品名|货名|产品|商品|名称)(?:型号|规格)?|product(?:name|description)?|itemname|goods(?:name|description)?|description)$/],
  ['货物海关编码', /^(?:货物海关编码|海关编码|报关编码|商品编码|hs(?:code)?)$/],
  ['货物材质', /^(?:货物材质|产品材质|材质|material)$/],
  ['目的地国家', /^(?:目的地国家|目的国家|目的国|目的地|destination(?:country)?|country)$/],
  ['货物重量', /^(?:货物重量|总重量|重量|毛重|grossweight|weight)(kg|g|t|公斤|千克|克|吨)?$/],
  ['货物体积', /^(?:货物体积|总体积|体积|尺寸|长宽高|volume|dimensions?)(m3|cbm|立方米)?$/],
  ['货物数量', /^(?:货物数量|产品数量|总数量|数量|quantity|qty)(件|个|箱|pcs|ctns?)?$/],
  ['货物数量', /^(件)数$|^(箱)数$|^(个)数$/],
  ['货物总货值', /^(?:货物总货值|总货值|总价值|总金额|货值|totalvalue)(usd|cny|eur|mad|美元|人民币|欧元)?$/],
  ['货值币种', /^(?:货值币种|币种|currency)$/],
  ['货物用途', /^(?:货物用途|产品用途|用途|usage|purpose)$/],
  ['货物照片', /^(?:货物照片|货物图片|产品图片|图片|照片|photo|picture|image)$/],
  ['询价备注', /^(?:询价备注|备注|补充说明|remarks?|notes?)$/],
  ['客户名称', /^(?:客户名称|客户姓名|客户公司|customer(?:name)?)$/],
];

function columnInfo(label) {
  const parts = label.normalize('NFKC').toLowerCase().split(/\r?\n/).map(part => part.replace(/[\s()［］\[\]_-]/g, ''));
  if (/^(?:装箱数量|单件重量|每箱数量|每件重量)/.test(parts[0])) return { title: label };
  for (const part of parts) {
    for (const [title, pattern] of columns) {
      const match = part.match(pattern);
      if (!match) continue;
      const unit = match.slice(1).find(Boolean) || parts.find(candidate =>
        (title === '货物重量' && /^(?:kg|g|t|公斤|千克|克|吨)$/.test(candidate)) ||
        (title === '货物体积' && /^(?:m3|cbm|立方米)$/.test(candidate)) ||
        (title === '货物数量' && /^(?:个|箱|件|pcs|ctns?)$/.test(candidate)));
      return { title, unit: unit || '' };
    }
  }
  return { title: label };
}

const identifyingField = field => field.title === 'SKU' || field.title === '货物名称';

function rowText(row, headings) {
  return row.map((value, index) => {
    if (!value?.trim()) return '';
    const { title, unit } = headings[index] ?? { title: '第 ' + (index + 1) + ' 列' };
    const suffix = unit && /^\d[\d,.]*$/.test(value.trim()) ? ' ' + unit : '';
    return (title || '第 ' + (index + 1) + ' 列').replace(/\r?\n/g, ' / ') + '：' + value + suffix;
  }).filter(Boolean).join('\n');
}

function recognizeLines(lines, items) {
  let group = [];
  let fields = {};
  let photos = [];
  function save() {
    if (fields.sku || fields.product) items.push({ source: group.join('\n'), photos });
    group = [];
    fields = {};
    photos = [];
  }
  for (const part of lines) {
    const fragments = (typeof part === 'string' ? part : part.text).split(/\r?\n/);
    for (const line of fragments) {
      const values = parseCargoPaste(line);
      if ((values.sku && fields.sku) || (values.product && fields.product)) save();
      group.push(line);
      Object.assign(fields, values);
    }
    if (fields.sku || fields.product) photos.push(...(part.photos ?? []));
  }
  save();
}

function recognizeRows(rows, items) {
  let headings;
  const vertical = [];
  for (const row of rows) {
    const candidates = row.map(value => columnInfo(value.trim()));
    const identityCount = candidates.filter(identifyingField).length;
    if (identityCount && (identityCount === candidates.filter(Boolean).length ||
        candidates.filter(field => field.unit !== undefined).length >= 2)) {
      headings = candidates;
      continue;
    }
    if (headings && headings.some((field, index) => identifyingField(field) && row[index]?.trim())) {
      items.push({ source: rowText(row, headings), photos: row.photos ?? [] });
    } else if (!headings && row.some(value => {
      const fields = parseCargoPaste(value ?? '');
      return fields.product || fields.sku;
    }) && row.some(value => value?.includes('\n'))) {
      items.push({ source: row.filter(Boolean).join('\n'), photos: row.photos ?? [] });
    } else if (!headings && row.length === 2 && candidates[0]?.unit !== undefined) {
      vertical.push({ text: rowText([row[1]], [candidates[0]]), photos: row.photos });
    } else if (!headings && row.length === 1 && row[0]) {
      vertical.push({ text: row[0], photos: row.photos });
    }
  }
  recognizeLines(vertical, items);
}

function summarize(blocks) {
  const items = [];
  let preview = '';
  for (const block of blocks) {
    if (block.lines) recognizeLines(block.lines, items);
    else recognizeRows(block.rows, items);
    if (preview.length <= previewLimit) {
      const lines = block.lines?.map(part => typeof part === 'string' ? part : part.text) ?? block.rows.map(row => row.join('\t'));
      for (const line of [block.title && '【' + block.title + '】', ...lines]) {
        if (line === undefined || line === '') continue;
        preview += line.slice(0, previewLimit + 1 - preview.length) + '\n';
        if (preview.length > previewLimit) break;
      }
    }
  }
  const complete = items.length <= 30 && items.every(item => item.source.length <= 12000) &&
    items.reduce((size, item) => size + Buffer.byteLength(item.source), 0) <= 220000;
  return { items: complete ? items : [], count: items.length, complete, preview: preview.slice(0, previewLimit), truncated: preview.length > previewLimit };
}

export async function documentContent(file, savePhoto) {
  const ext = extname(file.name).toLowerCase();
  if (Object.hasOwn(officeMarker, ext)) {
    return officeArchive(file, officeMarker[ext], async (read, entries, stream) => {
      const blocks = ext === '.xlsx' ? await spreadsheet(read, entries, Boolean(savePhoto)) : [
        ...wordDocument(await read(officeMarker[ext]), savePhoto ? await relationshipsFor(officeMarker[ext], read, entries) : new Map()),
      ];
      const content = summarize(blocks);
      if (savePhoto) {
        const stored = new Map();
        let skippedPhotos = 0;
        for (const item of content.items) {
          const recognized = [];
          for (const path of new Set(item.photos)) {
            if (!stored.has(path)) stored.set(path, await savePhoto(await stream(path)));
            const photo = stored.get(path);
            if (photo) recognized.push(photo);
            else skippedPhotos++;
          }
          item.photos = recognized;
        }
        content.skippedPhotos = skippedPhotos;
      }
      return content;
    });
  }
  if (!['.csv', '.txt'].includes(ext)) return null;
  if ((file.size ?? file.bytes.length) > expandedLimit) throw new Error('文字内容过多，无法一次识别');
  const bytes = file.path ? await readFile(file.path) : Buffer.from(file.bytes);
  return summarize(ext === '.csv' ? [csvTable(bytes)] : [{ lines: readableText(bytes).split(/\r?\n/) }]);
}
