const TOKEN_KEY = 'seatonce_token';
const USER_KEY = 'seatonce_user';

let memoryToken = sessionStorage.getItem(TOKEN_KEY) || '';
let memoryUser = (() => {
  try {
    return JSON.parse(sessionStorage.getItem(USER_KEY) || 'null');
  } catch {
    return null;
  }
})();

export function getToken() {
  return memoryToken;
}

export function getUser() {
  return memoryUser;
}

export function isLoggedIn() {
  return Boolean(memoryToken && memoryUser);
}

export function isAdmin() {
  return Boolean(isLoggedIn() && memoryUser.role === 'ADMIN');
}

export function getHomeForRole(user = memoryUser) {
  return user && user.role === 'ADMIN' ? '/admin.html' : '/events.html';
}

export function setSession({ token, user }) {
  memoryToken = token || '';
  memoryUser = user || null;
  if (memoryToken) {
    sessionStorage.setItem(TOKEN_KEY, memoryToken);
  } else {
    sessionStorage.removeItem(TOKEN_KEY);
  }
  if (memoryUser) {
    sessionStorage.setItem(USER_KEY, JSON.stringify(memoryUser));
  } else {
    sessionStorage.removeItem(USER_KEY);
  }
}

export function clearSession() {
  memoryToken = '';
  memoryUser = null;
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
}

export function requireAuth() {
  if (!isLoggedIn()) {
    window.location.replace('/login.html');
    return false;
  }
  return true;
}

export function requireAdmin() {
  if (!requireAuth()) return false;
  if (!isAdmin()) {
    window.location.replace('/events.html');
    return false;
  }
  return true;
}

function createSvgIcon(pathD, className, label) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  if (className) svg.setAttribute('class', className);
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

export function renderNavbar(activePage = '') {
  const header = document.getElementById('navbar');
  if (!header) return;

  header.className = 'navbar';
  header.textContent = '';

  const inner = document.createElement('div');
  inner.className = 'container navbar-inner';

  const brand = document.createElement('a');
  brand.className = 'brand';
  brand.href = isLoggedIn() ? getHomeForRole() : '/';
  const seatSvg = createSvgIcon(
    'M5 10V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v4M4 10h16a1 1 0 0 1 1 1v4H3v-4a1 1 0 0 1 1-1ZM5 15v5M19 15v5',
    'brand-icon',
    'SeatOnce'
  );
  const brandText = document.createElement('span');
  brandText.textContent = 'SeatOnce';
  brand.appendChild(seatSvg);
  brand.appendChild(brandText);
  inner.appendChild(brand);

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'nav-toggle';
  toggleBtn.setAttribute('aria-label', 'Toggle navigation menu');
  toggleBtn.setAttribute('aria-expanded', 'false');
  toggleBtn.appendChild(createSvgIcon('M4 6h16M4 12h16M4 18h16', '', ''));
  inner.appendChild(toggleBtn);

  const menu = document.createElement('div');
  menu.className = 'nav-menu';
  menu.id = 'nav-menu';

  const links = document.createElement('nav');
  links.className = 'nav-links';
  links.setAttribute('aria-label', 'Main navigation');

  if (isLoggedIn()) {
    const items = isAdmin()
      ? [
          { key: 'admin', label: 'Admin dashboard', href: '/admin.html' },
          { key: 'create-event', label: 'Create event', href: '/create-event.html' },
          { key: 'events', label: 'Browse events', href: '/events.html' },
          { key: 'my-bookings', label: 'My bookings', href: '/my-bookings.html' },
        ]
      : [
          { key: 'events', label: 'Events', href: '/events.html' },
          { key: 'my-bookings', label: 'My bookings', href: '/my-bookings.html' },
        ];

    for (const item of items) {
      const a = document.createElement('a');
      a.href = item.href;
      a.className = `nav-link${activePage === item.key ? ' active' : ''}`;
      if (activePage === item.key) a.setAttribute('aria-current', 'page');
      a.textContent = item.label;
      links.appendChild(a);
    }
    menu.appendChild(links);

    const userBox = document.createElement('div');
    userBox.className = 'nav-user';

    const userName = document.createElement('span');
    userName.className = 'nav-user-name';
    userName.textContent = memoryUser?.name || memoryUser?.email || '';
    userBox.appendChild(userName);

    const rolePill = document.createElement('span');
    rolePill.className = 'role-pill';
    rolePill.textContent = memoryUser?.role || 'USER';
    userBox.appendChild(rolePill);

    const logoutBtn = document.createElement('button');
    logoutBtn.type = 'button';
    logoutBtn.id = 'logout-btn';
    logoutBtn.className = 'btn btn-secondary btn-sm';
    logoutBtn.textContent = 'Log out';
    logoutBtn.addEventListener('click', () => {
      clearSession();
      window.location.replace('/login.html');
    });
    userBox.appendChild(logoutBtn);

    menu.appendChild(userBox);
  } else {
    const loginLink = document.createElement('a');
    loginLink.href = '/login.html';
    loginLink.className = `nav-link${activePage === 'login' ? ' active' : ''}`;
    loginLink.textContent = 'Log in';

    const signupLink = document.createElement('a');
    signupLink.href = '/signup.html';
    signupLink.className = `nav-link${activePage === 'signup' ? ' active' : ''}`;
    signupLink.textContent = 'Sign up';

    links.appendChild(loginLink);
    links.appendChild(signupLink);
    menu.appendChild(links);
  }

  toggleBtn.addEventListener('click', () => {
    const isOpen = menu.classList.toggle('open');
    toggleBtn.setAttribute('aria-expanded', String(isOpen));
  });

  inner.appendChild(menu);
  header.appendChild(inner);
}
