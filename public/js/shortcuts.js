// Global Keyboard Shortcuts Manager for Workspace

/**
 * Bind all keyboard shortcuts for Alfnimator workspace.
 * @param {object} actions
 */
export function bindShortcuts(actions) {
  window.addEventListener('keydown', (e) => {
    if (!actions.isWorkspaceActive()) return;

    // Ignore shortcuts when typing inside inputs or when a custom modal dialog is open
    const tag = document.activeElement?.tagName;
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA';
    const hasModal = document.querySelector('#dialogRoot .dialog-backdrop') !== null;
    if (hasModal) return;

    const key = e.key.toLowerCase();
    const ctrl = e.ctrlKey || e.metaKey;

    // Ctrl + S: Save Project
    if (ctrl && key === 's') {
      e.preventDefault();
      actions.saveProject();
      return;
    }

    if (isTyping) return;

    // Spacebar: Play / Stop Animation
    if (e.code === 'Space' && !ctrl && !e.altKey) {
      e.preventDefault();
      if (!e.repeat) actions.togglePlay();
      return;
    }

    // Ctrl + Shift + Z: Redo | Ctrl + Z: Undo
    if (ctrl && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) actions.redo();
      else actions.undo();
      return;
    }

    // Copy, Cut, Paste
    if (ctrl && key === 'c') {
      e.preventDefault();
      actions.copy();
      return;
    }
    if (ctrl && key === 'x') {
      e.preventDefault();
      actions.cut();
      return;
    }
    if (ctrl && key === 'v') {
      e.preventDefault();
      actions.paste();
      return;
    }

    if (ctrl || e.altKey) return;

    // Single-key artist shortcuts
    switch (key) {
      case 'q':
        e.preventDefault();
        actions.selectBrushTool();
        break;
      case 'e':
        e.preventDefault();
        actions.selectEraserTool();
        break;
      case 'f':
        e.preventDefault();
        actions.selectTool('bucket');
        break;
      case 's':
        e.preventDefault();
        actions.selectTool('lasso');
        break;
      case 'm':
        e.preventDefault();
        actions.selectTool('move');
        break;
      case 'x':
        e.preventDefault();
        actions.selectTool('eyedropper');
        break;
      case 'j':
        e.preventDefault();
        actions.toggleAnimTemplate();
        break;
      case '0':
        e.preventDefault();
        actions.resetZoom();
        break;
      case 'w':
        e.preventDefault();
        actions.toggleFlipWindow();
        break;
      case '1':
        e.preventDefault();
        actions.adjustBrushSize(-2);
        break;
      case '3':
        e.preventDefault();
        actions.adjustBrushSize(2);
        break;
      case 'a':
        e.preventDefault();
        actions.addFrame();
        break;
      case 'd':
        e.preventDefault();
        actions.duplicateFrame();
        break;
      case 'delete':
        e.preventDefault();
        actions.deleteFrame();
        break;
      case 'arrowleft':
        e.preventDefault();
        actions.stepFrame(-1);
        break;
      case 'arrowright':
        e.preventDefault();
        actions.stepFrame(1);
        break;
      case 'enter':
        if (actions.commitTransform?.()) {
          e.preventDefault();
        }
        break;
      case 'escape':
        e.preventDefault();
        actions.clearSelection();
        break;
      default:
        break;
    }
  });
}
