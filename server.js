import { mkdir, readdir, unlink, rm, stat } from 'node:fs/promises';
import { join, resolve, extname, dirname, sep } from 'node:path';
import { homedir } from 'node:os';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { EMBEDDED_ASSETS } from './embeddedAssets.js';

const VERSION = typeof APP_VERSION !== 'undefined' ? APP_VERSION : 'v2026.12.20';
const BASE_PORT = Number(process.env.PORT || 3000);

// External user config & default projects directory (outside source folder for production)
const USER_CONFIG_DIR = resolve(process.env.ALFNIMATOR_CONFIG_DIR || join(homedir(), '.alfnimator'));
const USER_CONFIG_FILE = join(USER_CONFIG_DIR, 'config.json');
const DEFAULT_PROJECTS_DIR = resolve(
  process.env.ALFNIMATOR_PROJECTS_DIR || join(homedir(), 'Documents', 'Alfnimator Projects')
);

await mkdir(USER_CONFIG_DIR, { recursive: true });

/**
 * Load persisted projects directory path from user config, falling back to Documents/Alfnimator Projects.
 * @return {Promise<string>}
 */
async function loadProjectsDir() {
  try {
    const f = Bun.file(USER_CONFIG_FILE);
    if (await f.exists()) {
      const cfg = await f.json();
      if (cfg?.projectsDir && typeof cfg.projectsDir === 'string') {
        await mkdir(cfg.projectsDir, { recursive: true });
        return resolve(cfg.projectsDir);
      }
    }
  } catch {
    // Fallback to default external folder
  }
  await mkdir(DEFAULT_PROJECTS_DIR, { recursive: true });
  return resolve(DEFAULT_PROJECTS_DIR);
}

/**
 * Save updated projects directory path to external user config.
 * @param {string} nextDir
 * @return {Promise<string>}
 */
async function setProjectsDir(nextDir) {
  const resolved = resolve(String(nextDir || '').trim());
  await mkdir(resolved, { recursive: true });
  await Bun.write(USER_CONFIG_FILE, JSON.stringify({ projectsDir: resolved }, null, 2));
  projectsDir = resolved;
  return projectsDir;
}

let projectsDir = await loadProjectsDir();

/**
 * Guard filesystem endpoints to stay strictly within the user's home directory.
 * @param {string} target
 * @return {boolean}
 */
function isPathAllowed(target) {
  const root = resolve(homedir());
  const r = resolve(target);
  return r === root || r.startsWith(root + sep);
}

// Note: Obfuscation to discourage casual editing of .alf files, NOT cryptographic security
// (the key is derived from a hardcoded string in source). Keep format unchanged for compatibility.
const ALF_MAGIC = Buffer.from('ALF1', 'ascii');
const ALF_KEY = createHash('sha256')
  .update('Alfnimator::v2026.12.20::MuhammadAlfajriArraihan::EncryptedProjectKey')
  .digest();

/**
 * Compress and encrypt a project JSON object into an unreadable .alf binary Buffer.
 * @param {object} obj
 * @return {Buffer}
 */
function encryptAlf(obj) {
  const jsonBytes = Buffer.from(JSON.stringify(obj), 'utf8');
  const compressed = Buffer.from(Bun.gzipSync(jsonBytes));
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', ALF_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([ALF_MAGIC, iv, authTag, encrypted]);
}

/**
 * Decrypt a .alf binary Buffer (or gracefully parse legacy plain JSON) into a project object.
 * @param {Uint8Array|Buffer} rawBytes
 * @return {object}
 */
function decryptAlf(rawBytes) {
  const buf = Buffer.from(rawBytes);
  if (buf.length > 32 && buf.subarray(0, 4).equals(ALF_MAGIC)) {
    const iv = buf.subarray(4, 16);
    const authTag = buf.subarray(16, 32);
    const ciphertext = buf.subarray(32);
    const decipher = createDecipheriv('aes-256-gcm', ALF_KEY, iv);
    decipher.setAuthTag(authTag);
    const compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const jsonBytes = Buffer.from(Bun.gunzipSync(compressed));
    return JSON.parse(jsonBytes.toString('utf8'));
  }
  // Legacy plain JSON fallback
  return JSON.parse(buf.toString('utf8'));
}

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
 * Create a JSON HTTP response.
 * @param {any} data
 * @param {number} status
 * @return {Response}
 */
