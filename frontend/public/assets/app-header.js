/**
 * app-header.js — เมนูด้านบน (แทน sidebar เดิม) ใช้ร่วมกันทุกหน้า
 *
 *   <body data-page="monitor">
 *   <script src="assets/app-header.js"></script>   ← วางเป็นบรรทัดแรกใน <body>
 *
 * data-page: monitor | dashboard | line3d | summary | history | config
 * มี helper window.icon('scale', 'sm') คืน <svg> จาก assets/icons.svg ไว้ใช้ใน template ของแต่ละหน้า
 * ภาษา (ไทย / English / မြန်မာ / ខ្មែរ) และโหมดมืด จำไว้ใน localStorage ของเครื่องนั้น
 */
// เปิดใต้ path ย่อยได้ (เช่น DocHUB Workspace ส่งต่อมาที่ https://dochub…/x/autoweight/): ทุกหน้าเรียก /api/… แบบเต็ม path
// → เติม path ย่อยให้อัตโนมัติ เปิดตรงที่ http://<เครื่อง>:3000/ ตามปกติ path ย่อยว่าง ไม่เปลี่ยนอะไร
(function () {
  const base = location.pathname.replace(/\/[^/]*$/, '');
  window.AW_BASE = base;
  if (typeof window.fetch !== 'function') return;
  const orig = window.fetch.bind(window);
  let redirecting = false;
  window.fetch = async (input, init) => {
    const isApi = typeof input === 'string' && (input.startsWith('/api/') || input.startsWith('api/'));
    const url = typeof input === 'string' && input.startsWith('/api/') ? base + input : input;
    const res = await orig(url, init);
    // session หมดอายุ / ถูกบังคับออก → พาไปหน้า login แล้วกลับมาหน้าเดิม (ครั้งเดียว ไม่วนซ้ำทุก request)
    if (isApi && !redirecting && (res.status === 401 || res.status === 403)) {
      const code = await res.clone().json().then((b) => b && b.code).catch(() => null);
      const here = encodeURIComponent((location.pathname.split('/').pop() || 'monitor.html') + location.search);
      if (code === 'AUTH_REQUIRED') { redirecting = true; location.replace(`login.html?next=${here}`); }
      else if (code === 'PASSWORD_CHANGE_REQUIRED') { redirecting = true; location.replace(`login.html?change=1&next=${here}`); }
    }
    return res;
  };
})();

// ---- ผู้ใช้ที่ login อยู่ (ใช้ซ่อนปุ่มที่บัญชีนี้ไม่มีสิทธิ์ — สิทธิ์จริงตรวจที่ server ทุกครั้ง) ----
window.AW_ME = fetch('/api/auth/me', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((b) => (b && b.user) || null).catch(() => null);

/** กล่องถามรหัสผ่าน (แทน prompt() ที่แสดงรหัสเป็นตัวอักษร) → Promise<string|null> */
window.awAskPassword = function (title, sub) {
  return new Promise((resolve) => {
    const bd = document.createElement('div');
    bd.className = 'modal-backdrop open';
    bd.innerHTML = `<form class="modal" style="max-width:380px" autocomplete="off">
        <h3></h3><div class="modal-sub"></div>
        <label>รหัสผ่านของบัญชีคุณ</label><input type="password" autocomplete="current-password" maxlength="128" required>
        <div class="actions"><button class="btn" type="button" data-x>ยกเลิก</button><button class="btn danger solid" type="submit">ยืนยัน</button></div>
      </form>`;
    bd.querySelector('h3').textContent = title || 'ยืนยันรหัสผ่าน';
    bd.querySelector('.modal-sub').textContent = sub || '';
    const done = (v) => { bd.remove(); resolve(v); };
    bd.querySelector('[data-x]').addEventListener('click', () => done(null));
    bd.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); done(bd.querySelector('input').value); });
    document.body.appendChild(bd);
    bd.querySelector('input').focus();
  });
};

