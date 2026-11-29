/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — TEXT EXTRACTION
   One entry point that turns a file on disk into indexable plain text.

   Native: plain text, markdown, code, config, CSV/JSON/YAML, HTML (tags
   stripped). Heavy formats are optional deps, loaded lazily so the server
   boots without them: PDF via `pdf-parse`, DOCX via `mammoth`.
   OCR is NOT guessed at: an image reports "unavailable" honestly rather than
   inventing text (the repo's "no simulated values" rule).
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { runVisionAnalysis } from './vision-proxy.js';

export const MAX_EXTRACT_BYTES = 5 * 1024 * 1024;

export const TEXT_EXTENSIONS = new Set([
  '.txt', '.text', '.md', '.markdown', '.mdx', '.rst', '.log', '.csv', '.tsv',
  '.json', '.jsonl', '.ndjson', '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf',
  '.xml', '.html', '.htm', '.css', '.scss', '.less', '.sql',
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.rb', '.go', '.rs',
  '.java', '.kt', '.c', '.h', '.cpp', '.hpp', '.cs', '.php', '.swift', '.sh',
  '.ps1', '.bat', '.cmd', '.gradle', '.properties'
]);

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.tif', '.tiff', '.heic', '.ico']);

/** Extensions extract() can return real text for. */
export function isExtractable(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return TEXT_EXTENSIONS.has(ext) || ext === '.pdf' || ext === '.docx' || ext === '.xlsx' || ext === '.pptx';
}

function kindOf(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  if (ext === '.pdf') return 'pdf';
  if (ext === '.docx') return 'docx';
  if (ext === '.xlsx') return 'xlsx';
  if (ext === '.pptx') return 'pptx';
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  return 'binary';
}

/** Cheap binary sniff: a NUL byte in the first block means "not text". */
function looksBinary(buffer) {
  const n = Math.min(buffer.length, 8000);
  for (let i = 0; i < n; i++) if (buffer[i] === 0) return true;
  return false;
}

function stripHtml(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function extractPdf(buffer) {
  let pdfParse;
  try {
    const mod = await import('pdf-parse');
    pdfParse = mod.default || mod;
  } catch {
    throw new Error('PDF support is not installed (npm install pdf-parse)');
  }
  const data = await pdfParse(buffer);
  return { text: String(data.text || '').trim(), pages: data.numpages || null };
}

async function extractDocx(buffer) {
  let mammoth;
  try {
    const mod = await import('mammoth');
    mammoth = mod.default || mod;
  } catch {
    throw new Error('DOCX support is not installed (npm install mammoth)');
  }
  const result = await mammoth.extractRawText({ buffer });
  return { text: String(result.value || '').trim() };
}

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

/**
 * Pure-Node PKZIP central-directory reader (stored + deflate entries) so we can
 * extract text from OOXML .xlsx and .pptx archives without extra dependencies.
 */
export function readZipEntries(buffer, filterFn = () => true) {
  const entries = new Map();
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) return entries;

  // Locate End-Of-Central-Directory (EOCD) signature 0x06054b50 from tail
  let eocd = -1;
  const searchStart = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= searchStart; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) return entries;

  const cdCount = buffer.readUInt16LE(eocd + 10);
  let pos = buffer.readUInt32LE(eocd + 16);
  const MAX_DECOMPRESSED = 8 * 1024 * 1024;
  let totalOut = 0;

  for (let idx = 0; idx < cdCount && pos + 46 <= buffer.length; idx++) {
    if (buffer.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(pos + 10);
    const compSize = buffer.readUInt32LE(pos + 20);
    const uncompSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);
    const name = buffer.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (!filterFn(name)) continue;
    if (uncompSize > MAX_DECOMPRESSED || totalOut + uncompSize > MAX_DECOMPRESSED) continue;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) continue;

    const lNameLen = buffer.readUInt16LE(localOffset + 26);
    const lExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const slice = buffer.subarray(dataStart, dataStart + compSize);
    try {
      const content = method === 0 ? slice : (method === 8 ? zlib.inflateRawSync(slice) : null);
      if (content) {
        totalOut += content.length;
        entries.set(name, content.toString('utf8'));
      }
    } catch { /* corrupt entry skipped */ }
  }
  return entries;
}

