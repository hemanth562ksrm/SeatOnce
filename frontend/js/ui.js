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
  setTimeout(() => toast.remove(), 4500);
}

export function setButtonLoading(button, loading, loadingLabel = 'Working...') {
  if (!button) return;
  if (loading) {
    button.dataset.origText = button.textContent;
    button.disabled = true;
    button.textContent = '';
    button.append(el('span', { className: 'spinner', 'aria-hidden': 'true' }), el('span', { text: loadingLabel }));
  } else {
    button.disabled = false;
    button.textContent = button.dataset.origText || button.textContent;
  }
}

export function confirmDialog({
  title,
  message,
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  danger = false,
}) {
  return new Promise((resolve) => {
    const previouslyFocused = document.activeElement;

    const cancelBtn = el('button', { type: 'button', className: 'btn btn-secondary', text: cancelText });
    const confirmBtn = el('button', {
      type: 'button',
      className: danger ? 'btn btn-danger' : 'btn btn-primary',
      text: confirmText,
    });

    const dialog = el(
      'div',
      {
        className: 'modal-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'confirm-dialog-title',
      },
      [
        el('h2', { id: 'confirm-dialog-title', className: 'card-title', text: title }),
        el('p', { className: 'muted small', style: 'margin-top: 10px;', text: message }),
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
      } else if (e.key === 'Tab') {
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
  if (/^\/(images|uploads)\/[a-zA-Z0-9._/-]+$/.test(value) && !value.includes('..')) {
    return true;
  }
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

export function formatCurrency(cents) {
  const num = Number(cents || 0);
  if (num <= 0) return 'Free';
  return `₹${(num / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast('Booking reference copied', 'success');
  } catch {
    showToast('Copy failed — select and copy manually', 'error');
  }
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function downloadBookingTicket(booking, user = null) {
  const code = booking.booking_code || `SO-${String(booking.id || '').slice(0, 8).toUpperCase()}`;
  const seatsText = Array.isArray(booking.seat_ids) && booking.seat_ids.length
    ? booking.seat_ids.join(', ')
    : `${booking.seats} seat(s)`;
  const holder = booking.customer_name || user?.name || user?.email || 'Attendee';
  const eventTitle = booking.event_name || 'SeatOnce Event';
  const venueText = [booking.venue, booking.location].filter(Boolean).join(', ') || 'Venue TBA';
  const dateText = formatEventDate(booking.event_date);
  const amountText = formatCurrency(booking.total_amount_cents || 0);

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>SeatOnce Ticket — ${escapeHtml(code)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f5f7fb; color: #0f172a; margin: 0; padding: 32px; }
  .ticket { max-width: 680px; margin: 0 auto; background: #fff; border: 2px solid #e5e9f2; border-radius: 18px; overflow: hidden; box-shadow: 0 10px 26px rgba(15,23,42,0.08); }
  .head { background: #0f172a; color: #fff; padding: 24px 28px; display: flex; justify-content: space-between; align-items: center; }
  .brand { font-size: 22px; font-weight: 800; color: #F47B35; }
  .code { font-family: monospace; font-size: 16px; background: rgba(244,123,53,0.18); color: #fed7aa; padding: 6px 12px; border-radius: 8px; }
  .body { padding: 26px 28px; }
  .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin-top: 18px; }
  .cell { background: #f8fafc; border: 1px solid #e5e9f2; border-radius: 10px; padding: 12px 14px; }
  .label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; font-weight: 700; }
  .val { font-size: 15px; font-weight: 700; margin-top: 4px; color: #0f172a; }
  .foot { padding: 16px 28px; background: #fff2ea; border-top: 1px dashed #F47B35; font-size: 12px; color: #9a3412; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
</style>
</head>
<body>
  <div class="ticket">
    <div class="head">
      <div>
        <div class="brand">SeatOnce</div>
        <div style="font-size:13px; color:#cbd5e1; margin-top:4px;">Confirmed Reservation Pass</div>
      </div>
      <div class="code">${escapeHtml(code)}</div>
    </div>
    <div class="body">
      <h1 style="margin:0; font-size:22px;">${escapeHtml(eventTitle)}</h1>
      <div class="grid">
        <div class="cell"><div class="label">Attendee</div><div class="val">${escapeHtml(holder)}</div></div>
        <div class="cell"><div class="label">Seats</div><div class="val">${escapeHtml(seatsText)}</div></div>
        <div class="cell"><div class="label">Date &amp; Time</div><div class="val">${escapeHtml(dateText)}</div></div>
        <div class="cell"><div class="label">Venue &amp; Location</div><div class="val">${escapeHtml(venueText)}</div></div>
        <div class="cell"><div class="label">Booking Value</div><div class="val">${escapeHtml(amountText)}</div></div>
        <div class="cell"><div class="label">Reservation ID</div><div class="val" style="font-family:monospace; font-size:12px;">${escapeHtml(booking.id)}</div></div>
      </div>
    </div>
    <div class="foot">
      <span>Status: CONFIRMED</span>
      <span>Booking value recorded in database; online payment gateway is not connected.</span>
    </div>
  </div>
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `SeatOnce-Ticket-${code}.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Downloaded ticket ${code}`, 'success');
}

export function openBookingDetailModal(booking, user = null) {
  const code = booking.booking_code || `SO-${String(booking.id || '').slice(0, 8).toUpperCase()}`;
  const closeBtn = el('button', { type: 'button', className: 'btn btn-secondary', text: 'Close' });
  const downloadBtn =
    booking.status === 'confirmed'
      ? el('button', {
          type: 'button',
          className: 'btn btn-primary',
          text: 'Download Ticket',
          onClick: () => downloadBookingTicket(booking, user),
        })
      : null;

  const dialog = el(
    'div',
    { className: 'modal-dialog', role: 'dialog', 'aria-modal': 'true' },
    [
      el('div', { className: 'event-card-top' }, [
        el('h2', { className: 'card-title', text: booking.event_name || 'Reservation Details' }),
        el('span', { className: 'badge badge-orange mono', text: code }),
      ]),
      el('div', { className: 'stack-sm', style: 'margin-top: 14px;' }, [
        el('div', { className: 'small' }, [
          el('strong', { text: 'Status: ' }),
          el('span', { text: String(booking.status || '').toUpperCase() }),
        ]),
        booking.customer_name
          ? el('div', { className: 'small' }, [
              el('strong', { text: 'Customer: ' }),
              el('span', { text: `${booking.customer_name} (${booking.customer_email || ''})` }),
            ])
          : null,
        el('div', { className: 'small' }, [
          el('strong', { text: 'Date: ' }),
          el('span', { text: formatEventDate(booking.event_date) }),
        ]),
        el('div', { className: 'small' }, [
          el('strong', { text: 'Venue: ' }),
          el('span', { text: [booking.venue, booking.location].filter(Boolean).join(', ') || 'TBA' }),
        ]),
        el('div', { className: 'small' }, [
          el('strong', { text: 'Seats: ' }),
          el('span', {
            className: 'mono',
            text:
              Array.isArray(booking.seat_ids) && booking.seat_ids.length
                ? booking.seat_ids.join(', ')
                : `${booking.seats} seat(s)`,
          }),
        ]),
        el('div', { className: 'small' }, [
          el('strong', { text: 'Total Booking Value: ' }),
          el('span', { text: formatCurrency(booking.total_amount_cents || 0) }),
        ]),
        el('div', { className: 'small muted mono' }, [
          el('strong', { text: 'Reservation UUID: ' }),
          el('span', { text: booking.id }),
        ]),
      ]),
      el('div', { className: 'modal-actions' }, [downloadBtn, closeBtn]),
    ]
  );

  const backdrop = el('div', { className: 'modal-backdrop' }, dialog);
  const close = () => backdrop.remove();
  closeBtn.addEventListener('click', close);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.body.appendChild(backdrop);
}

export function bindPasswordToggle(inputEl, toggleBtnEl) {
  if (!inputEl || !toggleBtnEl) return;
  toggleBtnEl.addEventListener('click', () => {
    const show = inputEl.type === 'password';
    inputEl.type = show ? 'text' : 'password';
    toggleBtnEl.textContent = show ? 'Hide' : 'Show';
    toggleBtnEl.setAttribute('aria-pressed', show ? 'true' : 'false');
    toggleBtnEl.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });
}

export function validateStrongPassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Password must be at least 8 characters.';
  }
  if (password.length > 128) {
    return 'Password must be at most 128 characters.';
  }
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return 'Password must include at least one letter and one number.';
  }
  return '';
}

export function setFieldError(inputEl, errEl, msg) {
  if (!inputEl || !errEl) return;
  if (!msg) {
    inputEl.removeAttribute('aria-invalid');
    errEl.textContent = '';
    errEl.classList.add('hidden');
    return;
  }
  inputEl.setAttribute('aria-invalid', 'true');
  errEl.textContent = '';
  errEl.appendChild(
    svgIcon('M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z', { size: 16 })
  );
  errEl.appendChild(document.createTextNode(` ${msg}`));
  errEl.classList.remove('hidden');
}

export function setFormBanner(boxEl, msg, kind = 'alert') {
  if (!boxEl) return;
  if (!msg) {
    boxEl.textContent = '';
    boxEl.classList.add('hidden');
    return;
  }
  boxEl.textContent = '';
  const iconPath =
    kind === 'success'
      ? 'M20 6L9 17l-5-5'
      : 'M12 8v4m0 4h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z';
  boxEl.appendChild(svgIcon(iconPath, { size: 16 }));
  boxEl.appendChild(document.createTextNode(` ${msg}`));
  boxEl.classList.remove('hidden');
}