(function () {
  const SPRITE = 'assets/icons.svg';
  const NAV_ITEMS = [
    { key: 'monitor', href: 'monitor.html', label: 'Monitor', icon: 'monitor', desc: 'สถานะเครื่องทั้งหมด' },
    { key: 'dashboard', href: 'dashboard.html', label: 'Dashboard', icon: 'dashboard', desc: 'กราฟ SPC แบบเรียลไทม์' },
    { key: 'line3d', href: 'line3d.html', label: 'สายพาน 3D', icon: 'package', desc: 'ภาพ 3D สายพานเครื่องชั่ง — ถุงวิ่งตามข้อมูลจริง' },
    { key: 'summary', href: 'summary.html', label: 'สรุปผล', icon: 'chart-bar', desc: 'สรุปรายวันรายไลน์ · แนวโน้ม Cp / Cpk' },
    { key: 'history', href: 'history.html', label: 'ประวัติ', icon: 'history', desc: 'เอกสารย้อนหลัง / ค้นหา' },
    { key: 'config', href: 'config.html', label: 'ตั้งค่า', icon: 'settings', desc: 'เกณฑ์แจ้งเตือน Cp / Cpk / Ppk' },
  ];
  const LANGS = [
    { key: 'th', label: 'ไทย', locale: 'th-TH' },
    { key: 'en', label: 'English', locale: 'en-GB' },
    { key: 'my', label: 'မြန်မာ', locale: 'my-MM' },
    { key: 'km', label: 'ខ្មែរ', locale: 'km-KH' },
  ];

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ใช้ได้เฉพาะรอบนี้ */ } },
  };

  // ---- โหมดมืด: ตั้งก่อนวาดหน้า จะได้ไม่กระพริบ ----
  const theme = store.get('aw-theme') === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', theme);

  // ---- ภาษา: ไทยไม่ต้องโหลดอะไรเพิ่ม, ภาษาอื่นโหลดพจนานุกรม + ตัวแปลหน้า ----
  const lang = LANGS.some((l) => l.key === store.get('aw-lang')) ? store.get('aw-lang') : 'th';
  window.AW_LANG = lang;
  window.t = window.t || ((s) => s); // ตัวแปลข้อความที่วาดลง canvas — i18n.js แทนที่เมื่อไม่ใช่ภาษาไทย
  if (lang !== 'th') {
    document.documentElement.lang = lang;
    for (const src of ['assets/i18n-dict.js', 'assets/i18n.js']) {
      const sc = document.createElement('script');
      sc.src = src;
      sc.async = false; // โหลดตามลำดับ (พจนานุกรมก่อนตัวแปล)
      document.head.appendChild(sc);
    }
  }

  function icon(name, cls) {
    return `<svg class="i${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="${SPRITE}#${name}"></use></svg>`;
  }
  window.icon = icon;

  const current = document.body.getAttribute('data-page') || '';

  const bar = document.createElement('div');
  bar.id = 'appbar';
  bar.setAttribute('role', 'navigation');
  bar.innerHTML = `
    <div class="ab-inner">
      <a class="ab-brand" href="monitor.html" aria-label="Auto Weight — หน้าแรก">
        <img class="ab-logo" src="assets/logo.svg" alt="">
        <span class="ab-name"><b>Auto<span>Weight</span></b><small>SPC · Checkweigher</small></span>
      </a>
      <nav class="ab-nav">
        ${NAV_ITEMS.map((n) => `
          <a class="ab-link${n.key === current ? ' active' : ''}" href="${n.href}" title="${n.desc}"${n.key === current ? ' aria-current="page"' : ''}>
            <span class="ab-pill"></span>${icon(n.icon)}<span>${n.label}</span>
          </a>`).join('')}
      </nav>
      <div class="ab-right">
        <div class="ab-clock" aria-live="off"><b id="abTime">--:--:--</b><small id="abDate"></small></div>
        <div class="ab-tools">
          <label class="ab-lang-wrap" title="ภาษา">${icon('lang')}
            <select class="ab-lang" id="abLang" aria-label="ภาษา">${LANGS.map((l) => `<option value="${l.key}"${l.key === lang ? ' selected' : ''}>${l.label}</option>`).join('')}</select>
          </label>
          <button class="btn icon-only ab-theme" id="abTheme" type="button" title="สลับโหมดมืด / สว่าง" aria-label="สลับโหมดมืด / สว่าง">${icon(theme === 'dark' ? 'sun' : 'moon')}</button>
          <div class="ab-user" id="abUser" hidden>
            <button class="btn ab-user-btn" type="button" aria-haspopup="menu" aria-expanded="false">${icon('user')}<span class="ab-user-name"></span></button>
            <div class="ab-user-menu" role="menu">
              <div class="ab-user-head"><b class="ab-user-full"></b><small class="ab-user-role"></small></div>
              <a role="menuitem" class="ab-pw" href="#">${icon('key')}<span>เปลี่ยนรหัสผ่าน</span></a>
              <a role="menuitem" class="ab-admin" href="users.html" hidden>${icon('users')}<span>ผู้ใช้ &amp; บันทึกการใช้งาน</span></a>
              <button role="menuitem" type="button" class="ab-logout">${icon('logout')}<span>ออกจากระบบ</span></button>
            </div>
          </div>
          <button class="btn icon-only ab-menu-btn" type="button" aria-label="เปิดเมนู" aria-expanded="false">${icon('menu')}</button>
        </div>
      </div>
    </div>
    <div class="ab-drawer">
      ${NAV_ITEMS.map((n) => `
        <a class="${n.key === current ? 'active' : ''}" href="${n.href}">${icon(n.icon)}<span>${n.label}<small>${n.desc}</small></span></a>`).join('')}
    </div>`;

  const me = document.currentScript;
  if (me && me.parentNode) me.parentNode.insertBefore(bar, me);
  else document.body.prepend(bar);

  const btn = bar.querySelector('.ab-menu-btn');
  btn.addEventListener('click', () => {
    const open = bar.classList.toggle('open');
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  document.addEventListener('click', (e) => {
    if (bar.classList.contains('open') && !bar.contains(e.target)) {
      bar.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
    }
  });

  bar.querySelector('#abLang').addEventListener('change', (e) => {
    store.set('aw-lang', e.target.value);
    location.reload(); // แปลทั้งหน้าใหม่ตั้งแต่ต้น ง่ายและไม่ตกหล่น
  });
  const themeBtn = bar.querySelector('#abTheme');
  themeBtn.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    store.set('aw-theme', next);
    themeBtn.innerHTML = icon(next === 'dark' ? 'sun' : 'moon');
    window.dispatchEvent(new Event('themechange')); // ให้กราฟ canvas วาดใหม่ด้วยสีของธีม
  });

  // ---- เมนูผู้ใช้: ชื่อ / role / เปลี่ยนรหัส / จัดการผู้ใช้ (admin) / ออกจากระบบ ----
  const ROLE_TH = { admin: 'ผู้ดูแลระบบ (admin)', qc: 'QC — บันทึก/แก้ไขเอกสาร', viewer: 'ดูอย่างเดียว' };
  const userBox = bar.querySelector('#abUser');
  window.AW_ME.then((me) => {
    if (!me) return;
    document.documentElement.setAttribute('data-role', me.role);
    userBox.hidden = false;
    userBox.querySelector('.ab-user-name').textContent = me.username;
    userBox.querySelector('.ab-user-full').textContent = `${me.display_name || me.username} (${me.username})`;
    userBox.querySelector('.ab-user-role').textContent = ROLE_TH[me.role] || me.role;
    userBox.querySelector('.ab-admin').hidden = me.role !== 'admin';
  });
  const uBtn = userBox.querySelector('.ab-user-btn');
  uBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = userBox.classList.toggle('open');
    uBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  document.addEventListener('click', (e) => { if (!userBox.contains(e.target)) { userBox.classList.remove('open'); uBtn.setAttribute('aria-expanded', 'false'); } });
  userBox.querySelector('.ab-pw').addEventListener('click', (e) => {
    e.preventDefault();
    const here = encodeURIComponent((location.pathname.split('/').pop() || 'monitor.html') + location.search);
    location.href = `login.html?change=1&forced=0&next=${here}`;
  });
  userBox.querySelector('.ab-logout').addEventListener('click', async () => {
    try { await fetch('/api/auth/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); } catch (e) { /* ออกต่อได้ */ }
    location.replace('login.html?logout=1');
  });

  const tEl = bar.querySelector('#abTime');
  const dEl = bar.querySelector('#abDate');
  const pad = (n) => String(n).padStart(2, '0');
  const locale = (LANGS.find((l) => l.key === lang) || LANGS[0]).locale;
  function tick() {
    const d = new Date();
    tEl.textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    try {
      dEl.textContent = d.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    } catch (e) {
      dEl.textContent = d.toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    }
  }
  tick();
  setInterval(tick, 1000);
})();
