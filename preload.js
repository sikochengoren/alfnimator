// Electron Preload Script — contextBridge only (contextIsolation: true, sandbox: true)
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('alfnimator', {
  isElectron: true,

  /**
   * Update native Electron window title.
   * @param {string} title
   */
  setTitle(title) {
    ipcRenderer.send('alf:set-title', String(title || 'Alfnimator'));
  },

  /**
   * Sync unsaved state with main process for native close confirmation dialog.
   * @param {boolean} isDirty
   * @param {string} projectName
   */
  setDirty(isDirty, projectName = '') {
    ipcRenderer.send('alf:set-dirty', { isDirty: Boolean(isDirty), projectName: String(projectName || '') });
  },

  /**
   * Open native OS directory picker for selecting the external projects folder.
   * @return {Promise<string|null>}
   */
  chooseProjectsFolder() {
    return ipcRenderer.invoke('alf:choose-projects-folder');
  },

  /**
   * Open native OS file picker for .alf project files and import via local Node server.
   * @return {Promise<{project: object}|null>}
   */
  openAlfFile() {
    return ipcRenderer.invoke('alf:open-alf-file');
  },

  /**
   * Open native OS save dialog and write binary data (MP4, .alf, PNG) to disk.
   * @param {{defaultName: string, data: Uint8Array, filters?: Array<{name: string, extensions: Array<string>}>}} payload
   * @return {Promise<{saved: boolean, filePath?: string}>}
   */
  saveFile(payload) {
    return ipcRenderer.invoke('alf:save-file', payload);
  },

  /**
   * Retrieve any .alf project opened via launch argument (double-click association).
   * @return {Promise<{project: object}|null>}
   */
  consumePendingProject() {
    return ipcRenderer.invoke('alf:consume-pending-project');
  },

  /**
   * Subscribe to .alf project open events from second-instance file association launches.
   * @param {Function} callback
   */
  onOpenProject(callback) {
    ipcRenderer.on('alf:open-project', (_ev, project) => callback(project));
  },

  /**
   * Subscribe to main-process request to save before closing window.
   * @param {Function} callback
   */
  onRequestSaveBeforeClose(callback) {
    ipcRenderer.on('alf:request-save-before-close', async () => {
      try {
        await callback();
        ipcRenderer.send('alf:save-before-close-done', true);
      } catch {
        ipcRenderer.send('alf:save-before-close-done', false);
      }
    });
  },
});
