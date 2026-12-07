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
// ยืนยันตัวตน (AUTH_MODE=entra): window.AW_AUTH = Promise ของ { mode, user, roles } จาก /auth/me
// API ตอบ 401 เพราะ session หมดอายุ → โหลดหน้าใหม่ ให้ server พาไป sign-in กับ Entra ID แล้วกลับมาหน้าเดิม
(function () {
  const base = location.pathname.replace(/\/[^/]*$/, '');
  window.AW_BASE = base;
  if (typeof window.fetch !== 'function') return;
  const orig = window.fetch.bind(window);
  // ชื่อองค์กร + ระดับความลับของข้อมูล (NF5.03 / NF10.02) — ตั้งที่ server ผ่าน SITE_COMPANY_NAME / DATA_CLASSIFICATION
  window.AW_SITE_P = orig(base + '/site-config', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  window.AW_SITE_P.then((s) => { window.AW_SITE = s || {}; });
  const me = () => orig(base + '/auth/me', { cache: 'no-store', headers: { accept: 'application/json' } });
  window.AW_AUTH = me()
    .then((r) => (r.ok ? r.json() : { mode: 'entra', user: null, roles: [] }))
    .catch(() => ({ mode: 'unknown', user: null, roles: [] }));
  let reloading = false;
  window.fetch = (input, init) => {
    const isApi = typeof input === 'string' && input.startsWith('/api/');
    const req = orig(isApi ? base + input : input, init);
    if (!isApi) return req;
    return req.then((res) => {
      if (res.status === 401 && !reloading) {
        // reload เฉพาะเมื่อ session หมดจริง (กันวนรีเฟรชถ้า backend ปฏิเสธด้วยเหตุอื่น)
        me().then((r) => { if (r.status === 401 && !reloading) { reloading = true; location.reload(); } }).catch(() => {});
      }
      return res;
    });
  };
})();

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
        <span class="ab-class" id="abClass" title="ระดับความลับของข้อมูล (Data classification)" hidden></span>
        <div class="ab-clock" aria-live="off"><b id="abTime">--:--:--</b><small id="abDate"></small></div>
        <div class="ab-tools">
          <a class="btn small ab-user" id="abUser" href="auth/logout" hidden title="ออกจากระบบ">${icon('power')}<span id="abUserName"></span></a>
          <label class="ab-lang-wrap" title="ภาษา">${icon('lang')}
            <select class="ab-lang" id="abLang" aria-label="ภาษา">${LANGS.map((l) => `<option value="${l.key}"${l.key === lang ? ' selected' : ''}>${l.label}</option>`).join('')}</select>
          </label>
          <button class="btn icon-only ab-theme" id="abTheme" type="button" title="สลับโหมดมืด / สว่าง" aria-label="สลับโหมดมืด / สว่าง">${icon(theme === 'dark' ? 'sun' : 'moon')}</button>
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

  // ชื่อผู้ใช้ + ปุ่มออกจากระบบ (เฉพาะเมื่อ sign-in ด้วย Entra ID)
  if (window.AW_AUTH) {
    window.AW_AUTH.then((a) => {
      if (!a || (a.mode !== 'entra' && a.mode !== 'local') || !a.user) return;
      const el = bar.querySelector('#abUser');
      bar.querySelector('#abUserName').textContent = a.user.name || a.user.upn || '';
      el.title = `${a.user.upn || ''} — ออกจากระบบ`;
      el.hidden = false;
      if (a.mode === 'local') {
        // เมนูเฉพาะโหมดบัญชีของระบบเอง: เปลี่ยนรหัสผ่าน (ทุกคน) + จัดการผู้ใช้ (admin)
        const wrap = el.parentNode;
        const mk = (href, label, title) => { const x = document.createElement('a'); x.className = 'btn small'; x.href = href; x.textContent = label; x.title = title; return x; };
        const pw = mk(`${window.AW_BASE || ''}/auth/login?change=1&forced=0&returnTo=${encodeURIComponent('/' + (location.pathname.split('/').pop() || 'monitor.html'))}`, 'รหัสผ่าน', 'เปลี่ยนรหัสผ่านของคุณ');
        wrap.insertBefore(pw, el);
        if (a.role === 'admin') wrap.insertBefore(mk('users.html', 'ผู้ใช้', 'จัดการผู้ใช้ + บันทึกการเข้าใช้'), pw);
      }
    });
  }

  if (window.AW_SITE_P) window.AW_SITE_P.then((s) => {
    if (!s || !s.classification) return;
    const el = bar.querySelector('#abClass');
    el.textContent = String(s.classification).toUpperCase();
    el.dataset.level = String(s.classification).toLowerCase();
    el.hidden = false;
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
