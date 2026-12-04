import { getHomeForRole, isLoggedIn, renderNavbar } from './auth.js';

if (isLoggedIn()) {
  window.location.replace(getHomeForRole());
} else {
  renderNavbar('home');
}
