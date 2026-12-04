(() => {
  const TOKEN_KEY = 'seatonce_token';
  const USER_KEY = 'seatonce_user';
  const IDEM_KEY_STORE = 'seatonce_confirm_keys';

  // Store JWT in memory plus sessionStorage (never localStorage)
  let token = sessionStorage.getItem(TOKEN_KEY) || '';
  let currentUser = (() => {
    try {
      return JSON.parse(sessionStorage.getItem(USER_KEY) || 'null');
    } catch {
      return null;
    }
  })();

  let activeView = 'events';
  let activeHold = null;
  let confirmedReceipt = null;
  let serverClockOffsetMs = 0; // server_time - Date.now()
  let hasLoadedEventsOnce = false;
  let hasLoadedBookingsOnce = false;

  // Preserve typed hold seat values across 4s auto-refreshes
  const seatDrafts = new Map();

  // Generate Idempotency-Key on first Confirm click per hold and reuse on retry
  const confirmKeys = new Map(
    (() => {
      try {
        const raw = sessionStorage.getItem(IDEM_KEY_STORE);
        return raw ? Object.entries(JSON.parse(raw)) : [];
      } catch {
        return [];
      }
    })()
  );

  let refreshTimer = null;
  let countdownTimer = null;

  const $ = (id) => document.getElementById(id);

  function saveConfirmKeys() {
    try {
      sessionStorage.setItem(IDEM_KEY_STORE, JSON.stringify(Object.fromEntries(confirmKeys)));
    } catch {
      // ignore storage quota errors
    }
  }

  function generateUuid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function getOrCreateConfirmKey(holdId) {
    if (!confirmKeys.has(holdId)) {
      confirmKeys.set(holdId, generateUuid());
      saveConfirmKeys();
    }
    return confirmKeys.get(holdId);
  }

  function syncServerClock(serverTimeIso) {
    if (!serverTimeIso) return;
    const serverMs = Date.parse(serverTimeIso);
    if (!Number.isNaN(serverMs)) {
      serverClockOffsetMs = serverMs - Date.now();
    }
  }

  function remainingSeconds(expiresAtIso) {
    const expMs = Date.parse(expiresAtIso);
    if (Number.isNaN(expMs)) return 0;
    const approxServerNow = Date.now() + serverClockOffsetMs;
    return Math.max(0, Math.ceil((expMs - approxServerNow) / 1000));
  }

  function showToast(message, type = 'error') {
    const container = $('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

    const text = document.createElement('span');
    text.textContent = message;
    toast.appendChild(text);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'toast-close';
    closeBtn.setAttribute('aria-label', 'Dismiss notification');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => toast.remove());
    toast.appendChild(closeBtn);

    container.appendChild(toast);
    setTimeout(() => {
      if (toast.parentNode) toast.remove();
    }, 6000);
  }

  function friendlyErrorMessage(status, data, path) {
    if (status === 401) {
      if (path === '/auth/login') {
        return (data && data.error) || 'Invalid email or password';
      }
      return 'Please log in again';
    }
    if (status === 409) {
      if (data && data.code === 'EMAIL_EXISTS') {
        return data.error || 'An account with this email already exists';
      }
      return 'Not enough seats left';
    }
    if (status === 410) {
      return 'Your hold expired';
    }
    if (status === 422) {
      return 'Idempotency key conflict';
    }
    if (status === 400) {
      if (data && Array.isArray(data.details) && data.details.length > 0) {
        return data.details.map((d) => (d.path ? `${d.path}: ${d.message}` : d.message)).join('; ');
      }
      return (data && data.error) || 'Invalid request';
    }
    return (data && data.error) || `Request failed (${status})`;
  }

  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(path, { ...options, headers });
    const data = await res.json().catch(() => ({}));

    if (res.status === 401 && path !== '/auth/login') {
      logout();
      throw new Error('Please log in again');
    }

    if (!res.ok) {
      throw new Error(friendlyErrorMessage(res.status, data, path));
    }

    return data;
  }

  async function withPendingButton(btn, pendingText, fn) {
    if (!btn) return fn();
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = pendingText;
    try {
      return await fn();
    } finally {
      btn.textContent = originalText;
      btn.disabled = false;
    }
  }

  function setSession(authData) {
    token = authData.token;
    currentUser = authData.user;
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(USER_KEY, JSON.stringify(currentUser));
    hasLoadedEventsOnce = false;
    hasLoadedBookingsOnce = false;
    renderApp();
  }

  function logout() {
    token = '';
    currentUser = null;
    activeHold = null;
    confirmedReceipt = null;
    hasLoadedEventsOnce = false;
    hasLoadedBookingsOnce = false;
    seatDrafts.clear();
    confirmKeys.clear();
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
    sessionStorage.removeItem(IDEM_KEY_STORE);
    stopTimers();
    renderApp();
  }

  function stopTimers() {
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }

  function startTimers() {
    stopTimers();
    refreshTimer = setInterval(() => {
      if (!token) return;
      if (activeView === 'events') {
        loadEvents({ silent: true });
      } else {
        loadBookings({ silent: true });
      }
    }, 4000);

    countdownTimer = setInterval(() => {
      updateCountdowns();
    }, 500);
  }

  function updateCountdowns() {
    if (activeHold) {
      const sec = remainingSeconds(activeHold.expires_at);
      const ttlEl = $('active-hold-ttl');
      const confirmBtn = $('active-hold-confirm-btn');
      if (sec > 0) {
        ttlEl.textContent = `Expires in ${sec}s`;
        ttlEl.classList.remove('expired');
        if (confirmBtn.textContent === 'Confirm Booking') {
          confirmBtn.disabled = false;
        }
      } else {
        ttlEl.textContent = 'Hold expired';
        ttlEl.classList.add('expired');
        confirmBtn.disabled = true;
      }
    }

    document.querySelectorAll('[data-expires-at]').forEach((el) => {
      const sec = remainingSeconds(el.getAttribute('data-expires-at'));
      const holdId = el.getAttribute('data-hold-id');
      const confirmBtn = holdId
        ? document.querySelector(`[data-confirm-hold-id="${holdId}"]`)
        : null;

      if (sec > 0) {
        el.textContent = `Expires in ${sec}s`;
        el.classList.remove('expired');
        if (confirmBtn && confirmBtn.textContent === 'Confirm') {
          confirmBtn.disabled = false;
        }
      } else {
        el.textContent = 'Hold expired';
        el.classList.add('expired');
        if (confirmBtn) {
          confirmBtn.disabled = true;
        }
      }
    });
  }

  function renderActiveHold() {
    const card = $('active-hold-card');
    if (!activeHold) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');
    const eventLabel = activeHold.event_name ? `"${activeHold.event_name}"` : activeHold.event_id;
    $('active-hold-info').textContent = `${activeHold.seats} seat(s) held on ${eventLabel} (Hold ID: ${activeHold.id})`;

    const existingKey = confirmKeys.get(activeHold.id);
    $('active-hold-key').textContent = existingKey
      ? `Idempotency-Key: ${existingKey}`
      : 'Idempotency-Key will be generated when you click Confirm Booking.';
    updateCountdowns();
  }

  function renderBookingReceipt() {
    const card = $('booking-receipt-card');
    if (!confirmedReceipt) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');
    $('booking-receipt-ref').textContent = `Booking Reference: ${confirmedReceipt.id}`;
    $('booking-receipt-meta').textContent = `${confirmedReceipt.seats} seat(s) confirmed • Idempotency-Key: ${confirmedReceipt.idempotencyKey}`;
  }

  function createStatBox(label, value, fieldName) {
    const box = document.createElement('div');
    box.className = 'stat-item';

    const lbl = document.createElement('span');
    lbl.className = 'stat-label';
    lbl.textContent = label;

    const val = document.createElement('span');
    val.className = 'stat-value';
    val.setAttribute('data-stat', fieldName);
    val.textContent = String(value);

    box.appendChild(lbl);
    box.appendChild(val);
    return box;
  }

  function buildEventCard(ev) {
    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('data-event-id', ev.id);

    const header = document.createElement('div');
    header.className = 'card-header';

    const title = document.createElement('h2');
    title.setAttribute('data-event-name', 'true');
    title.textContent = ev.name;
    header.appendChild(title);

    const balancePill = document.createElement('span');
    balancePill.className = 'balance-pill balance-ok';
    balancePill.setAttribute('data-reconcile-for', ev.id);
    balancePill.textContent = 'Checking balance...';
    header.appendChild(balancePill);
    card.appendChild(header);

    const stats = document.createElement('div');
    stats.className = 'stats';
    stats.appendChild(createStatBox('Capacity', ev.capacity, 'capacity'));
    stats.appendChild(createStatBox('Held', ev.active_holds, 'active_holds'));
    stats.appendChild(createStatBox('Confirmed', ev.confirmed, 'confirmed'));
    stats.appendChild(createStatBox('Available', ev.available, 'available'));
    card.appendChild(stats);

    const soldOutNote = document.createElement('p');
    soldOutNote.className = 'sold-out-note hidden';
    soldOutNote.setAttribute('data-sold-out', 'true');
    soldOutNote.textContent = 'Sold out — no seats currently available.';
    card.appendChild(soldOutNote);

    const holdForm = document.createElement('form');
    holdForm.className = 'actions';

    const inputId = `seats-${ev.id}`;
    const seatLabel = document.createElement('label');
    seatLabel.className = 'seat-label';
    seatLabel.setAttribute('for', inputId);
    seatLabel.textContent = 'Seats (1–10)';

    const seatInput = document.createElement('input');
    seatInput.id = inputId;
    seatInput.className = 'seat-input';
    seatInput.type = 'number';
    seatInput.min = '1';
    seatInput.max = '10';
    seatInput.required = true;
    seatInput.value = seatDrafts.get(ev.id) || '1';
    seatInput.addEventListener('input', () => {
      seatDrafts.set(ev.id, seatInput.value);
    });
    seatLabel.appendChild(seatInput);

    const holdBtn = document.createElement('button');
    holdBtn.type = 'submit';
    holdBtn.className = 'btn btn-primary';
    holdBtn.setAttribute('data-hold-btn', 'true');
    holdBtn.textContent = 'Hold Seats';

    holdForm.appendChild(seatLabel);
    holdForm.appendChild(holdBtn);

    holdForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const seats = Number(seatInput.value);
      if (!Number.isInteger(seats) || seats < 1 || seats > 10) {
        showToast('Seats must be an integer between 1 and 10.', 'error');
        return;
      }

      try {
        await withPendingButton(holdBtn, 'Holding...', async () => {
          const hold = await api(`/events/${ev.id}/hold`, {
            method: 'POST',
            body: JSON.stringify({ seats }),
          });
          syncServerClock(hold.server_time);
          activeHold = { ...hold, event_name: ev.name };
          renderActiveHold();
          showToast(`Held ${hold.seats} seat(s) for ${hold.ttl_seconds}s.`, 'success');
          await loadEvents({ silent: true });
        });
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    card.appendChild(holdForm);
    updateEventCardAvailability(card, ev);
    return card;
  }

  function updateEventCardAvailability(card, ev) {
    card.querySelector('[data-event-name]').textContent = ev.name;
    card.querySelector('[data-stat="capacity"]').textContent = String(ev.capacity);
    card.querySelector('[data-stat="active_holds"]').textContent = String(ev.active_holds);
    card.querySelector('[data-stat="confirmed"]').textContent = String(ev.confirmed);
    card.querySelector('[data-stat="available"]').textContent = String(ev.available);

    const soldOut = ev.available <= 0;
    const soldOutEl = card.querySelector('[data-sold-out]');
    const holdBtn = card.querySelector('[data-hold-btn]');
    soldOutEl.classList.toggle('hidden', !soldOut);
    if (holdBtn.textContent === 'Hold Seats') {
      holdBtn.disabled = soldOut;
    }
  }

  async function refreshReconcileBadges(events) {
    await Promise.all(
      events.map(async (ev) => {
        const pill = document.querySelector(`[data-reconcile-for="${ev.id}"]`);
        if (!pill) return;
        try {
          const rec = await api(`/events/${ev.id}/reconcile`);
          if (rec.balanced) {
            pill.className = 'balance-pill balance-ok';
            pill.textContent = `Books balanced (${rec.capacity} = ${rec.confirmed} + ${rec.active_holds} + ${rec.available})`;
          } else {
            pill.className = 'balance-pill balance-err';
            pill.textContent = 'Books unbalanced';
          }
        } catch {
          // Leave existing pill if silent check failed
        }
      })
    );
  }

  function renderEvents(events) {
    const list = $('events-list');
    const prevScrollY = window.scrollY;

    if (!events.length) {
      list.textContent = '';
      const empty = document.createElement('div');
      empty.className = 'card muted';
      empty.textContent = 'No events yet. Create one above to start booking.';
      list.appendChild(empty);
      return;
    }

    // Remove loading/empty placeholder if present
    Array.from(list.children).forEach((child) => {
      if (!child.hasAttribute('data-event-id')) {
        child.remove();
      }
    });

    const incomingIds = new Set(events.map((e) => e.id));
    Array.from(list.querySelectorAll('[data-event-id]')).forEach((el) => {
      if (!incomingIds.has(el.getAttribute('data-event-id'))) {
        el.remove();
      }
    });

    events.forEach((ev, idx) => {
      syncServerClock(ev.server_time);
      let card = list.querySelector(`[data-event-id="${ev.id}"]`);
      if (card) {
        updateEventCardAvailability(card, ev);
      } else {
        card = buildEventCard(ev);
      }
      const currentAtIdx = list.children[idx];
      if (currentAtIdx !== card) {
        list.insertBefore(card, currentAtIdx || null);
      }
    });

    window.scrollTo(0, prevScrollY);
    refreshReconcileBadges(events);
  }

  function renderBookings(reservations) {
    const list = $('bookings-list');
    const prevScrollY = window.scrollY;
    list.textContent = '';

    if (!reservations.length) {
      const empty = document.createElement('div');
      empty.className = 'card muted';
      empty.textContent = 'You have no holds or bookings yet.';
      list.appendChild(empty);
      return;
    }

    for (const r of reservations) {
      syncServerClock(r.server_time);

      const card = document.createElement('div');
      card.className = 'card';

      const header = document.createElement('div');
      header.className = 'card-header';

      const title = document.createElement('strong');
      title.textContent = `${r.event_name} — ${r.seats} seat(s)`;
      header.appendChild(title);

      const badge = document.createElement('span');
      badge.className = `badge badge-${r.status}`;
      badge.textContent = r.status;
      header.appendChild(badge);
      card.appendChild(header);

      const meta = document.createElement('p');
      meta.className = 'mono small muted';
      meta.textContent = `${r.status === 'confirmed' ? 'Booking Ref' : 'Reservation ID'}: ${r.id}`;
      card.appendChild(meta);

      if (r.status === 'held') {
        const ttl = document.createElement('p');
        ttl.className = 'ttl-badge';
        ttl.setAttribute('data-expires-at', r.expires_at);
        ttl.setAttribute('data-hold-id', r.id);
        const sec = remainingSeconds(r.expires_at);
        ttl.textContent = sec > 0 ? `Expires in ${sec}s` : 'Hold expired';
        if (sec <= 0) ttl.classList.add('expired');
        card.appendChild(ttl);
      }

      const actions = document.createElement('div');
      actions.className = 'actions';

      if (r.status === 'held') {
        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = 'btn btn-primary';
        confirmBtn.setAttribute('data-confirm-hold-id', r.id);
        confirmBtn.textContent = 'Confirm';
        confirmBtn.disabled = remainingSeconds(r.expires_at) <= 0;

        confirmBtn.addEventListener('click', async () => {
          const key = getOrCreateConfirmKey(r.id);
          try {
            await withPendingButton(confirmBtn, 'Confirming...', async () => {
              const confirmed = await api(`/holds/${r.id}/confirm`, {
                method: 'POST',
                headers: { 'Idempotency-Key': key },
              });
              if (activeHold && activeHold.id === r.id) {
                activeHold = null;
                renderActiveHold();
              }
              confirmedReceipt = { ...confirmed, idempotencyKey: key };
              renderBookingReceipt();
              showToast(`Booking confirmed! Ref: ${confirmed.id}`, 'success');
              await loadBookings({ silent: true });
            });
          } catch (err) {
            showToast(err.message, 'error');
            await loadBookings({ silent: true });
          }
        });
        actions.appendChild(confirmBtn);
      }

      if (r.status === 'held' || r.status === 'confirmed') {
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn btn-danger';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', async () => {
          const ok = window.confirm(
            `Are you sure you want to cancel ${r.seats} seat(s) for "${r.event_name}"?`
          );
          if (!ok) return;

          try {
            await withPendingButton(cancelBtn, 'Cancelling...', async () => {
              const updated = await api(`/reservations/${r.id}/cancel`, { method: 'POST' });
              if (activeHold && activeHold.id === r.id) {
                activeHold = null;
                renderActiveHold();
              }
              showToast(`Reservation status is now "${updated.status}".`, 'success');
              await loadBookings({ silent: true });
            });
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
        actions.appendChild(cancelBtn);
      }

      card.appendChild(actions);
      list.appendChild(card);
    }

    window.scrollTo(0, prevScrollY);
  }

  async function loadEvents({ silent = false } = {}) {
    const list = $('events-list');
    if (!hasLoadedEventsOnce && !silent) {
      list.textContent = '';
      const loading = document.createElement('div');
      loading.className = 'card muted';
      loading.textContent = 'Loading events...';
      list.appendChild(loading);
    }

    try {
      const data = await api('/events');
      hasLoadedEventsOnce = true;
      renderEvents(data.events || []);
    } catch (err) {
      if (!silent) showToast(err.message, 'error');
    }
  }

  async function loadBookings({ silent = false } = {}) {
    const list = $('bookings-list');
    if (!hasLoadedBookingsOnce && !silent) {
      list.textContent = '';
      const loading = document.createElement('div');
      loading.className = 'card muted';
      loading.textContent = 'Loading bookings...';
      list.appendChild(loading);
    }

    try {
      const data = await api('/me/reservations');
      hasLoadedBookingsOnce = true;
      renderBookings(data.reservations || []);
    } catch (err) {
      if (!silent) showToast(err.message, 'error');
    }
  }

  function switchView(view) {
    activeView = view;
    $('nav-events').classList.toggle('active', view === 'events');
    $('nav-bookings').classList.toggle('active', view === 'bookings');
    $('events-section').classList.toggle('hidden', view !== 'events');
    $('bookings-section').classList.toggle('hidden', view !== 'bookings');

    if (view === 'events') {
      loadEvents();
    } else {
      loadBookings();
    }
  }

  function renderApp() {
    const loggedIn = Boolean(token && currentUser);
    $('auth-section').classList.toggle('hidden', loggedIn);
    $('user-bar').classList.toggle('hidden', !loggedIn);

    if (!loggedIn) {
      $('events-section').classList.add('hidden');
      $('bookings-section').classList.add('hidden');
      return;
    }

    $('user-email').textContent = currentUser.email;
    renderActiveHold();
    renderBookingReceipt();
    startTimers();
    switchView(activeView);
  }

  // Auth form handlers
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('login-submit');
    try {
      await withPendingButton(btn, 'Logging in...', async () => {
        const data = await api('/auth/login', {
          method: 'POST',
          body: JSON.stringify({
            email: $('login-email').value,
            password: $('login-password').value,
          }),
        });
        $('login-password').value = '';
        setSession(data);
        showToast('Logged in successfully.', 'success');
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('signup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('signup-submit');
    try {
      await withPendingButton(btn, 'Creating account...', async () => {
        const data = await api('/auth/signup', {
          method: 'POST',
          body: JSON.stringify({
            name: $('signup-name').value,
            email: $('signup-email').value,
            password: $('signup-password').value,
          }),
        });
        $('signup-password').value = '';
        setSession(data);
        showToast('Account created and logged in.', 'success');
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('create-event-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('create-event-submit');
    try {
      await withPendingButton(btn, 'Creating...', async () => {
        const name = $('event-name').value;
        const capacity = Number($('event-capacity').value);
        const created = await api('/events', {
          method: 'POST',
          body: JSON.stringify({ name, capacity }),
        });
        $('event-name').value = '';
        showToast(`Created "${created.name}" (${created.capacity} seats).`, 'success');
        await loadEvents();
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('active-hold-confirm-btn').addEventListener('click', async () => {
    if (!activeHold) return;
    const btn = $('active-hold-confirm-btn');
    const hold = activeHold;
    const key = getOrCreateConfirmKey(hold.id);
    $('active-hold-key').textContent = `Idempotency-Key: ${key}`;

    try {
      await withPendingButton(btn, 'Confirming...', async () => {
        const confirmed = await api(`/holds/${hold.id}/confirm`, {
          method: 'POST',
          headers: { 'Idempotency-Key': key },
        });
        activeHold = null;
        renderActiveHold();
        confirmedReceipt = { ...confirmed, idempotencyKey: key };
        renderBookingReceipt();
        showToast(`Booking confirmed! Ref: ${confirmed.id}`, 'success');
        await loadEvents({ silent: true });
      });
    } catch (err) {
      showToast(err.message, 'error');
      updateCountdowns();
    }
  });

  $('active-hold-cancel-btn').addEventListener('click', async () => {
    if (!activeHold) return;
    const ok = window.confirm('Are you sure you want to cancel this hold?');
    if (!ok) return;

    const btn = $('active-hold-cancel-btn');
    const hold = activeHold;
    try {
      await withPendingButton(btn, 'Cancelling...', async () => {
        const updated = await api(`/reservations/${hold.id}/cancel`, { method: 'POST' });
        activeHold = null;
        renderActiveHold();
        showToast(`Hold status is now "${updated.status}".`, 'success');
        await loadEvents({ silent: true });
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('dismiss-receipt-btn').addEventListener('click', () => {
    confirmedReceipt = null;
    renderBookingReceipt();
  });

  $('nav-events').addEventListener('click', () => switchView('events'));
  $('nav-bookings').addEventListener('click', () => switchView('bookings'));
  $('refresh-events-btn').addEventListener('click', async () => {
    await withPendingButton($('refresh-events-btn'), 'Refreshing...', () => loadEvents());
  });
  $('refresh-bookings-btn').addEventListener('click', async () => {
    await withPendingButton($('refresh-bookings-btn'), 'Refreshing...', () => loadBookings());
  });
  $('logout-btn').addEventListener('click', () => {
    logout();
    showToast('Logged out.', 'success');
  });

  renderApp();
})();
