/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — SHARED HTTP UTILITIES
   Shared JSON/raw body readers and JSON responder for the Vite server plugins.
   Returns typed HttpBodyError (400 / 413) so handlers respond cleanly instead
   of tearing down the socket mid-request.
   ========================================================================== */

export class HttpBodyError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'HttpBodyError';
    this.statusCode = statusCode;
  }
}

export function sendJson(res, statusCode, payload) {
  if (res.writableEnded || res.destroyed) return;
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
}

export function sendBodyError(res, err) {
  const status = err instanceof HttpBodyError ? err.statusCode : 400;
  if (status === 413 && !res.headersSent) {
    res.setHeader('Connection', 'close');
  }
  return sendJson(res, status, { error: err?.message || 'Bad request' });
}

export function readRawBody(req, limitBytes = 12_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];

    const onData = (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limitBytes) {
        settled = true;
        chunks.length = 0;
        req.removeListener('data', onData);
        req.resume(); // drain without buffering so a 413 response can flush cleanly
        reject(new HttpBodyError(413, 'Request body too large'));
        return;
      }
      chunks.push(chunk);
    };

    req.on('data', onData);
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
  });
}

export async function readJsonBody(req, limitBytes = 4_000_000) {
  const buf = await readRawBody(req, limitBytes);
  const raw = buf.toString('utf8');
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpBodyError(400, 'Invalid JSON body');
  }
}
