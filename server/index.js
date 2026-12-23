// Pure Node.js local HTTP server for Alfnimator (127.0.0.1 only, dynamic port 0)
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

// Note: Obfuscation to discourage casual editing of .alf files, NOT cryptographic security
// (the key is derived from a hardcoded string in source). Keep format byte-for-byte compatible.
const ALF_MAGIC = Buffer.from('ALF1', 'ascii');
const ALF_KEY = crypto
  .createHash('sha256')
  .update('Alfnimator::v2026.12.20::MuhammadAlfajriArraihan::EncryptedProjectKey')
  .digest();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.ico': 'image/x-icon',
};

/**
 * Compress and encrypt a project JSON object into a byte-compatible .alf Buffer.
 * @param {object} obj
 * @return {Buffer}
 */
function encryptAlf(obj) {
  const jsonBytes = Buffer.from(JSON.stringify(obj), 'utf8');
  const compressed = zlib.gzipSync(jsonBytes);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ALF_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([ALF_MAGIC, iv, authTag, encrypted]);
}

/**
 * Decrypt a .alf binary Buffer (or fallback to legacy plain JSON) into a project object.
 * @param {Buffer|Uint8Array} rawBytes
 * @return {object}
 */
function decryptAlf(rawBytes) {
  const buf = Buffer.from(rawBytes);
  if (buf.length > 32 && buf.subarray(0, 4).equals(ALF_MAGIC)) {
    const iv = buf.subarray(4, 16);
    const authTag = buf.subarray(16, 32);
    const ciphertext = buf.subarray(32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', ALF_KEY, iv);
    decipher.setAuthTag(authTag);
    const compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const jsonBytes = zlib.gunzipSync(compressed);
    return JSON.parse(jsonBytes.toString('utf8'));
  }
  return JSON.parse(buf.toString('utf8'));
}

/**
 * Check if a file exists on disk.
 * @param {string} p
 * @return {Promise<boolean>}
 */
async function fileExists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read complete HTTP request body into a Buffer.
 * @param {http.IncomingMessage} req
 * @return {Promise<Buffer>}
 */
function readRequestBuffer(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * Read and parse JSON HTTP request body.
 * @param {http.IncomingMessage} req
 * @return {Promise<any>}
 */
async function readRequestJson(req) {
  const buf = await readRequestBuffer(req);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

/**
 * Send JSON HTTP response.
 * @param {http.ServerResponse} res
 * @param {any} data
 * @param {number} status
 */
function sendJson(res, data, status = 200) {
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
  });
  res.end(body);
}

/**
 * Sanitize project ID to prevent path traversal.
 * @param {string} id
 * @return {string|null}
 */
function sanitizeProjectId(id) {
  if (!id || typeof id !== 'string') return null;
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Generate a unique project ID.
 * @return {string}
 */
function generateProjectId() {
  return `alf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Create default empty project structure.
 * @param {object} payload
 * @param {string} version
 * @return {object}
 */
function createDefaultProject(payload, version) {
  const now = new Date().toISOString();
  const id = generateProjectId();
  const width = Math.max(64, Math.min(4096, Number(payload.width) || 1280));
  const height = Math.max(64, Math.min(4096, Number(payload.height) || 720));
  const fps = Math.max(1, Math.min(60, Number(payload.fps) || 12));

  return {
    id,
    version,
    name: String(payload.name || 'Untitled Animation').trim() || 'Untitled Animation',
    width,
    height,
    fps,
    createdAt: now,
    lastOpened: now,
    currentScreenIndex: 0,
    showAnimTemplate: false,
    timelapseEnabled: true,
    onionSkin: {
      enabled: false,
      prevCount: 1,
      nextCount: 1,
      opacity: 0.35,
      prevColor: '#22c55e',
      nextColor: '#ef4444',
    },
    palette: [
      '#000000', '#333333', '#666666', '#999999', '#cccccc', '#ffffff',
      '#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#8b5cf6',
    ],
    screens: [
      {
        id: `screen_${Date.now()}_1`,
        title: 'Screen 1',
        startPlayFrame: 0,
        frames: [
          {
            id: `frame_${Date.now()}_1`,
            duration: 1,
            layers: [
              {
                id: `layer_${Date.now()}_1`,
                name: 'Layer 1',
                visible: true,
                opacity: 1,
                blendMode: 'source-over',
                dataUrl: null,
              },
            ],
          },
        ],
      },
    ],
  };
}

/**
 * Start the Alfnimator Node.js HTTP server bound strictly to 127.0.0.1 on an OS-assigned free port.
 * @param {{publicDir: string, nodeModulesDir: string, version?: string, port?: number}} options
 * @return {Promise<{server: http.Server, port: number, url: string, importAlfFile: Function, getProjectsDir: Function}>}
 */
async function startServer({ publicDir, nodeModulesDir, version = 'v2026.12.20', port = 0 }) {
  const userConfigDir = path.resolve(process.env.ALFNIMATOR_CONFIG_DIR || path.join(os.homedir(), '.alfnimator'));
  const userConfigFile = path.join(userConfigDir, 'config.json');
  const defaultProjectsDir = path.resolve(
    process.env.ALFNIMATOR_PROJECTS_DIR || path.join(os.homedir(), 'Documents', 'Alfnimator Projects')
  );

  await fsp.mkdir(userConfigDir, { recursive: true });

  async function loadProjectsDir() {
    try {
      if (await fileExists(userConfigFile)) {
        const cfg = JSON.parse(await fsp.readFile(userConfigFile, 'utf8'));
        if (cfg?.projectsDir && typeof cfg.projectsDir === 'string') {
          await fsp.mkdir(cfg.projectsDir, { recursive: true });
          return path.resolve(cfg.projectsDir);
        }
      }
    } catch {
      // Fallback to default folder
    }
    await fsp.mkdir(defaultProjectsDir, { recursive: true });
    return defaultProjectsDir;
  }

  let projectsDir = await loadProjectsDir();

  const getProjectPath = (id) => path.join(projectsDir, `${id}.alf`);
  const getLegacyProjectPath = (id) => path.join(projectsDir, `${id}.alf.json`);
  const getMediaDir = (id) => path.join(projectsDir, `${id}_media`);
  const getTimelapseDir = (id) => path.join(projectsDir, `${id}_timelapse`);

  async function readProjectById(id) {
    if (await fileExists(getProjectPath(id))) {
      return decryptAlf(await fsp.readFile(getProjectPath(id)));
    }
    if (await fileExists(getLegacyProjectPath(id))) {
      return decryptAlf(await fsp.readFile(getLegacyProjectPath(id)));
    }
    return null;
  }

  async function writeProjectById(id, projectObj) {
    await fsp.mkdir(projectsDir, { recursive: true });
    await fsp.writeFile(getProjectPath(id), encryptAlf(projectObj));
    const legacy = getLegacyProjectPath(id);
    if (await fileExists(legacy)) {
      await fsp.unlink(legacy).catch(() => {});
    }
  }

  async function listTimelapseFiles(id) {
    try {
      const files = await fsp.readdir(getTimelapseDir(id));
      return files.filter((f) => /\.(webp|jpg|jpeg|png)$/i.test(f)).sort();
    } catch {
      return [];
    }
  }

  async function listProjects() {
    await fsp.mkdir(projectsDir, { recursive: true });
    const files = await fsp.readdir(projectsDir);
    const items = [];
    const seenIds = new Set();

    for (const file of files) {
      if (!file.endsWith('.alf') && !file.endsWith('.alf.json')) continue;
      try {
        const content = decryptAlf(await fsp.readFile(path.join(projectsDir, file)));
        if (!content || !content.id || seenIds.has(content.id)) continue;
        seenIds.add(content.id);

        const totalFrames = Array.isArray(content.screens)
          ? content.screens.reduce((acc, s) => acc + (Array.isArray(s.frames) ? s.frames.length : 0), 0)
          : (Array.isArray(content.frames) ? content.frames.length : 1);

        items.push({
          id: content.id,
          name: content.name || 'Untitled Project',
          width: content.width || 1280,
          height: content.height || 720,
          fps: content.fps || 12,
          frameCount: totalFrames,
          thumbnail: content.thumbnail || null,
          customThumbnail: Boolean(content.customThumbnail),
          lastOpened: content.lastOpened || content.createdAt || new Date().toISOString(),
          createdAt: content.createdAt || new Date().toISOString(),
        });
      } catch {
        // Skip unreadable project files
      }
    }

    items.sort((a, b) => new Date(b.lastOpened).getTime() - new Date(a.lastOpened).getTime());
    return items;
  }

  /**
   * Import an encrypted .alf Buffer into the active projects folder (unpacking bundled media).
   * @param {Buffer} rawBuffer
   * @return {Promise<object>}
   */
  async function importAlfBuffer(rawBuffer) {
    const parsed = decryptAlf(rawBuffer);
    if (!parsed || typeof parsed !== 'object' || (!Array.isArray(parsed.frames) && !Array.isArray(parsed.screens))) {
      throw new Error('Format file project tidak valid.');
    }

    const now = new Date().toISOString();
    const newId = generateProjectId();
    const bundledMedia = parsed.__bundledMedia || {};
    delete parsed.__bundledMedia;

    const oldId = parsed.id;
    const mediaKeys = Object.keys(bundledMedia);
    if (mediaKeys.length > 0) {
      const mDir = getMediaDir(newId);
      await fsp.mkdir(mDir, { recursive: true });
      for (const fname of mediaKeys) {
        const safeFname = fname.replace(/[^a-zA-Z0-9._-]/g, '_');
        await fsp.writeFile(path.join(mDir, safeFname), Buffer.from(bundledMedia[fname], 'base64'));
      }
      if (Array.isArray(parsed.editing?.clips) && oldId) {
        parsed.editing.clips = parsed.editing.clips.map((c) => {
          if (typeof c.src === 'string' && c.src.includes(`/api/projects/${oldId}/media/`)) {
            return { ...c, src: c.src.replace(`/api/projects/${oldId}/media/`, `/api/projects/${newId}/media/`) };
          }
          return c;
        });
      }
    }

    const imported = {
      ...createDefaultProject(parsed, version),
      ...parsed,
      id: newId,
      lastOpened: now,
    };
    await writeProjectById(newId, imported);
    return imported;
  }

  /**
   * Open or import a .alf file from an absolute filesystem path (for file association / open dialog).
   * @param {string} filePath
   * @return {Promise<object>}
   */
  async function importAlfFile(filePath) {
    const resolvedPath = path.resolve(filePath);
    const parentDir = path.dirname(resolvedPath);
    // If the file is already inside the active projectsDir, open it directly without duplicating
    if (parentDir.toLowerCase() === projectsDir.toLowerCase()) {
      const base = path.basename(resolvedPath, '.alf');
      const existing = await readProjectById(base);
      if (existing) {
        existing.lastOpened = new Date().toISOString();
        await writeProjectById(existing.id, existing);
        return existing;
      }
    }
    const raw = await fsp.readFile(resolvedPath);
    return importAlfBuffer(raw);
  }

  async function buildShareableAlfPackage(id) {
    const project = await readProjectById(id);
    if (!project) return null;

    const bundledMedia = {};
    try {
      const mediaFiles = await fsp.readdir(getMediaDir(id));
      for (const fname of mediaFiles) {
        const fp = path.join(getMediaDir(id), fname);
        if (await fileExists(fp)) {
          bundledMedia[fname] = (await fsp.readFile(fp)).toString('base64');
        }
      }
    } catch {
      // No media directory
    }

    const safeName = String(project.name || 'Alfnimator_Project').replace(/[^a-zA-Z0-9_-]/g, '_');
    return {
      buffer: encryptAlf({ ...project, __bundledMedia: bundledMedia }),
      filename: `${safeName}.alf`,
    };
  }

  /**
   * Serve a static file (supports files inside Electron app.asar as well as normal disk).
   * @param {http.ServerResponse} res
   * @param {string} filePath
   */
  async function serveStaticFile(res, filePath) {
    try {
      const data = await fsp.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': data.length,
        'Cache-Control': 'no-cache',
      });
      res.end(data);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    }
  }

  /**
   * Stream media file with HTTP Range support for smooth HTML5 video/audio seeking.
   * @param {http.IncomingMessage} req
   * @param {http.ServerResponse} res
   * @param {string} filePath
   */
  async function serveMediaFile(req, res, filePath) {
    let st;
    try {
      st = await fsp.stat(filePath);
      if (!st.isFile()) throw new Error('Not file');
    } catch {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const size = st.size;
    const range = req.headers.range;

    if (range) {
      const match = range.match(/bytes=(\d*)-(\d*)/);
      if (match) {
        const start = match[1] ? parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(size - 1, parseInt(match[2], 10)) : size - 1;
        if (start <= end && start < size) {
          res.writeHead(206, {
            'Content-Type': contentType,
            'Content-Range': `bytes ${start}-${end}/${size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1,
          });
          fs.createReadStream(filePath, { start, end }).pipe(res);
          return;
        }
      }
    }

    res.writeHead(200, {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Content-Length': size,
    });
    fs.createReadStream(filePath).pipe(res);
  }

  /**
   * Handle all /api/* REST routes.
   * @param {http.IncomingMessage} req
   * @param {http.ServerResponse} res
   * @param {URL} url
   */
  async function handleApi(req, res, url) {
    const pathname = url.pathname;
    const method = req.method;

    // App Config
    if (pathname === '/api/config' && method === 'GET') {
      return sendJson(res, { projectsDir, defaultProjectsDir, version });
    }

    if (pathname === '/api/config/projects-dir' && method === 'PUT') {
      const body = await readRequestJson(req);
      if (!body?.projectsDir || typeof body.projectsDir !== 'string') {
        return sendJson(res, { error: 'Path folder tidak valid.' }, 400);
      }
      const target = path.resolve(body.projectsDir.trim());
      try {
        const st = await fsp.stat(target);
        if (!st.isDirectory()) {
          return sendJson(res, { error: 'Path bukan folder yang valid.' }, 400);
        }
      } catch {
        return sendJson(res, { error: 'Folder tidak ditemukan.' }, 400);
      }
      await fsp.writeFile(userConfigFile, JSON.stringify({ projectsDir: target }, null, 2));
      projectsDir = target;
      return sendJson(res, { ok: true, projectsDir });
    }

    // Projects list & create
    if (pathname === '/api/projects' && method === 'GET') {
      const projects = await listProjects();
      return sendJson(res, { projects, projectsDir });
    }

    if (pathname === '/api/projects' && method === 'POST') {
      const body = await readRequestJson(req);
      const project = createDefaultProject(body || {}, version);
      await writeProjectById(project.id, project);
      return sendJson(res, { project }, 201);
    }

    // Import .alf binary or legacy JSON
    if (pathname === '/api/projects/import' && method === 'POST') {
      try {
        const raw = await readRequestBuffer(req);
        const imported = await importAlfBuffer(raw);
        return sendJson(res, { project: imported }, 201);
      } catch (err) {
        return sendJson(res, { error: err?.message || 'File .alf tidak valid.' }, 400);
      }
    }

    // Export / Share encrypted .alf
    const exportAlfMatch = pathname.match(/^\/api\/projects\/([^/]+)\/export-alf$/);
    if (exportAlfMatch && method === 'GET') {
      const id = sanitizeProjectId(exportAlfMatch[1]);
      if (!id) return sendJson(res, { error: 'ID project tidak valid.' }, 400);
      const pkg = await buildShareableAlfPackage(id);
      if (!pkg) return sendJson(res, { error: 'Project tidak ditemukan.' }, 404);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${pkg.filename}"`,
        'Content-Length': pkg.buffer.length,
      });
      res.end(pkg.buffer);
      return;
    }

    // Media serve (Range streaming)
    const mediaFileMatch = pathname.match(/^\/api\/projects\/([^/]+)\/media\/([^/]+)$/);
    if (mediaFileMatch && method === 'GET') {
      const id = sanitizeProjectId(mediaFileMatch[1]);
      const fileName = mediaFileMatch[2].replace(/[^a-zA-Z0-9._-]/g, '');
      if (!id || !fileName) return sendJson(res, { error: 'Invalid media file.' }, 400);
      const base = path.resolve(getMediaDir(id));
      const full = path.resolve(path.join(base, fileName));
      if (!full.startsWith(base)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      return serveMediaFile(req, res, full);
    }

    // Media upload
    const mediaUploadMatch = pathname.match(/^\/api\/projects\/([^/]+)\/media$/);
    if (mediaUploadMatch && method === 'POST') {
      const id = sanitizeProjectId(mediaUploadMatch[1]);
      if (!id) return sendJson(res, { error: 'Invalid project ID.' }, 400);
      const dir = getMediaDir(id);
      await fsp.mkdir(dir, { recursive: true });
      const rawName = decodeURIComponent(req.headers['x-file-name'] || 'asset.bin');
      const safeBase = rawName.replace(/[^a-zA-Z0-9._-]/g, '_');
      const fileName = `${Date.now()}_${safeBase}`;
      const buf = await readRequestBuffer(req);
      await fsp.writeFile(path.join(dir, fileName), buf);
      return sendJson(res, {
        ok: true,
        file: fileName,
        url: `/api/projects/${encodeURIComponent(id)}/media/${encodeURIComponent(fileName)}`,
      }, 201);
    }

    // Timelapse snapshot serve
    const tlFileMatch = pathname.match(/^\/api\/projects\/([^/]+)\/timelapse\/([^/]+)$/);
    if (tlFileMatch && method === 'GET') {
      const id = sanitizeProjectId(tlFileMatch[1]);
      const fileName = tlFileMatch[2].replace(/[^a-zA-Z0-9._-]/g, '');
      if (!id || !fileName) return sendJson(res, { error: 'Invalid timelapse file.' }, 400);
      const base = path.resolve(getTimelapseDir(id));
      const full = path.resolve(path.join(base, fileName));
      if (!full.startsWith(base)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      return serveStaticFile(res, full);
    }

    // Timelapse collection
    const tlMatch = pathname.match(/^\/api\/projects\/([^/]+)\/timelapse$/);
    if (tlMatch) {
      const id = sanitizeProjectId(tlMatch[1]);
      if (!id) return sendJson(res, { error: 'Invalid project ID.' }, 400);
      const dir = getTimelapseDir(id);

      if (method === 'GET') {
        const files = await listTimelapseFiles(id);
        return sendJson(res, { count: files.length, files });
      }
      if (method === 'POST') {
        await fsp.mkdir(dir, { recursive: true });
        const files = await listTimelapseFiles(id);
        const nextNum = files.length + 1;
        const ct = String(req.headers['content-type'] || 'image/webp');
        const ext = ct.includes('jpeg') ? 'jpg' : 'webp';
        const fileName = `${String(nextNum).padStart(6, '0')}.${ext}`;
        const buf = await readRequestBuffer(req);
        await fsp.writeFile(path.join(dir, fileName), buf);
        return sendJson(res, { ok: true, count: nextNum, file: fileName }, 201);
      }
      if (method === 'DELETE') {
        await fsp.rm(dir, { recursive: true, force: true });
        return sendJson(res, { ok: true, count: 0 });
      }
    }

    // Single project CRUD
    const projectMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (projectMatch) {
      const id = sanitizeProjectId(projectMatch[1]);
      if (!id) return sendJson(res, { error: 'ID project tidak valid.' }, 400);

      if (method === 'GET') {
        const project = await readProjectById(id);
        if (!project) return sendJson(res, { error: 'Project tidak ditemukan.' }, 404);
        project.lastOpened = new Date().toISOString();
        await writeProjectById(id, project);
        return sendJson(res, { project });
      }
      if (method === 'PUT') {
        const body = await readRequestJson(req);
        const updated = { ...body, id, lastOpened: new Date().toISOString() };
        await writeProjectById(id, updated);
        return sendJson(res, { ok: true, lastOpened: updated.lastOpened });
      }
      if (method === 'PATCH') {
        const existing = await readProjectById(id);
        if (!existing) return sendJson(res, { error: 'Project tidak ditemukan.' }, 404);
        const body = await readRequestJson(req);
        const updated = {
          ...existing,
          name: String(body?.name ?? existing.name ?? 'Untitled').trim() || existing.name,
          width: Math.max(64, Math.min(4096, Number(body?.width) || existing.width || 1280)),
          height: Math.max(64, Math.min(4096, Number(body?.height) || existing.height || 720)),
          fps: Math.max(1, Math.min(60, Number(body?.fps) || existing.fps || 12)),
          ...(body && 'thumbnail' in body ? { thumbnail: body.thumbnail } : {}),
          ...(body && 'customThumbnail' in body ? { customThumbnail: Boolean(body.customThumbnail) } : {}),
        };
        await writeProjectById(id, updated);
        return sendJson(res, {
          ok: true,
          project: {
            id: updated.id,
            name: updated.name,
            width: updated.width,
            height: updated.height,
            fps: updated.fps,
            thumbnail: updated.thumbnail || null,
            customThumbnail: Boolean(updated.customThumbnail),
            lastOpened: updated.lastOpened,
          },
        });
      }
      if (method === 'DELETE') {
        if (await fileExists(getProjectPath(id))) await fsp.unlink(getProjectPath(id));
        if (await fileExists(getLegacyProjectPath(id))) await fsp.unlink(getLegacyProjectPath(id));
        await fsp.rm(getTimelapseDir(id), { recursive: true, force: true });
        await fsp.rm(getMediaDir(id), { recursive: true, force: true });
        return sendJson(res, { ok: true });
      }
    }

    return sendJson(res, { error: 'Endpoint tidak ditemukan.' }, 404);
  }

  const resolvedPublicDir = path.resolve(publicDir);
  const resolvedFaDir = path.resolve(path.join(nodeModulesDir, '@fortawesome', 'fontawesome-free'));

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(url.pathname);

      if (pathname.startsWith('/api/')) {
        return await handleApi(req, res, url);
      }

      if (pathname === '/vendor/perfect-freehand.mjs') {
        return await serveStaticFile(res, path.join(nodeModulesDir, 'perfect-freehand', 'dist', 'esm', 'index.mjs'));
      }
      if (pathname === '/vendor/mp4-muxer.mjs') {
        return await serveStaticFile(res, path.join(nodeModulesDir, 'mp4-muxer', 'build', 'mp4-muxer.mjs'));
      }
      if (pathname.startsWith('/vendor/fontawesome/')) {
        const rel = pathname.replace('/vendor/fontawesome/', '');
        const full = path.resolve(path.join(resolvedFaDir, rel));
        if (!full.startsWith(resolvedFaDir)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        return await serveStaticFile(res, full);
      }

      const targetRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(path.join(resolvedPublicDir, targetRel));
      if (!fullPath.startsWith(resolvedPublicDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      return await serveStaticFile(res, fullPath);
    } catch (err) {
      sendJson(res, { error: err?.message || 'Internal Server Error' }, 500);
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, '127.0.0.1', resolveListen);
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const url = `http://127.0.0.1:${actualPort}`;

  return {
    server,
    port: actualPort,
    url,
    importAlfFile,
    getProjectsDir: () => projectsDir,
  };
}

module.exports = { startServer, encryptAlf, decryptAlf };
