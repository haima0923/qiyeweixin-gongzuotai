import { createReadStream, createWriteStream } from 'node:fs';
import { link, mkdir, open, readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import Busboy from 'busboy';

export const inquiryTextLimit = 512 * 1024;
export const draftLifetime = 24 * 60 * 60 * 1000;
const keyPattern = /^[0-9a-f-]{36}$/;

export function createUploadStore(root) {
  const directory = kind => join(root, kind);
  const pathFor = (kind, key) => {
    if (!keyPattern.test(key)) throw new Error('文件编号无效');
    return join(directory(kind), key);
  };

  async function remove(kind, key) {
    await unlink(pathFor(kind, key)).catch(error => {
      if (error.code !== 'ENOENT') console.error('清理上传文件失败', error.code);
    });
  }

  async function write(stream, kind = 'blobs', allocated = () => {}) {
    await mkdir(directory(kind), { recursive: true, mode: 0o700 });
    const key = randomUUID();
    const path = pathFor(kind, key);
    allocated(key);
    try {
      await pipeline(stream, createWriteStream(path, { flags: 'wx', mode: 0o600, flush: true }));
      return { key, path, size: (await stat(path)).size };
    } catch (error) {
      await remove(kind, key);
      throw error;
    }
  }

  return {
    pathFor, write, remove,
    async reuseDraft(key, allocated) {
      await mkdir(directory('blobs'), { recursive: true, mode: 0o700 });
      const copy = randomUUID();
      await link(pathFor('drafts', key), pathFor('blobs', copy));
      allocated(copy);
      return copy;
    },
    async cleanDrafts(cutoff = Date.now() - draftLifetime) {
      const folder = directory('drafts');
      for (const key of await readdir(folder).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      })) {
        if (!keyPattern.test(key)) continue;
        const time = await stat(pathFor('drafts', key)).then(entry => entry.mtimeMs, () => Infinity);
        if (time < cutoff) await remove('drafts', key);
      }
    },
  };
}

export async function readMultipart(req, store, allocate, { files: maxFiles, fields: maxFields, fieldSize = 4096 }) {
  let parser;
  try {
    parser = Busboy({
      headers: req.headers,
      defParamCharset: 'utf8',
      limits: { files: maxFiles, fields: maxFields, fieldSize },
    });
  } catch {
    throw Object.assign(new Error('无法读取上传表单，请重新提交'), { status: 400 });
  }
  const files = new Map();
  const fields = new Map();
  const tasks = [];
  const streams = [];
  let issue;
  const invalid = message => { issue ??= Object.assign(new Error(message), { status: 400 }); };
  parser.on('fieldsLimit', () => invalid('上传表单的文字字段过多'));
  parser.on('filesLimit', () => invalid('上传表单的文件份数过多'));
  parser.on('field', (name, value, info) => {
    if (info.valueTruncated || fields.has(name)) invalid('上传表单文字过长或字段重复');
    fields.set(name, value);
  });
  parser.on('file', (name, content, { filename }) => {
    if (issue) {
      content.resume();
      return;
    }
    const bucket = files.get(name) ?? [];
    files.set(name, bucket);
    streams.push(content);
    const task = store.write(content, 'blobs', allocate).then(file => ({ ...file, name: filename }));
    bucket.push(task);
    task.catch(error => {
      issue ??= error;
      if (!parser.destroyed) parser.destroy(error);
    });
    tasks.push(task);
  });
  try {
    await pipeline(req, parser);
    await Promise.all(tasks);
  } catch (error) {
    for (const stream of streams) stream.destroy();
    await Promise.allSettled(tasks);
    if (issue) throw issue;
    if (error.code === 'ENOSPC') throw error;
    throw Object.assign(new Error('上传中断或文件表单无法读取，请重试'), { status: 400 });
  }
  if (issue) throw issue;
  return {
    text: name => fields.get(name),
    file: async name => {
      const parts = files.get(name) ?? [];
      if (parts.length > 1) throw Object.assign(new Error('同一个字段只能选择一份文件'), { status: 400 });
      const file = await parts[0];
      return file?.name || file?.size ? file : undefined;
    },
    files: name => Promise.all(files.get(name) ?? []),
  };
}

export async function filePrefix(path, length = 128) {
  const file = await open(path);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

export function fileStream(path) {
  return createReadStream(path);
}
