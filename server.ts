import 'dotenv/config';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import {
  addIceCandidate,
  addMediaMessage,
  addTextMessage,
  classifyFileKind,
  clearDeviceMessages,
  createRoom,
  createRoomViewer,
  deleteDevice,
  deleteDeviceMessage,
  detectMpegTsBuffer,
  generateId,
  getActiveBroadcast,
  getCallSignal,
  getDevice,
  getMediaAsset,
  getRoom,
  getTelegramAsset,
  getTelegramChatId,
  isValidPeerId,
  isValidRoomCode,
  isValidTelegramFileId,
  listDeviceMessages,
  listDevices,
  listRoomViewers,
  MAX_FILENAME_LENGTH,
  MAX_MEDIA_BYTES,
  MAX_TELEGRAM_BOT_FILE_BYTES,
  MAX_TELEGRAM_SINGLE_PART_BYTES,
  MEDIA_DIR,
  normalizeMediaMimeType,
  registerDevice,
  registerMediaAsset,
  registerTelegramAsset,
  resolveSafeMediaPath,
  resolveSafeTelegramCachePath,
  resolveSafeTempPath,
  setCallSignal,
  setTelegramChatId,
  TELEGRAM_UPLOAD_CHUNK_BYTES,
  truncateUtf8,
  updateDeviceCallState,
  updateRoomStatus,
  updateRoomViewer,
  type DeviceCallState,
  type MediaContainerFormat,
} from './server/store.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

const ALLOWED_NATIVE_ORIGINS = new Set([
  'https://localhost',
  'capacitor://localhost',
  'http://localhost',
  'http://127.0.0.1',
]);

function applySafeApiCors(req: Request, res: Response, next: () => void): void {
  const origin = req.headers.origin;
  if (
    origin &&
    (ALLOWED_NATIVE_ORIGINS.has(origin) ||
      origin.endsWith('.run.app') ||
      origin.endsWith('.web.app') ||
      origin.endsWith('.firebaseapp.com') ||
      origin.startsWith('http://localhost:') ||
      origin.startsWith('https://'))
  ) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,PATCH,PUT,DELETE,OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Range, X-File-Name, X-Mime-Type, X-Device-Id',
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Accept-Ranges, Content-Range, Content-Length, Content-Type',
    );
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
}

function safeDownloadFilename(rawName: string): string {
  const cleaned = (rawName || 'attachment')
    .replace(/["\\\r\n]/g, '_')
    .replace(/[^\x20-\x7E]/g, '_')
    .trim();
  return cleaned || 'attachment';
}

function getTelegramToken(): string {
  return (process.env.TELEGRAM_BOT_TOKEN || '').trim();
}

async function resolveTelegramChatId(token: string): Promise<string | null> {
  const envChat = (process.env.TELEGRAM_STORAGE_CHAT_ID || '').trim();
  if (envChat && (/^-?\d{4,20}$/.test(envChat) || /^@[a-zA-Z0-9_]{4,64}$/.test(envChat))) {
    return envChat;
  }

  const cached = getTelegramChatId();
  if (cached) return cached;
  if (!token) return null;

  try {
    const resp = await fetch(
      `https://api.telegram.org/bot${token}/getUpdates?limit=25&allowed_updates=${encodeURIComponent(
        JSON.stringify(['message', 'channel_post', 'my_chat_member']),
      )}`,
    );
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      ok?: boolean;
      result?: Array<{
        message?: { chat?: { id?: number | string } };
        channel_post?: { chat?: { id?: number | string } };
        my_chat_member?: { chat?: { id?: number | string } };
      }>;
    };
    if (!json.ok || !Array.isArray(json.result)) return null;
    for (let i = json.result.length - 1; i >= 0; i--) {
      const upd = json.result[i];
      const chatId =
        upd?.message?.chat?.id ?? upd?.channel_post?.chat?.id ?? upd?.my_chat_member?.chat?.id;
      if (chatId !== undefined && chatId !== null) {
        const strId = String(chatId);
        setTelegramChatId(strId);
        return strId;
      }
    }
  } catch {
    // Ignore transient Telegram lookup errors
  }
  return null;
}

function extractTelegramFileId(result: Record<string, unknown> | undefined): string | null {
  if (!result) return null;
  const docObj = result.document as { file_id?: unknown } | undefined;
  if (typeof docObj?.file_id === 'string' && isValidTelegramFileId(docObj.file_id)) {
    return docObj.file_id;
  }
  const vidObj = result.video as { file_id?: unknown } | undefined;
  if (typeof vidObj?.file_id === 'string' && isValidTelegramFileId(vidObj.file_id)) {
    return vidObj.file_id;
  }
  const audioObj = result.audio as { file_id?: unknown } | undefined;
  if (typeof audioObj?.file_id === 'string' && isValidTelegramFileId(audioObj.file_id)) {
    return audioObj.file_id;
  }
  const animObj = result.animation as { file_id?: unknown } | undefined;
  if (typeof animObj?.file_id === 'string' && isValidTelegramFileId(animObj.file_id)) {
    return animObj.file_id;
  }
  const photoArr = result.photo as Array<{ file_id?: unknown }> | undefined;
  if (Array.isArray(photoArr) && photoArr.length > 0) {
    const last = photoArr[photoArr.length - 1];
    if (typeof last?.file_id === 'string' && isValidTelegramFileId(last.file_id)) {
      return last.file_id;
    }
  }
  return null;
}

interface TelegramManifestV1 {
  __chatmeetManifest: 1;
  fileName: string;
  mimeType: string;
  fileSize: number;
  container: MediaContainerFormat;
  kind: 'image' | 'video' | 'audio' | 'file';
  parts: Array<{ fileId: string; size: number }>;
}

async function uploadBufferToTelegramDocument(
  token: string,
  chatId: string,
  fileBytes: Uint8Array,
  fileName: string,
  mimeType: string,
): Promise<{ fileId: string | null; reason?: string }> {
  try {
    const form = new FormData();
    form.append('chat_id', chatId);
    form.append('disable_notification', 'true');
    const copy = new Uint8Array(fileBytes.byteLength);
    copy.set(fileBytes);
    form.append('document', new Blob([copy.buffer], { type: mimeType }), fileName);

    const tgResp = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, {
      method: 'POST',
      body: form,
    });
    const tgJson = (await tgResp.json().catch(() => null)) as {
      ok?: boolean;
      description?: string;
      result?: Record<string, unknown>;
    } | null;

    const fileId = tgJson?.ok ? extractTelegramFileId(tgJson.result) : null;
    if (fileId) {
      return { fileId };
    }
    return {
      fileId: null,
      reason: tgJson?.description || 'Telegram Bot upload did not return a file ID.',
    };
  } catch {
    return { fileId: null, reason: 'Telegram Bot API request failed.' };
  }
}

