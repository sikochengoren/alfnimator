// API client for Bun backend project persistence

/**
 * Fetch app config including active external projects folder path.
 * @return {Promise<{projectsDir: string, defaultProjectsDir: string}>}
 */
export async function fetchAppConfig() {
  const res = await fetch('/api/config');
  if (!res.ok) throw new Error('Failed to load app config.');
  return res.json();
}

/**
 * Update the external projects storage folder path.
 * @param {string} projectsDir
 * @return {Promise<{ok: boolean, projectsDir: string}>}
 */
export async function updateProjectsDir(projectsDir) {
  const res = await fetch('/api/config/projects-dir', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectsDir }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Failed to update projects folder.');
  }
  return res.json();
}

/**
 * Fetch list of saved projects.
 * @return {Promise<Array<object>>}
 */
export async function fetchProjects() {
  const res = await fetch('/api/projects');
  if (!res.ok) throw new Error('Failed to load project list.');
  const data = await res.json();
  return data.projects || [];
}

/**
 * Create a new project on the backend.
 * @param {{name: string, width: number, height: number, fps: number}} payload
 * @return {Promise<object>}
 */
export async function createProject(payload) {
  const res = await fetch('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error('Failed to create project.');
  const data = await res.json();
  return data.project;
}

/**
 * Load a project by ID.
 * @param {string} id
 * @return {Promise<object>}
 */
export async function loadProject(id) {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error('Failed to open project.');
  const data = await res.json();
  return data.project;
}

/**
 * Save serialized project data to the backend.
 * @param {string} id
 * @param {object} projectData
 * @return {Promise<object>}
 */
export async function saveProject(id, projectData) {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(projectData),
  });
  if (!res.ok) throw new Error('Failed to save project.');
  return res.json();
}

/**
 * Update project metadata (name, width, height, fps) from Homepage.
 * @param {string} id
 * @param {{name: string, width: number, height: number, fps: number}} metadata
 * @return {Promise<object>}
 */
export async function updateProjectMeta(id, metadata) {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(metadata),
  });
  if (!res.ok) throw new Error('Failed to update project.');
  return res.json();
}

/**
 * Delete a project by ID.
 * @param {string} id
 * @return {Promise<void>}
 */
export async function deleteProject(id) {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error('Failed to delete project.');
}

/**
 * Import an encrypted .alf (or legacy JSON) project file into the active projects folder.
 * @param {File} file
 * @return {Promise<object>}
 */
export async function importProjectFile(file) {
  const res = await fetch('/api/projects/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Failed to import .alf project file.');
  }
  const data = await res.json();
  return data.project;
}

/**
 * Download URL for sharing/exporting an encrypted .alf project package.
 * @param {string} id
 * @return {string}
 */
export function getShareAlfUrl(id) {
  return `/api/projects/${encodeURIComponent(id)}/export-alf`;
}

/**
 * Fetch timelapse snapshot list and count for a project.
 * @param {string} id
 * @return {Promise<{count: number, files: Array<string>}>}
 */
export async function fetchTimelapseInfo(id) {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/timelapse`);
  if (!res.ok) return { count: 0, files: [] };
  return res.json();
}

/**
 * Upload one compressed timelapse snapshot Blob to the Bun backend.
 * @param {string} id
 * @param {Blob} blob
 * @return {Promise<{count: number}>}
 */
export async function appendTimelapseSnapshot(id, blob) {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/timelapse`, {
    method: 'POST',
    headers: { 'Content-Type': blob.type || 'image/webp' },
    body: blob,
  });
  if (!res.ok) throw new Error('Failed to store timelapse snapshot.');
  return res.json();
}

/**
 * Clear all recorded timelapse snapshots for a project.
 * @param {string} id
 * @return {Promise<void>}
 */
export async function clearTimelapseSnapshots(id) {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/timelapse`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error('Failed to clear timelapse.');
}

/**
 * Upload an image, video, or audio media asset to Bun local project storage.
 * @param {string} id
 * @param {File} file
 * @return {Promise<{file: string, url: string}>}
 */
export async function uploadProjectMedia(id, file) {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/media`, {
    method: 'POST',
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
    },
    body: file,
  });
  if (!res.ok) throw new Error('Failed to upload media file.');
  return res.json();
}
