import { t } from '../i18n.js';

// Custom PaperStyle UI Dialog, Confirm, Prompt, Toast, and Custom Select (zero native dialogs)

const dialogRoot = document.getElementById('dialogRoot');
const toastRoot = document.getElementById('toastRoot');

let activeDropdownMenu = null;

/**
 * Close any currently open custom select dropdown menu.
 */
export function closeActiveDropdown() {
  if (activeDropdownMenu) {
    activeDropdownMenu.cleanup();
    activeDropdownMenu = null;
  }
}

/**
 * Show a temporary PaperStyle toast notification.
 * @param {string} message
 * @param {string} iconClass
 * @param {number} durationMs
 */
export function showToast(message, iconClass = 'fa-solid fa-check', durationMs = 2400) {
  const el = document.createElement('div');
  el.className = 'paper-toast';
  el.innerHTML = `<i class="${iconClass}"></i><span></span>`;
  el.querySelector('span').textContent = message;
  toastRoot.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, durationMs);
}

/**
 * Build a custom PaperStyle select dropdown (replaces native <select>).
 * @param {{options: Array<{value: string, label: string}>, value: string, onChange: Function}} config
 * @return {{element: HTMLElement, setValue: Function, getValue: Function}}
 */
export function createCustomSelect({ options, value, onChange }) {
  let currentValue = value;
  const wrapper = document.createElement('div');
  wrapper.className = 'custom-select';

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'custom-select-trigger';

  const labelSpan = document.createElement('span');
  const caret = document.createElement('i');
  caret.className = 'fa-solid fa-chevron-down';
  trigger.append(labelSpan, caret);
  wrapper.appendChild(trigger);

  /**
   * Update trigger label from currentValue.
   */
  function syncLabel() {
    const found = options.find((o) => String(o.value) === String(currentValue));
    labelSpan.textContent = found ? found.label : (options[0]?.label || '');
  }

  syncLabel();

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    const isAlreadyOpen = wrapper.classList.contains('open');
    closeActiveDropdown();
    if (isAlreadyOpen) return;

    wrapper.classList.add('open');
    const rect = trigger.getBoundingClientRect();
    const menu = document.createElement('div');
    menu.className = 'custom-select-menu';
    menu.style.left = `${rect.left}px`;
    menu.style.width = `${rect.width}px`;

    const spaceBelow = window.innerHeight - rect.bottom;
    if (spaceBelow < 180 && rect.top > 180) {
      menu.style.bottom = `${window.innerHeight - rect.top + 4}px`;
    } else {
      menu.style.top = `${rect.bottom + 4}px`;
    }

    for (const opt of options) {
      const item = document.createElement('div');
      item.className = 'custom-select-option';
      if (String(opt.value) === String(currentValue)) item.classList.add('selected');
      item.textContent = opt.label;
      item.addEventListener('click', (ev) => {
        ev.stopPropagation();
        currentValue = opt.value;
        syncLabel();
        closeActiveDropdown();
        if (onChange) onChange(currentValue);
      });
      menu.appendChild(item);
    }

    document.body.appendChild(menu);

    const onOutsideClick = () => closeActiveDropdown();
    setTimeout(() => document.addEventListener('click', onOutsideClick), 0);

    activeDropdownMenu = {
      cleanup() {
        wrapper.classList.remove('open');
        menu.remove();
        document.removeEventListener('click', onOutsideClick);
      },
    };
  });

  return {
    element: wrapper,
    setValue(nextVal) {
      currentValue = nextVal;
      syncLabel();
    },
    getValue() {
      return currentValue;
    },
  };
}

/**
 * Open a custom modal dialog with custom content and footer buttons.
 * @param {{title: string, content: HTMLElement, actions?: Array<{label: string, variant?: string, onClick: Function}>, onClose?: Function, maxWidth?: string}} config
 * @return {{close: Function, card: HTMLElement}}
 */
export function openModal({ title, content, actions = [], onClose, maxWidth }) {
  closeActiveDropdown();
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop';

  const card = document.createElement('div');
  card.className = 'dialog-card';
  if (maxWidth) card.style.maxWidth = maxWidth;

  const header = document.createElement('div');
  header.className = 'dialog-header';
  const titleEl = document.createElement('div');
  titleEl.className = 'dialog-title';
  titleEl.textContent = title;

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'paper-btn icon-sm ghost';
  closeBtn.innerHTML = '<i class="fa-solid fa-xmark"></i>';

  header.append(titleEl, closeBtn);

  const body = document.createElement('div');
  body.className = 'dialog-body';
  body.appendChild(content);

  const footer = document.createElement('div');
  footer.className = 'dialog-footer';

  const close = () => {
    document.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
    if (onClose) onClose();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };

  closeBtn.addEventListener('click', close);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.addEventListener('keydown', onKeyDown);

  for (const act of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `paper-btn ${act.variant || ''}`.trim();
    btn.textContent = act.label;
    btn.addEventListener('click', () => act.onClick({ close, button: btn }));
    footer.appendChild(btn);
  }

  card.append(header, body);
  if (actions.length > 0) card.appendChild(footer);
  backdrop.appendChild(card);
  dialogRoot.appendChild(backdrop);

  return { close, card };
}

/**
 * Show a custom confirmation dialog (replaces window.confirm).
 * @param {{title: string, message: string, confirmLabel?: string, cancelLabel?: string}} config
 * @return {Promise<boolean>}
 */
export function confirmDialog({ title, message, confirmLabel = 'OK', cancelLabel = t('cancel') }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const p = document.createElement('p');
    p.textContent = message;
    p.style.fontSize = '14px';

    openModal({
      title,
      content: p,
      onClose: () => finish(false),
      actions: [
        {
          label: cancelLabel,
          onClick: ({ close }) => {
            finish(false);
            close();
          },
        },
        {
          label: confirmLabel,
          variant: 'primary',
          onClick: ({ close }) => {
            finish(true);
            close();
          },
        },
      ],
    });
  });
}

/**
 * Show a custom text prompt dialog (replaces window.prompt).
 * @param {{title: string, label: string, defaultValue?: string, confirmLabel?: string}} config
 * @return {Promise<string|null>}
 */
export function promptDialog({ title, label, defaultValue = '', confirmLabel = t('saveBtn') }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const wrap = document.createElement('div');
    wrap.className = 'form-group';
    const lbl = document.createElement('label');
    lbl.className = 'form-label';
    lbl.textContent = label;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'paper-input';
    input.value = defaultValue;
    wrap.append(lbl, input);

    const modal = openModal({
      title,
      content: wrap,
      onClose: () => finish(null),
      actions: [
        {
          label: t('cancel'),
          onClick: ({ close }) => {
            finish(null);
            close();
          },
        },
        {
          label: confirmLabel,
          variant: 'primary',
          onClick: ({ close }) => {
            finish(input.value.trim());
            close();
          },
        },
      ],
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        finish(input.value.trim());
        modal.close();
      }
    });
    setTimeout(() => {
      input.focus();
      input.select();
    }, 30);
  });
}