function extractXlsx(buffer) {
  const entries = readZipEntries(buffer, n => n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/i.test(n));
  const shared = [];
  const ssXml = entries.get('xl/sharedStrings.xml');
  if (ssXml) {
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
    let m;
    while ((m = siRe.exec(ssXml))) {
      const parts = [];
      const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
      let tm;
      while ((tm = tRe.exec(m[1]))) parts.push(decodeXmlEntities(tm[1]));
      shared.push(parts.join(''));
    }
  }

  const sheetNames = [...entries.keys()].filter(k => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k)).sort();
  const out = [];
  for (const sName of sheetNames) {
    const xml = entries.get(sName);
    const rows = [];
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
    let rm;
    while ((rm = rowRe.exec(xml))) {
      const cells = [];
      const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/gi;
      let cm;
      while ((cm = cellRe.exec(rm[1]))) {
        const attrs = cm[1];
        const body = cm[2];
        const isShared = /\bt=["']s["']/i.test(attrs);
        const isInline = /\bt=["']inlineStr["']/i.test(attrs);
        if (isInline) {
          const t = body.match(/<t\b[^>]*>([\s\S]*?)<\/t>/i);
          if (t) cells.push(decodeXmlEntities(t[1]));
        } else {
          const v = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
          if (v) {
            const raw = decodeXmlEntities(v[1]);
            cells.push(isShared ? (shared[Number(raw)] ?? '') : raw);
          }
        }
      }
      const line = cells.filter(Boolean).join('\t').trim();
      if (line) rows.push(line);
    }
    if (rows.length) out.push(`# ${path.basename(sName, '.xml')}\n${rows.join('\n')}`);
  }
  return { text: out.join('\n\n').trim() };
}

function extractPptx(buffer) {
  const entries = readZipEntries(buffer, n => /^ppt\/slides\/slide\d+\.xml$/i.test(n));
  const slideNames = [...entries.keys()].sort((a, b) => {
    const na = Number((a.match(/slide(\d+)/i) || [])[1] || 0);
    const nb = Number((b.match(/slide(\d+)/i) || [])[1] || 0);
    return na - nb;
  });
  const slides = [];
  for (const sName of slideNames) {
    const xml = entries.get(sName);
    const texts = [];
    const tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi;
    let m;
    while ((m = tRe.exec(xml))) {
      const piece = decodeXmlEntities(m[1]).trim();
      if (piece) texts.push(piece);
    }
    if (texts.length) slides.push(`# Slide ${slides.length + 1}\n${texts.join(' ')}`);
  }
  return { text: slides.join('\n\n').trim() };
}

function imageMime(ext) {
  const map = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp' };
  return map[ext] || 'image/png';
}

/**
 * Extracts indexable text from one file.
 * Pass `{ visionOcr: true }` to opt into vision-model OCR for images.
 * @returns {Promise<{ok: boolean, kind: string, text: string, bytes: number, note?: string}>}
 */
export async function extractText(filePath, { visionOcr = false, visionFn = runVisionAnalysis } = {}) {
  const abs = path.resolve(String(filePath || ''));
  const kind = kindOf(abs);

  let stat;
  try {
    stat = fs.statSync(abs);
  } catch (e) {
    return { ok: false, kind, text: '', bytes: 0, note: `unreadable: ${e.message}` };
  }
  if (!stat.isFile()) return { ok: false, kind, text: '', bytes: 0, note: 'not a regular file' };
  if (stat.size > MAX_EXTRACT_BYTES) {
    return { ok: false, kind, text: '', bytes: stat.size, note: `too large to index (over ${Math.round(MAX_EXTRACT_BYTES / 1024 / 1024)} MB)` };
  }

  let buffer;
  try {
    buffer = fs.readFileSync(abs);
  } catch (e) {
    return { ok: false, kind, text: '', bytes: stat.size, note: `unreadable: ${e.message}` };
  }

  try {
    if (kind === 'pdf') {
      const { text, pages } = await extractPdf(buffer);
      if (!text) return { ok: false, kind, text: '', bytes: stat.size, note: 'no extractable text (scanned PDF — OCR unavailable)' };
      return { ok: true, kind, text, bytes: stat.size, note: pages ? `${pages} pages` : undefined };
    }
    if (kind === 'docx') {
      const { text } = await extractDocx(buffer);
      if (!text) return { ok: false, kind, text: '', bytes: stat.size, note: 'no extractable text' };
      return { ok: true, kind, text, bytes: stat.size };
    }
    if (kind === 'xlsx') {
      const { text } = extractXlsx(buffer);
      if (!text) return { ok: false, kind, text: '', bytes: stat.size, note: 'no extractable cells' };
      return { ok: true, kind, text, bytes: stat.size };
    }
    if (kind === 'pptx') {
      const { text } = extractPptx(buffer);
      if (!text) return { ok: false, kind, text: '', bytes: stat.size, note: 'no extractable slide text' };
      return { ok: true, kind, text, bytes: stat.size };
    }
    if (kind === 'image') {
      if (!visionOcr) {
        return { ok: false, kind, text: '', bytes: stat.size, note: 'OCR unavailable — image content is not indexed' };
      }
      const ext = path.extname(abs).toLowerCase();
      const dataUrl = `data:${imageMime(ext)};base64,${buffer.toString('base64')}`;
      const res = await visionFn({
        image_url: dataUrl,
        text: 'Transcribe all readable text and summarize key visual content concisely.',
        system_prompt: 'You are an accurate OCR and visual transcription engine. Output only what is visible.'
      });
      const text = String(res?.choices?.[0]?.message?.content || '').trim();
      if (!text) return { ok: false, kind, text: '', bytes: stat.size, note: 'vision OCR returned empty text' };
      return { ok: true, kind, text, bytes: stat.size, note: 'vision-ocr' };
    }
    if (kind === 'text') {
      if (looksBinary(buffer)) {
        return { ok: false, kind: 'binary', text: '', bytes: stat.size, note: 'binary content' };
      }
      const raw = buffer.toString('utf8');
      const text = (path.extname(abs).toLowerCase() === '.html' || path.extname(abs).toLowerCase() === '.htm')
        ? stripHtml(raw) : raw;
      if (!text.trim()) return { ok: false, kind, text: '', bytes: stat.size, note: 'empty file' };
      return { ok: true, kind, text, bytes: stat.size };
    }
    return { ok: false, kind: 'binary', text: '', bytes: stat.size, note: 'unsupported file type' };
  } catch (e) {
    return { ok: false, kind, text: '', bytes: stat.size, note: e.message };
  }
}
