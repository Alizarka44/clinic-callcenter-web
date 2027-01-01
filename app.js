/* Clinic – doctor's app. The WhatsApp assistant books patients by itself;
 * the doctor sees today's list, answers only the chats that need her, and manages offers. */
(function () {
const LOGO_URL = 'https://alizarka44.github.io/clinic-callcenter-web/clinic-logo.jpg';
  'use strict';

  const cfg = window.CLINIC_CONFIG || {};
  const isLive = !!(cfg.supabaseUrl && cfg.supabaseKey);
  const api = isLive ? window.ClinicApi.SupaApi({ url: cfg.supabaseUrl, key: cfg.supabaseKey }) : window.ClinicApi.DemoApi();
  window.__api = api; // tests / debugging
  let Bot = null; const bot = async () => (Bot = Bot || await import('./bot.js?v=' + (window.CLINIC_V || '')));
  // a newer version on the server? reload quietly when the app comes back to the front (never while a window is open)
  let verAt = 0;
  async function checkVersion() {
    if (Date.now() - verAt < 60000 || !navigator.onLine) return; verAt = Date.now();
    try {
      const t = await (await fetch('version.js?t=' + Date.now(), { cache: 'no-store' })).text();
      const m = t.match(/CLINIC_BUILD\s*=\s*'(\d+)'/);
      if (m && window.CLINIC_BUILD && m[1] > String(window.CLINIC_BUILD) && !document.querySelector('#modal-root .ov')) location.reload();
    } catch (_) { /* offline: keep working */ }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkVersion(); });
  window.addEventListener('hashchange', checkVersion);

  // ------------------------------------------------------------------ constants
  const SOURCES = {
    instagram: ['انستغرام', '📸'], snapchat: ['سناب شات', '👻'], tiktok: ['تيك توك', '🎵'], google: ['قوقل', '🔎'],
    x: ['إكس', '✖️'], referral: ['توصية', '🤝'], walkin: ['زيارة / اتصال', '📞'], phonebook: ['جهات الجوال', '📇'], whatsapp: ['واتساب', '💬'], other: ['أخرى', '•'],
  };
  const APPT = { booked: 'محجوز', confirmed: 'مؤكد ✓', arrived: 'وصلت', done: 'حضرت ✅', no_show: 'ما حضرت', cancelled: 'ملغي' };
  const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const TZ = 'Asia/Riyadh';

  // ------------------------------------------------------------------ helpers
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fTime = new Intl.DateTimeFormat('ar-SA-u-nu-latn', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
  const fDate = new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });
  const fShort = new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { timeZone: TZ, day: 'numeric', month: 'short' });
  const ymdOf = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
  const hmOf = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(d));
  const today = () => ymdOf(new Date());
  const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00+03:00'); d.setUTCDate(d.getUTCDate() + n); return ymdOf(d); };
  const at = (ymd, hm) => new Date(`${ymd}T${hm}:00+03:00`).toISOString();
  const dayStart = (ymd) => at(ymd, '00:00');
  const dowOf = (ymd) => new Date(ymd + 'T12:00:00Z').getUTCDay();
  const money = (n) => Number(n || 0).toLocaleString('en-US') + ' ر.س';
  const phoneShow = (p) => (p && p.startsWith('966') ? '0' + p.slice(3) : p || '');
  const nameOf = (c) => (c && (c.name || c.wa_name)) || phoneShow(c && c.phone) || 'بدون اسم';
  const initials = (c) => (nameOf(c).trim()[0] || '؟');
  const t12 = (iso) => fTime.format(new Date(iso));
  function normPhone(raw) {
    let d = String(raw || '').replace(/[^\d]/g, '');
    if (d.startsWith('00')) d = d.slice(2);
    if (/^05\d{8}$/.test(d)) d = '966' + d.slice(1);
    else if (/^5\d{8}$/.test(d)) d = '966' + d;
    return d;
  }
  function rel(iso) {
    if (!iso) return '';
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return 'الآن';
    if (s < 3600) return `قبل ${Math.floor(s / 60)} د`;
    if (ymdOf(iso) === today()) return t12(iso);
    if (ymdOf(iso) === addDays(today(), -1)) return 'أمس';
    return fShort.format(new Date(iso));
  }
  function dayName(ymd) {
    if (ymd === today()) return 'اليوم';
    if (ymd === addDays(today(), 1)) return 'بكرة';
    if (ymd === addDays(today(), -1)) return 'أمس';
    return DAYS[dowOf(ymd)];
  }
  const windowOpen = (c) => c && c.last_inbound_at && Date.now() - new Date(c.last_inbound_at).getTime() < 24 * 3600 * 1000;
  const isNet = (e) => /Failed to fetch|NetworkError|Load failed|network|timeout|ERR_/i.test(String((e && e.message) || e || ''));
  function errText(e) {
    const m = (e && (e.code || e.message)) || ''; const all = String((e && e.code) || '') + ' ' + String((e && e.message) || '');
    if (all.includes('DOUBLE_BOOKING')) return 'يوجد موعد آخر في نفس الوقت';
    if (isNet(e)) return 'الإنترنت ضعيف أو مقطوع، حاولي مرة ثانية';
    if (m === 'WINDOW_CLOSED') return 'مرّ أكثر من 24 ساعة على آخر رسالة من المريضة، استخدمي قالب المتابعة';
    if (m.includes('contacts_phone_key') || e.code === '23505') return 'رقم الجوال مسجل مسبقاً';
    if (all.includes('Invalid login') || all.includes('invalid_credentials')) return 'اسم المستخدم أو كلمة المرور غير صحيحة';
    if (m === 'NOT_STAFF' || m === 'ADMIN_ONLY') return 'لا تملكين صلاحية لهذا الإجراء';
    if (all.includes('USERNAME_TAKEN') || all.includes('already registered')) return 'اسم المستخدم مستخدم من قبل، اختاري اسم ثاني';
    if (all.includes('BAD_USERNAME')) return 'اسم المستخدم: حروف إنجليزية أو أرقام فقط';
    if (all.includes('not connected')) return 'الواتساب غير مربوط بعد (يحتاج إعداد Meta)';
    return (e && e.message) || 'حدث خطأ';
  }
  let toastT;
  function toast(msg, isErr) {
    const t = $('#toast');
    t.textContent = msg; t.className = 'show' + (isErr ? ' err' : '');
    clearTimeout(toastT); toastT = setTimeout(() => (t.className = ''), isErr ? 4500 : 2500);
  }
  // Every window has a clear ✕, closes on a tap outside, and on the phone's own back button
  // (one history marker while a window is open; going back past it closes the top window).
  const modalStack = [];
  window.addEventListener('popstate', () => {
    const top = modalStack[modalStack.length - 1];
    if (top && !(history.state && history.state.modal)) top(true);
  });
  function modal(html, onMount, cls = '') {
    const ov = document.createElement('div');
    ov.className = 'ov';
    const x = cls.includes('phone-modal') ? '' : '<button class="m-x" data-close aria-label="إغلاق">✕</button>';
    ov.innerHTML = `<div class="modal ${cls}" role="dialog" aria-modal="true">${x}${html}</div>`;
    let closed = false;
    const close = () => {
      if (closed) return; closed = true;
      ov.remove(); document.removeEventListener('keydown', onKey);
      const i = modalStack.indexOf(close); if (i >= 0) modalStack.splice(i, 1);
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    let downOnOv = false;
    ov.addEventListener('pointerdown', (e) => { downOnOv = e.target === ov; });
    ov.addEventListener('click', (e) => { if (e.target === ov && downOnOv) close(); });
    document.addEventListener('keydown', onKey);
    $('#modal-root').appendChild(ov);
    modalStack.push(close);
    try { if (!(history.state && history.state.modal)) history.pushState({ modal: true }, ''); } catch (_) { /* no history */ }
    $$('[data-close]', ov).forEach((b) => b.addEventListener('click', () => close()));
    if (onMount) onMount(ov.firstElementChild, close);
    return close;
  }
  function ask(title, body, okLabel = 'تأكيد') {
    return new Promise((res) => {
      modal(`<h2>${esc(title)}</h2><p>${body}</p><div class="acts"><button class="btn pri" data-ok>${esc(okLabel)}</button><button class="btn" data-close>رجوع</button></div>`,
        (m, close) => { $('[data-ok]', m).onclick = () => { close(); res(true); }; $$('[data-close]', m).forEach((b) => b.addEventListener('click', () => res(false))); });
    });
  }
  async function guard(fn, okMsg) {
    try { const r = await fn(); if (okMsg) toast(okMsg); return r; } catch (e) { console.error(e); toast(errText(e), true); return undefined; }
  }
  const fill = (tpl, c) => String(tpl || '').replace(/\{الاسم\}/g, nameOf(c));

  // ------------------------------------------------------------------ state & reference data
  const S = { me: null, settings: {}, services: [], quick: [], links: [], hours: [], day: today(), inbox: { tab: 'need', current: null }, report: 'month' };
  async function loadRef() {
    const [st, svcs, q, links, hours] = await Promise.all([
      api.rows('settings'), api.rows('services', { order: ['name'] }), api.rows('quick_replies', { order: ['sort'] }),
      api.rows('channel_links', { order: ['label'] }), api.rows('work_hours', { order: ['dow'] }),
    ]);
    S.settings = Object.fromEntries(st.map((r) => [r.key, r.value]));
    const hm = (v) => (v ? String(v).slice(0, 5) : null);
    let ord = []; try { ord = JSON.parse(S.settings.service_order || '[]') || []; } catch (_) { ord = []; }
    if (ord.length) { const at = (x) => { const i = ord.indexOf(x.id); return i < 0 ? 1e6 : i; }; svcs.sort((x, y) => at(x) - at(y)); }
    Object.assign(S, { services: svcs, quick: q, links, hours: hours.map((h) => ({ ...h, open1: hm(h.open1), close1: hm(h.close1), open2: hm(h.open2), close2: hm(h.close2) })) });
  }
  const svc = (id) => S.services.find((s) => s.id === id);
  // one appointment can hold several services: the first is service_id, the rest are named in notes as "＋ B، C"
  const XS = '＋ ';
  // a session the doctor writes by hand in the patient file (service as free text, date, price): a done appointment
  // at 00:00 whose notes start with LOG. It never shows on the day boards and never blocks a time.
  const LOG = '🧾 ';
  const isLog = (a) => String(a.notes || '').startsWith(LOG);
  const noLogs = (rows) => rows.filter((a) => !isLog(a));
  // OVR: the doctor rewrote the service of a booked appointment by hand
  const OVR = '✍️ ';
  const svcOf = (a) => { const s = svc(a.service_id); if (String(a.notes || '').startsWith(OVR)) return { ...(s || {}), name: String(a.notes).slice(OVR.length) }; if (isLog(a)) return { ...(s || {}), name: String(a.notes).slice(LOG.length) }; return s && a.notes && String(a.notes).startsWith(XS) ? { ...s, name: s.name + ' ' + a.notes } : s; };

  /** free start times for a day, same rules as the WhatsApp assistant */
  async function freeTimes(day, duration, exceptId) {
    const B = await bot();
    const from = dayStart(day), to = dayStart(addDays(day, 1));
    const [appts, blocks] = await Promise.all([
      api.rows('appointments', { select: 'id,starts_at,ends_at,status', lt: { starts_at: to }, gt: { ends_at: from } }),
      api.rows('blocks', { lt: { starts_at: to }, gt: { ends_at: from } }),
    ]);
    const busy = [...appts.filter((a) => !['cancelled', 'no_show'].includes(a.status) && a.id !== exceptId), ...blocks];
    return B.freeSlots({ day, duration, hours: S.hours, busy, step: Number(S.settings.slot_step) || 30, now: new Date(), leadMin: 0 });
  }

  // ------------------------------------------------------------------ shell & routing
  const NAV = [['today', '📅', 'المواعيد'], ['inbox', '💬', 'الرسائل'], ['offers', '🔥', 'العروض'], ['patients', '👥', 'المريضات'], ['reports', '📊', 'التقارير'], ['links', '🔗', 'روابط الواتساب'], ['admin', '⚙️', 'الإعدادات']];
  const MOBILE = ['today', 'inbox', 'offers', 'more'];
  // version shown to the doctor: "الإصدار 2.7 · تحديث 202612230005 (23 ديسمبر 12:05 ص)"
  const BUILD = String(window.CLINIC_BUILD || '');
  const buildDate = () => { const m = BUILD.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/); if (!m) return ''; const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+03:00`); return `${fShort.format(d)} ${t12(d)}`; };
  const verLine = () => `الإصدار ${esc(window.CLINIC_VERSION || '')} · تحديث <b class="ltr">${esc(BUILD)}</b>${buildDate() ? ` <span>(${esc(buildDate())})</span>` : ''}`;
  const isAdmin = () => !S.me || S.me.role === 'admin';
  const ROLES = { admin: '👑 مدير (كل الصلاحيات)', doctor: 'دكتورة', reception: 'استقبال' };
  // v2.8 per-user page permissions, set by the admin; kept in settings.staff_perms as {uid: {page: false}}
  const PERMS = [['today', '📅 المواعيد'], ['inbox', '💬 الرسائل'], ['offers', '🔥 العروض'], ['patients', '👥 المريضات'], ['reports', '📊 التقارير'], ['links', '🔗 الروابط']];
  const permMap = () => { try { return JSON.parse(S.settings.staff_perms || '{}') || {}; } catch (_) { return {}; } };
  const can = (k, u = S.me) => { if (k === 'patient') k = 'patients'; if (k === 'admin') return !u || u.role === 'admin'; if (!u || u.role === 'admin') return true; return (permMap()[u.id] || {})[k] !== false; };
  const firstPage = () => (NAV.find(([k]) => can(k)) || ['today'])[0];
  let need = 0;
  const route = () => { const [page, id] = (location.hash.replace(/^#/, '') || 'today').split('/'); return { page, id }; };
  window.addEventListener('hashchange', () => render());

  function shell(page) {
    const badge = (k) => (k === 'inbox' && need ? `<span class="badge">${need}</span>` : '');
    const on = (k) => (page === k || (k === 'patients' && page === 'patient') ? 'on' : '');
    return `<div class="shell">
      <aside class="side">
        <div class="brand">${esc(S.settings.clinic_name || 'العيادة')}<small>${S.settings.bot_enabled === 'false' ? '⏸️ الرد التلقائي متوقف' : '🤖 الحجز التلقائي يعمل'}</small></div>
        ${NAV.filter(([k]) => can(k)).map(([k, ic, l]) => `<button class="nav-btn ${on(k)}" data-go="${k}"><span class="ic">${ic}</span>${l}${badge(k)}</button>`).join('')}
        <div class="grow"></div>
        ${api.mode === 'demo' ? '<button class="nav-btn sim-btn" data-sim><span class="ic">📱</span>جرّبي كمريضة</button>' : ''}
        <button class="nav-btn" data-logout><span class="ic">⎋</span>خروج</button>
        <div class="ver">${verLine()}</div>
      </aside>
      <main class="main">
        ${api.mode === 'demo' ? `<div class="demo-bar">نسخة تجريبية ببيانات وهمية. <button class="btn sm acc" data-sim>📱 جرّبي الحجز كمريضة</button><button class="btn sm" data-reset>إعادة البيانات</button></div>` : ''}
        <div class="page ${page === 'inbox' ? 'inbox-page' : ''}" id="page"></div>
      </main>
      <nav class="bottom-nav">${MOBILE.filter((k) => k === 'more' || can(k)).map((k) => {
        if (k === 'more') return `<button data-more class="${['patients', 'patient', 'reports', 'links', 'admin'].includes(page) ? 'on' : ''}"><span class="ic">☰</span>المزيد</button>`;
        const [, ic, l] = NAV.find((n) => n[0] === k);
        return `<button data-go="${k}" class="${on(k)}"><span class="ic">${ic}</span>${l}${badge(k)}</button>`;
      }).join('')}${can('today') ? '<button class="nav-add" data-newappt aria-label="موعد جديد"><span>＋</span></button>' : ''}</nav>
    </div>`;
  }
  function bindShell() {
    $$('[data-go]').forEach((b) => (b.onclick = () => (location.hash = b.dataset.go)));
    $('[data-logout]').onclick = logout;
    const na = $('[data-newappt]'); if (na) na.onclick = () => addAppt({ day: S.day < today() ? today() : S.day });
    const more = $('[data-more]');
    if (more) more.onclick = () => modal(`<h2>المزيد</h2><div class="more-grid">
        ${NAV.slice(3).filter(([k]) => can(k)).map(([k, ic, l]) => `<button class="btn" data-g="${k}">${ic} ${l}</button>`).join('')}
        ${api.mode === 'demo' ? '<button class="btn acc" data-g="sim">📱 جرّبي كمريضة</button>' : ''}<button class="btn bad" data-lo>⎋ خروج</button><div class="ver dark">${verLine()}</div></div>`,
      (m, close) => { $$('[data-g]', m).forEach((b) => (b.onclick = () => { close(); if (b.dataset.g === 'sim') simulator(); else location.hash = b.dataset.g; })); $('[data-lo]', m).onclick = () => { close(); logout(); }; });
    $$('[data-sim]').forEach((b) => (b.onclick = simulator));
    const rs = $('[data-reset]');
    if (rs) rs.onclick = async () => { if (await ask('إعادة البيانات التجريبية', 'سيتم حذف كل ما أدخلتيه في النسخة التجريبية.')) { api.resetDemo(); await loadRef(); lastPage = null; render(); } };
  }

  let lastPage = null;
  let netDown = false;
  window.addEventListener('online', () => { if (netDown) render(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && netDown) render(); });
  async function render() {
    if (!S.me) return;
    const { page, id } = route();
    if (lastPage !== page || !$('#page')) { $('#app').innerHTML = shell(page); bindShell(); lastPage = page; }
    const el = $('#page');
    const pages = { today: pageToday, inbox: pageInbox, offers: pageOffers, patients: pagePatients, patient: pagePatient, reports: pageReports, links: pageLinks, admin: pageAdmin };
    if (!can(page in pages ? page : 'today')) { if (can(firstPage())) { location.hash = firstPage(); return; } el.innerHTML = '<div class="empty">🔒 ما عندك صلاحية لهذي الصفحة. كلّم المدير.</div>'; return; }
    // a weak phone connection: try again quietly, then offer one clear button
    for (let i = 0; ; i++) {
      try { await (pages[page] || pageToday)(el, id); netDown = false; break; } catch (e) {
        console.error(e);
        if (isNet(e) && i < 2) { await new Promise((r) => setTimeout(r, 1500 * (i + 1))); if (route().page !== page) return; continue; }
        netDown = isNet(e);
        el.innerHTML = `<div class="empty">${netDown ? '📶 الإنترنت ضعيف أو مقطوع' : 'تعذر التحميل: ' + esc(errText(e))}<br><button class="btn pri" id="pg-retry" style="margin-top:14px">🔄 إعادة المحاولة</button></div>`;
        $('#pg-retry', el).onclick = () => { el.innerHTML = '<div class="empty">جاري التحميل…</div>'; render(); };
        break;
      }
    }
  }
  async function updateNeed() {
    try {
      const n = (await api.rows('contacts', { select: 'id', eq: { needs_reply: true } })).length;
      if (n !== need) {
        need = n;
        $$('[data-go="inbox"]').forEach((b) => { let bd = $('.badge', b); if (n && !bd) { bd = document.createElement('span'); bd.className = 'badge'; b.appendChild(bd); } if (bd) { if (n) bd.textContent = n; else bd.remove(); } });
      }
    } catch (_) { /* offline */ }
  }

  // ================================================================== TODAY (the appointment book)
  // ---------- phone home (v3): one screen = colourful day strip + today's line-up + big ＋ ----------
  const fWk = new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { timeZone: TZ, weekday: 'short' });
  const fDn = new Intl.DateTimeFormat('en-US-u-ca-gregory', { timeZone: TZ, day: 'numeric' });
  async function mobileHome(el) {
    const day = S.day, t0 = today();
    const first = addDays(t0, -1), last = addDays(t0, 14);
    const from = day < first ? day : first, to = day >= last ? addDays(day, 1) : last;
    const [list, blocks, waiting] = await Promise.all([
      api.rows('appointments', { select: '*, contacts(id,name,wa_name,phone,last_inbound_at,strikes)', gte: { starts_at: dayStart(from) }, lt: { starts_at: dayStart(to) }, order: ['starts_at'] }).then(noLogs),
      api.rows('blocks', { lt: { starts_at: dayStart(to) }, gt: { ends_at: dayStart(from) } }),
      api.rows('waitlist', { select: 'id', eq: { status: 'waiting' } }).catch(() => []),
    ]);
    const days = Array.from({ length: 15 }, (_, i) => addDays(first, i));
    if (!days.includes(day)) { if (day < first) days.unshift(day); else days.push(day); }
    const of = (d) => list.filter((a) => ymdOf(a.starts_at) === d);
    const stats = Object.fromEntries(days.map((d) => [d, dayStats(d, of(d), blocks)]));
    const st = stats[day], live = st.live, isToday = day === t0;
    const open = (a) => ['booked', 'confirmed', 'arrived'].includes(a.status);
    const left = live.filter(open).length, unconf = live.filter((a) => a.status === 'booked').length;
    const income = live.filter((a) => a.status !== 'no_show').reduce((t, a) => t + Number(a.price || 0), 0);
    const next = isToday ? live.find((a) => open(a) && (minsOf(a.ends_at) || 1440) > st.nowMin) : null;
    const step = Number(S.settings.slot_step) || 30;
    const lockRows = st.shifts.flatMap(([o, c]) => st.blk.map(([x0, x1]) => [Math.max(x0, o), Math.min(x1, c)]).filter(([x0, x1]) => x1 > x0));
    const items = [...live.map((a) => ({ m: minsOf(a.starts_at), a })), ...lockRows.map((k) => ({ m: k[0], k })), ...st.gaps.filter(([g0, g1]) => g1 - g0 >= step).map((g) => ({ m: g[0], g }))].sort((x, y) => x.m - y.m || (x.g ? 1 : -1));
    const gridOn = (S.mview || 'grid') === 'grid';
    const slotList = st.shifts.flatMap(([o, c]) => { const r = []; for (let t = o; t + step <= c; t += step) r.push(t); return r; });
    // a visit recorded outside working hours gets its own squares, so it is never invisible on the board
    live.forEach((a) => { const e = minsOf(a.ends_at) || 1440; for (let t = Math.floor(minsOf(a.starts_at) / step) * step; t < e; t += step) if (!slotList.includes(t)) slotList.push(t); });
    slotList.sort((x, y) => x - y);
    const pastT = (t) => day < t0 || (isToday && t < st.nowMin);
    const hit = (a, t) => minsOf(a.starts_at) < t + step && (minsOf(a.ends_at) || 1440) > t;
    // a no-show keeps its square once its time has passed, so the day reads as it really went
    const apAt = (t) => live.find((a) => a.status !== 'no_show' && hit(a, t)) || (pastT(t) ? live.find((a) => a.status === 'no_show' && hit(a, t)) : undefined);
    const sqMark = { done: '✓', no_show: '✕', confirmed: '★', arrived: '' };
    const postponed = of(day).filter((a) => a.status === 'cancelled' && a.cancelled_by === 'postponed');
    const shutAt = (t) => st.blk.some(([x0, x1]) => x0 <= t && x1 >= t + step);
    const hours = new Map(); slotList.forEach((t) => { const h = Math.floor(t / 60); if (!hours.has(h)) hours.set(h, []); hours.get(h).push(t); });
    const sqTime = (t) => esc(minLabel(t).replace(/ [صم]$/, ''));
    const grid = [...hours].map(([h, ts]) => `<div class="sq-h"><b>${esc(minLabel(h * 60).replace(':00', ''))}</b><div>${ts.map((t) => {
      const a = apAt(t);
      if (a) { const same = (x) => { const b = apAt(x); return b && b.id === a.id; };
        const first = !same(t - step), second = !first && !same(t - 2 * step), alone = first && !same(t + step);
        const nm = String(nameOf(a.contacts)).trim().split(/\s+/), fn = nm[0] || '', ln = nm.length > 1 ? nm[nm.length - 1] : '';
        const txt = first ? (alone && ln ? `<b>${esc(fn)}</b><b>${esc(ln)}</b>` : `<b>${esc(fn)}</b>`) : second && ln ? `<b>${esc(ln)}</b>` : '<b>…</b>';
        return `<button class="sq book st-${a.status} ${first ? '' : 'cont'} ${alone && ln ? 'two' : ''}" data-more-a="${a.id}" title="${esc(nameOf(a.contacts))}" style="--c:${svcColor(a.service_id)}">${first && sqMark[a.status] ? `<u>${sqMark[a.status]}</u>` : ''}<i>${sqTime(t)}</i>${txt}</button>`; }
      if (shutAt(t)) return `<button class="sq shut" data-sqk="${t}"><i>${sqTime(t)}</i><b>🔒</b></button>`;
      if (pastT(t)) return `<button class="sq past" data-past="${at(day, hmStr(t))}"><i>${sqTime(t)}</i><b>·</b></button>`;
      return `<button class="sq free" data-free="${at(day, hmStr(t))}" data-sqk="${t}"><i>${sqTime(t)}</i><b>＋</b></button>`; }).join('')}</div></div>`).join('');
    const nBook = slotList.filter((t) => apAt(t)).length, nShut = slotList.filter((t) => !apAt(t) && shutAt(t)).length, nFree = slotList.filter((t) => !apAt(t) && !shutAt(t) && !(day < t0 || (isToday && t < st.nowMin))).length;
    const gridHtml = slotList.length ? `<div class="sq-leg"><span><i class="f"></i>فاضي ${nFree}</span><span><i class="b"></i>محجوز ${nBook}</span><span><i class="s"></i>مغلق ${nShut}</span></div><div class="sq-leg sq-leg2"><span><u class="c">★</u>مؤكد ${live.filter((a) => a.status === 'confirmed').length}</span><span><u class="d">✓</u>حضرت ${live.filter((a) => a.status === 'done').length}</span><span><u class="n">✕</u>لم تحضر ${live.filter((a) => a.status === 'no_show').length}</span><span><u class="p">⏳</u>أجّلت ${postponed.length}</span></div><div class="sq-grid">${grid}</div>` : '';
    let nowDone = !isToday || st.closed;
    const tt = (iso) => { const [h, ap] = t12(iso).split(' '); return `<b>${esc(h)}</b><small>${esc(ap || '')}</small>`; };
    const rows = items.map((it) => {
      let pre = '';
      if (!nowDone && it.m > st.nowMin) { nowDone = true; pre = `<div class="m-now"><span>الآن ${esc(minLabel(st.nowMin))}</span></div>`; }
      if (it.k) return `${pre}<button class="m-gap m-locked" data-lock><span class="m-plus">🔒</span><span class="grow">مغلق ${esc(minLabel(it.k[0]))} – ${esc(minLabel(it.k[1]))}</span><i>اضغطي للفتح</i></button>`;
      if (it.g) return `${pre}<button class="m-gap" data-free="${at(day, hmStr(it.g[0]))}"><span class="m-plus">＋</span><span class="grow">فاضي ${esc(minLabel(it.g[0]))} – ${esc(minLabel(it.g[1]))}</span><i>${durTxt(it.g[1] - it.g[0])}</i></button>`;
      const a = it.a, sv = svcOf(a);
      return `${pre}<div class="m-ap st-${a.status} ${next && next.id === a.id ? 'next' : ''}" data-more-a="${a.id}" style="--c:${svcColor(a.service_id)}" role="button" tabindex="0">
        <span class="m-t">${tt(a.starts_at)}</span>
        <span class="m-who"><b>${esc(nameOf(a.contacts))}${badges(a)}</b><small><em>${esc(sv ? sv.name : '')}</em> ${priceOf(a)}</small></span>
        ${open(a) && day <= t0 ? `<button class="m-ok" data-done="${a.id}" aria-label="حضرت">✓</button>` : `<span class="pill st-${a.status}">${APPT[a.status].replace(/ [✓✅]/, '')}</span>`}</div>`;
    }).join('');
    const title = isToday ? 'اليوم' : dayName(day);
    el.innerHTML = `<div class="m-home">
      <div class="m-hero"><i class="m-blob b1"></i><i class="m-blob b2"></i>
        <div class="m-hr"><div class="grow"><span class="m-tag">${esc(title)}</span><span class="m-tag m-ver">نسخة ${esc(window.CLINIC_VERSION || '')}</span><h1>${esc(fDate.format(new Date(at(day, '12:00'))))}</h1>
          <p>${st.closed ? '🌿 العيادة مغلقة' : next ? `⏭️ الجاية: <b>${esc(nameOf(next.contacts))}</b> · ${esc(t12(next.starts_at))}` : live.length ? (left ? `${left} موعد باقي` : '✅ خلصت مواعيد اليوم') : 'ما فيه مواعيد'}${waiting.length ? ` · 🔔 ${waiting.length} انتظار` : ''}</p></div>
          <div class="ring" style="--p:${st.fill}"><div><b>${st.fill}%</b><small>امتلاء</small></div></div></div>
        <div class="m-k"><div><b>${live.length}</b><small>موعد</small></div><div><b>${left}</b><small>باقي</small></div><div><b>${st.closed ? '—' : durTxt(st.gaps.reduce((t, [g0, g1]) => t + g1 - g0, 0)).replace(/ (س|د)/g, '$1')}</b><small>فاضي</small></div>
          <div class="${unconf ? 'warn' : ''}"><b>${unconf ? unconf : (income ? Number(income).toLocaleString('en-US') : '0')}</b><small>${unconf ? 'لم تؤكد' : 'ر.س'}</small></div></div>
      </div>
      <div class="m-days" id="m-days">${days.map((d) => { const x = stats[d]; return `<button data-day="${d}" class="${d === day ? 'on' : ''} ${d === t0 ? 'today' : ''} ${x.closed ? 'off' : ''}"><small>${d === t0 ? 'اليوم' : esc(fWk.format(new Date(at(d, '12:00'))))}</small><b>${fDn.format(new Date(at(d, '12:00')))}</b><span class="m-n ${x.live.length ? '' : 'z'}">${x.closed ? '🌿' : x.live.length || '·'}</span><i style="--f:${x.fill}%"></i></button>`; }).join('')}
        <label class="m-cal" aria-label="اختيار يوم">📆<input type="date" id="td-date" value="${day}"></label>
        ${day >= t0 ? '<button class="m-cal m-lock" data-lock aria-label="إغلاق وقت">🔒</button>' : ''}</div>
      ${gridOn && slotList.length && day >= t0 && S.lockMode
        ? '<div class="lkm on"><span>🔒 اضغطي على أي وقت: الفاضي ينقفل، والمقفول ينفتح</span><button id="lkm-off">تم ✓</button></div>'
        : `<div class="m-tools"><button class="lkm inc" id="m-inc">💰 الدخل</button>${gridOn && slotList.length && day >= t0 ? '<button class="lkm" id="lkm-on">🔒 قفل</button>' : ''}<button class="lkm" id="m-pdf">🖨️ طباعة PDF</button></div>`}
      <div class="m-vsw" id="m-vsw"><button data-mv="grid" class="${gridOn ? 'on' : ''}">▦ مربعات</button><button data-mv="list" class="${gridOn ? '' : 'on'}">☰ قائمة</button></div>
      ${gridOn && slotList.length ? gridHtml : ''}
      <div class="m-list" ${gridOn && slotList.length ? 'hidden' : ''}>${rows || ''}${!items.length ? `<div class="m-empty">${st.closed ? '🌿<b>يوم إجازة</b>' : day < t0 ? '<b>ما كان فيه مواعيد</b>' : '🌸<b>اليوم فاضي</b><small>اضغطي ＋ لإضافة موعد</small>'}</div>` : ''}</div>
      ${postponed.length ? `<div class="m-pp"><b>⏳ أجّلت، اضغطي لاختيار وقت جديد:</b>${postponed.map((a) => `<button data-more-a="${a.id}">${esc(t12(a.starts_at))} · ${esc(nameOf(a.contacts))}</button>`).join('')}</div>` : ''}
      ${of(day).some((a) => a.status === 'cancelled' && a.cancelled_by !== 'postponed') ? `<div class="m-cxl">ملغية: ${of(day).filter((a) => a.status === 'cancelled' && a.cancelled_by !== 'postponed').map((a) => `${esc(t12(a.starts_at))} ${esc(nameOf(a.contacts))}`).join(' · ')}</div>` : ''}
</div>`;
    const go = (d) => { S.day = d; pageToday(el); };
    $$('[data-day]', el).forEach((b) => (b.onclick = () => go(b.dataset.day)));
    const on = $('#m-days .on', el); if (on) { const box = $('#m-days', el); box.scrollLeft = on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2; }
    $('#td-date', el).onchange = (e) => e.target.value && go(e.target.value);
    $$('[data-free]', el).forEach((b) => (b.onclick = () => (S.lockMode && b.dataset.sqk ? sqToggle(day, +b.dataset.sqk, b) : addAppt({ day, time: b.dataset.free }))));
    $$('[data-past]', el).forEach((b) => (b.onclick = () => { if (!S.lockMode) addAppt({ day, time: b.dataset.past }); }));
    $$('[data-lock]', el).forEach((b) => (b.onclick = () => lockForm(day)));
    // a closed square opens with one tap, straight from the board
    $$('.sq.shut', el).forEach((b) => (b.onclick = () => sqToggle(day, +b.dataset.sqk, b)));
    const mi = $('#m-inc', el); if (mi) mi.onclick = () => dayIncome(day);
    const mp = $('#m-pdf', el); if (mp) mp.onclick = () => printDay(day);
    const lo = $('#lkm-on', el); if (lo) lo.onclick = () => { S.lockMode = true; render(); };
    const lf = $('#lkm-off', el); if (lf) lf.onclick = () => { S.lockMode = false; render(); };
    if (S.lockMode) $('.sq-grid', el)?.classList.add('locking');
    $$('#m-vsw button', el).forEach((b) => (b.onclick = () => { S.mview = b.dataset.mv; pageToday(el); }));
    $$('[data-done]', el).forEach((b) => (b.onclick = (e) => { e.stopPropagation(); setStatus(list.find((a) => a.id === b.dataset.done), 'done'); }));
    $$('[data-more-a]', el).forEach((b) => (b.onclick = () => apptMenu(list.find((a) => a.id === b.dataset.moreA))));
  }

  async function pageToday(el) {
    if (innerWidth < 700) return mobileHome(el);
    const view = S.view || 'board';
    const agenda = view === 'agenda';
    const day = S.day;
    const week = view === 'week';
    const from = day, to = addDays(day, week ? 7 : agenda ? 14 : 1);
    const [list, blocks, waiting] = await Promise.all([
      api.rows('appointments', { select: '*, contacts(id,name,wa_name,phone,last_inbound_at,strikes)', gte: { starts_at: dayStart(from) }, lt: { starts_at: dayStart(to) }, order: ['starts_at'] }).then(noLogs),
      api.rows('blocks', { lt: { starts_at: dayStart(to) }, gt: { ends_at: dayStart(from) } }),
      api.rows('waitlist', { select: 'id', eq: { status: 'waiting' } }).catch(() => []),
    ]);
    const dayList = list.filter((a) => ymdOf(a.starts_at) === day);
    const liveA = dayList.filter((a) => a.status !== 'cancelled');
    const income = liveA.filter((a) => a.status !== 'no_show').reduce((t, a) => t + Number(a.price || 0), 0);
    const viaBot = liveA.filter((a) => a.booked_via === 'bot').length;
    const free = week ? [] : await freeTimes(day, Number(S.settings.slot_step) || 30).catch(() => []);
    const strip = Array.from({ length: 8 }, (_, i) => addDays(today(), i - 1));
    const h = S.hours.find((x) => x.dow === dowOf(day));
    const closed = !h || !h.active;
    const waitN = waiting.length;
    el.innerHTML = `
      <div class="day-strip">${strip.map((d) => `<button data-day="${d}" class="${d === day ? 'on' : ''}"><b>${dayName(d)}</b><span>${esc(fShort.format(new Date(at(d, '12:00'))))}</span></button>`).join('')}
        <input type="date" class="in" id="td-date" value="${day}" aria-label="اختيار يوم"></div>
      ${agenda ? `<div class="today-h"><div><h1>📒 الأجندة</h1><div class="muted">${list.filter((a) => a.status !== 'cancelled').length} موعد في الأسبوعين الجايين${waitN ? ` · 🔔 ${waitN} بانتظار وقت أقرب` : ''}</div></div>
        <button class="btn big" data-lock>🔒 إغلاق وقت</button><button class="btn pri big" id="td-add">＋ موعد</button></div>` : view === 'list' ? `<div class="today-h">
        <div><h1>${esc(fDate.format(new Date(at(day, '12:00'))))}</h1>
          <div class="muted">${closed ? '🚪 العيادة مغلقة في هذا اليوم' : `${liveA.length} موعد${viaBot ? ` · ${viaBot} حجزن من الواتساب تلقائياً` : ''}${income ? ` · ${money(income)}` : ''}`}${waitN ? ` · 🔔 ${waitN} بانتظار وقت أقرب` : ''}</div></div>
        <button class="btn big" data-lock>🔒 إغلاق وقت</button><button class="btn pri big" id="td-add">＋ موعد</button>
      </div>` : heroCard(day, week, list, dayList, blocks, { income, viaBot, waitN, closed })}
      <div class="tabs view-tabs" id="td-view">${[['agenda', '📒 أجندة'], ['board', '◧ لوحة اليوم'], ['week', '▦ الأسبوع'], ['list', '☰ قائمة']].map(([k, l]) => `<button data-v="${k}" class="${view === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div id="td-body"></div>
      ${!week && view === 'list' && !closed && free.length ? `<div class="card free"><b>أوقات فاضية (${free.length})</b><div class="chips">${free.slice(0, 36).map((t) => `<button class="chip" data-free="${t.toISOString()}">${esc(t12(t))}</button>`).join('')}</div>
        <div class="muted">المريضات يشوفن هذي الأوقات في الواتساب ويحجزن لحالهن. اضغطي على وقت لحجزه يدوياً.</div></div>` : ''}
      ${view === 'board' ? `<div class="legend">${S.services.filter((x) => x.active !== false && x.name).map((x) => `<span class="lg-s" style="--c:${svcColor(x.id)}">${esc(x.name)}</span>`).join('')}
        <span class="lg-sep"></span><span class="pill st-booked">محجوز</span><span class="pill st-confirmed">مؤكد</span><span class="pill st-done">حضرت</span><span class="pill st-no_show">ما حضرت</span><span class="lg-gap">فراغ قابل للحجز</span></div>` : ''}`;
    const body = $('#td-body', el);
    if (agenda) body.innerHTML = agendaView(day, list, blocks);
    else if (view === 'list') body.innerHTML = listView(dayList, closed);
    else if (view === 'week') body.innerHTML = weekBoard(day, list, blocks);
    else body.innerHTML = closed && !dayList.length ? `<div class="empty">يوم إجازة 🌿</div>` : dayBoard(day, dayList, blocks);
    const go = (d) => { S.day = d; pageToday(el); };
    $$('[data-day]', el).forEach((b) => (b.onclick = () => { if (week) S.view = 'board'; go(b.dataset.day); }));
    $$('[data-addday]', el).forEach((b) => (b.onclick = () => addAppt({ day: b.dataset.addday })));
    $$('[data-wday]', el).forEach((b) => (b.onclick = () => { S.view = 'board'; go(b.dataset.wday); }));
    $$('#td-view button', el).forEach((b) => (b.onclick = () => { S.view = b.dataset.v; pageToday(el); }));
    $('#td-date', el).onchange = (e) => e.target.value && go(e.target.value);
    $('#td-add', el).onclick = () => addAppt({ day });
    $$('[data-lock]', el).forEach((b) => (b.onclick = () => lockForm(day)));
    $$('[data-free]', el).forEach((b) => (b.onclick = () => addAppt({ day: ymdOf(b.dataset.free), time: b.dataset.free })));
    $$('[data-done]', el).forEach((b) => (b.onclick = (e) => { e.stopPropagation(); setStatus(list.find((a) => a.id === b.dataset.done), 'done'); }));
    $$('[data-noshow]', el).forEach((b) => (b.onclick = (e) => { e.stopPropagation(); setStatus(list.find((a) => a.id === b.dataset.noshow), 'no_show'); }));
    $$('[data-more-a]', el).forEach((b) => (b.onclick = () => apptMenu(list.find((a) => a.id === b.dataset.moreA))));
  }

  const CHANNELS = { call: '📞 اتصال', walkin: '🚶 حضور', whatsapp: '💬 واتساب' };
  const srcOf = (a) => (a.booked_via === 'bot' ? '🤖 حجز تلقائي' : CHANNELS[a.channel] || '✍️ يدوي');
  const priceOf = (a) => (a.price == null ? 'السعر بعد الكشف' : money(a.price));
  const badges = (a) => {
    const c = a.contacts || {};
    return `${Number(c.strikes) ? ` <span class="strike" title="إنذارات">⚠️${c.strikes}</span>` : ''}${a.status === 'booked' && a.reminder_sent_at ? ' <span class="unconf">لم تؤكد</span>' : ''}`;
  };
  function listView(list, closed) {
    if (!list.length) return `<div class="empty">${closed ? 'يوم إجازة 🌿' : 'لا توجد مواعيد في هذا اليوم'}</div>`;
    return `<div class="book">${list.map((a) => {
      const s = svcOf(a); const c = a.contacts || {};
      return `<div class="slot st-${a.status}" data-id="${a.id}">
        <div class="tm">${esc(t12(a.starts_at))}</div>
        <div class="who"><b>${esc(nameOf(c))}</b>${badges(a)}
          <div class="muted">${esc(s ? s.name : '')} · ${priceOf(a)}${a.offer_id ? ' · 🔥 عرض' : ''} · ${srcOf(a)}${a.status === 'confirmed' ? ' · أكّدت الحضور' : ''}</div>
          ${a.notes && !String(a.notes).startsWith(XS) ? `<div class="muted">📝 ${esc(a.notes)}</div>` : ''}</div>
        <div class="st">${['done', 'no_show', 'cancelled'].includes(a.status) ? `<span class="chip st-${a.status}">${APPT[a.status]}</span>`
          : `<button class="btn sm ok" data-done="${a.id}">✅ حضرت</button><button class="btn sm" data-noshow="${a.id}">ما حضرت</button>`}
          <button class="icon-btn" data-more-a="${a.id}" aria-label="خيارات">⋯</button></div>
      </div>`; }).join('')}</div>`;
  }

  // ---------- visual board: the day as a coloured timeline ----------
  const minsOf = (iso) => { const [hh, mm] = hmOf(iso).split(':').map(Number); return hh * 60 + mm; };
  const hmMin = (hm) => { const [hh, mm] = String(hm).split(':').map(Number); return hh * 60 + mm; };
  const minLabel = (m) => t12(at(today(), `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`));
  function dayRange(day, appts) {
    const h = S.hours.find((x) => x.dow === dowOf(day));
    const shifts = h && h.active ? [[h.open1, h.close1], [h.open2, h.close2]].filter(([o, c]) => o && c).map(([o, c]) => [hmMin(o), hmMin(c)]) : [];
    let lo = Math.min(...shifts.map((x) => x[0]), ...appts.map((a) => minsOf(a.starts_at)), 24 * 60);
    let hi = Math.max(...shifts.map((x) => x[1]), ...appts.map((a) => minsOf(a.ends_at) || 24 * 60), 0);
    if (lo >= hi) { lo = 16 * 60; hi = 22 * 60; }
    return { shifts, lo: Math.floor(lo / 60) * 60, hi: Math.ceil(hi / 60) * 60 };
  }
  // one colour per service, stable by the service order
  const PALETTE = ['#0d9488', '#8b5cf6', '#ec4899', '#f59e0b', '#3b82f6', '#10b981', '#0ea5e9', '#6366f1', '#06b6d4', '#d946ef', '#84cc16', '#f97316'];
  const svcColor = (id) => { const i = S.services.findIndex((x) => x.id === id); return i < 0 ? '#64748b' : PALETTE[i % PALETTE.length]; };
  const initial = (n) => (String(n || '؟').trim().replace(/^(أم|ام|ابو|أبو)\s+/, '')[0] || '؟');
  const hmStr = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const durTxt = (m) => (m >= 60 ? `${Math.floor(m / 60)} س${m % 60 ? ` ${m % 60} د` : ''}` : `${m} د`);
  // numbers of one day: opening minutes, booked minutes, gaps (all + bookable from now)
  function dayStats(day, appts, blocks) {
    const live = appts.filter((a) => a.status !== 'cancelled');
    const { shifts, lo, hi } = dayRange(day, live);
    const step = Number(S.settings.slot_step) || 30;
    const dFrom = new Date(dayStart(day)).getTime(), dTo = new Date(dayStart(addDays(day, 1))).getTime();
    const clip = (iso) => { const t = new Date(iso).getTime(); return t <= dFrom ? 0 : t >= dTo ? 24 * 60 : minsOf(iso); };
    const blk = blocks.filter((b) => new Date(b.starts_at).getTime() < dTo && new Date(b.ends_at).getTime() > dFrom).map((b) => [clip(b.starts_at), clip(b.ends_at)]);
    const appBusy = live.filter((a) => a.status !== 'no_show').map((a) => [minsOf(a.starts_at), minsOf(a.ends_at) || 24 * 60]);
    const busy = [...appBusy, ...blk].sort((x, y) => x[0] - y[0]);
    const nowMin = day === today() ? minsOf(new Date().toISOString()) : day < today() ? 24 * 60 : 0;
    const gapsFrom = (from) => { const g = []; for (const [o, c] of shifts) { let t = Math.max(o, from); for (const [bs, be] of busy) { if (be <= t || bs >= c) continue; if (bs - t >= step) g.push([t, bs]); t = Math.max(t, be); } if (c - t >= step) g.push([t, c]); } return g; };
    const inOpen = (x0, x1) => shifts.reduce((t, [o, c]) => t + Math.max(0, Math.min(x1, c) - Math.max(x0, o)), 0);
    const blockedMin = blk.reduce((t, [x0, x1]) => t + inOpen(x0, x1), 0);
    const openMin = Math.max(0, shifts.reduce((t, [o, c]) => t + c - o, 0) - blockedMin);
    const bookedMin = appBusy.reduce((t, [x0, x1]) => t + inOpen(x0, x1), 0);
    const freeMin = Math.max(0, openMin - bookedMin);
    const fill = openMin ? Math.min(100, Math.round((bookedMin / openMin) * 100)) : 0;
    return { live, shifts, lo, hi, blk, nowMin, gaps: gapsFrom(nowMin), openMin, bookedMin, freeMin, fill, closed: !openMin };
  }
  function ribbon(day, st, appts) {
    const span = st.hi - st.lo || 1, pct = (m) => ((m - st.lo) / span) * 100;
    let r = '';
    let t = st.lo;
    for (const [o, c] of st.shifts) { if (o > t) r += `<i class="rb-off" style="inset-inline-start:${pct(t)}%;width:${pct(o) - pct(t)}%"></i>`; t = Math.max(t, c); }
    if (st.hi > t) r += `<i class="rb-off" style="inset-inline-start:${pct(t)}%;width:${pct(st.hi) - pct(t)}%"></i>`;
    for (const [x0, x1] of st.blk) r += `<i class="rb-off" style="inset-inline-start:${pct(Math.max(x0, st.lo))}%;width:${pct(Math.min(x1, st.hi)) - pct(Math.max(x0, st.lo))}%"></i>`;
    for (const a of st.live) { const x0 = minsOf(a.starts_at), x1 = minsOf(a.ends_at) || 24 * 60; r += `<i class="rb-a ${a.status === 'no_show' ? 'ns' : ''}" style="--c:${svcColor(a.service_id)};inset-inline-start:${pct(x0)}%;width:${Math.max(pct(x1) - pct(x0), 0.6)}%" title="${esc(t12(a.starts_at) + ' ' + nameOf(a.contacts))}"></i>`; }
    if (day === today() && st.nowMin > st.lo && st.nowMin < st.hi) r += `<i class="rb-now" style="inset-inline-start:${pct(st.nowMin)}%"></i>`;
    const ticks = []; for (let m = st.lo; m <= st.hi; m += 60) ticks.push(`<span style="inset-inline-start:${pct(m)}%">${esc(minLabel(m).replace(/:00/, ''))}</span>`);
    return `<div class="ribbon"><div class="rb-bar">${r}</div><div class="rb-ticks">${ticks.join('')}</div></div>`;
  }
  function heroCard(day, week, list, dayList, blocks, x) {
    const ring = (p, lbl) => `<div class="ring" style="--p:${p}"><div><b>${p}%</b><small>${lbl}</small></div></div>`;
    const kpi = (ic, v, l, cls = '') => `<div class="kpi2 ${cls}"><span class="k-ic">${ic}</span><b>${v}</b><small>${l}</small></div>`;
    if (week) {
      const days = Array.from({ length: 7 }, (_, i) => addDays(day, i));
      const stats = days.map((d) => dayStats(d, list.filter((a) => ymdOf(a.starts_at) === d), blocks));
      const open = stats.reduce((t, s) => t + s.openMin, 0), booked = stats.reduce((t, s) => t + s.bookedMin, 0);
      const live = list.filter((a) => a.status !== 'cancelled' && a.status !== 'no_show');
      const inc = live.reduce((t, a) => t + Number(a.price || 0), 0);
      const light = stats.filter((s) => !s.closed && s.fill < 35).length;
      return `<div class="hero"><div class="hero-top"><div class="hero-t"><span class="hero-k">نظرة الأسبوع</span>
          <h1>${esc(fShort.format(new Date(at(day, '12:00'))))} – ${esc(fShort.format(new Date(at(addDays(day, 6), '12:00'))))}</h1>
          <div class="hero-sub">${live.length} موعد${x.waitN ? ` · 🔔 ${x.waitN} بانتظار وقت أقرب` : ''}</div></div>
          ${ring(open ? Math.round((booked / open) * 100) : 0, 'امتلاء الأسبوع')}
          <button class="btn hero-add hero-lock" data-lock>🔒 إغلاق وقت</button><button class="btn hero-add" id="td-add">＋ موعد</button></div>
        <div class="kpis2">${kpi('📅', live.length, 'موعد')}${kpi('💰', money(inc), 'الدخل المتوقع')}${kpi('⏳', durTxt(Math.max(0, open - booked)), 'وقت فاضي')}${kpi('🌙', light, 'أيام خفيفة', light ? 'warn' : '')}</div></div>`;
    }
    const st = dayStats(day, dayList, blocks);
    const done = dayList.filter((a) => a.status === 'done').length;
    const left = dayList.filter((a) => ['booked', 'confirmed', 'arrived'].includes(a.status)).length;
    const unconf = dayList.filter((a) => a.status === 'booked').length;
    return `<div class="hero"><div class="hero-top"><div class="hero-t"><span class="hero-k">${day === today() ? 'اليوم' : dayName(day)}</span>
        <h1>${esc(fDate.format(new Date(at(day, '12:00'))))}</h1>
        <div class="hero-sub">${x.closed ? '🚪 العيادة مغلقة في هذا اليوم' : `${st.live.length} موعد${x.viaBot ? ` · ${x.viaBot} حجزن من الواتساب تلقائياً 🤖` : ''}`}${x.waitN ? ` · 🔔 ${x.waitN} بانتظار وقت أقرب` : ''}</div></div>
        ${ring(st.fill, 'امتلاء')}
        <button class="btn hero-add hero-lock" data-lock>🔒 إغلاق وقت</button><button class="btn hero-add" id="td-add">＋ موعد</button></div>
      <div class="kpis2">${kpi('📅', st.live.length, 'موعد')}${kpi('✅', done, 'حضرت')}${kpi('⏱️', left, 'باقي')}${kpi('💰', money(x.income), 'الدخل المتوقع')}${kpi('🟢', durTxt(st.freeMin), 'وقت فاضي', st.freeMin >= 60 ? 'warn' : '')}${kpi('❔', unconf, 'لم تؤكد', unconf ? 'warn' : '')}</div>
      ${st.closed && !st.live.length ? '' : ribbon(day, st, dayList)}</div>`;
  }
  function dayBoard(day, appts, blocks) {
    const PX = 2.2; // pixels per minute; each patient is one slim line (Ali, 23 Dec)
    const st = dayStats(day, appts, blocks);
    const { shifts, lo, hi, blk, gaps } = st;
    const y = (m) => (m - lo) * PX + 14;
    let html = `<div class="tl" style="height:${(hi - lo) * PX + 28}px">`;
    for (let m = lo; m <= hi; m += 30) html += m % 60 ? `<div class="tl-hh" style="top:${y(m)}px"></div>` : `<div class="tl-h" style="top:${y(m)}px"><span>${esc(minLabel(m))}</span></div>`;
    if (day === today() && st.nowMin > lo) html += `<div class="tl-past" style="top:0;height:${y(Math.min(st.nowMin, hi))}px"></div>`;
    let t = lo;
    for (const [o, c] of shifts) { if (o > t) html += `<div class="tl-off" style="top:${y(t)}px;height:${(o - t) * PX}px"><span>خارج الدوام</span></div>`; t = Math.max(t, c); }
    if (hi > t) html += `<div class="tl-off" style="top:${y(t)}px;height:${(hi - t) * PX}px"><span>خارج الدوام</span></div>`;
    for (const [bs, be] of blk) { const a0 = Math.max(bs, lo), a1 = Math.min(be, hi); if (a1 > a0) html += `<div class="tl-blk" style="top:${y(a0)}px;height:${(a1 - a0) * PX}px">🌿 مغلق</div>`; }
    for (const [gs, ge] of gaps) {
      const hgt = Math.min(Math.max((ge - gs) * PX - 4, 18), 24);
      html += `<button class="tl-gap thin" data-free="${at(day, hmStr(gs))}" style="top:${y(gs) + 2}px;height:${hgt}px"><span class="g-plus">＋</span><span class="g-txt">فراغ ${esc(minLabel(gs))} – ${esc(minLabel(ge))}</span><span class="g-dur">${durTxt(ge - gs)}</span></button>`;
    }
    for (const a of st.live) {
      const s = svcOf(a); const sm = minsOf(a.starts_at), em = minsOf(a.ends_at) || 24 * 60; const hgt = Math.min(Math.max((em - sm) * PX - 2, 20), 28);
      const thin = true; const act = ['booked', 'confirmed', 'arrived'].includes(a.status);
      const name = nameOf(a.contacts);
      html += `<div class="tl-a ap st-${a.status} ${thin ? 'thin' : ''}" data-more-a="${a.id}" style="--c:${svcColor(a.service_id)};top:${y(sm) + 1}px;height:${hgt}px" role="button" tabindex="0">
        <span class="ap-av">${esc(initial(name))}</span>
        <div class="ap-main"><div class="ap-l1"><b class="ap-name">${esc(name)}</b>${badges(a)}${thin ? `<span class="ap-time">${esc(t12(a.starts_at))}</span><span class="ap-svc">${esc(s ? s.name : '')}</span><span class="ap-pr">${priceOf(a)}</span>` : ''}</div>
          ${thin ? '' : `<div class="ap-l2"><span class="ap-time">🕒 ${esc(t12(a.starts_at))} – ${esc(t12(a.ends_at))}</span><span class="ap-svc">${esc(s ? s.name : '')}</span><span class="ap-pr">${priceOf(a)}</span>${a.offer_id ? '<span class="ap-offer">🔥 عرض</span>' : ''}<span class="ap-src">${srcOf(a)}</span></div>`}</div>
        <span class="pill st-${a.status}">${APPT[a.status].replace(/ [✓✅]/, '')}</span>
        ${act ? `<span class="tl-act"><button class="r-btn ok" data-done="${a.id}" title="حضرت" aria-label="حضرت">✓</button><button class="r-btn no" data-noshow="${a.id}" title="ما حضرت" aria-label="ما حضرت">✕</button></span>` : ''}</div>`;
    }
    if (day === today() && st.nowMin > lo && st.nowMin < hi) html += `<div class="tl-now" style="top:${y(st.nowMin)}px"><span>الآن ${esc(minLabel(st.nowMin))}</span></div>`;
    const cancelled = appts.filter((x) => x.status === 'cancelled');
    return html + '</div>' + (cancelled.length ? `<div class="cxl"><b>ملغية:</b> ${cancelled.map((a) => `<span class="cxl-i">${esc(t12(a.starts_at))} ${esc(nameOf(a.contacts))}${a.cancelled_by === 'auto' ? ' · لم تؤكد' : a.cancelled_by === 'patient' ? ' · ألغتها المريضة' : a.cancelled_by === 'postponed' ? ' · ⏳ أجّلت' : ''}</span>`).join('')}</div>` : '');
  }
  // ---------- agenda: like the paper book, days under each other, one line per appointment ----------
  function agendaView(day, appts, blocks) {
    const days = Array.from({ length: 14 }, (_, i) => addDays(day, i));
    return `<div class="ag">${days.map((d) => {
      const dl = appts.filter((a) => ymdOf(a.starts_at) === d);
      const st = dayStats(d, dl, blocks);
      const live = dl.filter((a) => a.status !== 'cancelled');
      const isToday = d === today();
      if (st.closed && !live.length) return `<div class="ag-day off"><div class="ag-h"><div class="ag-date"><b>${isToday ? 'اليوم' : dayName(d)}</b><span>${esc(fShort.format(new Date(at(d, '12:00'))))}</span></div><span class="ag-closed">🌿 مغلق</span></div></div>`;
      const rows = live.map((a) => {
        const s = svcOf(a); const act = ['booked', 'confirmed', 'arrived'].includes(a.status);
        return `<div class="ag-row st-${a.status}" data-more-a="${a.id}" style="--c:${svcColor(a.service_id)}" role="button" tabindex="0">
          <span class="ag-t">${esc(t12(a.starts_at))}</span><i class="ag-dot"></i>
          <span class="ag-who"><b>${esc(nameOf(a.contacts))}</b>${badges(a)}<small>${esc(s ? s.name : '')} · ${srcOf(a)}</small></span>
          ${act && d <= today() ? `<button class="r-btn ok" data-done="${a.id}" aria-label="حضرت">✓</button>` : `<span class="pill st-${a.status}">${APPT[a.status].replace(/ [✓✅]/, '')}</span>`}</div>`;
      }).join('');
      const gaps = st.gaps.filter(([g0, g1]) => g1 - g0 >= 20).slice(0, 4);
      return `<div class="ag-day ${isToday ? 'today' : ''}">
        <div class="ag-h"><div class="ag-date"><b>${isToday ? 'اليوم' : dayName(d)}</b><span>${esc(fShort.format(new Date(at(d, '12:00'))))}</span></div>
          <div class="ag-meta"><span class="ag-n">${live.length} موعد</span><span class="ag-bar"><i style="width:${st.fill}%"></i></span></div>
          <button class="ag-add" data-addday="${d}" aria-label="موعد في هذا اليوم">＋</button></div>
        ${rows || '<div class="ag-empty">لا توجد مواعيد</div>'}
        ${gaps.length ? `<div class="ag-free">🟢 فاضي: ${gaps.map(([g0, g1]) => `<button data-free="${at(d, hmStr(g0))}">${esc(minLabel(g0))} – ${esc(minLabel(g1))}</button>`).join('')}</div>` : ''}</div>`;
    }).join('')}</div>`;
  }
  function weekBoard(day, appts, blocks) {
    const PX = 0.8;
    const days = Array.from({ length: 7 }, (_, i) => addDays(day, i));
    let lo = 24 * 60, hi = 0;
    days.forEach((d) => { const r = dayRange(d, appts.filter((a) => ymdOf(a.starts_at) === d)); lo = Math.min(lo, r.lo); hi = Math.max(hi, r.hi); });
    const y = (m) => (m - lo) * PX;
    const cols = days.map((d) => {
      const st = dayStats(d, appts.filter((a) => ymdOf(a.starts_at) === d), blocks);
      const off = st.closed;
      let inner = '';
      let t = lo;
      for (const [o, c] of st.shifts) { if (o > t) inner += `<div class="tl-off" style="top:${y(t)}px;height:${(o - t) * PX}px"></div>`; t = Math.max(t, c); }
      if (hi > t) inner += `<div class="tl-off" style="top:${y(t)}px;height:${(hi - t) * PX}px"></div>`;
      for (const [bs, be] of st.blk) { const a0 = Math.max(bs, lo), a1 = Math.min(be, hi); if (a1 > a0) inner += `<div class="tl-off blk" style="top:${y(a0)}px;height:${(a1 - a0) * PX}px"></div>`; }
      for (const a of st.live) { const sm = minsOf(a.starts_at), em = minsOf(a.ends_at) || 24 * 60; inner += `<div class="wk-a st-${a.status}" data-more-a="${a.id}" title="${esc(t12(a.starts_at) + ' ' + nameOf(a.contacts))}" style="--c:${svcColor(a.service_id)};top:${y(sm)}px;height:${Math.min(Math.max((em - sm) * PX - 1, 7), 14)}px">${esc(nameOf(a.contacts).split(' ')[0])}</div>`; }
      const n = st.live.length;
      const tag = off ? '<span class="wk-tag off">مغلق</span>' : st.fill < 35 ? '<span class="wk-tag light">خفيف</span>' : st.fill >= 80 ? '<span class="wk-tag full">ممتلئ</span>' : '';
      return `<div class="wk-col ${off ? 'off' : ''} ${d === today() ? 'today' : ''}"><button class="wk-h" data-wday="${d}"><b>${d === today() ? 'اليوم' : dayName(d)}</b><span>${esc(fShort.format(new Date(at(d, '12:00'))))}</span>
          <span class="wk-n ${n ? '' : 'zero'}">${off ? '—' : n}</span><span class="wk-sub">${off ? '' : 'موعد'}</span>
          ${off ? '' : `<span class="wk-bar"><i style="width:${st.fill}%"></i></span><span class="wk-pct">${st.fill}% امتلاء</span>`}${tag}</button>
        <div class="wk-body" style="height:${(hi - lo) * PX}px">${inner}</div></div>`;
    }).join('');
    return `<div class="wk">${cols}</div><p class="muted wk-tip">اضغطي على أي يوم لفتح لوحته. الأيام <b>الخفيفة</b> تقدرين تقفلينها من الإعدادات، والبوت يملأ الأيام اللي فيها مواعيد أولاً.</p>`;
  }
  async function setStatus(a, status) {
    await guard(async () => {
      await api.update('appointments', a.id, { status });
      const s = svcOf(a);
      if (status === 'done' && s && s.aftercare && windowOpen(a.contacts)) {
        if (await ask('تعليمات ما بعد الجلسة', `ترسلين تعليمات "${esc(s.name)}" لـ ${esc(nameOf(a.contacts))} على الواتساب؟<br><span class="muted">${esc(s.aftercare)}</span>`, 'إرسال')) {
          await api.fn('wa-send', { contact_id: a.contact_id, text: `تعليمات ما بعد جلسة ${s.name} 🌸\n${s.aftercare}` });
          toast('تم الإرسال');
        }
      } else toast(status === 'done' ? 'تم ✅' : 'تم التسجيل');
      render();
    });
  }
  const REVIEW_TEXT = 'شكراً لزيارتك {clinic} يا {name} 🌸\nرأيك يهمنا ويساعدنا نطوّر خدمتنا. نرجو تقييمك من 1 إلى 5 ⭐\n\n1️⃣ رأيك بالخدمة والجلسة؟\n2️⃣ رأيك بسرعة وسهولة الحجز؟\n3️⃣ رأيك بتجربتك معنا بشكل عام؟\n4️⃣ اقتراحاتك لتطوير الخدمة 💬\n\nاكتبي ردك هنا، وشكراً لوقتك 💕';
  async function askReview(a) {
    const c = a.contacts || {};
    const first = String(nameOf(c)).trim();
    const text = (S.settings.review_text || REVIEW_TEXT).replaceAll('{name}', first).replaceAll('{clinic}', S.settings.clinic_name || 'العيادة').replace(/ يا (?=\s)/, '');
    if (windowOpen(c)) {
      try { await api.fn('wa-send', { contact_id: a.contact_id, text }); toast('تم إرسال طلب التقييم ⭐'); return; } catch (_) { /* falls back to the phone's own WhatsApp */ }
    }
    // no open chat with the clinic number: open WhatsApp on this phone with the message ready, she presses send
    window.open(waLink(c.phone, text), '_blank');
    toast('اضغطي إرسال في الواتساب');
  }
  function apptMenu(a) {
    const c = a.contacts || {};
    const pp = a.status === 'cancelled' && a.cancelled_by === 'postponed';
    modal(`<h2>${esc(nameOf(c))}</h2>
      <p class="muted">${esc(fDate.format(new Date(a.starts_at)))} · ${esc(t12(a.starts_at))}<br>${esc((svcOf(a) || {}).name || '')} · <span class="ltr">${esc(phoneShow(c.phone))}</span></p>
      <div class="menu-list">
        ${pp ? '<p class="pp-note">⏳ هذا الموعد مؤجّل، اختاري له وقتاً جديداً.</p>' : ''}
        ${['booked', 'confirmed', 'arrived'].includes(a.status) ? `<div class="st4">${a.status === 'confirmed' ? '<button class="btn cf on" data-a="unconfirm">★ مؤكد (اضغطي للتراجع)</button>' : '<button class="btn cf" data-a="confirm">★ موعد مؤكد</button>'}<button class="btn ok" data-a="done">✅ حضرت</button><button class="btn" data-a="noshow">✕ لم تحضر</button><button class="btn" data-a="postpone">⏳ أجّلت</button></div>` : ''}
        <button class="btn ed" data-a="price">✏️ تعديل الخدمة والسعر <small>${esc((svcOf(a) || {}).name || '')} · ${a.price == null ? 'بدون سعر' : money(a.price)}</small></button>
        <button class="btn rv" data-a="review">⭐ طلب تقييم</button>
        <button class="btn" data-a="chat">💬 فتح المحادثة</button>
        <a class="btn" href="tel:+${esc(c.phone)}">📞 اتصال</a>
        <button class="btn" data-a="move">${pp ? '🕐 اختيار وقت جديد' : '🕐 تغيير الوقت'}</button>
        ${['done', 'no_show', 'cancelled'].includes(a.status) ? '<button class="btn" data-a="booked">↩️ إرجاع إلى محجوز</button>' : '<button class="btn bad" data-a="cancel">✖️ إلغاء الموعد</button>'}
        <button class="btn" data-a="patient">👤 ملف المريضة</button>
      </div><div class="acts"><button class="btn" data-close>إغلاق</button></div>`,
    (m, close) => {
      $('[data-a="chat"]', m).onclick = () => { close(); location.hash = 'inbox/' + a.contact_id; };
      const db_ = $('[data-a="done"]', m); if (db_) db_.onclick = () => { close(); setStatus(a, 'done'); };
      const nb_ = $('[data-a="noshow"]', m); if (nb_) nb_.onclick = () => { close(); setStatus(a, 'no_show'); };
      $('[data-a="review"]', m).onclick = () => { close(); askReview(a); };
      $('[data-a="price"]', m).onclick = () => { close(); sessionForm(c, a, render); };
      const cf_ = $('[data-a="confirm"]', m); if (cf_) cf_.onclick = () => { close(); guard(async () => { await api.update('appointments', a.id, { status: 'confirmed' }); render(); }, 'تم تأكيد الموعد ★'); };
      const uc_ = $('[data-a="unconfirm"]', m); if (uc_) uc_.onclick = () => { close(); guard(async () => { await api.update('appointments', a.id, { status: 'booked' }); render(); }, 'رجع غير مؤكد'); };
      const pb_ = $('[data-a="postpone"]', m);
      if (pb_) pb_.onclick = async () => {
        close();
        if (!(await ask('تأجيل الموعد', `${esc(nameOf(c))} أجّلت موعدها؟ وقتها يرجع فاضياً، وتبقى في خانة "أجّلت" إلى أن تختاري لها وقتاً جديداً.`, 'أجّلت'))) return;
        await guard(async () => { await api.update('appointments', a.id, { status: 'cancelled', cancelled_by: 'postponed' }); render(); }, 'تم التأجيل ⏳');
      };
      $('[data-a="patient"]', m).onclick = () => { close(); location.hash = 'patient/' + a.contact_id; };
      $('[data-a="move"]', m).onclick = () => { close(); addAppt({ appt: a, contact: c, day: ymdOf(a.starts_at) }); };
      const cb = $('[data-a="cancel"]', m);
      if (cb) cb.onclick = async () => {
        close();
        if (!(await ask('إلغاء الموعد', `إلغاء موعد ${esc(nameOf(c))}؟ الوقت يرجع متاحاً للحجز.`, 'إلغاء الموعد'))) return;
        await guard(async () => {
          await api.update('appointments', a.id, { status: 'cancelled', cancelled_by: 'doctor' });
          if (windowOpen(c)) await api.fn('wa-send', { contact_id: a.contact_id, text: `نعتذر منك ${nameOf(c)} 🌸 تم إلغاء موعدك ${fDate.format(new Date(a.starts_at))} الساعة ${t12(a.starts_at)}. اكتبي "حجز" لاختيار وقت آخر.` }).catch(() => {});
          render();
        }, 'تم إلغاء الموعد');
      };
      const rb = $('[data-a="booked"]', m);
      if (rb) rb.onclick = () => guard(async () => { await api.update('appointments', a.id, { status: 'booked', cancelled_by: null, cancelled_at: null }); close(); render(); });
    });
  }

  // one tap on a square of the day board: a free time gets closed, a closed one opens (keeps the rest of a longer closed range)
  let sqBusy = false;
  async function sqToggle(day, min, btn) {
    if (sqBusy) return; sqBusy = true;
    const step = Number(S.settings.slot_step) || 30, ms = (x) => new Date(x).getTime();
    const a = at(day, hmStr(min)), z = at(day, hmStr(min + step));
    const wasShut = btn.classList.contains('shut');
    btn.classList.toggle('shut', !wasShut); btn.classList.toggle('free', wasShut); btn.classList.add('busy');
    try {
      const bl = await api.rows('blocks', { lt: { starts_at: z }, gt: { ends_at: a } });
      const b = bl.find((x) => ms(x.starts_at) <= ms(a) && ms(x.ends_at) >= ms(z));
      if (b) {
        await api.remove('blocks', b.id);
        if (ms(b.starts_at) < ms(a)) await api.insert('blocks', { starts_at: b.starts_at, ends_at: a, reason: b.reason || null });
        if (ms(b.ends_at) > ms(z)) await api.insert('blocks', { starts_at: z, ends_at: b.ends_at, reason: b.reason || null });
        toast('انفتح الوقت 🔓');
      } else if (!wasShut) { await api.insert('blocks', { starts_at: a, ends_at: z, reason: null }); toast('انقفل الوقت 🔒'); }
    } catch (e) { console.error(e); toast('ما تم الحفظ: ' + errText(e), true); }
    sqBusy = false; render();
  }

  // ---------- close times by hand (coordinator or doctor): nobody can book them, not even the WhatsApp assistant ----------
  async function lockForm(day0) {
    let day = day0 < today() ? today() : day0;
    const step = Number(S.settings.slot_step) || 30;
    return modal(`<h2>🔒 إغلاق أوقات</h2>
      <p class="muted">اضغطي على الوقت فيتسكر 🔒، واضغطيه مرة ثانية فينفتح. المغلق ما ينحجز من التطبيق ولا من الواتساب.</p>
      <div class="chips" id="lk-dq">${Array.from({ length: 6 }, (_, i) => addDays(today(), i)).map((d) => `<button class="chip" data-d="${d}">${esc(dayName(d))}</button>`).join('')}</div>
      <div class="row"><input type="date" class="in" id="lk-day" value="${day}" min="${today()}" style="width:auto"><span class="muted" id="lk-dn"></span></div>
      <div class="lk-leg"><span><i class="lk-free"></i>فاضي</span><span><i class="lk-shut"></i>مغلق</span><span><i class="lk-book"></i>محجوز</span></div>
      <div id="lk-grid" class="lk-grid"></div>
      <div class="row lk-all"><button class="btn sm" id="lk-allshut">🔒 إغلاق الباقي كله</button><button class="btn sm ok" id="lk-allopen">🔓 فتح الكل</button></div>
      <div class="acts"><button class="btn pri" data-close>تم</button></div>`,
    (mm) => {
      const toMin = (v) => { const [h, mi] = String(v).split(':').map(Number); return h * 60 + mi; };
      const shiftsOf = (d) => { const h = S.hours.find((x) => x.dow === new Date(at(d, '12:00')).getUTCDay() && x.active); return h ? [[h.open1, h.close1], [h.open2, h.close2]].filter(([o, c]) => o && c).map(([o, c]) => [toMin(o), toMin(c)]) : []; };
      const iso = (min) => at(day, hmStr(min));
      const ms = (x) => new Date(x).getTime();
      let blocks = [], busyAp = [], working = false;
      const shutAt = (min) => blocks.find((b) => ms(b.starts_at) <= ms(iso(min)) && ms(b.ends_at) >= ms(iso(min + step)) );
      const bookedAt = (min) => busyAp.some((a) => ms(a.starts_at) < ms(iso(min + step)) && ms(a.ends_at) > ms(iso(min)));
      async function load() {
        const from = dayStart(day), to = dayStart(addDays(day, 1));
        const [bl, ap] = await Promise.all([api.rows('blocks', { lt: { starts_at: to }, gt: { ends_at: from }, order: ['starts_at'] }),
          api.rows('appointments', { select: 'id,starts_at,ends_at,status', lt: { starts_at: to }, gt: { ends_at: from } })]);
        blocks = bl; busyAp = ap.filter((a) => ['booked', 'confirmed', 'arrived', 'done'].includes(a.status));
      }
      function draw() {
        $('#lk-dn', mm).textContent = dayName(day);
        $$('#lk-dq .chip', mm).forEach((x) => x.classList.toggle('on', x.dataset.d === day));
        const sh = shiftsOf(day); const nowMin = day === today() ? minsOf(new Date().toISOString()) : 0;
        const slots = sh.flatMap(([o, c]) => { const r = []; for (let t = o; t + step <= c; t += step) r.push(t); return r; });
        const byHour = new Map(); slots.forEach((t) => { const h = Math.floor(t / 60); if (!byHour.has(h)) byHour.set(h, []); byHour.get(h).push(t); });
        $('#lk-grid', mm).innerHTML = slots.length ? [...byHour].map(([h, ts]) => `<div class="lk-h"><b>${esc(minLabel(h * 60).replace(':00', ''))}</b><div>${ts.map((t) => {
          const k = bookedAt(t) ? 'book' : shutAt(t) ? 'shut' : 'free';
          return `<button class="lk-s ${k} ${t < nowMin ? 'past' : ''}" data-m="${t}" ${k === 'book' || t < nowMin ? 'disabled' : ''}>${k === 'shut' ? '🔒 ' : ''}${esc(t12(iso(t)).replace(/ [صم]$/, ''))}</button>`; }).join('')}</div></div>`).join('')
          : '<div class="empty">هذا اليوم إجازة 🌿</div>';
        $$('.lk-s:not([disabled])', mm).forEach((b) => (b.onclick = () => toggle(+b.dataset.m, b)));
        $('.lk-all', mm).hidden = !slots.length;
      }
      const act = (fn) => guard(async () => { if (working) return; working = true; try { await fn(); await load(); draw(); render(); } finally { working = false; } });
      // open one slot that sits inside a longer closed range: keep the parts before and after it
      async function openSlot(b, min) {
        await api.remove('blocks', b.id);
        if (ms(b.starts_at) < ms(iso(min))) await api.insert('blocks', { starts_at: b.starts_at, ends_at: iso(min), reason: b.reason || null });
        if (ms(b.ends_at) > ms(iso(min + step))) await api.insert('blocks', { starts_at: iso(min + step), ends_at: b.ends_at, reason: b.reason || null });
      }
      function toggle(min, btn) {
        btn.classList.add('busy');
        act(async () => { const b = shutAt(min); if (b) await openSlot(b, min); else await api.insert('blocks', { starts_at: iso(min), ends_at: iso(min + step), reason: null }); });
      }
      $('#lk-allshut', mm).onclick = () => act(async () => {
        const sh = shiftsOf(day); const nowMin = day === today() ? minsOf(new Date().toISOString()) : 0;
        // one closed range for every run of free slots, around the booked ones
        let run = null; const runs = [];
        for (const [o, c] of sh) { for (let t = o; t + step <= c; t += step) { const free = t >= nowMin && !bookedAt(t) && !shutAt(t); if (free) { if (run && run[1] === t) run[1] = t + step; else { run = [t, t + step]; runs.push(run); } } } run = null; }
        for (const [x0, x1] of runs) await api.insert('blocks', { starts_at: iso(x0), ends_at: iso(x1), reason: null });
        toast(runs.length ? 'تم إغلاق باقي أوقات اليوم 🔒' : 'ما فيه أوقات فاضية تتسكر');
      });
      $('#lk-allopen', mm).onclick = () => act(async () => {
        const from = ms(dayStart(day)), to = ms(dayStart(addDays(day, 1)));
        const inside = blocks.filter((b) => ms(b.starts_at) >= from && ms(b.ends_at) <= to);
        for (const b of inside) await api.remove('blocks', b.id);
        toast(inside.length ? 'تم فتح أوقات اليوم 🔓' : (blocks.length ? 'هذا اليوم ضمن إجازة، تتعدل من الإعدادات' : 'ما فيه أوقات مغلقة'));
      });
      const go = async (d) => { day = d; $('#lk-day', mm).value = d; await load(); draw(); };
      $$('#lk-dq .chip', mm).forEach((x) => (x.onclick = () => guard(() => go(x.dataset.d))));
      $('#lk-day', mm).onchange = (e) => e.target.value && guard(() => go(e.target.value));
      guard(async () => { await load(); draw(); });
    });
  }

  // ---------- add / move appointment (phone calls, walk-ins) ----------
  function addAppt({ day, time = null, appt = null, contact = null }) {
    const services = S.services.filter((s) => s.active || (appt && s.id === appt.service_id));
    let picked = time || (appt ? appt.starts_at : null);
    let forced = !!(time && !appt && new Date(time).getTime() < Date.now()); // a time chosen on purpose outside the free list
    modal(`<h2>${appt ? 'تغيير وقت الموعد' : 'موعد جديد'}</h2>
      ${contact ? `<p class="muted">${esc(nameOf(contact))} · <span class="ltr">${esc(phoneShow(contact.phone))}</span></p>` : `
        <label class="f">المريضة</label>
        <div id="ad-pick"><div class="pt-search"><span>🔍</span><input class="in" id="ad-q" placeholder="اكتبي اسم المريضة أو جزء من رقمها" autocomplete="off"></div>
          <div id="ad-res" class="pt-res"></div>
          <button class="linkbtn" id="ad-newbtn" type="button">＋ مريضة جديدة (غير موجودة في القائمة)</button></div>
        <div id="ad-chosen" hidden></div>
        <div id="ad-new" hidden><div class="grid2"><div><label class="f">الجوال</label><input class="in ltr" id="ad-phone" inputmode="tel" placeholder="05xxxxxxxx" style="width:100%"></div>
          <div><label class="f">الاسم</label><input class="in" id="ad-name"></div></div><div id="ad-found" class="muted"></div></div>`}
      ${!appt ? `<label class="f">طريقة الحجز</label><div class="chips" id="ad-ch">${[['whatsapp', CHANNELS.whatsapp]].map(([k, l]) => `<button class="chip on" data-ch="${k}">${l}</button>`).join('')}</div>` : ''}
      <label class="f">الخدمة <span class="muted">(تقدرين تختارين أكثر من خدمة، حتى 5)</span></label>
      <div class="chips" id="ad-svc">${services.map((s) => `<button class="chip" data-s="${s.id}">${esc(s.name)}</button>`).join('')}</div>
      <div class="muted" id="ad-sum" style="font-size:13px;margin-top:4px"></div>
      <label class="f">اليوم</label>
      <div class="chips" id="ad-dq">${Array.from({ length: 5 }, (_, i) => addDays(today(), i)).map((d) => `<button class="chip" data-dq="${d}">${esc(dayName(d))}</button>`).join('')}</div>
      <div class="row"><input type="date" class="in" id="ad-day" value="${day || today()}" style="width:auto"><span class="muted" id="ad-dayname"></span></div>
      <label class="f">الوقت (الأوقات الفاضية فقط)</label>
      <div class="chips" id="ad-times"><span class="muted">اختاري الخدمة أولاً</span></div>
      ${!appt ? '<label class="row" style="margin-top:12px;font-size:14px"><input type="checkbox" id="ad-wa" checked> إرسال تأكيد الحجز على الواتساب</label>' : ''}
      <div class="acts"><button class="btn pri" id="ad-ok">${appt ? 'حفظ' : 'حجز'}</button><button class="btn" data-close>إلغاء</button></div>`,
    (m, close) => {
      let sid = appt ? appt.service_id : null; let found = contact; let channel = 'whatsapp';
      $$('#ad-ch .chip', m).forEach((b) => (b.onclick = () => { channel = b.dataset.ch; $$('#ad-ch .chip', m).forEach((x) => x.classList.toggle('on', x === b)); }));
      const q = $('#ad-q', m);
      const choose = (c) => {
        found = c;
        $('#ad-pick', m).hidden = true; $('#ad-new', m).hidden = true;
        const box = $('#ad-chosen', m); box.hidden = false;
        box.innerHTML = `<div class="pt-chosen"><span class="av">${esc(initials(c))}</span><span class="grow"><b>${esc(nameOf(c))}</b><br><span class="muted ltr">${esc(phoneShow(c.phone))}</span>${Number(c.strikes) ? ` <span class="strike">⚠️${c.strikes}</span>` : ''}</span><button class="btn sm" id="ad-change" type="button">تغيير</button></div>`;
        $('#ad-change', m).onclick = () => { found = null; box.hidden = true; $('#ad-pick', m).hidden = false; q.value = ''; $('#ad-res', m).innerHTML = ''; q.focus(); };
      };
      if (q) {
        let tq;
        const search = async () => {
          const v = q.value.trim(); const res = $('#ad-res', m);
          if (v.length < 2) { res.innerHTML = ''; return; }
          const digits = normPhone(v);
          const list = await api.rows('contacts', { order: ['last_message_at', false], limit: 8, search: { cols: ['name', 'wa_name', 'phone'], q: digits.length >= 4 ? digits.replace(/^966/, '') : v } });
          res.innerHTML = list.length ? list.map((c) => `<button class="pt-row" type="button" data-cid="${c.id}"><span class="av">${esc(initials(c))}</span><span class="grow"><b>${esc(nameOf(c))}</b> <span class="muted ltr">${esc(phoneShow(c.phone))}</span></span><span class="pt-go">اختيار</span></button>`).join('')
            : `<div class="muted pt-none">ما لقينا "${esc(v)}". اضغطي "مريضة جديدة" تحت.</div>`;
          $$('[data-cid]', res).forEach((b) => (b.onclick = () => choose(list.find((c) => c.id === b.dataset.cid))));
        };
        q.oninput = () => { clearTimeout(tq); tq = setTimeout(search, 200); };
        $('#ad-newbtn', m).onclick = () => { $('#ad-pick', m).hidden = true; $('#ad-new', m).hidden = false; const v = q.value.trim(); if (/\d{4,}/.test(v)) $('#ad-phone', m).value = v; else $('#ad-name', m).value = v; $('#ad-phone', m).focus(); };
        setTimeout(() => q.focus(), 50);
      }
      let sids = sid ? [sid] : [];
      if (appt && appt.notes && String(appt.notes).startsWith(XS)) String(appt.notes).slice(XS.length).split('، ').forEach((n) => { const x = services.find((y) => y.name === n.trim()); if (x && !sids.includes(x.id)) sids.push(x.id); });
      const chosen = () => sids.map(svc).filter(Boolean);
      const totalMin = () => chosen().reduce((t, x) => t + x.duration_min, 0);
      const pickSvc = (id) => {
        if (sids.includes(id)) sids = sids.filter((x) => x !== id);
        else if (sids.length >= 5) return toast('أقصى عدد 5 خدمات في الموعد الواحد', true);
        else sids.push(id);
        sid = sids[0] || null; picked = sids.length ? picked : null; // the time tapped on the board stays when the service is chosen
        paintSvc(); loadTimes();
      };
      const paintSvc = () => {
        $$('#ad-svc .chip', m).forEach((x) => x.classList.toggle('on', sids.includes(x.dataset.s)));
        const c = chosen(); const fixed = c.every((x) => x.price_mode !== 'after');
        $('#ad-sum', m).textContent = c.length > 1 ? `${c.length} خدمات · ${totalMin()} دقيقة${fixed ? ' · ' + money(c.reduce((t, x) => t + Number(x.price || 0), 0)) : ''}` : '';
      };
      async function loadTimes() {
        const d = $('#ad-day', m).value; $('#ad-dayname', m).textContent = d ? dayName(d) : '';
        const s = svc(sid); const box = $('#ad-times', m);
        if (!s || !d) { box.innerHTML = '<span class="muted">اختاري الخدمة أولاً</span>'; return; }
        const times = await freeTimes(d, totalMin(), appt && appt.id);
        const inList = picked && times.some((t) => t.getTime() === new Date(picked).getTime());
        if (picked && !inList && ((!appt && !forced) || (forced && ymdOf(picked) !== d))) picked = null; // the tapped square does not fit this service or day
        if (picked && ymdOf(picked) === d && !inList) times.unshift(new Date(picked));
        box.innerHTML = (times.length ? times.map((t) => `<button class="chip ${picked && new Date(picked).getTime() === t.getTime() ? 'on' : ''}" data-t="${t.toISOString()}">${esc(t12(t))}</button>`).join('') : '<span class="muted">لا توجد أوقات فاضية في هذا اليوم</span>')
          + `<div class="ad-other"><button type="button" class="chip" id="ad-other">⏱ وقت آخر (خارج الدوام أو وقت فات)</button><input type="time" class="in" id="ad-otime" hidden></div>`;
        const ot = $('#ad-otime', box);
        const setOther = () => { if (!ot.value) return; picked = at(d, ot.value); forced = true; $$('[data-t]', box).forEach((x) => x.classList.toggle('on', false)); $('#ad-other', box).classList.toggle('on', true); };
        $$('[data-t]', box).forEach((b) => (b.onclick = () => { picked = b.dataset.t; $$('[data-t]', box).forEach((x) => x.classList.toggle('on', x === b)); $('#ad-other', box).classList.toggle('on', false); }));
        $('#ad-other', box).onclick = () => {
          ot.hidden = false;
          if (!ot.value) { const n = new Date(Date.now() + 3 * 3600000); const mm = Math.floor(n.getUTCMinutes() / 10) * 10; ot.value = `${String(n.getUTCHours()).padStart(2, '0')}:${String(mm).padStart(2, '0')}`; }
          setOther();
        };
        ot.onchange = ot.oninput = setOther;
      }
      $$('#ad-svc .chip', m).forEach((b) => (b.onclick = () => pickSvc(b.dataset.s)));
      const markDq = () => $$('[data-dq]', m).forEach((b) => b.classList.toggle('on', b.dataset.dq === $('#ad-day', m).value));
      $$('[data-dq]', m).forEach((b) => (b.onclick = () => { $('#ad-day', m).value = b.dataset.dq; picked = null; markDq(); loadTimes(); }));
      markDq();
      $('#ad-day', m).onchange = () => { picked = null; markDq(); loadTimes(); };
      if (sid) pickSvc(sid); else if (services.length === 1) pickSvc(services[0].id); else loadTimes();
      const ph = $('#ad-phone', m);
      if (ph) ph.addEventListener('input', async () => {
        const p = normPhone(ph.value); found = null;
        if (p.length < 10) { $('#ad-found', m).textContent = ''; return; }
        found = (await api.rows('contacts', { eq: { phone: p } }))[0] || null;
        $('#ad-found', m).innerHTML = found ? `✅ مريضة مسجلة: <b>${esc(nameOf(found))}</b>` : 'مريضة جديدة';
        if (found && !$('#ad-name', m).value) $('#ad-name', m).value = found.name || '';
      });
      // one save at a time: a second tap while the first is still on its way used to answer "double booking"
      $('#ad-ok', m).onclick = async () => {
        const b = $('#ad-ok', m); if (b.disabled) return;
        const lbl = b.textContent; b.disabled = true; b.textContent = 'جاري الحفظ…';
        try { await guard(async () => {
        const s = svc(sid);
        if (!s) return toast('اختاري الخدمة', true);
        if (!picked) return toast('اختاري الوقت', true);
        let c = found;
        if (!c) {
          if ($('#ad-new', m).hidden) return toast('اختاري المريضة من البحث', true);
          const p = normPhone(ph.value);
          if (!/^[0-9]{8,15}$/.test(p)) return toast('رقم الجوال غير صحيح', true);
          c = (await api.rows('contacts', { eq: { phone: p } }))[0] || await api.insert('contacts', { phone: p, name: $('#ad-name', m).value.trim() || null, source: 'walkin' });
        }
        const all = chosen(); const extra = all.slice(1);
        const starts = new Date(picked).toISOString(), ends = new Date(new Date(picked).getTime() + totalMin() * 60000).toISOString();
        const sum = all.some((x) => x.price_mode === 'after') ? null : all.reduce((t, x) => t + Number(x.price || 0), 0);
        const keep = appt && appt.notes && !String(appt.notes).startsWith(XS) ? appt.notes : null; // a real note is never overwritten
        const notes = extra.length && !keep ? XS + extra.map((x) => x.name).join('، ') : keep;
        const same = appt && appt.service_id === s.id && (appt.notes || null) === notes;
        if (appt) await api.update('appointments', appt.id, { service_id: s.id, starts_at: starts, ends_at: ends, price: same ? (appt.price ?? sum) : sum, notes, ...(appt.status === 'cancelled' && appt.cancelled_by === 'postponed' ? { status: 'booked', cancelled_by: null, cancelled_at: null } : {}) });
        else await api.insert('appointments', { contact_id: c.id, service_id: s.id, starts_at: starts, ends_at: ends, price: sum, notes, booked_via: 'manual', channel, created_by: S.me.id });
        close();
        toast(appt ? 'تم تغيير الوقت' : 'تم الحجز ✅');
        const notify = appt || ($('#ad-wa', m) && $('#ad-wa', m).checked);
        if (notify) {
          const text = `${appt ? 'تم تغيير موعدك' : 'تم حجز موعدك'} ✅\n💆‍♀️ ${all.map((x) => x.name).join(' + ')}\n📅 ${fDate.format(new Date(starts))}\n⏰ ${t12(starts)}${S.settings.location_url ? '\n📍 ' + S.settings.location_url : ''}`;
          api.fn('wa-send', { contact_id: c.id, text }).catch((e) => { if (e.code !== 'WINDOW_CLOSED') toast('تم الحجز، لكن لم تُرسل رسالة التأكيد: ' + errText(e), true); });
        }
        S.day = ymdOf(starts);
        if (route().page === 'today') render(); else location.hash = 'today';
      }); } finally { if (b.isConnected) { b.disabled = false; b.textContent = lbl; } }
      };
    });
  }

  // ================================================================== PHONE BOOK IMPORT
  // Reads the clinic phone's contacts (Android app: asks permission; Chrome on Android: contact picker;
  // anywhere: a .vcf file exported from the Contacts app) and adds them as patients.
  // The app loads this site inside the Android shell, so @capacitor/core is not on the page: there is no
  // Capacitor.registerPlugin here. Talk to the native Contacts plugin through the bridge itself (nativePromise).
  const inApp = () => { const C = window.Capacitor; return !!(C && C.nativePromise && (!C.getPlatform || C.getPlatform() !== 'web')); };
  const contactsPlugin = () => {
    try {
      const C = window.Capacitor;
      if (!inApp()) return null;
      const heads = C.PluginHeaders;
      if (Array.isArray(heads) && heads.length && !heads.some((h) => h && h.name === 'Contacts')) return null; // old app without the plugin
      const call = (m, o) => Promise.race([C.nativePromise('Contacts', m, o || {}), new Promise((_, no) => setTimeout(() => no(new Error('PLUGIN_TIMEOUT')), m === 'getContacts' ? 120000 : 60000))]);
      return { checkPermissions: () => call('checkPermissions'), requestPermissions: () => call('requestPermissions'), getContacts: (o) => call('getContacts', o) };
    } catch (_) { return null; }
  };
  function parseVcf(text) {
    const out = [];
    const lines = String(text).replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
    let cur = null;
    const dec = (v, line) => {
      if (/ENCODING=QUOTED-PRINTABLE/i.test(line)) {
        try { const bytes = v.replace(/=\r?$/, '').match(/=[0-9A-F]{2}|[^=]/gi).map((x) => (x[0] === '=' && x.length === 3 ? parseInt(x.slice(1), 16) : x.charCodeAt(0))); return new TextDecoder().decode(new Uint8Array(bytes)); } catch (_) { return v; }
      }
      return v.replace(/\\([,;\\])/g, '$1');
    };
    for (const line of lines) {
      if (/^BEGIN:VCARD/i.test(line)) cur = { name: '', n: '', phones: [] };
      else if (/^END:VCARD/i.test(line)) { if (cur) out.push({ name: cur.name || cur.n, phones: cur.phones }); cur = null; }
      else if (cur) {
        const i = line.indexOf(':'); if (i < 0) continue;
        const key = line.slice(0, i), val = line.slice(i + 1);
        if (/^FN([;:]|$)/i.test(key)) cur.name = dec(val, key).trim();
        else if (/^N([;:]|$)/i.test(key)) cur.n = dec(val, key).split(';').filter(Boolean).reverse().join(' ').trim();
        else if (/^(item\d+\.)?TEL/i.test(key)) cur.phones.push(val.trim());
      }
    }
    return out;
  }
  // [{name, phones[]}] -> unique [{name, phone}] of valid numbers (Saudi numbers normalised to 9665…)
  function cleanContacts(list) {
    const seen = new Map();
    for (const c of list) {
      const name = String(c.name || '').trim();
      for (const raw of c.phones || []) {
        const p = normPhone(raw);
        if (!/^[0-9]{8,15}$/.test(p) || seen.has(p)) continue;
        seen.set(p, { phone: p, name });
      }
    }
    return [...seen.values()];
  }
  async function readDeviceContacts() {
    const plug = contactsPlugin();
    if (plug) {
      const perm = await plug.requestPermissions();
      if (perm.contacts !== 'granted') throw new Error('لازم تسمحين للتطبيق بالوصول لجهات الاتصال (من إعدادات الجوال > التطبيقات > مواعيد العيادة > الأذونات).');
      const r = await plug.getContacts({ projection: { name: true, phones: true } });
      return (r.contacts || []).map((c) => ({ name: (c.name && (c.name.display || [c.name.given, c.name.family].filter(Boolean).join(' '))) || '', phones: (c.phones || []).map((x) => x.number) }));
    }
    if (navigator.contacts && navigator.contacts.select) {
      const r = await navigator.contacts.select(['name', 'tel'], { multiple: true });
      return r.map((c) => ({ name: (c.name || [])[0] || '', phones: c.tel || [] }));
    }
    return null;
  }
  async function syncPhonebook(silent, say) {
    const plug = contactsPlugin(); if (!plug) return null;
    const perm = await plug.checkPermissions().catch(() => ({}));
    if (perm.contacts !== 'granted') { if (silent) return null; const r = await plug.requestPermissions(); if (r.contacts !== 'granted') throw new Error('لازم تسمحين للتطبيق بالوصول لجهات الاتصال (إعدادات الجوال > التطبيقات > مواعيد العيادة > الأذونات).'); }
    if (say) say('جارٍ قراءة أسماء الجوال…');
    const raw = await readDeviceContacts();
    const items = cleanContacts(raw || []);
    const tot = { added: 0, updated: 0, skipped: 0, total: items.length };
    for (let i = 0; i < items.length; i += 400) {
      if (say) say(`جارٍ الإضافة… ${Math.min(i + 400, items.length)} / ${items.length}`);
      const r = await api.rpc('import_contacts', { items: items.slice(i, i + 400) });
      for (const k of ['added', 'updated', 'skipped']) tot[k] += Number((r || {})[k] || 0);
    }
    localStorage.setItem('pbSync', String(Date.now()));
    return tot;
  }
  async function autoSyncPhonebook() {
    if (!contactsPlugin() || localStorage.getItem('pbAuto') !== '1') return;
    if (Date.now() - Number(localStorage.getItem('pbSync') || 0) < 12 * 3600e3) return;
    try { const t = await syncPhonebook(true); if (t && (t.added || t.updated)) toast(`📇 أُضيفت ${t.added} مريضة جديدة من أسماء الجوال`); } catch (e) { console.error(e); }
  }
  function importPhonebook(after) {
    if (contactsPlugin()) {
      // Android app: everything at once, no picking
      return modal(`<h2>📇 استيراد كل أسماء الجوال</h2>
        <p class="muted">التطبيق يقرأ كل الأسماء والأرقام في جوال العيادة ويضيفها للمريضات مرة وحدة. المسجلات من قبل ما تتغير أسماؤهن.</p>
        <label class="row opt-line"><input type="checkbox" id="pb-auto" ${localStorage.getItem('pbAuto') === '0' ? '' : 'checked'}> <span>تحديث تلقائي كل يوم: أي رقم جديد يتسجل في الجوال يصير مريضة في التطبيق</span></label>
        <div id="pb-res"></div>
        <div class="acts"><button class="btn pri big" id="pb-go">📥 استيراد الكل الآن</button><button class="btn" data-close>إغلاق</button></div>`, (m, close) => {
        $('#pb-go', m).onclick = () => guard(async () => {
          const go = $('#pb-go', m); go.disabled = true; go.textContent = 'جارٍ القراءة والإضافة…';
          localStorage.setItem('pbAuto', $('#pb-auto', m).checked ? '1' : '0');
          let t;
          try { t = await syncPhonebook(false, (msg) => { go.textContent = msg; }); } catch (e) {
            console.error(e);
            $('#pb-res', m).innerHTML = `<div class="tip-box bad">⚠️ ما قدرنا نقرأ أسماء الجوال.<br><small class="ltr">${esc(String((e && e.message) || e))}</small><br>جرّبي الطريقة المضمونة: <button class="btn sm" id="pb-file">📄 استيراد من ملف الأسماء</button></div>`;
            $('#pb-file', m).onclick = () => { close(); importPhonebookWeb(after); };
            return;
          }
          if (!t.total) { $('#pb-res', m).innerHTML = '<div class="tip-box bad">ما لقينا أي رقم في أسماء هذا الجوال. تأكدي إن الأسماء محفوظة في الجوال أو حساب قوقل، مو في الشريحة فقط.</div>'; return; }
          close();
          toast(`تم ✅ ${t.total} رقم في الجوال: أُضيفت ${t.added} مريضة${t.updated ? ` وتحدّث ${t.updated} اسم` : ''}`);
          if (after) after();
        }).finally(() => { const go = $('#pb-go', m); if (go) { go.disabled = false; go.textContent = '📥 استيراد الكل الآن'; } });
      });
    }
    return importPhonebookWeb(after);
  }
  function importPhonebookWeb(after) {
    const native = !!contactsPlugin() || !!(navigator.contacts && navigator.contacts.select);
    modal(`<h2>📇 استيراد المريضات من الجوال</h2>
      <p class="muted">نضيف أسماء وأرقام جهات الاتصال كمريضات، وبعدها الحجز يكون بالبحث عن الاسم فقط. المريضات المسجلات ما يتغير اسمهن.</p>
      <div class="imp-opts">
        ${native ? `<button class="imp-opt" id="im-dev"><span class="io-ic">📱</span><b>من جهات اتصال هذا الجوال</b><small>في الشاشة اللي تطلع اضغطي "تحديد الكل" فوق ثم "تم"</small></button>` : ''}
        <label class="imp-opt"><span class="io-ic">📄</span><b>من ملف جهات الاتصال (vcf)</b><small>من تطبيق الأسماء: الإعدادات > تصدير > ملف vcf</small><input type="file" id="im-file" accept=".vcf,text/vcard,text/x-vcard" hidden></label>
      </div>
      ${inApp() && !contactsPlugin() ? `<p class="tip-box bad">⚠️ نسخة التطبيق على هذا الجوال قديمة وما تقرأ الأسماء مباشرة. <a href="https://github.com/Alizarka44/clinic-callcenter-web/releases/latest/download/clinic-app.apk" target="_blank" rel="noopener"><b>نزّلي آخر نسخة من هنا</b></a> وثبتيها فوق القديمة، أو استخدمي ملف الأسماء تحت.</p>` : `<p class="tip-box">💡 الأسهل: من <b>تطبيق العيادة على الأندرويد</b> الاستيراد يكون لكل الأسماء بضغطة وحدة، ويتحدث تلقائياً كل يوم.</p>`}
      <details class="tip-box"><summary><b>كيف أطلع ملف الأسماء؟</b></summary>افتحي تطبيق <b>جهات الاتصال</b> في الجوال ← القائمة ☰ أو ⋮ ← <b>إدارة جهات الاتصال</b> ← <b>تصدير</b> ← احفظي الملف (contacts.vcf). بعدها ارجعي هنا واضغطي "من ملف جهات الاتصال" واختاريه.</details>
      <div id="im-prev"></div>
      <div class="acts"><button class="btn" data-close>إغلاق</button></div>`, (m, close) => {
      let items = [];
      const preview = (raw) => {
        items = cleanContacts(raw);
        const named = items.filter((x) => x.name).length;
        $('#im-prev', m).innerHTML = items.length ? `<div class="imp-sum"><div><b>${items.length}</b><small>رقم</small></div><div><b>${named}</b><small>بالاسم</small></div></div>
          <div class="imp-list">${items.slice(0, 60).map((x) => `<div><span>${esc(x.name || 'بدون اسم')}</span><span class="ltr muted">${esc(phoneShow(x.phone))}</span></div>`).join('')}${items.length > 60 ? `<div class="muted">… و ${items.length - 60} غيرهم</div>` : ''}</div>
          <button class="btn pri big" id="im-go" style="width:100%">إضافة ${items.length} للمريضات</button>` : '<div class="empty">ما لقينا أرقام صالحة</div>';
        const go = $('#im-go', m);
        if (go) go.onclick = () => guard(async () => {
          go.disabled = true; let tot = { added: 0, updated: 0, skipped: 0 };
          for (let i = 0; i < items.length; i += 400) {
            go.textContent = `جارٍ الإضافة… ${Math.min(i + 400, items.length)} / ${items.length}`;
            const r = await api.rpc('import_contacts', { items: items.slice(i, i + 400) });
            for (const k in tot) tot[k] += Number((r || {})[k] || 0);
          }
          close();
          toast(`تمت إضافة ${tot.added} مريضة${tot.updated ? ` وتحديث ${tot.updated} اسم` : ''} ✅`);
          if (after) after();
        });
      };
      const dev = $('#im-dev', m);
      if (dev) dev.onclick = () => guard(async () => { const r = await readDeviceContacts(); if (r) preview(r); });
      $('#im-file', m).onchange = (e) => { const f = e.target.files[0]; if (!f) return; const rd = new FileReader(); rd.onload = () => preview(parseVcf(rd.result)); rd.readAsText(f); };
    });
  }

  // ================================================================== INBOX (only chats that need her)
  async function pageInbox(el, id) {
    S.inbox.current = id || null;
    if (!$('.inbox', el)) {
      el.innerHTML = `<div class="inbox">
        <section class="list"><div class="list-h">
          <div class="tabs" id="ib-tabs"><button data-t="need" class="${S.inbox.tab === 'need' ? 'on' : ''}">تحتاج ردك</button><button data-t="all" class="${S.inbox.tab === 'all' ? 'on' : ''}">كل المحادثات</button></div>
          <input class="in" id="ib-q" placeholder="بحث بالاسم أو الجوال"></div>
          <div class="items" id="ib-items"></div></section>
        <section class="chat" id="chat"></section></div>`;
      $$('#ib-tabs button', el).forEach((b) => (b.onclick = () => { S.inbox.tab = b.dataset.t; $$('#ib-tabs button', el).forEach((x) => x.classList.toggle('on', x === b)); loadConvs(); }));
      let t; $('#ib-q', el).oninput = () => { clearTimeout(t); t = setTimeout(loadConvs, 250); };
    }
    $('.inbox', el).classList.toggle('has-chat', !!id);
    await loadConvs();
    await loadChat(true);
  }
  async function loadConvs() {
    const box = $('#ib-items'); if (!box) return;
    const q = ($('#ib-q') || {}).value || '';
    const o = { order: ['last_message_at', false], limit: 300, search: { cols: ['name', 'wa_name', 'phone'], q: normPhone(q).length >= 4 ? normPhone(q).replace(/^966/, '') : q } };
    if (S.inbox.tab === 'need') o.eq = { needs_reply: true };
    const list = (await api.rows('contacts', o)).filter((c) => c.last_message_at || S.inbox.tab === 'need');
    box.innerHTML = list.length ? list.map((c) => `
      <div class="conv ${c.id === S.inbox.current ? 'on' : ''}" data-id="${c.id}">
        <div class="av">${esc(initials(c))}</div>
        <div class="mid"><div class="nm"><span>${esc(nameOf(c))}</span>${c.needs_reply ? '<span class="chip st-new">تنتظر ردك</span>' : ''}</div>
          <div class="pv">${esc(c.last_preview || phoneShow(c.phone))}</div></div>
        <div class="end">${esc(rel(c.last_message_at || c.created_at))}${c.unread ? `<span class="badge">${c.unread}</span>` : ''}</div>
      </div>`).join('') : `<div class="empty">${S.inbox.tab === 'need' ? '🎉 لا توجد رسائل تنتظر ردك.<br><span class="muted">الحجوزات والأسئلة المعتادة يرد عليها الواتساب تلقائياً.</span>' : 'لا توجد محادثات'}</div>`;
    $$('.conv', box).forEach((d) => (d.onclick = () => (location.hash = 'inbox/' + d.dataset.id)));
  }
  async function loadChat(full) {
    const box = $('#chat'); if (!box) return;
    const id = S.inbox.current;
    if (!id) { box.innerHTML = '<div class="chat-empty">اختاري محادثة</div>'; return; }
    const c = await api.one('contacts', id);
    if (!c) { box.innerHTML = '<div class="chat-empty">غير موجود</div>'; return; }
    const msgs = await api.rows('messages', { eq: { contact_id: id }, order: ['created_at', true], limit: 1000 });
    if (c.unread) api.rpc('mark_read', { p_contact: id }).catch(() => {});
    const sig = [id, c.needs_reply, c.name, c.last_inbound_at, msgs.length, ...msgs.slice(-5).map((m) => m.status)].join('|');
    if (!full && sig === S.inbox.sig && $('#msgs', box)) return;
    S.inbox.sig = sig;
    const open = windowOpen(c);
    const oldTa = $('#cmp-text', box); const keep = oldTa ? oldTa.value : ''; const focus = oldTa && document.activeElement === oldTa;
    let lastDay = '';
    const ticks = { sent: '✓', delivered: '✓✓', read: '<span style="color:#0ea5e9">✓✓</span>', failed: '⚠️' };
    const bubbles = msgs.map((m) => {
      const d = ymdOf(m.created_at); let sep = '';
      if (d !== lastDay) { lastDay = d; const n = dayName(d); sep = `<div class="day-sep">${esc(n === DAYS[dowOf(d)] ? fDate.format(new Date(m.created_at)) : n)}</div>`; }
      const media = m.media_id ? `<button class="btn sm" data-media="${esc(m.media_id)}">${m.type === 'image' ? '📷 عرض الصورة' : m.type === 'audio' ? '🎤 تشغيل الصوت' : '📎 فتح الملف'}</button>` : '';
      const tag = m.type === 'bot' ? '<span class="botl">🤖 رد تلقائي</span>' : '';
      return `${sep}<div class="bub ${m.direction} ${m.type === 'bot' ? 'bot' : ''} ${m.type === 'call' ? 'call' : ''} ${m.status === 'failed' ? 'failed' : ''}">${tag}${m.direction === 'note' && m.type !== 'call' ? '📝 ' : ''}${media}${media && m.body ? '<br>' : ''}${esc(m.body || (media ? '' : '[' + m.type + ']'))}<div class="meta"><span>${esc(hmOf(m.created_at))}</span>${m.direction === 'out' ? `<span title="${esc(m.error || m.status)}">${ticks[m.status] || ''}</span>` : ''}</div>${m.status === 'failed' && m.error ? `<div class="muted" style="color:var(--bad)">${esc(m.error)}</div>` : ''}</div>`;
    }).join('');
    box.innerHTML = `
      <div class="chat-h">
        <button class="icon-btn back-btn" id="ch-back" aria-label="رجوع">→</button>
        <div class="av">${esc(initials(c))}</div>
        <div class="who"><b>${esc(nameOf(c))}</b><span class="muted ltr">${esc(phoneShow(c.phone))}</span></div>
        ${c.needs_reply ? '<button class="btn sm ok" id="ch-done" title="ترجع المحادثة للرد التلقائي">✓ انتهيت</button>' : ''}
        <button class="btn sm pri" id="ch-book">📅 حجز</button>
        <a class="btn sm" href="tel:+${esc(c.phone)}" aria-label="اتصال">📞</a>
        <button class="btn sm" id="ch-file" aria-label="ملف المريضة">👤</button>
      </div>
      ${c.needs_reply ? '<div class="need-bar">👩‍⚕️ طلبت التحدث معك، والرد التلقائي متوقف لها حتى تضغطين "انتهيت".</div>' : ''}
      <div class="msgs" id="msgs">${bubbles || '<div class="day-sep">لا توجد رسائل</div>'}</div>
      <div class="compose">
        ${open ? '' : '<div class="window-closed">⏳ مرّ أكثر من 24 ساعة على آخر رسالة منها، الواتساب يسمح فقط بقالب معتمد. <button class="btn sm wa" id="cmp-tpl">إرسال قالب متابعة</button></div>'}
        <div class="qr-list">${S.quick.map((q) => `<button class="btn sm" data-q="${q.id}">${esc(q.title)}</button>`).join('')}</div>
        <div class="bar"><textarea class="in" id="cmp-text" rows="1" placeholder="${open ? 'اكتبي ردك…' : 'الرد الحر متوقف'}" ${open ? '' : 'disabled'}></textarea>
          <button class="btn wa" id="cmp-send" ${open ? '' : 'disabled'}>إرسال</button></div>
      </div>`;
    const ta = $('#cmp-text', box); if (open && keep) ta.value = keep; if (open && focus) ta.focus();
    const ms = $('#msgs', box); ms.scrollTop = ms.scrollHeight;
    $('#ch-back', box).onclick = () => (location.hash = 'inbox');
    $('#ch-book', box).onclick = () => addAppt({ contact: c, day: today() });
    $('#ch-file', box).onclick = () => (location.hash = 'patient/' + c.id);
    const dn = $('#ch-done', box);
    if (dn) dn.onclick = () => guard(async () => { await api.update('contacts', c.id, { needs_reply: false, bot_state: null, unread: 0 }); updateNeed(); location.hash = 'inbox'; }, 'رجعت المحادثة للرد التلقائي');
    $$('[data-q]', box).forEach((b) => (b.onclick = () => { if (!open) return; const q = S.quick.find((x) => x.id === b.dataset.q); ta.value = (ta.value ? ta.value + '\n' : '') + fill(q.body, c); ta.focus(); }));
    $$('[data-media]', box).forEach((b) => (b.onclick = () => guard(async () => { const u = await api.media(b.dataset.media); if (!u) return toast('المرفقات تظهر في النسخة المربوطة'); if (b.textContent.includes('صورة')) b.outerHTML = `<img src="${u}" alt="">`; else window.open(u, '_blank'); })));
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 820) { e.preventDefault(); $('#cmp-send', box).click(); } });
    ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 140) + 'px'; });
    $('#cmp-send', box).onclick = async () => {
      const text = ta.value.trim(); if (!text) return;
      $('#cmp-send', box).disabled = true;
      const ok = await guard(() => api.fn('wa-send', { contact_id: c.id, text }));
      if (ok) ta.value = '';
      await loadChat(); loadConvs();
    };
    const tb = $('#cmp-tpl', box);
    if (tb) tb.onclick = () => guard(async () => {
      const name = S.settings.followup_template || 'follow_up';
      await api.fn('wa-send', { contact_id: c.id, template: { name, lang: S.settings.reminder_lang || 'ar', params: [nameOf(c)], preview: `👋 قالب متابعة إلى ${nameOf(c)}` } });
      loadChat();
    }, 'تم إرسال القالب');
  }

  // ================================================================== OFFERS
  async function pageOffers(el) {
    const [offers, appts] = await Promise.all([api.rows('offers', { order: ['ends_on', false] }), api.rows('appointments', { select: 'id,offer_id,status', in: { status: ['booked', 'confirmed', 'arrived', 'done'] } })]);
    const used = (id) => appts.filter((a) => a.offer_id === id).length;
    const t = today();
    try { const r = await api.rows('settings', { eq: { key: 'offer_boards' } }); if (r[0]) S.settings.offer_boards = r[0].value; } catch (_) { /* keep what we have */ }
    let boards = []; try { boards = JSON.parse(S.settings.offer_boards || '[]') || []; } catch (_) { boards = []; }
    // inside the app the posters load from the app's own folder (works on the test copy too)
    const bdSrc = (x) => (String(x.image).startsWith(LOGO_URL.replace('clinic-logo.jpg', '')) ? x.image.slice(LOGO_URL.length - 'clinic-logo.jpg'.length) : x.image);
    const saveBoards = () => guard(async () => { const v = JSON.stringify(boards); await api.upsert('settings', { key: 'offer_boards', value: v }, 'key'); S.settings.offer_boards = v; render(); });
    el.innerHTML = `<div class="page-h"><h1>العروض</h1><span class="sp"></span><button class="btn pri big" id="of-new">＋ عرض جديد</button></div>
      ${boards.length ? `<div class="card bd-card"><h3>🖼️ لوحات العروض <span class="muted">(${boards.filter((x) => x.active !== false).length} ظاهرة للمريضات)</span></h3>
        <p class="muted">المريضة تضغط "🔥 العروض" في الواتساب، تختار القسم، وتوصلها اللوحة كاملة مع زر الحجز. اضغطي على اللوحة لتكبيرها.</p>
        <div class="bd-grid">${boards.map((x, i) => `<div class="bd ${x.active === false ? 'off' : ''}" data-bd="${esc(x.id)}">
          <img src="${esc(bdSrc(x))}" alt="${esc(x.title)}" loading="lazy" data-zoom>
          <b>${esc(x.title)}</b><small class="muted">${esc(x.note || '')}</small>
          <div class="row"><button class="btn sm" data-bup ${i ? '' : 'disabled'} aria-label="قبل">▲</button><button class="btn sm" data-bdn ${i < boards.length - 1 ? '' : 'disabled'} aria-label="بعد">▼</button>
            <button class="btn sm grow ${x.active === false ? 'ok' : ''}" data-btg>${x.active === false ? 'إظهار' : 'إخفاء'}</button></div></div>`).join('')}</div></div>
        <h3 class="sec-h">عروض بسعر وتاريخ انتهاء</h3>` : ''}
      <p class="muted">العرض يظهر للمريضات في قائمة الواتساب تحت "🔥 العروض"، ويختفي لحاله بعد تاريخ الانتهاء.</p>
      ${offers.length ? offers.map((o) => { const liveO = o.active && o.ends_on >= t; const s = svc(o.service_id); return `
        <div class="card offer ${liveO ? '' : 'off'}">
          <div class="row"><h3 class="grow">🔥 ${esc(o.title)}</h3><span class="chip ${liveO ? 'st-done' : ''}">${liveO ? 'ساري' : o.active ? 'انتهى' : 'متوقف'}</span></div>
          <div class="price">${money(o.price)} ${o.old_price ? `<s class="muted">${money(o.old_price)}</s>` : ''}</div>
          <div class="muted">${esc(s ? s.name : '')} · حتى ${esc(fShort.format(new Date(o.ends_on + 'T12:00:00+03:00')))} · ${used(o.id)} حجز من هذا العرض</div>
          ${o.details ? `<p>${esc(o.details)}</p>` : ''}
          <div class="row">${liveO ? `<button class="btn acc" data-send="${o.id}">📣 إرسال للمريضات</button>` : ''}
            <button class="btn sm" data-edit="${o.id}">تعديل</button>
            <button class="btn sm" data-toggle="${o.id}">${o.active ? 'إيقاف' : 'تشغيل'}</button></div>
        </div>`; }).join('') : '<div class="empty">لا توجد عروض بعد</div>'}`;
    $('#of-new', el).onclick = () => offerForm();
    $$('[data-bd]', el).forEach((d) => {
      const i = boards.findIndex((x) => x.id === d.dataset.bd);
      const mv = (k) => { const x = boards.splice(i, 1)[0]; boards.splice(i + k, 0, x); saveBoards(); };
      $('[data-bup]', d).onclick = () => mv(-1); $('[data-bdn]', d).onclick = () => mv(1);
      $('[data-btg]', d).onclick = () => { boards[i].active = boards[i].active === false; saveBoards(); };
      $('[data-zoom]', d).onclick = () => modal(`<img class="bd-full" src="${esc(bdSrc(boards[i]))}" alt=""><div class="acts"><button class="btn" data-close>إغلاق</button></div>`);
    });
    $$('[data-edit]', el).forEach((b) => (b.onclick = () => offerForm(offers.find((o) => o.id === b.dataset.edit))));
    $$('[data-toggle]', el).forEach((b) => (b.onclick = () => guard(async () => { const o = offers.find((x) => x.id === b.dataset.toggle); await api.update('offers', o.id, { active: !o.active }); render(); })));
    $$('[data-send]', el).forEach((b) => (b.onclick = () => broadcastForm(offers.find((o) => o.id === b.dataset.send))));
  }
  function offerForm(o) {
    modal(`<h2>${o ? 'تعديل العرض' : 'عرض جديد'}</h2>
      <label class="f">اسم العرض</label><input class="in" id="of-t" value="${esc(o ? o.title : '')}" placeholder="ليزر كامل الجسم" maxlength="24">
      <label class="f">الخدمة (للحجز المباشر)</label><select class="in" id="of-s">${S.services.filter((s) => s.active).map((s) => `<option value="${s.id}" ${o && o.service_id === s.id ? 'selected' : ''}>${esc(s.name)} – ${money(s.price)}</option>`).join('')}</select>
      <div class="grid2"><div><label class="f">سعر العرض</label><input class="in" type="number" id="of-p" value="${o ? o.price : ''}"></div>
        <div><label class="f">السعر قبل العرض</label><input class="in" type="number" id="of-o" value="${o && o.old_price != null ? o.old_price : ''}"></div></div>
      <label class="f">ينتهي في</label><input class="in" type="date" id="of-e" value="${o ? o.ends_on : addDays(today(), 14)}">
      <label class="f">تفاصيل (اختياري)</label><textarea class="in" id="of-d">${esc(o ? o.details || '' : '')}</textarea>
      <div class="acts"><button class="btn pri" id="of-ok">حفظ</button><button class="btn" data-close>إلغاء</button></div>`,
    (m, close) => {
      const fillOld = () => { const s = svc($('#of-s', m).value); if (s) $('#of-o', m).value = s.price; };
      $('#of-s', m).onchange = fillOld; if (!o) fillOld();
      $('#of-ok', m).onclick = () => guard(async () => {
        const row = { title: $('#of-t', m).value.trim(), service_id: $('#of-s', m).value || null, price: Number($('#of-p', m).value), old_price: $('#of-o', m).value === '' ? null : Number($('#of-o', m).value), ends_on: $('#of-e', m).value, details: $('#of-d', m).value.trim() || null };
        if (!row.title || !row.price || !row.ends_on) return toast('اكتبي اسم العرض والسعر وتاريخ الانتهاء', true);
        if (o) await api.update('offers', o.id, row); else await api.insert('offers', row);
        close(); render();
      }, 'تم حفظ العرض');
    });
  }
  function broadcastForm(o) {
    modal(`<h2>📣 إرسال "${esc(o.title)}"</h2>
      <p class="muted">يوصل للمريضات على الواتساب مع زرين: "احجزي العرض" و"إيقاف العروض". كل رسالة عليها رسوم بسيطة من Meta.</p>
      <label class="f">لمن؟</label>
      <div class="menu-list">
        <label class="opt"><input type="radio" name="aud" value="all" checked> كل المريضات</label>
        <label class="opt"><input type="radio" name="aud" value="service"> اللي سوّوا: <select class="in" id="bc-svc" style="width:auto">${S.services.map((s) => `<option value="${s.id}" ${s.id === o.service_id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
        <label class="opt"><input type="radio" name="aud" value="inactive"> اللي ما زاروا من <input class="in" type="number" id="bc-days" value="60" style="width:80px"> يوم</label>
      </div>
      <p id="bc-count" class="count"></p>
      <div class="acts"><button class="btn acc" id="bc-ok">إرسال</button><button class="btn" data-close>إلغاء</button></div>`,
    (m, close) => {
      const body = () => ({ offer_id: o.id, audience: $('input[name="aud"]:checked', m).value, service_id: $('#bc-svc', m).value, days: Number($('#bc-days', m).value) || 60 });
      const count = async () => { try { const r = await api.fn('wa-broadcast', { ...body(), dry_run: true }); $('#bc-count', m).textContent = `سيصل إلى ${r.total} مريضة`; m.dataset.total = r.total; } catch (e) { $('#bc-count', m).textContent = errText(e); } };
      $$('input,select', m).forEach((i) => i.addEventListener('change', count)); count();
      $('#bc-ok', m).onclick = async () => {
        if (!Number(m.dataset.total)) return toast('لا توجد مريضات بهذا الاختيار', true);
        const n = m.dataset.total; const b = body();
        close();
        if (!(await ask('تأكيد الإرسال', `إرسال العرض إلى ${n} مريضة؟ لا يمكن التراجع بعد الإرسال.`, 'إرسال'))) return;
        guard(async () => { const r = await api.fn('wa-broadcast', b); toast(`تم الإرسال إلى ${r.sent} مريضة${r.failed ? ` (تعذر ${r.failed})` : ''}`); });
      };
    });
  }

  // ================================================================== PATIENTS
  async function pagePatients(el) {
    if (!$('#pt-list', el)) {
      el.innerHTML = `<div class="page-h"><h1>المريضات</h1><span class="sp"></span><button class="btn pri" id="pt-import">📇 استيراد الأسماء من الجوال</button></div><input class="in" id="pt-q" placeholder="بحث بالاسم أو الجوال" style="margin-bottom:12px"><div id="pt-list"></div>`;
      let t; $('#pt-q', el).oninput = () => { clearTimeout(t); t = setTimeout(() => pagePatients(el), 250); };
      $('#pt-import', el).onclick = () => importPhonebook(() => pagePatients(el));
    }
    const q = $('#pt-q', el).value;
    const search = { cols: ['name', 'wa_name', 'phone'], q: normPhone(q).length >= 4 ? normPhone(q).replace(/^966/, '') : q };
    const list = await api.rows('contacts', { order: ['created_at', false], limit: 500, search });
    const total = list.length < 500 ? list.length : await api.count('contacts', { search }).catch(() => list.length);
    $('#pt-list', el).innerHTML = list.length ? `<div class="pt-total"><b>${Number(total).toLocaleString('en-US')}</b> مريضة${q ? ' بهذا البحث' : ' مسجلة'}${total > list.length ? ` <span class="muted">· تظهر هنا آخر ${list.length}، والباقي كلهم موجودين: اكتبي الاسم أو الرقم في البحث</span>` : ''}</div><div class="plist">${list.map((c) => `<button class="prow" data-id="${c.id}"><span class="av">${esc(initials(c))}</span><span class="grow"><b>${esc(nameOf(c))}</b> <span class="muted ltr">${esc(phoneShow(c.phone))}</span></span><span class="chip src-${esc(c.source)}">${esc((SOURCES[c.source] || SOURCES.other)[1])} ${esc((SOURCES[c.source] || SOURCES.other)[0])}</span></button>`).join('')}</div>` : '<div class="empty">لا يوجد</div>';
    $$('.prow', el).forEach((r) => (r.onclick = () => (location.hash = 'patient/' + r.dataset.id)));
  }
  async function pagePatient(el, id) {
    const c = await api.one('contacts', id);
    if (!c) { el.innerHTML = '<div class="empty">غير موجود</div>'; return; }
    const appts = await api.rows('appointments', { eq: { contact_id: id }, order: ['starts_at', false] });
    const done = appts.filter((a) => a.status === 'done');
    el.innerHTML = `<div class="page-h"><button class="btn sm" id="pp-back">→ رجوع</button><h1>${esc(nameOf(c))}</h1><span class="sp"></span>
        <button class="btn wa" id="pp-chat">💬 المحادثة</button><button class="btn pri" id="pp-book">📅 حجز</button></div>
      <button class="btn pri pp-add" id="pp-sess">🧾 تسجيل جلسة: الخدمة والتاريخ والسعر</button>
      <div class="kpis"><div class="kpi"><div class="v">${done.length}</div><div class="l">جلسات</div></div><div class="kpi"><div class="v">${appts.filter((a) => a.status === 'no_show').length}</div><div class="l">ما حضرت</div></div>
        <div class="kpi"><div class="v">${money(done.reduce((s, a) => s + Number(a.price || 0), 0))}</div><div class="l">المدفوع</div></div></div>
      <div class="card"><div class="grid2"><div><label class="f">الاسم</label><input class="in" id="pp-name" value="${esc(c.name || '')}" placeholder="${esc(c.wa_name || '')}"></div>
        <div><label class="f">الجوال</label><input class="in ltr" value="${esc(phoneShow(c.phone))}" disabled style="width:100%"></div></div>
        <label class="f">ملاحظات (نوع البشرة، حساسية، أدوية…)</label><textarea class="in" id="pp-notes">${esc(c.notes || '')}</textarea>
        <label class="row muted" style="margin-top:8px"><input type="checkbox" id="pp-opt" ${c.opt_out ? 'checked' : ''}> لا ترسلي لها عروض</label>
        <div class="strike-box ${Number(c.strikes) >= Number(S.settings.max_strikes || 2) && Number(S.settings.max_strikes || 2) > 0 ? 'bad' : ''}">
          <span>⚠️ الإنذارات: <b>${Number(c.strikes || 0)}</b> من ${Number(S.settings.max_strikes || 2)} <span class="muted">(عدم حضور، أو إلغاء متأخر، أو إلغاء ثاني)</span></span>
          ${Number(c.strikes) ? '<button class="btn sm" id="pp-reset">تصفير</button>' : ''}</div>
        <label class="row muted"><input type="checkbox" id="pp-block" ${c.booking_blocked ? 'checked' : ''}> الحجز لها عن طريقي فقط (بدون حجز تلقائي)</label>
        <div class="acts"><button class="btn pri" id="pp-save">حفظ</button></div></div>
      <div class="card"><h3>الجلسات والمواعيد (${appts.length})</h3>${appts.length ? appts.map((a) => `<button class="pp-row" data-sess="${a.id}"><span class="pp-d">${esc(fShort.format(new Date(a.starts_at)))}${isLog(a) ? '' : ' ' + esc(t12(a.starts_at))}</span><span class="grow">${esc((svcOf(a) || {}).name || '')}</span><b>${a.price == null ? '—' : money(a.price)}</b><span class="chip st-${a.status}">${a.status === 'cancelled' && a.cancelled_by === 'postponed' ? 'مؤجل' : APPT[a.status]}</span><i>✏️</i></button>`).join('') : '<p class="muted">لا توجد</p>'}</div>`;
    $('#pp-back', el).onclick = () => history.back();
    const rs_ = $('#pp-reset', el); if (rs_) rs_.onclick = () => guard(async () => { await api.update('contacts', c.id, { strikes: 0 }); pagePatient(el, id); }, 'تم تصفير الإنذارات');
    $('#pp-chat', el).onclick = () => (location.hash = 'inbox/' + c.id);
    $('#pp-book', el).onclick = () => addAppt({ contact: c, day: today() });
    $('#pp-sess', el).onclick = () => sessionForm(c, null, () => pagePatient(el, id));
    $$('[data-sess]', el).forEach((b) => (b.onclick = () => sessionForm(c, appts.find((a) => a.id === b.dataset.sess), () => pagePatient(el, id))));
    $('#pp-save', el).onclick = () => guard(async () => { await api.update('contacts', c.id, { name: $('#pp-name', el).value.trim() || null, notes: $('#pp-notes', el).value.trim() || null, opt_out: $('#pp-opt', el).checked, booking_blocked: $('#pp-block', el).checked }); }, 'تم الحفظ');
  }

  // ---------- a session written by hand (service, date, price), or the price of an existing appointment ----------
  function sessionForm(c, a, after) {
    const log = !a || isLog(a);
    modal(`<h2>${a ? (log ? 'تعديل الجلسة' : 'تعديل الخدمة والسعر') : '🧾 تسجيل جلسة'}</h2>
      <p class="muted">${esc(nameOf(c))}</p>
      <label class="f">الخدمة اللي سوتها</label>
      <input class="in" id="ss-svc" list="ss-list" value="${esc(a ? (svcOf(a) || {}).name || '' : '')}" placeholder="اكتبيها أو اختاري من القائمة">
      <p class="muted ss-tip">✏️ تقدرين تمسحين الاسم وتكتبين الخدمة اللي صارت فعلاً.</p>
      <datalist id="ss-list">${S.services.filter((x) => x.active !== false).map((x) => `<option value="${esc(x.name)}">`).join('')}</datalist>
      <div class="grid2"><div><label class="f">تاريخ الإجراء</label><input type="date" class="in" id="ss-day" value="${a ? ymdOf(a.starts_at) : today()}" ${log ? '' : 'disabled'}></div>
        <div><label class="f">سعر الجلسة (ر.س)</label><input class="in ltr" id="ss-price" inputmode="decimal" value="${a && a.price != null ? Number(a.price) : ''}" placeholder="0"></div></div>
      ${a && !log && a.status !== 'done' ? '<label class="row muted" style="margin-top:8px"><input type="checkbox" id="ss-done" checked> تسجيلها حضرت ✅ (تدخل في دخل اليوم)</label>' : ''}
      <div class="acts">${a && log ? '<button class="btn bad" id="ss-del">حذف</button>' : ''}<button class="btn" data-close>إلغاء</button><button class="btn pri" id="ss-save">حفظ</button></div>`,
    (m, close) => {
      const sv = $('#ss-svc', m); if (!a) setTimeout(() => sv.focus(), 100);
      sv.onchange = () => { const x = S.services.find((y) => y.name === sv.value.trim()); const p = $('#ss-price', m); if (x && x.price != null && !p.value) p.value = Number(x.price); };
      $('#ss-save', m).onclick = () => guard(async () => {
        const raw = $('#ss-price', m).value.trim().replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(',', '.');
        const price = raw === '' ? null : Number(raw);
        if (price != null && !(price >= 0)) throw new Error('اكتبي السعر أرقام فقط');
        if (log) {
          const name = sv.value.trim(), day = $('#ss-day', m).value;
          if (!name) throw new Error('اكتبي الخدمة');
          if (!day) throw new Error('اختاري التاريخ');
          const x = S.services.find((y) => y.name === name);
          const row = { service_id: x ? x.id : null, starts_at: dayStart(day), ends_at: new Date(new Date(dayStart(day)).getTime() + 5 * 60000).toISOString(), status: 'done', price, notes: LOG + name };
          if (a) await api.update('appointments', a.id, row); else await api.insert('appointments', { ...row, contact_id: c.id });
        } else {
          const d = $('#ss-done', m); const name = sv.value.trim();
          if (!name) throw new Error('اكتبي الخدمة');
          const patch = { price, ...(d && d.checked ? { status: 'done' } : {}) };
          if (name !== ((svcOf(a) || {}).name || '')) { const x = S.services.find((y) => y.name === name); if (x) { patch.service_id = x.id; patch.notes = null; } else patch.notes = OVR + name; }
          await api.update('appointments', a.id, patch);
        }
        close(); if (after) after();
      }, 'تم الحفظ ✅');
      const del = $('#ss-del', m);
      if (del) del.onclick = async () => { if (!(await ask('حذف الجلسة', 'تنحذف هذه الجلسة من ملف المريضة ومن الدخل.', 'حذف'))) return; await guard(async () => { await api.remove('appointments', a.id); close(); if (after) after(); }, 'تم الحذف'); };
    });
  }

  // ---------- end of day: income per patient with her services, and the total ----------
  function dayIncome(day0) {
    modal(`<h2>💰 دخل اليوم</h2>
      <div class="row"><input type="date" class="in" id="di-day" value="${day0}" style="width:auto"><span class="muted" id="di-dn"></span></div>
      <div id="di-body"><div class="empty">…</div></div>
      <div class="acts"><button class="btn" id="di-month">📅 دخل الشهر</button><button class="btn" id="di-copy">📋 نسخ</button><button class="btn pri" data-close>تم</button></div>`,
    (m) => {
      let text = '';
      async function load() {
        const day = $('#di-day', m).value || day0;
        $('#di-dn', m).textContent = dayName(day);
        const rows = (await api.rows('appointments', { select: '*, contacts(id,name,wa_name,phone)', gte: { starts_at: dayStart(day) }, lt: { starts_at: dayStart(addDays(day, 1)) }, order: ['starts_at'] })).filter((a) => a.status === 'done');
        const by = new Map();
        rows.forEach((a) => { if (!by.has(a.contact_id)) by.set(a.contact_id, { c: a.contacts || {}, list: [] }); by.get(a.contact_id).list.push(a); });
        const sum = (l) => l.reduce((t, a) => t + Number(a.price || 0), 0);
        const total = sum(rows), noPrice = rows.filter((a) => a.price == null).length;
        $('#di-body', m).innerHTML = rows.length ? `<div class="di-tot"><div><b>${money(total)}</b><small>إجمالي الدخل</small></div><div><b>${by.size}</b><small>مريضة</small></div><div><b>${rows.length}</b><small>جلسة</small></div></div>
          ${noPrice ? `<p class="di-warn">⚠️ ${noPrice} جلسة بدون سعر، اضغطي عليها واكتبي السعر.</p>` : ''}
          ${[...by.values()].map((g) => `<div class="di-p"><div class="di-ph"><b>${esc(nameOf(g.c))}</b><b>${money(sum(g.list))}</b></div>${g.list.map((a) => `<button class="di-r" data-di="${a.id}"><span class="grow">${esc((svcOf(a) || {}).name || 'جلسة')}</span><span>${a.price == null ? '<em>بدون سعر</em>' : money(a.price)}</span></button>`).join('')}</div>`).join('')}`
          : '<div class="empty">ما فيه جلسات مسجلة "حضرت" في هذا اليوم.<br><span class="muted">سجّلي حضرت على الموعد، أو سجّلي الجلسة من ملف المريضة.</span></div>';
        text = `💰 دخل ${dayName(day)}\n` + [...by.values()].map((g) => `• ${nameOf(g.c)}: ${g.list.map((a) => `${(svcOf(a) || {}).name || 'جلسة'} ${a.price == null ? '؟' : Number(a.price)}`).join(' + ')} = ${money(sum(g.list))}`).join('\n') + `\nالإجمالي: ${money(total)} (${by.size} مريضة، ${rows.length} جلسة)`;
        $$('[data-di]', m).forEach((b) => (b.onclick = () => { const a = rows.find((x) => x.id === b.dataset.di); sessionForm(a.contacts || {}, a, load); }));
      }
      $('#di-day', m).onchange = load;
      $('#di-month', m).onclick = () => monthIncome(($('#di-day', m).value || day0).slice(0, 7));
      $('#di-copy', m).onclick = async () => { try { await navigator.clipboard.writeText(text); toast('تم النسخ'); } catch (_) { toast('ما قدرت أنسخ', true); } };
      load();
    });
  }

  // ---------- PDF: pages are drawn as HTML (Arabic shapes correctly), turned into images, then into an A4 file ----------
  const loadJs = (src, ok) => (ok() ? Promise.resolve() : new Promise((res, rej) => { const t = document.createElement('script'); t.src = src; t.onload = res; t.onerror = () => rej(new Error('تعذر تحميل أداة الطباعة، تأكدي من الإنترنت')); document.head.appendChild(t); }));
  async function makePdf(pages) {
    await loadJs('vendor/html2canvas.js', () => !!window.html2canvas); await loadJs('vendor/jspdf.js', () => !!window.jspdf);
    const pdf = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4', compress: true });
    const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight();
    const host = document.createElement('div'); host.style.cssText = 'position:fixed;left:-10000px;top:0;'; document.body.appendChild(host);
    try {
      for (let i = 0; i < pages.length; i++) {
        host.innerHTML = `<div class="pdf-page" dir="rtl">${pages[i]}<div class="pdf-foot">صفحة ${i + 1} من ${pages.length}</div></div>`;
        const cv = await window.html2canvas(host.firstChild, { scale: 2, backgroundColor: '#ffffff', logging: false });
        if (i) pdf.addPage();
        pdf.addImage(cv.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, W, H);
      }
    } finally { host.remove(); }
    return pdf.output('blob');
  }
  // browser: a normal download. Inside the Android app a page cannot save a file, so the file goes to the clinic's
  // private storage and opens through a short-lived link in the phone's browser, which downloads it.
  async function deliverPdf(blob, name) {
    let url = null;
    if (inApp() && api.savePdf) url = await api.savePdf(name, blob);
    if (url) { window.open(url, '_blank'); }
    else { const u = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove(); url = u; }
    modal(`<h2>✅ الملف جاهز</h2><p class="muted">${esc(name)}</p><p>إذا ما انفتح لحاله اضغطي الزر:</p>
      <div class="menu-list"><a class="btn pri" href="${esc(url)}" target="_blank" rel="noopener" download="${esc(name)}">📄 فتح الملف</a></div>
      <div class="acts"><button class="btn" data-close>إغلاق</button></div>`);
  }
  const pdfHead = (title, sub) => `<div class="pdf-head"><img src="clinic-logo.jpg" alt=""><div><h1>${esc(S.settings.clinic_name || 'العيادة')}</h1><h2>${esc(title)}</h2><p>${esc(sub)}</p></div></div>`;
  const chunk = (arr, n) => { const r = []; for (let i = 0; i < arr.length; i += n) r.push(arr.slice(i, i + n)); return r.length ? r : [[]]; };
  const stPrint = (a) => (a.status === 'cancelled' ? (a.cancelled_by === 'postponed' ? ['مؤجل', 'pp'] : ['ملغي', 'cx']) : a.status === 'booked' ? ['لم يتم الرد', 'nr'] : a.status === 'confirmed' ? ['مؤكد', 'cf'] : a.status === 'done' ? ['حضرت', 'dn'] : a.status === 'no_show' ? ['لم تحضر', 'ns'] : [APPT[a.status] || a.status, 'cf']);
  // the list can be printed without the phone numbers (to hang it up or pass it on)
  async function printDay(day) {
    const withPhone = await new Promise((res) => {
      modal(`<h2>🖨️ طباعة مواعيد اليوم</h2><p class="muted">اختاري شكل القائمة</p>
        <div class="acts" style="flex-direction:column;gap:10px"><button class="btn pri" id="pd-no">بدون رقم الجوال</button><button class="btn" id="pd-yes">مع رقم الجوال</button></div>`,
        (m, close) => {
          let done = false; const end = (v) => { if (done) return; done = true; res(v); };
          $('#pd-no', m).onclick = () => { end(false); close(); };
          $('#pd-yes', m).onclick = () => { end(true); close(); };
          $$('[data-close]', m).forEach((b) => b.addEventListener('click', () => end(null)));
          new MutationObserver((_, o) => { if (!m.isConnected) { o.disconnect(); end(null); } }).observe(document.body, { childList: true, subtree: true });
        });
    });
    if (withPhone === null) return;
    toast('جاري تجهيز الملف…');
    await guard(async () => {
      const rows = noLogs(await api.rows('appointments', { select: '*, contacts(id,name,wa_name,phone)', gte: { starts_at: dayStart(day) }, lt: { starts_at: dayStart(addDays(day, 1)) }, order: ['starts_at'] }));
      const n = (k) => rows.filter((a) => stPrint(a)[1] === k).length;
      const sum = `<div class="pdf-sum"><span>الكل <b>${rows.length}</b></span><span class="cf">مؤكد <b>${n('cf')}</b></span><span class="nr">لم يتم الرد <b>${n('nr')}</b></span><span class="cx">ملغي <b>${n('cx')}</b></span><span class="pp">مؤجل <b>${n('pp')}</b></span><span class="dn">حضرت <b>${n('dn')}</b></span><span class="ns">لم تحضر <b>${n('ns')}</b></span></div>`;
      const parts = chunk(rows, 22);
      const pages = parts.map((part, pi) => `${pdfHead('مواعيد اليوم', fDate.format(new Date(at(day, '12:00'))) + ' ' + day.slice(0, 4))}${pi ? '' : sum}
        <table class="pdf-t"><thead><tr><th>#</th><th>الوقت</th><th>الاسم</th>${withPhone ? '<th>الجوال</th>' : ''}<th>الخدمة</th><th>حالة الحجز</th></tr></thead><tbody>
        ${part.map((a, i) => { const [l, k] = stPrint(a); return `<tr class="${k}"><td>${pi * 22 + i + 1}</td><td class="nw">${esc(t12(a.starts_at))}</td><td><b>${esc(nameOf(a.contacts))}</b></td>${withPhone ? `<td class="nw"><span dir="ltr">${esc(phoneShow((a.contacts || {}).phone))}</span></td>` : ''}<td>${esc((svcOf(a) || {}).name || '')}</td><td><span class="pdf-st ${k}">${l}</span></td></tr>`; }).join('') || `<tr><td colspan="${withPhone ? 6 : 5}" class="pdf-empty">لا توجد مواعيد في هذا اليوم</td></tr>`}
        </tbody></table>`);
      await deliverPdf(await makePdf(pages), `appointments-${day}.pdf`);
    });
  }

  // ---------- income of a month: total, each day, each service ----------
  function monthIncome(ym0) {
    modal(`<h2>📅 الدخل الشهري</h2>
      <div class="row"><input type="month" class="in" id="mi-m" value="${ym0}" style="width:auto"></div>
      <div id="mi-body"><div class="empty">…</div></div>
      <div class="acts"><button class="btn" id="mi-pdf">🖨️ PDF</button><button class="btn pri" data-close>تم</button></div>`,
    (m) => {
      let data = null;
      const fMon = new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { timeZone: TZ, month: 'long', year: 'numeric' });
      async function load() {
        const ym = $('#mi-m', m).value || ym0; const first = ym + '-01';
        const [yy, mm] = ym.split('-').map(Number); const next = `${mm === 12 ? yy + 1 : yy}-${String(mm === 12 ? 1 : mm + 1).padStart(2, '0')}-01`;
        const rows = (await api.rows('appointments', { select: '*, contacts(id,name,wa_name,phone)', gte: { starts_at: dayStart(first) }, lt: { starts_at: dayStart(next) }, order: ['starts_at'], limit: 5000 })).filter((a) => a.status === 'done');
        const sum = (l) => l.reduce((t, a) => t + Number(a.price || 0), 0);
        const group = (key) => { const g = new Map(); rows.forEach((a) => { const k = key(a); if (!g.has(k)) g.set(k, []); g.get(k).push(a); }); return [...g]; };
        const days = group((a) => ymdOf(a.starts_at)), svcs = group((a) => (svcOf(a) || {}).name || 'جلسة').sort((x, y) => sum(y[1]) - sum(x[1]));
        const total = sum(rows), pts = new Set(rows.map((a) => a.contact_id)).size;
        data = { ym, label: fMon.format(new Date(at(first, '12:00'))), rows, days, svcs, total, pts, sum };
        $('#mi-body', m).innerHTML = rows.length ? `<div class="di-tot"><div><b>${money(total)}</b><small>دخل ${esc(data.label)}</small></div><div><b>${pts}</b><small>مريضة</small></div><div><b>${rows.length}</b><small>جلسة</small></div></div>
          <p class="muted" style="margin:0 0 8px">متوسط اليوم: <b>${money(Math.round(total / days.length))}</b> · أيام العمل: <b>${days.length}</b></p>
          <h3 class="mi-h">حسب اليوم</h3>${days.map(([d, l]) => `<button class="di-r mi-d" data-d="${d}"><span class="grow">${esc(fDate.format(new Date(at(d, '12:00'))))}</span><span>${l.length} جلسة</span><b>${money(sum(l))}</b></button>`).join('')}
          <h3 class="mi-h">حسب الخدمة</h3>${svcs.map(([k, l]) => `<div class="di-r"><span class="grow">${esc(k)}</span><span>${l.length}</span><b>${money(sum(l))}</b></div>`).join('')}`
          : '<div class="empty">ما فيه جلسات مسجلة "حضرت" في هذا الشهر.</div>';
        $$('.mi-d', m).forEach((b) => (b.onclick = () => dayIncome(b.dataset.d)));
      }
      $('#mi-m', m).onchange = load;
      $('#mi-pdf', m).onclick = () => guard(async () => {
        if (!data || !data.rows.length) throw new Error('ما فيه بيانات للطباعة');
        toast('جاري تجهيز الملف…');
        const d = data, head = pdfHead('الدخل الشهري', d.label);
        const top = `<div class="pdf-sum"><span class="dn">إجمالي الدخل <b>${money(d.total)}</b></span><span>الجلسات <b>${d.rows.length}</b></span><span>المريضات <b>${d.pts}</b></span><span>أيام العمل <b>${d.days.length}</b></span></div>`;
        const tDays = (part) => `<table class="pdf-t"><thead><tr><th>اليوم</th><th>عدد الجلسات</th><th>الدخل</th></tr></thead><tbody>${part.map(([x, l]) => `<tr><td>${esc(fDate.format(new Date(at(x, '12:00'))))}</td><td>${l.length}</td><td><b>${money(d.sum(l))}</b></td></tr>`).join('')}</tbody></table>`;
        const tSvc = `<h3 class="pdf-h3">حسب الخدمة</h3><table class="pdf-t"><thead><tr><th>الخدمة</th><th>عدد الجلسات</th><th>الدخل</th></tr></thead><tbody>${d.svcs.slice(0, 24).map(([k, l]) => `<tr><td>${esc(k)}</td><td>${l.length}</td><td><b>${money(d.sum(l))}</b></td></tr>`).join('')}</tbody></table>`;
        const pages = chunk(d.days, 24).map((part, i) => head + (i ? '' : top) + tDays(part)); pages.push(head + tSvc);
        await deliverPdf(await makePdf(pages), `income-${d.ym}.pdf`);
      });
      load();
    });
  }

  // ================================================================== REPORTS
  async function pageReports(el) {
    const t = today();
    const first = t.slice(0, 8) + '01'; const lastEnd = addDays(first, -1);
    const ranges = { week: [addDays(t, -6), t], month: [first, t], last: [lastEnd.slice(0, 8) + '01', lastEnd] };
    const [from, to] = ranges[S.report];
    const [r0, b0] = await Promise.all([api.rpc('report_summary', { p_from: from, p_to: to }), api.rpc('report_booking', { p_from: from, p_to: to })]);
    const r = r0 || {}, b = b0 || {};
    const total = (b.bot || 0) + (b.manual || 0);
    const bars = (obj, lab) => { const e = Object.entries(obj || {}).sort((x, y) => y[1] - x[1]); const max = Math.max(1, ...e.map((x) => x[1])); return e.length ? `<div class="bars">${e.map(([k, v]) => `<div class="b"><span>${esc(lab(k))}</span><div class="track"><div class="fill" style="width:${(v / max) * 100}%"></div></div><b>${v}</b></div>`).join('')}</div>` : '<p class="muted">لا توجد بيانات</p>'; };
    el.innerHTML = `<div class="page-h"><h1>التقارير</h1><span class="sp"></span><button class="btn pri" id="rp-inc">💰 دخل اليوم</button><button class="btn pri" id="rp-month">📅 الدخل الشهري</button><button class="btn" id="rp-pdf">🖨️ مواعيد اليوم PDF</button><div class="tabs" id="rp">${[['week', 'آخر 7 أيام'], ['month', 'هذا الشهر'], ['last', 'الشهر الماضي']].map(([k, l]) => `<button data-p="${k}" class="${S.report === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div class="kpis">
        <div class="kpi hl"><div class="v">${b.bot || 0}</div><div class="l">حجز تلقائي من الواتساب${total ? ` (${Math.round(((b.bot || 0) / total) * 100)}%)` : ''}</div></div>
        <div class="kpi"><div class="v">${total}</div><div class="l">كل المواعيد</div></div>
        <div class="kpi"><div class="v">${r.done || 0}</div><div class="l">جلسات تمت</div></div>
        <div class="kpi"><div class="v">${r.no_show || 0}</div><div class="l">ما حضرت</div></div>
        <div class="kpi"><div class="v">${money(r.revenue)}</div><div class="l">الإيراد</div></div>
        <div class="kpi"><div class="v">${r.new_contacts || 0}</div><div class="l">مريضات جدد</div></div>
      </div>
      <div class="grid2" style="gap:12px">
        <div class="card"><h3>من وين جاءت المريضات الجدد</h3>${bars(r.by_source, (k) => (SOURCES[k] || SOURCES.other)[0])}</div>
        <div class="card" style="margin-top:0"><h3>الحجوزات من العروض</h3>${bars(b.by_offer, (k) => k)}</div>
        <div class="card" style="margin-top:0"><h3>المواعيد حسب الخدمة</h3>${bars(r.by_service, (k) => k)}</div>
      </div>`;
    $$('#rp button', el).forEach((x) => (x.onclick = () => { S.report = x.dataset.p; render(); }));
    $('#rp-inc', el).onclick = () => dayIncome(today());
    $('#rp-month', el).onclick = () => monthIncome(today().slice(0, 7));
    $('#rp-pdf', el).onclick = () => printDay(S.day || today());
  }

  // ================================================================== LINKS
  const waLink = (num, text) => `https://wa.me/${normPhone(num)}?text=${encodeURIComponent(text)}`;
  const qrSvg = (text) => { try { const q = window.qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ cellSize: 3, margin: 2, scalable: true }); } catch (_) { return ''; } };
  async function pageLinks(el) {
    const num = S.settings.wa_number || '';
    el.innerHTML = `<div class="page-h"><h1>روابط الواتساب</h1></div>
      <div class="card"><p class="muted" style="margin:0">ضعي كل رابط في مكانه (بايو الانستغرام، ملف السناب، إعلانات تيك توك، قوقل ماب). المريضة تضغطه فتفتح محادثة الواتساب وتبدأ الحجز التلقائي، ويعرف التطبيق من أي منصة جاءت.</p>
      ${num ? '' : '<p style="color:var(--bad)">أضيفي رقم واتساب العيادة من <a href="#admin">الإعدادات</a>.</p>'}</div>
      ${S.links.map((l) => { const url = num ? waLink(num, l.prefill) : ''; return `<div class="card link-card"><div><h3>${esc((SOURCES[l.source] || SOURCES.other)[1])} ${esc(l.label)}</h3>
        ${url ? `<div class="url">${esc(url)}</div><div class="row" style="margin-top:8px"><button class="btn sm pri" data-copy="${esc(url)}">نسخ الرابط</button><a class="btn sm" href="${esc(url)}" target="_blank" rel="noopener">تجربة</a></div>` : ''}</div>
        <div class="qr">${url ? qrSvg(url) : ''}</div></div>`; }).join('')}`;
    $$('[data-copy]', el).forEach((b) => (b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.copy); toast('تم نسخ الرابط'); } catch (_) { toast('انسخي الرابط من الأعلى', true); } }));
  }

  // ================================================================== SETTINGS
  async function pageAdmin(el) {
    await loadRef();
    const st = S.settings;
    const blocks = await api.rows('blocks', { gte: { ends_at: new Date().toISOString() }, order: ['starts_at'] });
    const hourRow = (h) => `<div class="hrow" data-dow="${h.dow}"><label class="row day"><input type="checkbox" data-k="active" ${h.active ? 'checked' : ''}> <b>${DAYS[h.dow]}</b></label>
      <span class="row"><input class="in" type="time" data-k="open1" value="${esc(h.open1 || '')}"> – <input class="in" type="time" data-k="close1" value="${esc(h.close1 || '')}"></span>
      <span class="row muted">فترة ثانية: <input class="in" type="time" data-k="open2" value="${esc(h.open2 || '')}"> – <input class="in" type="time" data-k="close2" value="${esc(h.close2 || '')}"></span></div>`;
    if (!isAdmin()) { el.innerHTML = '<div class="empty">الإعدادات للمدير فقط</div>'; return; }
    const staff = await api.rows('staff', { order: ['created_at'] });
    const admins = staff.filter((u) => u.role === 'admin' && u.active);
    const pm = permMap();
    const permLine = (u) => u.role === 'admin' ? '<div class="u-perms"><span class="pchip all">👑 كل الصلاحيات + الإعدادات والمستخدمين</span></div>'
      : `<div class="u-perms">${PERMS.map(([k, l]) => `<button class="pchip ${(pm[u.id] || {})[k] === false ? 'off' : 'on'}" data-perm="${k}" aria-pressed="${(pm[u.id] || {})[k] !== false}">${(pm[u.id] || {})[k] === false ? '✕' : '✓'} ${l}</button>`).join('')}</div>`;
    el.innerHTML = `<div class="page-h"><h1>الإعدادات</h1></div>
      <div class="card users"><h3>👥 المستخدمين</h3>
        <div class="adm-banner"><span class="crown">👑</span><span class="grow">المدير: <b>${admins.map((u) => esc(u.name)).join('، ') || '—'}</b><br><small>المدير هو الوحيد اللي يضيف المستخدمين، ويحدد صلاحياتهم، ويغيّر الإعدادات.</small></span></div>
        <p class="muted">اضغط على أي صلاحية تحت اسم المستخدم عشان تفتحها ✓ أو تقفلها ✕. الصفحة المقفولة ما تطلع له أبداً.</p>
        <div class="u-list">${staff.map((u) => `<div class="u-row ${u.active ? '' : 'off'} ${u.role === 'admin' ? 'is-admin' : ''}" data-uid="${u.id}"><div class="u-top">
          <span class="av">${esc((u.name || '؟').trim()[0])}</span>
          <span class="grow"><b>${esc(u.name)}</b>${u.role === 'admin' ? ' <span class="chip adm">👑 المدير</span>' : ''}${u.id === S.me.id ? ' <span class="chip">أنت</span>' : ''}<br><span class="muted ltr">${esc(u.username || '')}</span></span>
          <select class="in mini" data-role ${u.id === S.me.id ? 'disabled' : ''}>${Object.entries(ROLES).map(([k, l]) => `<option value="${k}" ${u.role === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <button class="btn sm" data-pw title="تغيير كلمة المرور">🔑</button>
          ${u.id === S.me.id ? '' : `<button class="btn sm ${u.active ? 'bad' : 'ok'}" data-act>${u.active ? 'إيقاف' : 'تفعيل'}</button>`}</div>${permLine(u)}</div>`).join('')}</div>
        <div class="acts"><button class="btn pri" id="u-add">＋ إضافة مستخدم</button></div></div>
      <div class="card"><h3>🤖 الرد التلقائي في الواتساب</h3>
        <label class="row"><input type="checkbox" id="st-bot" ${st.bot_enabled !== 'false' ? 'checked' : ''}> الحجز والرد التلقائي يعمل</label>
        <label class="f">رسالة الترحيب (مريضة جديدة)</label><textarea class="in" id="st-welcome" rows="4">${esc(st.welcome || '')}</textarea>
        <label class="f">الترحيب بالمريضة المسجلة · اكتبي {name} مكان اسمها</label><textarea class="in" id="st-wback" rows="4">${esc(st.welcome_back || '')}</textarea>
        <label class="f">ملاحظة تظهر للمريضة عند بداية الحجز</label><textarea class="in" id="st-bnote" rows="2" placeholder="ℹ️ مواعيد مندوبي الشركات الطبية (Medical Rep) تؤخذ عن طريق المنسقة حصراً، وأي حجز لهم من هنا يعتبر ملغياً.">${esc(st.booking_note || '')}</textarea>
        <label class="f">رسالة طلب التقييم (زر ⭐ في الموعد)</label><textarea class="in" id="st-review" rows="4" placeholder="${esc(REVIEW_TEXT)}">${esc(st.review_text || '')}</textarea>
        <label class="f">سطر أوقات الدوام تحت الترحيب</label><input class="in" id="st-whours" value="${esc(st.welcome_hours || '')}">
        <label class="row"><input type="checkbox" id="st-wlogo" ${st.welcome_logo ? 'checked' : ''}> شعار العيادة فوق رسالة الترحيب</label>
        <div class="grid2"><div><label class="f">اسم العيادة</label><input class="in" id="st-name" value="${esc(st.clinic_name || '')}"></div>
          <div><label class="f">رقم واتساب العيادة</label><input class="in ltr" id="st-wa" value="${esc(phoneShow(st.wa_number || ''))}" style="width:100%" placeholder="05xxxxxxxx"></div>
          <div><label class="f">العنوان</label><input class="in" id="st-addr" value="${esc(st.address || '')}"></div>
          <div><label class="f">رابط الموقع (قوقل ماب)</label><input class="in ltr" id="st-loc" value="${esc(st.location_url || '')}" style="width:100%"></div>
          <div><label class="f">أقل وقت قبل الحجز (دقيقة)</label><input class="in" type="number" id="st-lead" value="${esc(st.lead_minutes || '60')}"></div>
          <div><label class="f">الحجز متاح لكم يوم قدّام</label><input class="in" type="number" id="st-ahead" value="${esc(st.days_ahead || '14')}"></div></div>
        <div class="acts"><button class="btn pri" id="st-save">حفظ</button></div></div>
      <div class="card"><h3>🧠 قواعد الحجز</h3>
        <div class="grid2">
          <div><label class="f">المواعيد تبدأ كل</label><select class="in" id="rl-step">${[5, 10, 15, 20, 30, 60].map((n) => `<option value="${n}" ${Number(st.slot_step || 30) === n ? 'selected' : ''}>${n} دقائق</option>`).join('')}</select></div>
          <div><label class="f">سعر الكشفية (ر.س)</label><input class="in" type="number" id="rl-fee" value="${esc(st.consult_fee || '')}" placeholder="مثلاً 150"></div>
        </div>
        <label class="f">ملاحظة الكشفية (تظهر للمريضة مع الأسعار)</label><input class="in" id="rl-note" value="${esc(st.consult_note || '')}">
        <label class="f">ملاحظة تحت قائمة الأسعار</label><input class="in" id="rl-pnote" value="${esc(st.price_note || 'ℹ️ الأسعار متغيرة حسب العروض المتاحة، ويمكنكم الاطلاع على العروض والأسعار من خانة العروض 🔥')}">
        <label class="row opt-line"><span><b>الأوقات المعروضة للمريضة:</b> تشوف <select class="in mini" id="rl-opts">${[[0, 'كل الأوقات'], [2, 'وقتين'], [3, '3 أوقات'], [4, '4 أوقات'], [5, '5 أوقات']].map(([v, l]) => `<option value="${v}" ${Number(st.max_options || 0) === v ? 'selected' : ''}>${l}</option>`).join('')}</select> فقط باليوم، بين كل وقت والثاني <select class="in mini" id="rl-gap">${[20, 30, 40, 60].map((v) => `<option value="${v}" ${Number(st.option_gap || 30) === v ? 'selected' : ''}>${v} دقيقة</option>`).join('')}</select>، وتكون جنب المواعيد المحجوزة عشان يومك يبقى متقارب</span></label>
        <label class="row opt-line"><span><b>التذكير:</b> رسالة التذكير تنرسل قبل الموعد بـ <select class="in mini" id="rl-rem">${[12, 24, 48].map((v) => `<option value="${v}" ${Number(st.reminder_hours || 24) === v ? 'selected' : ''}>${v} ساعة</option>`).join('')}</select></span></label>
        <label class="row opt-line"><input type="checkbox" id="rl-smart" ${st.smart_fill === 'true' ? 'checked' : ''}> <span><b>التعبئة الذكية:</b> الواتساب يعرض أول شي الأيام اللي فيها مواعيد، والأوقات اللي جنبها، ويفتح يوم جديد بس لما يقرب يمتلي (أقل من <input class="in mini" type="number" id="rl-fill" value="${esc(st.fill_threshold || '6')}"> وقت فاضي)</span></label>
        <div class="opt-line phases"><b>🗓️ مراحل تعبئة الأيام:</b> <span class="muted">الواتساب يعرض أيام المرحلة ١ أول. وإذا امتلت بنسبة <input class="in mini" type="number" id="rl-pct" min="10" max="100" value="${esc(st.phase_pct || '90')}">٪ في نفس الأسبوع يفتح أيام المرحلة ٢، وبعدها ٣. الحجز اليدوي من التطبيق مفتوح دائماً.</span>
          <div class="ph-grid">${[6, 0, 1, 2, 3, 4, 5].filter((d) => (S.hours.find((h) => h.dow === d) || {}).active).map((d) => { const cur = String((() => { try { return (JSON.parse(st.day_phases || '{}') || {})[d]; } catch (_) { return 1; } })() ?? 1); return `<label class="ph-d p${cur}"><span>${DAYS[d]}</span><select class="in" data-ph="${d}">${[['1', 'المرحلة ١'], ['2', 'المرحلة ٢'], ['3', 'المرحلة ٣'], ['0', 'لا يُعرض']].map(([v, l]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`; }).join('')}</div></div>
        <label class="row opt-line"><input type="checkbox" id="rl-wait" ${st.waitlist_enabled !== 'false' ? 'checked' : ''}> <span><b>قائمة الانتظار:</b> المريضة تقدر تضغط "أبغى وقت أقرب"، وأول ما ينلغى موعد يوصلها الوقت تلقائياً</span></label>
        <label class="row opt-line"><span><b>تحرير المواعيد غير المؤكدة:</b> إذا ما أكّدت المريضة، يتحرر موعدها قبله بـ <select class="in mini" id="rl-rel">${[[0, 'لا (متوقف)'], [2, 'ساعتين'], [3, '3 ساعات'], [4, '4 ساعات'], [6, '6 ساعات'], [12, '12 ساعة']].map(([v, l]) => `<option value="${v}" ${Number(st.release_hours || 0) === v ? 'selected' : ''}>${l}</option>`).join('')}</select> ويروح لقائمة الانتظار</span></label>
        <label class="row opt-line"><span><b>الإنذارات:</b> الإلغاء قبل الموعد بأقل من <input class="in mini" type="number" id="rl-late" value="${esc(st.late_cancel_hours || '2')}"> ساعة، أو الإلغاء الثاني، أو عدم الحضور = إنذار. بعد <input class="in mini" type="number" id="rl-max" value="${esc(st.max_strikes || '2')}"> إنذار ما تقدر تحجز تلقائياً، وتتحول لك (0 = متوقف)</span></label>
        <div class="acts"><button class="btn pri" id="rl-save">حفظ القواعد</button></div></div>
      <div class="card"><h3>🕐 أوقات الدوام</h3><div id="st-hours">${S.hours.map(hourRow).join('')}</div><div class="acts"><button class="btn pri" id="st-hsave">حفظ الأوقات</button></div></div>
      <div class="card"><h3>🌿 إجازة أو إغلاق</h3>
        ${blocks.map((b) => `<div class="row" style="padding:4px 0"><span class="grow">${esc(fShort.format(new Date(b.starts_at)))} ← ${esc(fShort.format(new Date(new Date(b.ends_at).getTime() - 1)))} ${b.reason ? '· ' + esc(b.reason) : ''}</span><button class="icon-btn" data-bdel="${b.id}" aria-label="حذف">🗑</button></div>`).join('') || '<p class="muted">لا توجد إجازات قادمة</p>'}
        <div class="row" style="margin-top:8px">من <input class="in" type="date" id="bl-f" value="${today()}" style="width:auto"> إلى <input class="in" type="date" id="bl-t" value="${today()}" style="width:auto"><input class="in grow" id="bl-r" placeholder="السبب (اختياري)"><button class="btn" id="bl-add">إضافة إجازة</button></div>
        <p class="muted">خلال الإجازة لا تظهر أي أوقات للحجز في الواتساب.</p></div>
      <div class="card"><h3>💆‍♀️ الخدمات</h3><div class="tbl-wrap"><table class="t"><thead><tr><th>الترتيب</th><th>الخدمة</th><th>المدة (د)</th><th>السعر</th><th>نوع السعر</th><th>تعليمات بعد الجلسة</th><th>متاحة</th></tr></thead><tbody>
        ${S.services.map((s) => `<tr data-s="${s.id}"><td class="ord"><button class="r-btn" data-up="${s.id}" aria-label="فوق" ${S.services[0] === s ? 'disabled' : ''}>▲</button><button class="r-btn" data-dn="${s.id}" aria-label="تحت" ${S.services[S.services.length - 1] === s ? 'disabled' : ''}>▼</button></td><td><input class="in" data-k="name" value="${esc(s.name)}" maxlength="24"></td><td><input class="in" type="number" data-k="duration_min" value="${s.duration_min}" style="width:75px"></td>
          <td><input class="in" type="number" data-k="price" value="${s.price}" style="width:90px"></td>
          <td><select class="in" data-k="price_mode" style="width:auto">${[['fixed', 'ثابت'], ['from', 'يبدأ من'], ['after', 'بعد الكشف']].map(([v, l]) => `<option value="${v}" ${(s.price_mode || 'fixed') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td><td><input class="in" data-k="aftercare" value="${esc(s.aftercare || '')}"></td><td><input type="checkbox" data-k="active" ${s.active ? 'checked' : ''}></td></tr>`).join('')}</tbody></table></div>
        <button class="btn sm" id="sv-add" style="margin-top:8px">＋ خدمة</button></div>
      <div class="card"><h3>💬 ردودي الجاهزة</h3>${S.quick.map((q) => `<div class="row" style="margin-bottom:6px;align-items:flex-start"><input class="in" style="width:130px" value="${esc(q.title)}" data-qt="${q.id}"><textarea class="in grow" rows="2" data-qb="${q.id}">${esc(q.body)}</textarea><button class="icon-btn" data-qd="${q.id}" aria-label="حذف">🗑</button></div>`).join('')}
        <button class="btn sm" id="qr-add">＋ رد جاهز</button></div>`;
    $('#u-add', el).onclick = () => modal(`<h2>＋ مستخدم جديد</h2>
        <label class="f">الاسم</label><input class="in" id="nu-name" placeholder="مثلاً: سارة الاستقبال">
        <label class="f">اسم المستخدم (حروف إنجليزية أو أرقام)</label><input class="in ltr" id="nu-user" placeholder="sara" autocapitalize="off" style="width:100%">
        <label class="f">كلمة المرور (6 أحرف أو أكثر)</label><input class="in ltr" id="nu-pass" type="text" style="width:100%">
        <label class="f">الصلاحية</label><select class="in" id="nu-role">${Object.entries(ROLES).map(([k, l]) => `<option value="${k}" ${k === 'reception' ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <div id="nu-perms"><label class="f">الصفحات اللي يقدر يفتحها</label><div class="u-perms">${PERMS.map(([k, l]) => `<label class="pchip on"><input type="checkbox" data-np="${k}" checked> ${l}</label>`).join('')}</div></div>
        <div class="acts"><button class="btn pri" id="nu-ok">إضافة</button><button class="btn" data-close>إلغاء</button></div>`, (m, close) => {
      const roleSel = $('#nu-role', m); roleSel.onchange = () => { $('#nu-perms', m).hidden = roleSel.value === 'admin'; };
      $$('[data-np]', m).forEach((c) => (c.onchange = () => c.parentElement.classList.toggle('on', c.checked)));
      $('#nu-ok', m).onclick = () => guard(async () => {
        const username = $('#nu-user', m).value.trim().toLowerCase();
        if (!$('#nu-name', m).value.trim()) return toast('اكتبي الاسم', true);
        if (!/^[a-z0-9._-]{3,30}$/.test(username)) return toast('اسم المستخدم: 3 حروف إنجليزية أو أرقام على الأقل، بدون مسافات', true);
        if ($('#nu-pass', m).value.length < 6) return toast('كلمة المرور 6 أحرف على الأقل', true);
        const off = $$('[data-np]', m).filter((c) => !c.checked).map((c) => c.dataset.np);
        if (roleSel.value !== 'admin' && off.length === PERMS.length) return toast('اختر صفحة وحدة على الأقل', true);
        const res = await api.fn('staff-admin', { action: 'create', name: $('#nu-name', m).value.trim(), username, password: $('#nu-pass', m).value, role: roleSel.value });
        if (off.length && roleSel.value !== 'admin' && res && res.id) {
          const all = permMap(); all[res.id] = Object.fromEntries(off.map((k) => [k, false]));
          await api.upsert('settings', { key: 'staff_perms', value: JSON.stringify(all) }, 'key'); S.settings.staff_perms = JSON.stringify(all);
        }
        close(); toast(`تمت الإضافة ✅ يدخل باسم: ${username}`); pageAdmin(el);
      });
    });
    $$('.u-row', el).forEach((row) => {
      const id = row.dataset.uid; const u = staff.find((x) => x.id === id);
      const sel = $('[data-role]', row); if (sel) sel.onchange = async () => {
        if (sel.value === 'admin' && !(await ask('👑 تعيين مدير', `${u.name} بيصير مدير ويقدر يضيف مستخدمين ويغيّر صلاحياتهم والإعدادات. متأكد؟`))) { sel.value = u.role; return; }
        guard(async () => { await api.update('staff', id, { role: sel.value }); pageAdmin(el); }, sel.value === 'admin' ? `صار ${u.name} مدير 👑` : 'تم تغيير الصلاحية');
      };
      $$('[data-perm]', row).forEach((b) => (b.onclick = () => guard(async () => {
        const all = permMap(); const mine = { ...(all[id] || {}) }; const k = b.dataset.perm;
        if (mine[k] === false) delete mine[k]; else mine[k] = false;
        if (PERMS.every(([p]) => mine[p] === false)) return toast('لازم تبقى صفحة وحدة على الأقل مفتوحة', true);
        all[id] = mine; await api.upsert('settings', { key: 'staff_perms', value: JSON.stringify(all) }, 'key');
        S.settings.staff_perms = JSON.stringify(all); pageAdmin(el);
      }, 'تم حفظ الصلاحيات ✅')));
      const act = $('[data-act]', row); if (act) act.onclick = () => guard(async () => { await api.fn('staff-admin', { action: 'active', id, active: !u.active }); pageAdmin(el); }, u.active ? 'تم إيقاف المستخدم' : 'تم التفعيل');
      $('[data-pw]', row).onclick = () => modal(`<h2>🔑 كلمة مرور جديدة لـ ${esc(u.name)}</h2><input class="in ltr" id="pw-new" type="text" style="width:100%" placeholder="6 أحرف أو أكثر">
          <div class="acts"><button class="btn pri" id="pw-ok">حفظ</button><button class="btn" data-close>إلغاء</button></div>`, (m, close) => {
        $('#pw-ok', m).onclick = () => guard(async () => {
          if ($('#pw-new', m).value.length < 6) return toast('كلمة المرور 6 أحرف على الأقل', true);
          await api.fn('staff-admin', { action: 'password', id, password: $('#pw-new', m).value }); close(); toast('تم تغيير كلمة المرور ✅');
        });
      });
    });
    $('#rl-save', el).onclick = () => guard(async () => {
      const rows = { slot_step: $('#rl-step', el).value, consult_fee: String(Number($('#rl-fee', el).value) || ''), consult_note: $('#rl-note', el).value.trim(),
        day_phases: JSON.stringify(Object.fromEntries($$('[data-ph]', el).map((x) => [x.dataset.ph, Number(x.value)]))), phase_pct: String(Math.min(100, Math.max(10, Number($('#rl-pct', el).value) || 90))),
        smart_fill: $('#rl-smart', el).checked ? 'true' : 'false', fill_threshold: String(Number($('#rl-fill', el).value) || 6), waitlist_enabled: $('#rl-wait', el).checked ? 'true' : 'false',
        price_note: $('#rl-pnote', el).value.trim(), max_options: $('#rl-opts', el).value, option_gap: $('#rl-gap', el).value, reminder_hours: $('#rl-rem', el).value,
        release_hours: $('#rl-rel', el).value, late_cancel_hours: String(Number($('#rl-late', el).value) || 0), max_strikes: String(Math.max(0, Number($('#rl-max', el).value) || 0)) };
      if (rows.consult_fee === '0') rows.consult_fee = '';
      for (const [key, value] of Object.entries(rows)) await api.upsert('settings', { key, value }, 'key');
      await loadRef();
    }, 'تم حفظ القواعد');
    $$('[data-ph]', el).forEach((x) => (x.onchange = () => { x.parentElement.className = 'ph-d p' + x.value; }));
    $('#st-save', el).onclick = () => guard(async () => {
      const rows = { bot_enabled: $('#st-bot', el).checked ? 'true' : 'false', welcome: $('#st-welcome', el).value.trim(), welcome_back: $('#st-wback', el).value.trim(), welcome_hours: $('#st-whours', el).value.trim(), booking_note: $('#st-bnote', el).value.trim(), review_text: $('#st-review', el).value.trim(), welcome_logo: $('#st-wlogo', el).checked ? LOGO_URL : '', clinic_name: $('#st-name', el).value.trim(), wa_number: normPhone($('#st-wa', el).value),
        address: $('#st-addr', el).value.trim(), location_url: $('#st-loc', el).value.trim(), lead_minutes: String(Number($('#st-lead', el).value) || 0), days_ahead: String(Number($('#st-ahead', el).value) || 14) };
      for (const [key, value] of Object.entries(rows)) await api.upsert('settings', { key, value }, 'key');
      await loadRef(); lastPage = null; render();
    }, 'تم الحفظ');
    $('#st-hsave', el).onclick = async () => {
      const rows = [];
      for (const r of $$('.hrow', el)) {
        const v = (k) => $(`[data-k="${k}"]`, r).value || null;
        const row = { dow: Number(r.dataset.dow), active: $('[data-k="active"]', r).checked, open1: v('open1') || '16:00', close1: v('close1') || '22:00', open2: v('open2'), close2: v('close2') };
        if (row.active && row.close1 <= row.open1) return toast(`وقت الإغلاق يوم ${DAYS[row.dow]} يجب أن يكون بعد الفتح`, true);
        if ((row.open2 && !row.close2) || (!row.open2 && row.close2)) return toast(`أكملي الفترة الثانية يوم ${DAYS[row.dow]} أو امسحيها`, true);
        rows.push(row);
      }
      await guard(async () => { for (const row of rows) await api.upsert('work_hours', row, 'dow'); await loadRef(); }, 'تم حفظ أوقات الدوام');
    };
    $('#bl-add', el).onclick = () => guard(async () => {
      const f = $('#bl-f', el).value, t = $('#bl-t', el).value;
      if (!f || !t || t < f) return toast('تحققي من التاريخين', true);
      await api.insert('blocks', { starts_at: dayStart(f), ends_at: dayStart(addDays(t, 1)), reason: $('#bl-r', el).value.trim() || null });
      pageAdmin(el);
    }, 'تمت إضافة الإجازة');
    $$('[data-bdel]', el).forEach((b) => (b.onclick = () => guard(async () => { await api.remove('blocks', b.dataset.bdel); pageAdmin(el); })));
    $$('tr[data-s] [data-k]', el).forEach((i) => (i.onchange = () => {
      const k = i.dataset.k; let v = i.type === 'checkbox' ? i.checked : i.value.trim();
      if (['duration_min', 'price'].includes(k)) v = Number(v) || 0;
      if (k === 'aftercare' && v === '') v = null;
      guard(() => api.update('services', i.closest('tr').dataset.s, { [k]: v }).then(loadRef), 'تم');
    }));
    const moveSvc = (id, d) => guard(async () => {
      const ids = S.services.map((x) => x.id); const i = ids.indexOf(id), j = i + d;
      if (i < 0 || j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      await api.upsert('settings', { key: 'service_order', value: JSON.stringify(ids) }, 'key');
      await loadRef(); pageAdmin(el);
    });
    $$('[data-up]', el).forEach((b) => (b.onclick = () => moveSvc(b.dataset.up, -1)));
    $$('[data-dn]', el).forEach((b) => (b.onclick = () => moveSvc(b.dataset.dn, 1)));
    $('#sv-add', el).onclick = () => guard(async () => { await api.insert('services', { name: 'خدمة جديدة', category: 'عام', duration_min: 30, price: 0, active: true }); pageAdmin(el); });
    $$('[data-qt]', el).forEach((i) => (i.onchange = () => guard(() => api.update('quick_replies', i.dataset.qt, { title: i.value.trim() }).then(loadRef), 'تم')));
    $$('[data-qb]', el).forEach((i) => (i.onchange = () => guard(() => api.update('quick_replies', i.dataset.qb, { body: i.value.trim() }).then(loadRef), 'تم')));
    $$('[data-qd]', el).forEach((i) => (i.onclick = () => guard(async () => { await api.remove('quick_replies', i.dataset.qd); pageAdmin(el); })));
    $('#qr-add', el).onclick = () => guard(async () => { await api.insert('quick_replies', { title: 'رد جديد', body: 'أهلاً {الاسم}', sort: S.quick.length + 1 }); pageAdmin(el); });
  }

  // ================================================================== DEMO: WhatsApp simulator (patient side)
  function simulator() {
    const phone = '966500001111';
    modal(`<div class="wa-phone">
        <div class="wa-top"><span class="av">${esc((S.settings.clinic_name || 'ع')[0])}</span><div class="grow"><b>${esc(S.settings.clinic_name || 'العيادة')}</b><small>حساب أعمال</small></div><button class="icon-btn" data-close aria-label="إغلاق">✕</button></div>
        <div class="wa-msgs" id="wa-msgs"><div class="wa-hint">أنتِ الآن المريضة 👩. اكتبي أي رسالة (مثلاً: السلام عليكم، أو: ابغى احجز) وشوفي كيف يرد الواتساب تلقائياً.</div></div>
        <div class="wa-sheet" id="wa-sheet" hidden></div>
        <form class="wa-in" id="wa-form"><input id="wa-text" placeholder="اكتبي رسالة" autocomplete="off"><button class="btn wa" aria-label="إرسال">➤</button></form>
      </div>`,
    (m) => {
      const box = $('#wa-msgs', m), sheet = $('#wa-sheet', m);
      const add = (cls, html) => { const d = document.createElement('div'); d.className = 'wa-b ' + cls; d.innerHTML = html; box.appendChild(d); box.scrollTop = box.scrollHeight; return d; };
      const br = (s) => esc(s).replace(/\n/g, '<br>');
      const wab = (s) => br(s).replace(/\*([^*<]+)\*/g, '<b>$1</b>');
      const send = async (input, shown) => {
        sheet.hidden = true;
        add('me', esc(shown || input.text));
        const typing = add('them typing', '…');
        const replies = await api.patientSay(phone, input, shown);
        typing.remove();
        if (!replies.length) add('sys', 'وصلت رسالتك للدكتورة (الرد التلقائي متوقف لهذه المحادثة)');
        for (const r of replies) {
          if (r.type === 'text') add('them', br(r.text.body));
          else if (r.type === 'image') add('them', `<img class="wa-img tall" src="${esc(r.image.link)}" alt="">` + (r.image.caption ? br(r.image.caption) : ''));
          else if (r.interactive.type === 'button') {
            const hd = r.interactive.header && r.interactive.header.image ? `<img class="wa-img" src="${esc(r.interactive.header.image.link)}" alt="">` : '';
            const d = add('them', hd + wab(r.interactive.body.text) + `<div class="wa-btns">${r.interactive.action.buttons.map((b) => `<button data-id="${esc(b.reply.id)}">${esc(b.reply.title)}</button>`).join('')}</div>`);
            $$('[data-id]', d).forEach((b) => (b.onclick = () => send({ id: b.dataset.id }, b.textContent)));
          } else {
            const a = r.interactive.action;
            const d = add('them', br(r.interactive.body.text) + `<div class="wa-btns"><button data-list>☰ ${esc(a.button)}</button></div>`);
            $('[data-list]', d).onclick = () => {
              sheet.innerHTML = `<div class="wa-sh"><b>${esc(a.sections[0].title)}</b><button class="icon-btn" data-x aria-label="إغلاق">✕</button></div>` + a.sections[0].rows.map((row) => `<button class="wa-row" data-id="${esc(row.id)}"><b>${esc(row.title)}</b>${row.description ? `<small>${esc(row.description)}</small>` : ''}</button>`).join('');
              sheet.hidden = false;
              $('[data-x]', sheet).onclick = () => (sheet.hidden = true);
              $$('.wa-row', sheet).forEach((b) => (b.onclick = () => send({ id: b.dataset.id }, $('b', b).textContent)));
            };
          }
        }
        updateNeed();
      };
      $('#wa-form', m).onsubmit = (e) => { e.preventDefault(); const v = $('#wa-text', m).value.trim(); if (!v) return; $('#wa-text', m).value = ''; send({ text: v }); };
      const mo = new MutationObserver(() => { if (!document.body.contains(m)) { mo.disconnect(); render(); } });
      mo.observe($('#modal-root'), { childList: true });
    }, 'phone-modal');
  }

  // ------------------------------------------------------------------ login & boot
  function loginView(msg) {
    $('#app').innerHTML = `<div class="login"><div class="card">
      <h1>${esc(S.settings.clinic_name || 'العيادة')}</h1><p class="muted">دخول الدكتورة</p>
      ${msg ? `<p style="color:var(--bad)">${esc(msg)}</p>` : ''}
      <label class="f">اسم المستخدم</label><input class="in ltr" id="lg-u" autocomplete="username" style="width:100%">
      <label class="f">كلمة المرور</label><input class="in ltr" id="lg-p" type="password" autocomplete="current-password" style="width:100%">
      <div class="acts"><button class="btn pri" id="lg-ok" style="width:100%">دخول</button></div>
      <p class="muted" style="margin-top:14px">أول مرة؟ <a href="#" id="lg-first">إنشاء الحساب</a></p>
      ${window.Capacitor || sessionStorage.getItem('inApp') ? '' : '<a class="btn" style="width:100%;margin-top:6px" href="https://github.com/Alizarka44/clinic-callcenter-web/releases/latest/download/clinic-app.apk">📲 تنزيل التطبيق للأندرويد</a>'}
      <div class="ver dark" style="margin-top:14px">${verLine()}</div></div></div>`;
    const go = () => guard(async () => { await api.signIn($('#lg-u').value, $('#lg-p').value); await boot(); });
    $('#lg-ok').onclick = go; $('#lg-p').onkeydown = (e) => e.key === 'Enter' && go();
    $('#lg-first').onclick = (e) => { e.preventDefault(); modal(`<h2>إنشاء حساب الدكتورة</h2><p class="muted">مرة واحدة فقط.</p>
        <label class="f">الاسم</label><input class="in" id="fa-n"><label class="f">اسم المستخدم (إنجليزي)</label><input class="in ltr" id="fa-u" style="width:100%">
        <label class="f">كلمة المرور</label><input class="in ltr" id="fa-p" type="password" style="width:100%">
        <div class="acts"><button class="btn pri" id="fa-ok">إنشاء</button><button class="btn" data-close>إلغاء</button></div>`,
      (m, close) => { $('#fa-ok', m).onclick = () => guard(async () => { await api.signUpFirstAdmin($('#fa-u', m).value, $('#fa-p', m).value, $('#fa-n', m).value); close(); await boot(); }, 'تم إنشاء الحساب'); }); };
  }
  async function logout() { await api.signOut(); S.me = null; lastPage = null; if (api.mode === 'demo') { location.hash = ''; boot(); } else loginView(); }

  let unsub = null, poll = null;
  async function boot() {
    let me = null;
    try { me = await api.me(); } catch (e) { console.error(e); }
    if (!me) return loginView();
    if (me.pending) return loginView('هذا الحساب غير مفعّل');
    if (!me.active) return loginView('الحساب موقوف');
    S.me = me;
    await loadRef();
    lastPage = null;
    await render();
    updateNeed();
    if (unsub) unsub();
    let t;
    unsub = api.subscribe(() => { clearTimeout(t); t = setTimeout(onLive, 300); });
    clearInterval(poll); poll = setInterval(onLive, api.mode === 'live' ? 15000 : 60000);
    setTimeout(autoSyncPhonebook, 3000);
    checkNewBookings();
    // one tap anywhere lets the browser show a notification for new bookings while the app is in the background
    document.addEventListener('click', () => { try { if (window.Notification && Notification.permission === 'default') Notification.requestPermission(); } catch (_) { /* ignore */ } }, { once: true });
    const seen = localStorage.getItem('seenBuild');
    if (BUILD && seen && seen !== BUILD) setTimeout(() => toast(`✨ تم تحديث التطبيق تلقائياً · ${BUILD}`), 800);
    if (BUILD) localStorage.setItem('seenBuild', BUILD);
  }
  // ---------- alert when a patient books by herself through the WhatsApp assistant ----------
  function beep() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext; const ac = new AC();
      [880, 1175].forEach((f, i) => { const o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = f; o.connect(g); g.connect(ac.destination);
        g.gain.setValueAtTime(0.0001, ac.currentTime + i * 0.18); g.gain.exponentialRampToValueAtTime(0.25, ac.currentTime + i * 0.18 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + i * 0.18 + 0.32);
        o.start(ac.currentTime + i * 0.18); o.stop(ac.currentTime + i * 0.18 + 0.35); });
      if (navigator.vibrate) navigator.vibrate([120, 60, 120]);
    } catch (_) { /* no sound on this device */ }
  }
  let newBk = [], bkBusy = false;
  function showBk() {
    let box = $('#bk-alert');
    if (!newBk.length) { if (box) box.remove(); return; }
    if (!box) { box = document.createElement('div'); box.id = 'bk-alert'; document.body.appendChild(box); }
    const a = newBk[newBk.length - 1];
    box.innerHTML = `<button class="bk-go"><b>🔔 حجز جديد من الواتساب${newBk.length > 1 ? ` (${newBk.length})` : ''}</b><span>${esc(nameOf(a.contacts))} · ${esc(fShort.format(new Date(a.starts_at)))} ${esc(t12(a.starts_at))}${svcOf(a) ? ' · ' + esc(svcOf(a).name) : ''}</span></button><button class="bk-x" aria-label="إغلاق">✕</button>`;
    $('.bk-go', box).onclick = () => { S.day = ymdOf(a.starts_at); newBk = []; showBk(); if (route().page === 'today') render(); else location.hash = 'today'; };
    $('.bk-x', box).onclick = () => { newBk = []; showBk(); };
  }
  async function checkNewBookings() {
    if (bkBusy || !S.me) return; bkBusy = true;
    try {
      const key = 'bkSeen'; let seen = localStorage.getItem(key);
      if (!seen) { seen = new Date().toISOString(); localStorage.setItem(key, seen); }
      const rows = await api.rows('appointments', { select: '*,contacts(*)', eq: { booked_via: 'bot' }, gt: { created_at: seen }, order: ['created_at', true], limit: 20 });
      const fresh = rows.filter((a) => a.status !== 'cancelled' && new Date(a.created_at) > new Date(seen));
      if (rows.length) localStorage.setItem(key, rows[rows.length - 1].created_at);
      if (fresh.length) {
        newBk.push(...fresh); showBk(); beep();
        try { if (window.Notification && Notification.permission === 'granted') new Notification('🔔 حجز جديد من الواتساب', { body: `${nameOf(fresh[0].contacts)} · ${fShort.format(new Date(fresh[0].starts_at))} ${t12(fresh[0].starts_at)}`, icon: 'icon-192.png' }); } catch (_) { /* not supported here */ }
      }
    } catch (e) { console.warn('bookings check', e); } finally { bkBusy = false; }
  }
  async function onLive() {
    updateNeed(); checkNewBookings();
    if ($('.ov')) return;
    const { page } = route();
    if (page === 'inbox') { await loadConvs(); await loadChat(); }
    else if (page === 'today') render();
  }
  boot();
})();
