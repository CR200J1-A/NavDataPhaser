/**
 * Mobile / Android EFB Shell Helper:
 * - Registers offline Service Worker (when served over HTTP/HTTPS)
 * - Injects slide-out sidebar drawer toggle & bottom tab navigation on mobile screens (<=900px)
 */
(function initMobileShell() {
  if ('serviceWorker' in navigator) {
    if (window.Capacitor) {
      // Unregister any old SW inside native Android Capacitor WebView so WebViewLocalServer handles all assets cleanly
      navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister())).catch(() => {});
    } else if (/^https?:$/i.test(location.protocol)) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  const sidebar = document.querySelector('.sidebar');
  if (sidebar) {
    const fab = document.createElement('button');
    fab.type = 'button';
    fab.className = 'mobile-drawer-fab';
    fab.id = 'btnMobileDrawer';
    fab.textContent = '☰ 参数面板';
    fab.addEventListener('click', () => {
      const open = sidebar.classList.toggle('mobile-open');
      fab.textContent = open ? '✕ 收起面板' : '☰ 参数面板';
    });
    document.body.appendChild(fab);

    // Auto-close drawer on mobile when submitting planner form
    const form = document.getElementById('plannerForm');
    if (form) {
      form.addEventListener('submit', () => {
        if (window.innerWidth <= 900) {
          sidebar.classList.remove('mobile-open');
          fab.textContent = '☰ 参数面板';
        }
      });
    }
  }

  const page = location.pathname.split('/').pop() || 'index.html';
  const nav = document.createElement('nav');
  nav.className = 'mobile-bottom-nav';
  nav.innerHTML = `
    <a href="./planner.html" class="${page === 'planner.html' ? 'active' : ''}"><span>✈</span><span>飞行计划</span></a>
    <a href="./waypoints.html" class="${page === 'waypoints.html' ? 'active' : ''}"><span>🗺</span><span>高空航路</span></a>
    <a href="./index.html" class="${page === 'index.html' || page === '' ? 'active' : ''}"><span>🛫</span><span>机场航图</span></a>
  `;
  document.body.appendChild(nav);
})();