function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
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
 * Resolve encrypted .alf project file path from ID.
 * @param {string} id
 * @return {string}
 */
function getProjectPath(id) {
  return join(projectsDir, `${id}.alf`);
}

/**
 * Resolve legacy .alf.json file path if present.
 * @param {string} id
 * @return {string}
 */
function getLegacyProjectPath(id) {
  return join(projectsDir, `${id}.alf.json`);
}

/**
 * Read and decrypt a project file by ID (supports .alf and legacy .alf.json).
 * @param {string} id
 * @return {Promise<object|null>}
 */
async function readProjectById(id) {
  const alfFile = Bun.file(getProjectPath(id));
  if (await alfFile.exists()) {
    return decryptAlf(new Uint8Array(await alfFile.arrayBuffer()));
  }
  const legacyFile = Bun.file(getLegacyProjectPath(id));
  if (await legacyFile.exists()) {
    return decryptAlf(new Uint8Array(await legacyFile.arrayBuffer()));
  }
  return null;
}

/**
 * Write a project object encrypted as <id>.alf in the active external projectsDir.
 * @param {string} id
 * @param {object} projectObj
 */
async function writeProjectById(id, projectObj) {
  await mkdir(projectsDir, { recursive: true });
  await Bun.write(getProjectPath(id), encryptAlf(projectObj));
  // Clean up legacy unencrypted file if it existed
  const legacyPath = getLegacyProjectPath(id);
  if (await Bun.file(legacyPath).exists()) {
    await unlink(legacyPath).catch(() => {});
  }
}

/**
 * Resolve media assets directory for a project ID (Editing overlays & audio).
 * @param {string} id
 * @return {string}
 */
function getMediaDir(id) {
  return join(projectsDir, `${id}_media`);
}

/**
 * Resolve timelapse snapshots directory for a project ID.
 * @param {string} id
 * @return {string}
 */
function getTimelapseDir(id) {
  return join(projectsDir, `${id}_timelapse`);
}

/**
 * Serve a media file with HTTP Range support for smooth HTML5 video/audio seeking.
 * @param {Request} req
 * @param {string} filePath
 * @return {Promise<Response>}
 */
