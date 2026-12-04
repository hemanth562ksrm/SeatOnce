/**
 * Safe DOM element builder. Always assigns strings via textContent (never innerHTML).
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'className') {
      node.className = v;
    } else if (k === 'text') {
      node.textContent = v;
    } else if (k === 'dataset' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) {
        node.dataset[dk] = String(dv);
      }
    } else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (v === true) {
      node.setAttribute(k, '');
    } else {
      node.setAttribute(k, String(v));
    }
  }

  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

export function svgIcon(pathD, { size = 18, label = '' } = {}) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  if (label) {
    svg.setAttribute('aria-label', label);
  } else {
    svg.setAttribute('aria-hidden', 'true');
  }
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', pathD);
  svg.appendChild(path);
  return svg;
}

function getToastContainer() {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = el('div', {
      id: 'toast-container',
      className: 'toast-container',
      'aria-live': 'polite',
      'aria-atomic': 'true',
    });
    document.body.appendChild(container);
  }
  return container;
}

export function showToast(message, type = 'success') {
  const container = getToastContainer();
  const iconPath =
    type === 'success'
      ? 'M20 6L9 17l-5-5'
      : 'M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z';

  const closeBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-ghost btn-sm',
      'aria-label': 'Dismiss notification',
      onClick: () => toast.remove(),
    },
    '×'
  );

  const toast = el(
    'div',
    {
      className: `toast toast-${type}`,
      role: type === 'error' ? 'alert' : 'status',
    },
    [
      svgIcon(iconPath, { size: 18 }),
      el('span', { className: 'toast-msg', text: message }),
      closeBtn,
    ]
  );

  container.appendChild(toast);
  setTimeout(() => {
    if (toast.parentNode) toast.remove();
  }, 4000);
}

export function setButtonLoading(btn, isLoading, loadingText = 'Working...') {
  if (!btn) return;
  if (isLoading) {
    if (!btn.dataset.originalText) {
      btn.dataset.originalText = btn.textContent;
    }
    btn.disabled = true;
    btn.textContent = '';
    btn.appendChild(el('span', { className: 'spinner', 'aria-hidden': 'true' }));
    btn.appendChild(document.createTextNode(loadingText));
  } else {
    btn.disabled = false;
    btn.textContent = btn.dataset.originalText || btn.textContent;
  }
}

export function confirmDialog({
  title = 'Please confirm',
  message,
  confirmText = 'Confirm',
  cancelText = 'Keep it',
  danger = true,
}) {
  return new Promise((resolve) => {
    const previouslyFocused = document.activeElement;

    const cancelBtn = el('button', {
      type: 'button',
      className: 'btn btn-secondary',
      text: cancelText,
    });
    const confirmBtn = el('button', {
      type: 'button',
      className: `btn ${danger ? 'btn-danger' : 'btn-primary'}`,
      text: confirmText,
    });

    const dialog = el(
      'div',
      {
        className: 'modal-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'modal-title',
        'aria-describedby': 'modal-desc',
      },
      [
        el('h2', { id: 'modal-title', className: 'card-title', text: title }),
        el('p', { id: 'modal-desc', className: 'muted', text: message }),
        el('div', { className: 'modal-actions' }, [cancelBtn, confirmBtn]),
      ]
    );

    const backdrop = el('div', { className: 'modal-backdrop' }, dialog);

    function close(result) {
      document.removeEventListener('keydown', onKeyDown);
      backdrop.remove();
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus();
      }
      resolve(result);
    }

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        close(false);
        return;
      }
      if (e.key === 'Tab') {
        const focusables = [cancelBtn, confirmBtn];
        const idx = focusables.indexOf(document.activeElement);
        if (e.shiftKey) {
          if (idx <= 0) {
            e.preventDefault();
            focusables[focusables.length - 1].focus();
          }
        } else if (idx === focusables.length - 1) {
          e.preventDefault();
          focusables[0].focus();
        }
      }
    }

    cancelBtn.addEventListener('click', () => close(false));
    confirmBtn.addEventListener('click', () => close(true));
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close(false);
    });

    document.addEventListener('keydown', onKeyDown);
    document.body.appendChild(backdrop);
    cancelBtn.focus();
  });
}

export function renderSkeletonGrid(container, count = 3) {
  container.textContent = '';
  for (let i = 0; i < count; i++) {
    container.appendChild(
      el('div', { className: 'skeleton-card', 'aria-hidden': 'true' }, [
        el('div', { className: 'skeleton-line md' }),
        el('div', { className: 'skeleton-line lg' }),
        el('div', { className: 'skeleton-line' }),
        el('div', { className: 'skeleton-line sm' }),
      ])
    );
  }
}

export function renderEmptyState(container, { message, ctaText, ctaHref, onCtaClick }) {
  container.textContent = '';
  const icon = svgIcon(
    'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2z',
    { size: 48 }
  );

  let cta = null;
  if (ctaText && ctaHref) {
    cta = el('a', { href: ctaHref, className: 'btn btn-primary', text: ctaText });
  } else if (ctaText && onCtaClick) {
    cta = el('button', { type: 'button', className: 'btn btn-primary', text: ctaText, onClick: onCtaClick });
  }

  container.appendChild(
    el('div', { className: 'empty-state' }, [
      icon,
      el('p', { className: 'muted', text: message }),
      cta,
    ])
  );
}

export const FALLBACK_EVENT_IMAGE = '/images/event-fallback.svg';

export function isValidHttpUrl(value) {
  if (!value) return true;
  if (value.length > 500) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function applyEventImage(imgEl, imageUrl, eventName) {
  imgEl.alt = eventName ? `${eventName} cover` : 'Event cover';
  const targetSrc = imageUrl && isValidHttpUrl(imageUrl) ? imageUrl : FALLBACK_EVENT_IMAGE;

  if (!imgEl.dataset.fallbackWired) {
    imgEl.dataset.fallbackWired = 'true';
    imgEl.addEventListener('error', () => {
      if (imgEl.dataset.fallbackApplied === 'true') return;
      imgEl.dataset.fallbackApplied = 'true';
      imgEl.src = FALLBACK_EVENT_IMAGE;
    });
  }

  if (imgEl.dataset.requestedSrc !== targetSrc) {
    imgEl.dataset.requestedSrc = targetSrc;
    imgEl.dataset.fallbackApplied = targetSrc === FALLBACK_EVENT_IMAGE ? 'true' : 'false';
    imgEl.src = targetSrc;
  }
}

export function formatEventDate(dateIso) {
  if (!dateIso) return 'Date TBA';
  const d = new Date(dateIso);
  if (Number.isNaN(d.getTime())) return 'Date TBA';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(d);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast('Booking reference copied', 'success');
  } catch {
    showToast('Copy failed — select and copy manually', 'error');
  }
}