async function fetchTelegramFileBytes(
  token: string,
  fileId: string,
): Promise<{ bytes: Buffer; remotePath: string } | null> {
  const gfResp = await fetch(
    `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`,
  );
  const gfJson = (await gfResp.json().catch(() => null)) as {
    ok?: boolean;
    result?: { file_path?: string };
  } | null;
  const remotePath = gfJson?.ok ? gfJson.result?.file_path : undefined;
  if (!remotePath) return null;

  const fileResp = await fetch(`https://api.telegram.org/file/bot${token}/${remotePath}`);
  if (!fileResp.ok) return null;
  const bytes = Buffer.from(await fileResp.arrayBuffer());
  return { bytes, remotePath };
}

async function appendFileToWriteStream(dest: fs.WriteStream, srcPath: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const reader = fs.createReadStream(srcPath);
    reader.on('error', reject);
    reader.on('end', resolve);
    reader.pipe(dest, { end: false });
  });
}

async function uploadLargeLocalFileAsTelegramManifest(params: {
  token: string;
  chatId: string;
  sourcePath: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  container: MediaContainerFormat;
  kind: 'image' | 'video' | 'audio' | 'file';
}): Promise<{ fileId: string; parts: Array<{ fileId: string; size: number }> } | { reason: string }> {
  const parts: Array<{ fileId: string; size: number }> = [];
  const handle = await fsp.open(params.sourcePath, 'r');
  try {
    let offset = 0;
    let index = 0;
    while (offset < params.fileSize) {
      const len = Math.min(TELEGRAM_UPLOAD_CHUNK_BYTES, params.fileSize - offset);
      const chunkBuf = Buffer.allocUnsafe(len);
      const { bytesRead } = await handle.read(chunkBuf, 0, len, offset);
      if (bytesRead <= 0) break;
      const slice = chunkBuf.subarray(0, bytesRead);
      const partName = `chunk_${String(index).padStart(4, '0')}.bin`;
      const up = await uploadBufferToTelegramDocument(
        params.token,
        params.chatId,
        slice,
        partName,
        'application/octet-stream',
      );
      if (!up.fileId) {
        return { reason: up.reason || `Failed to upload chunk ${index + 1} to Telegram.` };
      }
      parts.push({ fileId: up.fileId, size: bytesRead });
      offset += bytesRead;
      index += 1;
    }
  } finally {
    await handle.close();
  }

  const manifest: TelegramManifestV1 = {
    __chatmeetManifest: 1,
    fileName: params.fileName,
    mimeType: params.mimeType,
    fileSize: params.fileSize,
    container: params.container,
    kind: params.kind,
    parts,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
  const manifestUp = await uploadBufferToTelegramDocument(
    params.token,
    params.chatId,
    manifestBytes,
    `${params.fileName}.manifest.json`,
    'application/json',
  );
  if (!manifestUp.fileId) {
    return { reason: manifestUp.reason || 'Failed to upload Telegram manifest.' };
  }
  return { fileId: manifestUp.fileId, parts };
}

async function serveFileWithRanges(
  req: Request,
  res: Response,
  isHead: boolean,
  filePath: string,
  contentType: string,
  fileName: string,
): Promise<void> {
  let stat: fs.Stats;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    res.status(404).json({ error: 'Media stream not found.' });
    return;
  }

  const totalSize = stat.size;
  const safeName = safeDownloadFilename(fileName || 'attachment');
  const forceDownload = req.query.download === '1';

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType || 'application/octet-stream');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader(
    'Content-Disposition',
    `${forceDownload ? 'attachment' : 'inline'}; filename="${safeName}"`,
  );

  const rangeHeader = req.headers.range;
  if (rangeHeader && /^bytes=/.test(rangeHeader)) {
    const [rawStart, rawEnd] = rangeHeader.replace(/^bytes=/, '').split('-');
    let start = rawStart ? Number.parseInt(rawStart, 10) : 0;
    let end = rawEnd ? Number.parseInt(rawEnd, 10) : totalSize - 1;

    if (!rawStart && rawEnd) {
      const suffixLen = Number.parseInt(rawEnd, 10);
      start = Math.max(0, totalSize - suffixLen);
      end = totalSize - 1;
    }

    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end >= totalSize ||
      start > end
    ) {
      res.setHeader('Content-Range', `bytes */${totalSize}`);
      res.status(416).end();
      return;
    }

    const chunkLength = end - start + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
    res.setHeader('Content-Length', String(chunkLength));
    if (isHead) {
      res.end();
      return;
    }
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.status(200);
  res.setHeader('Content-Length', String(totalSize));
  if (isHead) {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

async function startServer(): Promise<void> {
  const app = express();
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'display-capture=(self)');
    next();
  });

  app.use('/api', applySafeApiCors);
  const jsonParser = express.json({ limit: '512kb' });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/api/ws' });

  interface DevicePresenceEntry {
    deviceId: string;
    online: boolean;
    lastSeenMs: number;
    wsConnections: Set<WebSocket>;
  }

  const PRESENCE_TTL_MS = 40_000;
  const devicePresence = new Map<string, DevicePresenceEntry>();
  const socketDeviceMap = new Map<WebSocket, string>();

  const buildPresenceSnapshot = (): Record<string, { online: boolean; lastSeenMs: number }> => {
    const now = Date.now();
    const snapshot: Record<string, { online: boolean; lastSeenMs: number }> = {};
    for (const [id, entry] of devicePresence.entries()) {
      const isOnline =
        entry.wsConnections.size > 0 || (entry.online && now - entry.lastSeenMs < PRESENCE_TTL_MS);
      snapshot[id] = {
        online: isOnline,
        lastSeenMs: entry.lastSeenMs,
      };
    }
    return snapshot;
  };

  const broadcastEvent = (payload: Record<string, unknown>): void => {
    const serialized = JSON.stringify(payload);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  };

  const setDevicePresence = (
    deviceId: string,
    online: boolean,
    socket?: WebSocket,
  ): { online: boolean; lastSeenMs: number } | null => {
    const cleanId = deviceId.trim();
    if (!isValidPeerId(cleanId)) return null;

    const now = Date.now();
    let entry = devicePresence.get(cleanId);
    if (!entry) {
      entry = {
        deviceId: cleanId,
        online: false,
        lastSeenMs: now,
        wsConnections: new Set(),
      };
      devicePresence.set(cleanId, entry);
    }

    const wasOnline =
      entry.wsConnections.size > 0 || (entry.online && now - entry.lastSeenMs < PRESENCE_TTL_MS);

    if (socket) {
      if (online) {
        const previousDevice = socketDeviceMap.get(socket);
        if (previousDevice && previousDevice !== cleanId) {
          const prevEntry = devicePresence.get(previousDevice);
          prevEntry?.wsConnections.delete(socket);
        }
        entry.wsConnections.add(socket);
        socketDeviceMap.set(socket, cleanId);
      } else {
        entry.wsConnections.delete(socket);
        if (socketDeviceMap.get(socket) === cleanId) {
          socketDeviceMap.delete(socket);
        }
      }
    }

    if (online) {
      entry.online = true;
      entry.lastSeenMs = now;
    } else if (entry.wsConnections.size === 0) {
      entry.online = false;
      entry.lastSeenMs = now;
    }

    const isNowOnline = entry.wsConnections.size > 0 || entry.online;
    if (wasOnline !== isNowOnline) {
      broadcastEvent({
        type: 'presence:update',
        deviceId: cleanId,
        online: isNowOnline,
        lastSeenMs: entry.lastSeenMs,
      });
    }

    return {
      online: isNowOnline,
      lastSeenMs: entry.lastSeenMs,
    };
  };

  setInterval(() => {
    const now = Date.now();
    for (const [cleanId, entry] of devicePresence.entries()) {
      if (entry.online && entry.wsConnections.size === 0 && now - entry.lastSeenMs >= PRESENCE_TTL_MS) {
        entry.online = false;
        broadcastEvent({
          type: 'presence:update',
          deviceId: cleanId,
          online: false,
          lastSeenMs: entry.lastSeenMs,
        });
      }
    }
  }, 10_000).unref();

  wss.on('connection', (socket) => {
    socket.send(JSON.stringify({ type: 'connected', serverTimeMs: Date.now() }));
    socket.send(JSON.stringify({ type: 'presence:snapshot', presence: buildPresenceSnapshot() }));

    socket.on('message', (raw) => {
      try {
        const parsed = JSON.parse(String(raw)) as { type?: string; deviceId?: string };
        if (parsed?.type === 'ping') {
          socket.send(JSON.stringify({ type: 'pong', serverTimeMs: Date.now() }));
          const boundId = socketDeviceMap.get(socket);
          if (boundId) {
            setDevicePresence(boundId, true, socket);
          }
          return;
        }
        if (parsed?.type === 'presence:online' && typeof parsed.deviceId === 'string') {
          setDevicePresence(parsed.deviceId, true, socket);
          return;
        }
        if (parsed?.type === 'presence:offline' && typeof parsed.deviceId === 'string') {
          setDevicePresence(parsed.deviceId, false, socket);
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    socket.on('close', () => {
      const boundId = socketDeviceMap.get(socket);
      if (boundId) {
        socketDeviceMap.delete(socket);
        setDevicePresence(boundId, false, socket);
      }
    });
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------------------
  // Direct Binary Media Upload + HTTP 206 Partial Content Stream Link Endpoint
  // ---------------------------------------------------------------------------
  app.post('/api/media/upload', async (req, res) => {
    const rawDeviceId = String(req.headers['x-device-id'] || '').trim();
    if (!isValidPeerId(rawDeviceId)) {
      res.status(400).json({ error: 'Invalid device identifier.' });
      return;
    }

    let decodedFileName = 'attachment';
    const rawFileNameHeader = String(req.headers['x-file-name'] || '');
    if (rawFileNameHeader) {
      try {
        decodedFileName = decodeURIComponent(rawFileNameHeader);
      } catch {
        decodedFileName = rawFileNameHeader;
      }
    }
    const safeFileName =
      truncateUtf8(decodedFileName.trim(), MAX_FILENAME_LENGTH) || 'attachment';
    const rawMime = String(req.headers['x-mime-type'] || req.headers['content-type'] || '');

    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const mediaId = generateId();
    const tempPath = resolveSafeTempPath(`${mediaId}.tmp`);
    const finalPath = resolveSafeMediaPath(mediaId);

    const writeStream = fs.createWriteStream(tempPath);
    const headChunks: Buffer[] = [];
    let headBytesCollected = 0;
    let totalBytes = 0;
    let aborted = false;

    const cleanupTemp = () => {
      try {
        writeStream.destroy();
      } catch {
        // Ignore
      }
      void fsp.unlink(tempPath).catch(() => {});
    };

    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_MEDIA_BYTES) {
        aborted = true;
        cleanupTemp();
        if (!res.headersSent) {
          res.status(413).json({ error: 'File is too large. Maximum allowed size is 50 MB.' });
        }
        req.destroy();
        return;
      }
      if (headBytesCollected < 512) {
        const needed = Math.min(chunk.length, 512 - headBytesCollected);
        headChunks.push(chunk.subarray(0, needed));
        headBytesCollected += needed;
      }
      if (!writeStream.write(chunk)) {
        req.pause();
      }
    });

    writeStream.on('drain', () => {
      if (!aborted) {
        req.resume();
      }
    });

    req.on('error', () => {
      if (aborted) return;
      aborted = true;
      cleanupTemp();
      if (!res.headersSent) {
        res.status(400).json({ error: 'Upload stream interrupted.' });
      }
    });

    req.on('aborted', () => {
      if (aborted) return;
      aborted = true;
      cleanupTemp();
    });

    writeStream.on('error', () => {
      if (aborted) return;
      aborted = true;
      cleanupTemp();
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to store uploaded media stream.' });
      }
    });

    req.on('end', () => {
      if (aborted) return;
      writeStream.end(async () => {
        if (aborted) return;
        if (totalBytes <= 0) {
          cleanupTemp();
          res.status(400).json({ error: 'Uploaded file is empty.' });
          return;
        }
        try {
          await fsp.rename(tempPath, finalPath);
          const headerBytes = new Uint8Array(Buffer.concat(headChunks));
          const container = detectMpegTsBuffer(headerBytes) ? 'mpegts' : 'standard';
          const mimeType = normalizeMediaMimeType(safeFileName, rawMime, container);
          const kind = container === 'mpegts' ? 'video' : classifyFileKind(safeFileName, mimeType);

          const meta = registerMediaAsset({
            mediaId,
            deviceId: rawDeviceId,
            fileName: safeFileName,
            mimeType,
            fileSize: totalBytes,
            container,
            kind,
            createdAtMs: Date.now(),
          });

          res.status(201).json({
            mediaId: meta.mediaId,
            streamUrl: `/api/media/${meta.mediaId}`,
            fileName: meta.fileName,
            mimeType: meta.mimeType,
            fileSize: meta.fileSize,
            container: meta.container,
            kind: meta.kind,
          });
        } catch (err) {
          cleanupTemp();
          console.error('Failed to finalize media upload:', err);
          if (!res.headersSent) {
            res.status(500).json({ error: 'Failed to finalize uploaded media.' });
          }
        }
      });
    });
  });

  const handleServeMediaStream = async (req: Request, res: Response, isHead: boolean) => {
    const mediaId = String(req.params.mediaId || '').trim();
    if (!isValidPeerId(mediaId)) {
      res.status(400).json({ error: 'Invalid media ID.' });
      return;
    }

    const meta = getMediaAsset(mediaId);
    let filePath: string;
    try {
      filePath = resolveSafeMediaPath(mediaId);
    } catch {
      res.status(400).json({ error: 'Invalid media path.' });
      return;
    }

    await serveFileWithRanges(
      req,
      res,
      isHead,
      filePath,
      meta?.mimeType || 'application/octet-stream',
      meta?.fileName || 'attachment',
    );
  };

  app.head('/api/media/:mediaId', (req, res) => {
    void handleServeMediaStream(req, res, true);
  });

  app.get('/api/media/:mediaId', (req, res) => {
    void handleServeMediaStream(req, res, false);
  });

  // ---------------------------------------------------------------------------
  // Telegram Bot Storage API (Server-Side Token Only, Chunked up to 250 MB, HTTP 206)
  // ---------------------------------------------------------------------------
  interface ChunkUploadPart {
    index: number;
    size: number;
    tempPath: string;
    telegramFileId?: string;
    reason?: string;
  }

  interface ChunkUploadSession {
    uploadId: string;
    deviceScopeId: string;
    fileName: string;
    mimeType: string;
    fileSize: number;
    totalChunks: number;
    headBytes?: Uint8Array;
    parts: Map<number, ChunkUploadPart>;
    createdAtMs: number;
  }

  const chunkSessions = new Map<string, ChunkUploadSession>();

  const cleanupChunkSession = async (session: ChunkUploadSession) => {
    chunkSessions.delete(session.uploadId);
    for (const part of session.parts.values()) {
      await fsp.unlink(part.tempPath).catch(() => {});
    }
  };

  setInterval(() => {
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const session of chunkSessions.values()) {
      if (session.createdAtMs < cutoff) {
        void cleanupChunkSession(session);
      }
    }
  }, 5 * 60 * 1000).unref();

  app.get('/api/telegram/status', async (_req, res) => {
    const token = getTelegramToken();
    const chatId = token ? await resolveTelegramChatId(token) : null;
    res.json({
      configured: Boolean(token),
      botUsername: 'bdarmyyy_bot',
      hasChatId: Boolean(chatId),
      ready: Boolean(token && chatId),
      needsStartMessage: Boolean(token && !chatId),
      maxUploadBytes: MAX_TELEGRAM_BOT_FILE_BYTES,
      chunkSizeBytes: TELEGRAM_UPLOAD_CHUNK_BYTES,
      singleUploadLimitBytes: MAX_TELEGRAM_SINGLE_PART_BYTES,
    });
  });

  app.post('/api/telegram/upload/init', jsonParser, (req, res) => {
    const body = (req.body || {}) as {
      deviceId?: string;
      fileName?: string;
      mimeType?: string;
      fileSize?: number;
      totalChunks?: number;
    };

    const rawDevice = String(body.deviceId || '').trim();
    const deviceScopeId = rawDevice && isValidPeerId(rawDevice) ? rawDevice : 'admin_panel';
    const fileName =
      truncateUtf8(String(body.fileName || 'attachment').trim(), MAX_FILENAME_LENGTH) ||
      'attachment';
    const mimeType = String(body.mimeType || 'application/octet-stream').trim();
    const fileSize = Number(body.fileSize || 0);
    const totalChunks = Number(body.totalChunks || 0);

    if (!Number.isFinite(fileSize) || fileSize <= 0 || fileSize > MAX_TELEGRAM_BOT_FILE_BYTES) {
      res.status(413).json({
        error: `File size must be between 1 byte and ${Math.round(MAX_TELEGRAM_BOT_FILE_BYTES / (1024 * 1024))} MB.`,
      });
      return;
    }
    if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 48) {
      res.status(400).json({ error: 'Invalid chunk count.' });
      return;
    }

    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const uploadId = generateId();
    chunkSessions.set(uploadId, {
      uploadId,
      deviceScopeId,
      fileName,
      mimeType,
      fileSize,
      totalChunks,
      parts: new Map(),
      createdAtMs: Date.now(),
    });

    res.status(201).json({
      uploadId,
      chunkSize: TELEGRAM_UPLOAD_CHUNK_BYTES,
    });
  });

  app.post('/api/telegram/upload/chunk', async (req, res) => {
    const uploadId = String(req.query.uploadId || '').trim();
    const index = Number(req.query.index);
    const session = chunkSessions.get(uploadId);

    if (!session) {
      res.status(404).json({ error: 'Upload session not found or expired.' });
      return;
    }
    if (!Number.isInteger(index) || index < 0 || index >= session.totalChunks) {
      res.status(400).json({ error: 'Invalid chunk index.' });
      return;
    }

    const partTempPath = resolveSafeTempPath(`${uploadId}_p${index}.tmp`);
    const writeStream = fs.createWriteStream(partTempPath);
    const headChunks: Buffer[] = [];
    let headBytesCollected = 0;
    let partBytes = 0;
    let aborted = false;
    const maxPartBytes = TELEGRAM_UPLOAD_CHUNK_BYTES + 2 * 1024 * 1024;

    const cleanupPart = () => {
      try {
        writeStream.destroy();
      } catch {
        // Ignore
      }
      void fsp.unlink(partTempPath).catch(() => {});
    };

    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      partBytes += chunk.length;
      if (partBytes > maxPartBytes) {
        aborted = true;
        cleanupPart();
        if (!res.headersSent) {
          res.status(413).json({ error: 'Chunk exceeds allowed part size.' });
        }
        req.destroy();
        return;
      }
      if (index === 0 && headBytesCollected < 512) {
        const needed = Math.min(chunk.length, 512 - headBytesCollected);
        headChunks.push(chunk.subarray(0, needed));
        headBytesCollected += needed;
      }
      if (!writeStream.write(chunk)) {
        req.pause();
      }
    });

    writeStream.on('drain', () => {
      if (!aborted) req.resume();
    });

    req.on('error', () => {
      if (aborted) return;
      aborted = true;
      cleanupPart();
      if (!res.headersSent) {
        res.status(400).json({ error: 'Chunk upload stream interrupted.' });
      }
    });

    req.on('aborted', () => {
      if (aborted) return;
      aborted = true;
      cleanupPart();
    });

    writeStream.on('error', () => {
      if (aborted) return;
      aborted = true;
      cleanupPart();
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to buffer chunk stream.' });
      }
    });

    req.on('end', () => {
      if (aborted) return;
      writeStream.end(async () => {
        if (aborted) return;
        if (partBytes <= 0) {
          cleanupPart();
          res.status(400).json({ error: 'Uploaded chunk is empty.' });
          return;
        }
        try {
          if (index === 0 && headChunks.length > 0) {
            session.headBytes = new Uint8Array(Buffer.concat(headChunks));
          }

          const token = getTelegramToken();
          const chatId = token ? await resolveTelegramChatId(token) : null;
          let telegramFileId: string | undefined;
          let reason: string | undefined;

          if (token && chatId) {
            const bytes = await fsp.readFile(partTempPath);
            const partName = `chunk_${String(index).padStart(4, '0')}.bin`;
            const up = await uploadBufferToTelegramDocument(
              token,
              chatId,
              bytes,
              partName,
              'application/octet-stream',
            );
            if (up.fileId) {
              telegramFileId = up.fileId;
            } else {
              reason = up.reason;
            }
          } else if (!token) {
            reason = 'TELEGRAM_BOT_TOKEN secret not set yet.';
          } else {
            reason = 'Send /start to @bdarmyyy_bot on Telegram to activate storage chat.';
          }

          const previous = session.parts.get(index);
          if (previous && previous.tempPath !== partTempPath) {
            await fsp.unlink(previous.tempPath).catch(() => {});
          }

          session.parts.set(index, {
            index,
            size: partBytes,
            tempPath: partTempPath,
            telegramFileId,
            reason,
          });

          res.status(200).json({
            ok: true,
            index,
            size: partBytes,
            telegramPart: Boolean(telegramFileId),
          });
        } catch (err) {
          cleanupPart();
          if (!res.headersSent) {
            res.status(500).json({
              error: err instanceof Error ? err.message : 'Failed to store upload chunk.',
            });
          }
        }
      });
    });
  });

  app.post('/api/telegram/upload/complete', jsonParser, async (req, res) => {
    const body = (req.body || {}) as { uploadId?: string };
    const uploadId = String(body.uploadId || '').trim();
    const session = chunkSessions.get(uploadId);

    if (!session) {
      res.status(404).json({ error: 'Upload session not found or expired.' });
      return;
    }

    if (session.parts.size !== session.totalChunks) {
      res.status(400).json({
        error: `Upload incomplete: received ${session.parts.size} of ${session.totalChunks} chunks.`,
      });
      return;
    }

    const orderedParts: ChunkUploadPart[] = [];
    for (let i = 0; i < session.totalChunks; i++) {
      const p = session.parts.get(i);
      if (!p) {
        res.status(400).json({ error: `Missing chunk ${i}.` });
        return;
      }
      orderedParts.push(p);
    }

    const assembledTempId = generateId();
    const assembledTempPath = resolveSafeTempPath(`${assembledTempId}.tmp`);

    try {
      const outStream = fs.createWriteStream(assembledTempPath);
      try {
        for (const part of orderedParts) {
          await appendFileToWriteStream(outStream, part.tempPath);
        }
        await new Promise<void>((resolve, reject) => {
          outStream.on('error', reject);
          outStream.end(() => resolve());
        });
      } catch (err) {
        outStream.destroy();
        throw err;
      }

      const actualSize = orderedParts.reduce((sum, p) => sum + p.size, 0);
      const headBytes = session.headBytes ?? new Uint8Array(0);
      const container = detectMpegTsBuffer(headBytes) ? 'mpegts' : 'standard';
      const mimeType = normalizeMediaMimeType(session.fileName, session.mimeType, container);
      const kind = container === 'mpegts' ? 'video' : classifyFileKind(session.fileName, mimeType);

      const allPartsOnTelegram = orderedParts.every((p) => Boolean(p.telegramFileId));
      const token = getTelegramToken();
      const chatId = token ? await resolveTelegramChatId(token) : null;
      let fallbackReason = orderedParts.find((p) => p.reason)?.reason || '';

      if (allPartsOnTelegram && token && chatId) {
        const tgParts = orderedParts.map((p) => ({
          fileId: p.telegramFileId!,
          size: p.size,
        }));
        const manifest: TelegramManifestV1 = {
          __chatmeetManifest: 1,
          fileName: session.fileName,
          mimeType,
          fileSize: actualSize,
          container,
          kind,
          parts: tgParts,
        };
        const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
        const manifestUp = await uploadBufferToTelegramDocument(
          token,
          chatId,
          manifestBytes,
          `${session.fileName}.manifest.json`,
          'application/json',
        );

        if (manifestUp.fileId) {
          const cachePath = resolveSafeTelegramCachePath(manifestUp.fileId);
          await fsp.rename(assembledTempPath, cachePath);
          registerTelegramAsset({
            fileId: manifestUp.fileId,
            fileName: session.fileName,
            mimeType,
            fileSize: actualSize,
            container,
            kind,
            parts: tgParts,
            createdAtMs: Date.now(),
          });
          await cleanupChunkSession(session);
          res.status(201).json({
            storage: 'telegram',
            telegramReady: true,
            telegramFileId: manifestUp.fileId,
            mediaId: manifestUp.fileId,
            streamUrl: `/api/telegram/file/${manifestUp.fileId}`,
            fileName: session.fileName,
            mimeType,
            fileSize: actualSize,
            container,
            kind,
          });
          return;
        }
        fallbackReason = manifestUp.reason || 'Failed to persist Telegram manifest.';
      }

      const localPath = resolveSafeMediaPath(assembledTempId);
      await fsp.rename(assembledTempPath, localPath);
      const meta = registerMediaAsset({
        mediaId: assembledTempId,
        deviceId: session.deviceScopeId,
        fileName: session.fileName,
        mimeType,
        fileSize: actualSize,
        container,
        kind,
        createdAtMs: Date.now(),
      });
      await cleanupChunkSession(session);
      res.status(201).json({
        storage: 'local',
        telegramReady: false,
        reason: fallbackReason || 'Saved to local stream cache.',
        mediaId: meta.mediaId,
        streamUrl: `/api/media/${meta.mediaId}`,
        fileName: meta.fileName,
        mimeType: meta.mimeType,
        fileSize: meta.fileSize,
        container: meta.container,
        kind: meta.kind,
      });
    } catch (err) {
      await fsp.unlink(assembledTempPath).catch(() => {});
      await cleanupChunkSession(session);
      console.error('Failed to complete chunked Telegram upload:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to finalize chunked video upload.' });
      }
    }
  });

  const handleSingleTelegramUpload = async (req: Request, res: Response) => {
    const rawDeviceHeader = String(req.headers['x-device-id'] || '').trim();
    const deviceScopeId =
      rawDeviceHeader && isValidPeerId(rawDeviceHeader) ? rawDeviceHeader : 'admin_panel';

    let decodedFileName = 'attachment';
    const rawFileNameHeader = String(req.headers['x-file-name'] || '');
    if (rawFileNameHeader) {
      try {
        decodedFileName = decodeURIComponent(rawFileNameHeader);
      } catch {
        decodedFileName = rawFileNameHeader;
      }
    }
    const safeFileName =
      truncateUtf8(decodedFileName.trim(), MAX_FILENAME_LENGTH) || 'attachment';
    const rawMime = String(req.headers['x-mime-type'] || req.headers['content-type'] || '');

    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const tempMediaId = generateId();
    const tempPath = resolveSafeTempPath(`${tempMediaId}.tmp`);
    const writeStream = fs.createWriteStream(tempPath);
    const headChunks: Buffer[] = [];
    let headBytesCollected = 0;
    let totalBytes = 0;
    let aborted = false;

    const cleanupTemp = () => {
      try {
        writeStream.destroy();
      } catch {
        // Ignore
      }
      void fsp.unlink(tempPath).catch(() => {});
    };

    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_TELEGRAM_BOT_FILE_BYTES) {
        aborted = true;
        cleanupTemp();
        if (!res.headersSent) {
          res.status(413).json({
            error: `File is too large. Maximum allowed size is ${Math.round(MAX_TELEGRAM_BOT_FILE_BYTES / (1024 * 1024))} MB.`,
          });
        }
        req.destroy();
        return;
      }
      if (headBytesCollected < 512) {
        const needed = Math.min(chunk.length, 512 - headBytesCollected);
        headChunks.push(chunk.subarray(0, needed));
        headBytesCollected += needed;
      }
      if (!writeStream.write(chunk)) {
        req.pause();
      }
    });

    writeStream.on('drain', () => {
      if (!aborted) req.resume();
    });

    req.on('error', () => {
      if (aborted) return;
      aborted = true;
      cleanupTemp();
      if (!res.headersSent) {
        res.status(400).json({ error: 'Upload stream interrupted.' });
      }
    });

    req.on('aborted', () => {
      if (aborted) return;
      aborted = true;
      cleanupTemp();
    });

    writeStream.on('error', () => {
      if (aborted) return;
      aborted = true;
      cleanupTemp();
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to buffer upload stream.' });
      }
    });

    req.on('end', () => {
      if (aborted) return;
      writeStream.end(async () => {
        if (aborted) return;
        if (totalBytes <= 0) {
          cleanupTemp();
          res.status(400).json({ error: 'Uploaded file is empty.' });
          return;
        }

        try {
          const headerBytes = new Uint8Array(Buffer.concat(headChunks));
          const container = detectMpegTsBuffer(headerBytes) ? 'mpegts' : 'standard';
          const mimeType = normalizeMediaMimeType(safeFileName, rawMime, container);
          const kind = container === 'mpegts' ? 'video' : classifyFileKind(safeFileName, mimeType);

          const token = getTelegramToken();
          const chatId = token ? await resolveTelegramChatId(token) : null;
          let fallbackReason = '';

          if (token && chatId) {
            if (totalBytes <= MAX_TELEGRAM_SINGLE_PART_BYTES) {
              const fileBytes = await fsp.readFile(tempPath);
              const up = await uploadBufferToTelegramDocument(
                token,
                chatId,
                fileBytes,
                safeFileName,
                mimeType,
              );
              if (up.fileId) {
                const cachePath = resolveSafeTelegramCachePath(up.fileId);
                await fsp.rename(tempPath, cachePath);
                registerTelegramAsset({
                  fileId: up.fileId,
                  fileName: safeFileName,
                  mimeType,
                  fileSize: totalBytes,
                  container,
                  kind,
                  createdAtMs: Date.now(),
                });
                res.status(201).json({
                  storage: 'telegram',
                  telegramReady: true,
                  telegramFileId: up.fileId,
                  mediaId: up.fileId,
                  streamUrl: `/api/telegram/file/${up.fileId}`,
                  fileName: safeFileName,
                  mimeType,
                  fileSize: totalBytes,
                  container,
                  kind,
                });
                return;
              }
              fallbackReason = up.reason || 'Telegram Bot upload did not return a file ID.';
            } else {
              const manifestRes = await uploadLargeLocalFileAsTelegramManifest({
                token,
                chatId,
                sourcePath: tempPath,
                fileName: safeFileName,
                mimeType,
                fileSize: totalBytes,
                container,
                kind,
              });
              if ('fileId' in manifestRes) {
                const cachePath = resolveSafeTelegramCachePath(manifestRes.fileId);
                await fsp.rename(tempPath, cachePath);
                registerTelegramAsset({
                  fileId: manifestRes.fileId,
                  fileName: safeFileName,
                  mimeType,
                  fileSize: totalBytes,
                  container,
                  kind,
                  parts: manifestRes.parts,
                  createdAtMs: Date.now(),
                });
                res.status(201).json({
                  storage: 'telegram',
                  telegramReady: true,
                  telegramFileId: manifestRes.fileId,
                  mediaId: manifestRes.fileId,
                  streamUrl: `/api/telegram/file/${manifestRes.fileId}`,
                  fileName: safeFileName,
                  mimeType,
                  fileSize: totalBytes,
                  container,
                  kind,
                });
                return;
              }
              fallbackReason = manifestRes.reason;
            }
          } else if (!token) {
            fallbackReason = 'TELEGRAM_BOT_TOKEN secret not set yet.';
          } else {
            fallbackReason = 'Send /start to @bdarmyyy_bot on Telegram to activate storage chat.';
          }

          // Smooth local media fallback so uploads never fail even before Secret /start is finished
          const localPath = resolveSafeMediaPath(tempMediaId);
          await fsp.rename(tempPath, localPath);
          const meta = registerMediaAsset({
            mediaId: tempMediaId,
            deviceId: deviceScopeId,
            fileName: safeFileName,
            mimeType,
            fileSize: totalBytes,
            container,
            kind,
            createdAtMs: Date.now(),
          });

          res.status(201).json({
            storage: 'local',
            telegramReady: false,
            reason: fallbackReason,
            mediaId: meta.mediaId,
            streamUrl: `/api/media/${meta.mediaId}`,
            fileName: meta.fileName,
            mimeType: meta.mimeType,
            fileSize: meta.fileSize,
            container: meta.container,
            kind: meta.kind,
          });
        } catch (err) {
          cleanupTemp();
          console.error('Failed to finalize Telegram upload:', err instanceof Error ? err.message : err);
          if (!res.headersSent) {
            res.status(500).json({ error: 'Failed to finalize uploaded media.' });
          }
        }
      });
    });
  };

  app.post('/api/telegram/upload', (req, res) => {
    void handleSingleTelegramUpload(req, res);
  });

  app.put('/api/telegram/upload', (req, res) => {
    void handleSingleTelegramUpload(req, res);
  });

  const handleServeTelegramStream = async (req: Request, res: Response, isHead: boolean) => {
    const fileId = String(req.params.fileId || '').trim();
    if (!isValidTelegramFileId(fileId)) {
      res.status(400).json({ error: 'Invalid Telegram file ID.' });
      return;
    }

    let cachePath: string;
    try {
      cachePath = resolveSafeTelegramCachePath(fileId);
    } catch {
      res.status(400).json({ error: 'Invalid Telegram file path.' });
      return;
    }

    const meta = getTelegramAsset(fileId);
    let cachedExists = false;
    try {
      await fsp.access(cachePath);
      cachedExists = true;
    } catch {
      cachedExists = false;
    }

    if (!cachedExists) {
      const token = getTelegramToken();
      if (!token) {
        res.status(404).json({ error: 'Media file not cached and Telegram token is not configured.' });
        return;
      }

      try {
        const fetched = await fetchTelegramFileBytes(token, fileId);
        if (!fetched) {
          res.status(404).json({ error: 'Telegram media file not found.' });
          return;
        }

        const { bytes: buf, remotePath } = fetched;
        fs.mkdirSync(MEDIA_DIR, { recursive: true });
        const tmpName = `${generateId()}.tmp`;
        const tmpPath = resolveSafeTempPath(tmpName);

        let parsedManifest: TelegramManifestV1 | null = null;
        if (buf.length < 256 * 1024 && buf[0] === 0x7b) {
          try {
            const candidate = JSON.parse(buf.toString('utf8')) as Partial<TelegramManifestV1>;
            if (
              candidate.__chatmeetManifest === 1 &&
              Array.isArray(candidate.parts) &&
              candidate.parts.length > 0
            ) {
              parsedManifest = candidate as TelegramManifestV1;
            }
          } catch {
            parsedManifest = null;
          }
        }

        if (parsedManifest) {
          const outStream = fs.createWriteStream(tmpPath);
          try {
            for (const part of parsedManifest.parts) {
              const partData = await fetchTelegramFileBytes(token, part.fileId);
              if (!partData) {
                throw new Error(`Missing Telegram chunk ${part.fileId}`);
              }
              if (!outStream.write(partData.bytes)) {
                await new Promise<void>((resolve) => outStream.once('drain', resolve));
              }
            }
            await new Promise<void>((resolve, reject) => {
              outStream.on('error', reject);
              outStream.end(() => resolve());
            });
            await fsp.rename(tmpPath, cachePath);

            registerTelegramAsset({
              fileId,
              fileName: parsedManifest.fileName || 'telegram_video.mp4',
              mimeType: parsedManifest.mimeType || 'video/mp4',
              fileSize: parsedManifest.fileSize || 0,
              container: parsedManifest.container || 'standard',
              kind: parsedManifest.kind || 'video',
              parts: parsedManifest.parts,
              createdAtMs: Date.now(),
            });
          } catch (err) {
            outStream.destroy();
            await fsp.unlink(tmpPath).catch(() => {});
            throw err;
          }
        } else {
          await fsp.writeFile(tmpPath, buf);
          await fsp.rename(tmpPath, cachePath);

          if (!meta) {
            const inferredName = path.basename(remotePath) || 'telegram_media';
            const headBytes = new Uint8Array(buf.subarray(0, Math.min(512, buf.length)));
            const container = detectMpegTsBuffer(headBytes) ? 'mpegts' : 'standard';
            const mimeType = normalizeMediaMimeType(inferredName, '', container);
            const kind = container === 'mpegts' ? 'video' : classifyFileKind(inferredName, mimeType);
            registerTelegramAsset({
              fileId,
              fileName: inferredName,
              mimeType,
              fileSize: buf.length,
              container,
              kind,
              createdAtMs: Date.now(),
            });
          }
        }
      } catch {
        res.status(502).json({ error: 'Unable to reach Telegram storage upstream.' });
        return;
      }
    }

    const refreshedMeta = getTelegramAsset(fileId);
    await serveFileWithRanges(
      req,
      res,
      isHead,
      cachePath,
      refreshedMeta?.mimeType || 'application/octet-stream',
      refreshedMeta?.fileName || 'telegram_media',
    );
  };

  app.head('/api/telegram/file/:fileId', (req, res) => {
    void handleServeTelegramStream(req, res, true);
  });

  app.get('/api/telegram/file/:fileId', (req, res) => {
    void handleServeTelegramStream(req, res, false);
  });

  // ---------------------------------------------------------------------------
  // Devices & Call State API
  // ---------------------------------------------------------------------------
  app.get('/api/devices', (_req, res) => {
    res.json({ devices: listDevices() });
  });

  app.get('/api/devices/presence', (_req, res) => {
    res.json({ presence: buildPresenceSnapshot(), serverTimeMs: Date.now() });
  });

  app.post('/api/devices/presence', jsonParser, (req, res) => {
    const body = (req.body || {}) as { deviceId?: string; online?: boolean };
    const cleanId = String(body.deviceId || '').trim();
    if (!isValidPeerId(cleanId)) {
      res.status(400).json({ error: 'Invalid device identifier.' });
      return;
    }
    const status = setDevicePresence(cleanId, body.online !== false);
    if (!status) {
      res.status(400).json({ error: 'Unable to update presence.' });
      return;
    }
    res.json({ ok: true, deviceId: cleanId, ...status });
  });

  app.get('/api/devices/:deviceId', (req, res) => {
    const device = getDevice(String(req.params.deviceId || ''));
    if (!device) {
      res.status(404).json({ error: 'Device not found.' });
      return;
    }
    res.json({ device });
  });

  app.post('/api/devices/register', jsonParser, (req, res) => {
    try {
      const { deviceId, name } = (req.body || {}) as { deviceId?: string; name?: string };
      const device = registerDevice(String(deviceId || ''), String(name || 'Israt Jahan'));
      broadcastEvent({ type: 'devices:changed', deviceId: device.deviceId });
      broadcastEvent({ type: 'device:changed', deviceId: device.deviceId });
      res.json({ device });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid request.' });
    }
  });

  app.patch('/api/devices/:deviceId/call-state', jsonParser, (req, res) => {
    try {
      const deviceId = String(req.params.deviceId || '');
      const body = (req.body || {}) as {
        callState?: DeviceCallState;
        activeRoomId?: string;
        callId?: string;
        name?: string;
      };
      if (!body.callState) {
        res.status(400).json({ error: 'Missing callState.' });
        return;
      }
      const device = updateDeviceCallState(deviceId, {
        callState: body.callState,
        activeRoomId: body.activeRoomId,
        callId: body.callId,
        name: body.name,
      });
      broadcastEvent({ type: 'devices:changed', deviceId: device.deviceId });
      broadcastEvent({ type: 'device:changed', deviceId: device.deviceId });
      res.json({ device });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update call state.';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  app.delete('/api/devices/:deviceId', (req, res) => {
    try {
      const deviceId = String(req.params.deviceId || '');
      deleteDevice(deviceId);
      broadcastEvent({ type: 'devices:changed', deviceId });
      broadcastEvent({ type: 'device:changed', deviceId });
      broadcastEvent({ type: 'messages:changed', deviceId });
      res.json({ deleted: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete device.' });
    }
  });

  // ---------------------------------------------------------------------------
  // Real-Time Inbox Messages API
  // ---------------------------------------------------------------------------
  app.get('/api/devices/:deviceId/messages', (req, res) => {
    const deviceId = String(req.params.deviceId || '');
    if (!isValidPeerId(deviceId)) {
      res.status(400).json({ error: 'Invalid device ID.' });
      return;
    }
    const rawLimit = Number(req.query.limit || 50);
    const messages = listDeviceMessages(deviceId, Number.isFinite(rawLimit) ? rawLimit : 50);
    res.json({ messages });
  });

  app.post('/api/devices/:deviceId/messages/text', jsonParser, (req, res) => {
    try {
      const deviceId = String(req.params.deviceId || '');
      const body = (req.body || {}) as {
        sender?: 'web' | 'device';
        text?: string;
        senderDeviceName?: string;
      };
      const message = addTextMessage({
        deviceId,
        sender: body.sender === 'device' ? 'device' : 'web',
        text: String(body.text || ''),
        senderDeviceName: body.senderDeviceName,
      });
      broadcastEvent({ type: 'messages:changed', deviceId });
      broadcastEvent({ type: 'devices:changed', deviceId });
      res.status(201).json({ message });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to send message.' });
    }
  });

  app.post('/api/devices/:deviceId/messages/media', jsonParser, (req, res) => {
    try {
      const deviceId = String(req.params.deviceId || '');
      const body = (req.body || {}) as {
        sender?: 'web' | 'device';
        mediaId?: string;
        text?: string;
        senderDeviceName?: string;
      };
      const message = addMediaMessage({
        deviceId,
        sender: body.sender === 'device' ? 'device' : 'web',
        mediaId: String(body.mediaId || ''),
        text: body.text,
        senderDeviceName: body.senderDeviceName,
      });
      broadcastEvent({ type: 'messages:changed', deviceId });
      broadcastEvent({ type: 'devices:changed', deviceId });
      res.status(201).json({ message });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to attach media.' });
    }
  });

  app.delete('/api/devices/:deviceId/messages/:messageId', (req, res) => {
    try {
      const deviceId = String(req.params.deviceId || '');
      const messageId = String(req.params.messageId || '');
      deleteDeviceMessage(deviceId, messageId);
      broadcastEvent({ type: 'messages:changed', deviceId });
      res.json({ deleted: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete message.' });
    }
  });

  app.delete('/api/devices/:deviceId/messages', (req, res) => {
    try {
      const deviceId = String(req.params.deviceId || '');
      clearDeviceMessages(deviceId);
      broadcastEvent({ type: 'messages:changed', deviceId });
      res.json({ cleared: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to clear inbox.' });
    }
  });

  // ---------------------------------------------------------------------------
  // WebRTC Signaling Rooms API
  // ---------------------------------------------------------------------------
  app.post('/api/rooms', jsonParser, (req, res) => {
    try {
      const { roomCode, broadcasterId } = (req.body || {}) as {
        roomCode?: string;
        broadcasterId?: string;
      };
      const room = createRoom(String(roomCode || ''), String(broadcasterId || ''));
      broadcastEvent({ type: 'room:changed', roomCode: room.roomCode });
      broadcastEvent({ type: 'active_broadcast:changed' });
      res.status(201).json({ room });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create room.' });
    }
  });

  app.get('/api/rooms/:roomCode', (req, res) => {
    const room = getRoom(String(req.params.roomCode || '').toUpperCase());
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    res.json({ room });
  });

  app.patch('/api/rooms/:roomCode', jsonParser, (req, res) => {
    const roomCode = String(req.params.roomCode || '').toUpperCase();
    const { status } = (req.body || {}) as { status?: 'live' | 'ended' };
    if (status !== 'live' && status !== 'ended') {
      res.status(400).json({ error: 'Invalid status.' });
      return;
    }
    const room = updateRoomStatus(roomCode, status);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    broadcastEvent({ type: 'room:changed', roomCode });
    broadcastEvent({ type: 'active_broadcast:changed' });
    res.json({ room });
  });

  app.get('/api/rooms/:roomCode/viewers', (req, res) => {
    const roomCode = String(req.params.roomCode || '').toUpperCase();
    if (!isValidRoomCode(roomCode)) {
      res.status(400).json({ error: 'Invalid room code.' });
      return;
    }
    res.json({ viewers: listRoomViewers(roomCode) });
  });

  app.post('/api/rooms/:roomCode/viewers', jsonParser, (req, res) => {
    try {
      const roomCode = String(req.params.roomCode || '').toUpperCase();
      const { viewerId } = (req.body || {}) as { viewerId?: string };
      const viewer = createRoomViewer(roomCode, String(viewerId || ''));
      broadcastEvent({ type: 'room:changed', roomCode });
      res.status(201).json({ viewer });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to join room.' });
    }
  });

  app.patch('/api/rooms/:roomCode/viewers/:viewerId', jsonParser, (req, res) => {
    try {
      const roomCode = String(req.params.roomCode || '').toUpperCase();
      const viewerId = String(req.params.viewerId || '');
      const body = (req.body || {}) as {
        status?: 'waiting' | 'offered' | 'connected' | 'closed';
        offerSdp?: string;
        answerSdp?: string;
      };
      if (!body.status) {
        res.status(400).json({ error: 'Missing viewer status.' });
        return;
      }
      const viewer = updateRoomViewer(roomCode, viewerId, {
        status: body.status,
        offerSdp: body.offerSdp,
        answerSdp: body.answerSdp,
      });
      broadcastEvent({ type: 'room:changed', roomCode, viewerId });
      res.json({ viewer });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update viewer.' });
    }
  });

  app.post('/api/rooms/:roomCode/viewers/:viewerId/candidates', jsonParser, (req, res) => {
    try {
      const roomCode = String(req.params.roomCode || '').toUpperCase();
      const viewerId = String(req.params.viewerId || '');
      const body = (req.body || {}) as {
        role?: 'offer' | 'answer';
        candidateId?: string;
        candidate?: string;
        sdpMid?: string;
        sdpMLineIndex?: number;
      };
      const item = addIceCandidate({
        roomCode,
        viewerId,
        role: body.role === 'answer' ? 'answer' : 'offer',
        candidateId: String(body.candidateId || generateId()),
        candidate: String(body.candidate || ''),
        sdpMid: body.sdpMid,
        sdpMLineIndex: body.sdpMLineIndex,
      });
      broadcastEvent({
        type: 'room:candidate',
        roomCode,
        viewerId,
        role: body.role === 'answer' ? 'answer' : 'offer',
      });
      res.status(201).json({ candidate: item });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to add candidate.' });
    }
  });

  app.get('/api/rooms/:roomCode/viewers/:viewerId/candidates', (req, res) => {
    const roomCode = String(req.params.roomCode || '').toUpperCase();
    const viewerId = String(req.params.viewerId || '');
    const role = req.query.role === 'answer' ? 'answer' : 'offer';
    const room = getRoom(roomCode);
    const viewer = room?.viewers?.[viewerId];
    if (!viewer) {
      res.json({ candidates: [] });
      return;
    }
    res.json({
      candidates: role === 'offer' ? viewer.offerCandidates : viewer.answerCandidates,
    });
  });

  app.get('/api/active-broadcast', (_req, res) => {
    res.json({ activeBroadcast: getActiveBroadcast() });
  });

  app.get('/api/call-signal', (_req, res) => {
    res.json({ callSignal: getCallSignal() });
  });

  app.put('/api/call-signal', jsonParser, (req, res) => {
    try {
      const { callId, status } = (req.body || {}) as {
        callId?: string;
        status?: 'idle' | 'ringing' | 'accepted' | 'declined' | 'cancelled';
      };
      if (!status) {
        res.status(400).json({ error: 'Missing status.' });
        return;
      }
      const signal = setCallSignal(String(callId || generateId()), status);
      broadcastEvent({ type: 'call_signal:changed' });
      res.json({ callSignal: signal });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update call signal.' });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('/display', (_req, res) => {
      res.sendFile(path.join(distPath, 'display', 'index.html'));
    });
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Chat meet server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