async function serveMediaFile(req, filePath) {
  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    return new Response('Not Found', { status: 404 });
  }
  const ext = extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const size = file.size;
  const range = req.headers.get('range');

  if (range) {
    const match = range.match(/bytes=(\d*)-(\d*)/);
    if (match) {
      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(size - 1, parseInt(match[2], 10)) : size - 1;
      if (start <= end && start < size) {
        return new Response(file.slice(start, end + 1), {
          status: 206,
          headers: {
            'Content-Type': contentType,
            'Content-Range': `bytes ${start}-${end}/${size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(end - start + 1),
          },
        });
      }
    }
  }

  return new Response(file, {
    headers: {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(size),
    },
  });
}

/**
 * List sorted timelapse snapshot filenames for a project.
 * @param {string} id
 * @return {Promise<Array<string>>}
 */
async function listTimelapseFiles(id) {
  const dir = getTimelapseDir(id);
  try {
    const files = await readdir(dir);
    return files.filter((f) => /\.(webp|jpg|jpeg|png)$/i.test(f)).sort();
  } catch {
    return [];
  }
}

/**
 * Generate a unique project ID.
 * @return {string}
 */
function generateProjectId() {
  return `alf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * List all saved projects metadata in active projectsDir sorted by lastOpened descending.
 * @return {Promise<Array<object>>}
 */
async function listProjects() {
  await mkdir(projectsDir, { recursive: true });
  const files = await readdir(projectsDir);
  const items = [];
  const seenIds = new Set();

  for (const file of files) {
    if (!file.endsWith('.alf') && !file.endsWith('.alf.json')) continue;
    try {
      const bytes = new Uint8Array(await Bun.file(join(projectsDir, file)).arrayBuffer());
      const content = decryptAlf(bytes);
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
      // Skip corrupted or unreadable files
    }
  }

  items.sort((a, b) => new Date(b.lastOpened).getTime() - new Date(a.lastOpened).getTime());
  return items;
}

/**
 * Create default empty project structure.
 * @param {object} payload
 * @return {object}
 */
function createDefaultProject(payload) {
  const now = new Date().toISOString();
  const id = generateProjectId();
  const width = Math.max(64, Math.min(4096, Number(payload.width) || 1280));
  const height = Math.max(64, Math.min(4096, Number(payload.height) || 720));
  const fps = Math.max(1, Math.min(60, Number(payload.fps) || 12));

  return {
    id,
    version: 'v2026.12.20',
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
 * Build a portable encrypted .alf share package (bundles local Editing media files inside).
 * @param {string} id
 * @return {Promise<{buffer: Buffer, filename: string}|null>}
 */
async function buildShareableAlfPackage(id) {
  const project = await readProjectById(id);
  if (!project) return null;

  const bundledMedia = {};
  const mediaDir = getMediaDir(id);
  try {
    const mediaFiles = await readdir(mediaDir);
    for (const fname of mediaFiles) {
      const f = Bun.file(join(mediaDir, fname));
      if (await f.exists()) {
        bundledMedia[fname] = Buffer.from(await f.arrayBuffer()).toString('base64');
      }
    }
  } catch {
    // No media folder for this project
  }

  const pkg = {
    ...project,
    __bundledMedia: bundledMedia,
  };
  const safeName = String(project.name || 'Alfnimator_Project').replace(/[^a-zA-Z0-9_-]/g, '_');
  return {
    buffer: encryptAlf(pkg),
    filename: `${safeName}.alf`,
  };
}

/**
 * List subdirectories of a target path for the custom PaperStyle Folder Picker.
 * @param {string} dirPath
 * @return {Promise<{currentPath: string, parentPath: string|null, dirs: Array<{name: string, path: string}>}>}
 */
async function listSubdirectories(dirPath) {
  const target = resolve(dirPath || projectsDir);
  const entries = await readdir(target, { withFileTypes: true });
  const dirs = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.') || entry.name === '$RECYCLE.BIN' || entry.name === 'System Volume Information') continue;
    dirs.push({ name: entry.name, path: join(target, entry.name) });
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name));
  const parent = dirname(target);
  return {
    currentPath: target,
    parentPath: parent !== target ? parent : null,
    dirs,
  };
}

/**
 * Serve a static file safely with MIME type header.
 * @param {string} filePath
 * @return {Promise<Response>}
 */
async function serveStaticFile(filePath) {
  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    return new Response('Not Found', { status: 404 });
  }
  const ext = extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  return new Response(file, {
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    },
  });
}

/**
 * Handle REST API requests for config, folder browser, project CRUD, share/import, media, and timelapse.
 * @param {Request} req
 * @param {URL} url
 * @return {Promise<Response>}
 */
async function handleApi(req, url) {
  const path = url.pathname;
  const method = req.method;

  // App Config: Get / Set External Projects Folder
  if (path === '/api/config' && method === 'GET') {
    return jsonResponse({ projectsDir, defaultProjectsDir: DEFAULT_PROJECTS_DIR, version: VERSION });
  }

  if (path === '/api/config/projects-dir' && method === 'PUT') {
    const body = await req.json();
    if (!body?.projectsDir || typeof body.projectsDir !== 'string') {
      return jsonResponse({ error: 'Path folder tidak valid.' }, 400);
    }
    if (!isPathAllowed(body.projectsDir)) {
      return jsonResponse({ error: 'Folder di luar jangkauan aplikasi.' }, 403);
    }
    const updated = await setProjectsDir(body.projectsDir);
    return jsonResponse({ ok: true, projectsDir: updated });
  }

  // Custom Folder Picker API
  if (path === '/api/fs/dirs' && method === 'GET') {
    const qPath = url.searchParams.get('path') || projectsDir;
    if (!isPathAllowed(qPath)) {
      return jsonResponse({ error: 'Folder di luar jangkauan aplikasi.' }, 403);
    }
    try {
      const info = await stat(resolve(qPath));
      if (!info.isDirectory()) return jsonResponse({ error: 'Bukan folder.' }, 400);
      const listing = await listSubdirectories(qPath);
      if (listing.parentPath && !isPathAllowed(listing.parentPath)) {
        listing.parentPath = null;
      }
      return jsonResponse(listing);
    } catch {
      return jsonResponse({ error: 'Folder tidak dapat diakses.' }, 400);
    }
  }

  if (path === '/api/fs/mkdir' && method === 'POST') {
    const body = await req.json();
    const parent = resolve(body?.parentPath || projectsDir);
    if (!isPathAllowed(parent)) {
      return jsonResponse({ error: 'Folder di luar jangkauan aplikasi.' }, 403);
    }
    const name = String(body?.name || '').replace(/[<>:"/\\|?*]/g, '').trim();
    if (!name) return jsonResponse({ error: 'Nama folder tidak valid.' }, 400);
    const createdPath = join(parent, name);
    if (!isPathAllowed(createdPath)) {
      return jsonResponse({ error: 'Folder di luar jangkauan aplikasi.' }, 403);
    }
    await mkdir(createdPath, { recursive: true });
    return jsonResponse({ ok: true, path: createdPath }, 201);
  }

  // Projects list & create
  if (path === '/api/projects' && method === 'GET') {
    const projects = await listProjects();
    return jsonResponse({ projects, projectsDir });
  }

  if (path === '/api/projects' && method === 'POST') {
    const body = await req.json();
    const project = createDefaultProject(body || {});
    await writeProjectById(project.id, project);
    return jsonResponse({ project }, 201);
  }

  // Import encrypted .alf (binary) or legacy JSON project file
  if (path === '/api/projects/import' && method === 'POST') {
    let parsed;
    try {
      const bytes = new Uint8Array(await req.arrayBuffer());
      parsed = decryptAlf(bytes);
    } catch {
      return jsonResponse({ error: 'File .alf rusak atau tidak valid.' }, 400);
    }

    if (!parsed || typeof parsed !== 'object' || (!Array.isArray(parsed.frames) && !Array.isArray(parsed.screens))) {
      return jsonResponse({ error: 'Format file project tidak valid.' }, 400);
    }

    const now = new Date().toISOString();
    const newId = generateProjectId();
    const bundledMedia = parsed.__bundledMedia || {};
    delete parsed.__bundledMedia;

    // Unpack any bundled Editing media assets and rewrite clip URLs to new project ID
    const oldId = parsed.id;
    const mediaKeys = Object.keys(bundledMedia);
    if (mediaKeys.length > 0) {
      const mDir = getMediaDir(newId);
      await mkdir(mDir, { recursive: true });
      for (const fname of mediaKeys) {
        const safeFname = fname.replace(/[^a-zA-Z0-9._-]/g, '_');
        await Bun.write(join(mDir, safeFname), Buffer.from(bundledMedia[fname], 'base64'));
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
      ...createDefaultProject(parsed),
      ...parsed,
      id: newId,
      lastOpened: now,
    };
    await writeProjectById(newId, imported);
    return jsonResponse({ project: imported }, 201);
  }

  // Export / Share encrypted .alf package: GET /api/projects/:id/export-alf
  const exportAlfMatch = path.match(/^\/api\/projects\/([^/]+)\/export-alf$/);
  if (exportAlfMatch && method === 'GET') {
    const id = sanitizeProjectId(exportAlfMatch[1]);
    if (!id) return jsonResponse({ error: 'ID project tidak valid.' }, 400);
    const pkg = await buildShareableAlfPackage(id);
    if (!pkg) return jsonResponse({ error: 'Project tidak ditemukan.' }, 404);
    return new Response(pkg.buffer, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${pkg.filename}"`,
      },
    });
  }

  // Project media asset serve: GET /api/projects/:id/media/:file
  const mediaFileMatch = path.match(/^\/api\/projects\/([^/]+)\/media\/([^/]+)$/);
  if (mediaFileMatch && method === 'GET') {
    const id = sanitizeProjectId(mediaFileMatch[1]);
    const fileName = mediaFileMatch[2].replace(/[^a-zA-Z0-9._-]/g, '');
    if (!id || !fileName) return jsonResponse({ error: 'Invalid media file.' }, 400);
    const fullPath = resolve(join(getMediaDir(id), fileName));
    if (!fullPath.startsWith(resolve(getMediaDir(id)))) {
      return new Response('Forbidden', { status: 403 });
    }
    return serveMediaFile(req, fullPath);
  }

  // Project media asset upload: POST /api/projects/:id/media
  const mediaUploadMatch = path.match(/^\/api\/projects\/([^/]+)\/media$/);
  if (mediaUploadMatch && method === 'POST') {
    const id = sanitizeProjectId(mediaUploadMatch[1]);
    if (!id) return jsonResponse({ error: 'Invalid project ID.' }, 400);
    const dir = getMediaDir(id);
    await mkdir(dir, { recursive: true });
    const rawName = decodeURIComponent(req.headers.get('x-file-name') || 'asset.bin');
    const safeBase = rawName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const fileName = `${Date.now()}_${safeBase}`;
    const buf = await req.arrayBuffer();
    await Bun.write(join(dir, fileName), buf);
    return jsonResponse({
      ok: true,
      file: fileName,
      url: `/api/projects/${encodeURIComponent(id)}/media/${encodeURIComponent(fileName)}`,
    }, 201);
  }

  // Timelapse snapshot file serve: GET /api/projects/:id/timelapse/:file
  const tlFileMatch = path.match(/^\/api\/projects\/([^/]+)\/timelapse\/([^/]+)$/);
  if (tlFileMatch && method === 'GET') {
    const id = sanitizeProjectId(tlFileMatch[1]);
    const fileName = tlFileMatch[2].replace(/[^a-zA-Z0-9._-]/g, '');
    if (!id || !fileName) return jsonResponse({ error: 'Invalid timelapse file.' }, 400);
    const fullPath = resolve(join(getTimelapseDir(id), fileName));
    if (!fullPath.startsWith(resolve(getTimelapseDir(id)))) {
      return new Response('Forbidden', { status: 403 });
    }
    return serveStaticFile(fullPath);
  }

  // Timelapse collection: GET / POST / DELETE /api/projects/:id/timelapse
  const tlMatch = path.match(/^\/api\/projects\/([^/]+)\/timelapse$/);
  if (tlMatch) {
    const id = sanitizeProjectId(tlMatch[1]);
    if (!id) return jsonResponse({ error: 'Invalid project ID.' }, 400);
    const dir = getTimelapseDir(id);

    if (method === 'GET') {
      const files = await listTimelapseFiles(id);
      return jsonResponse({ count: files.length, files });
    }

    if (method === 'POST') {
      await mkdir(dir, { recursive: true });
      const files = await listTimelapseFiles(id);
      const nextNum = files.length + 1;
      const contentType = req.headers.get('content-type') || 'image/webp';
      const ext = contentType.includes('jpeg') ? 'jpg' : 'webp';
      const fileName = `${String(nextNum).padStart(6, '0')}.${ext}`;
      const buf = await req.arrayBuffer();
      await Bun.write(join(dir, fileName), buf);
      return jsonResponse({ ok: true, count: nextNum, file: fileName }, 201);
    }

    if (method === 'DELETE') {
      await rm(dir, { recursive: true, force: true });
      return jsonResponse({ ok: true, count: 0 });
    }
  }

  // Single project CRUD: GET / PUT / PATCH / DELETE /api/projects/:id
  const projectMatch = path.match(/^\/api\/projects\/([^/]+)$/);
  if (projectMatch) {
    const id = sanitizeProjectId(projectMatch[1]);
    if (!id) return jsonResponse({ error: 'ID project tidak valid.' }, 400);

    if (method === 'GET') {
      const project = await readProjectById(id);
      if (!project) return jsonResponse({ error: 'Project tidak ditemukan.' }, 404);
      project.lastOpened = new Date().toISOString();
      await writeProjectById(id, project);
      return jsonResponse({ project });
    }

    if (method === 'PUT') {
      const body = await req.json();
      const updated = {
        ...body,
        id,
        lastOpened: new Date().toISOString(),
      };
      await writeProjectById(id, updated);
      return jsonResponse({ ok: true, lastOpened: updated.lastOpened });
    }

    if (method === 'PATCH') {
      const existing = await readProjectById(id);
      if (!existing) return jsonResponse({ error: 'Project tidak ditemukan.' }, 404);
      const body = await req.json();
      const nextName = String(body?.name ?? existing.name ?? 'Untitled').trim() || existing.name;
      const nextWidth = Math.max(64, Math.min(4096, Number(body?.width) || existing.width || 1280));
      const nextHeight = Math.max(64, Math.min(4096, Number(body?.height) || existing.height || 720));
      const nextFps = Math.max(1, Math.min(60, Number(body?.fps) || existing.fps || 12));

      const updated = {
        ...existing,
        name: nextName,
        width: nextWidth,
        height: nextHeight,
        fps: nextFps,
        ...(body && 'thumbnail' in body ? { thumbnail: body.thumbnail } : {}),
        ...(body && 'customThumbnail' in body ? { customThumbnail: Boolean(body.customThumbnail) } : {}),
      };
      await writeProjectById(id, updated);
      return jsonResponse({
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
      if (await Bun.file(getProjectPath(id)).exists()) await unlink(getProjectPath(id));
      if (await Bun.file(getLegacyProjectPath(id)).exists()) await unlink(getLegacyProjectPath(id));
      await rm(getTimelapseDir(id), { recursive: true, force: true });
      await rm(getMediaDir(id), { recursive: true, force: true });
      return jsonResponse({ ok: true });
    }
  }

  return jsonResponse({ error: 'Endpoint tidak ditemukan.' }, 404);
}

/**
 * Start Bun.serve bound strictly to 127.0.0.1, automatically picking the next free port if busy.
 * @param {number} startPort
 * @return {import('bun').Server}
 */
function startServerOnFreePort(startPort) {
  for (let offset = 0; offset < 50; offset++) {
    const candidatePort = startPort + offset;
    try {
      return Bun.serve({
        hostname: '127.0.0.1',
        port: candidatePort,
        maxRequestBodySize: 1024 * 1024 * 256,
        async fetch(req) {
          const url = new URL(req.url);
          const pathname = decodeURIComponent(url.pathname);

          if (pathname.startsWith('/api/')) {
            try {
              return await handleApi(req, url);
            } catch (err) {
              return jsonResponse({ error: err?.message || 'Internal Server Error' }, 500);
            }
          }

          const asset = EMBEDDED_ASSETS.get(pathname);
          if (asset) {
            return new Response(Bun.file(asset.path), {
              headers: {
                'Content-Type': asset.type,
                'Cache-Control': 'no-cache',
              },
            });
          }

          return new Response('Not Found', { status: 404 });
        },
      });
    } catch (err) {
      if (err?.code === 'EADDRINUSE' || String(err?.message || '').includes('in use')) {
        continue;
      }
      throw err;
    }
  }
  throw new Error(`No free port found in range ${startPort}-${startPort + 49}`);
}

const server = startServerOnFreePort(BASE_PORT);
const appUrl = `http://127.0.0.1:${server.port}`;

console.log(`Alfnimator ${VERSION} running at ${appUrl}`);
console.log(`Projects folder: ${projectsDir}`);

// Auto-open default browser on Windows unless disabled for automated/headless runs
if (process.env.ALFNIMATOR_NO_OPEN !== '1' && process.platform === 'win32') {
  try {
    Bun.spawn(['cmd', '/c', 'start', '', appUrl], { stdout: 'ignore', stderr: 'ignore' });
  } catch {
    // Fallback: URL is already printed to stdout above
  }
}
