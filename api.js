/* Data layer. Two back-ends with the same interface:
 *  - SupaApi: the real clinic database (Supabase) + WhatsApp server functions
 *  - DemoApi: everything in this browser (localStorage) for trying the app without a server
 */
(function () {
  'use strict';

  const clean = (s) => String(s || '').replace(/[,()*%\\]/g, ' ').trim();

  // ------------------------------------------------------------------ Supabase
  function SupaApi(cfg) {
    const sb = window.supabase.createClient(cfg.url, cfg.key, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: 'clinic-auth' },
    });
    const err = (r) => { if (r.error) { const e = new Error(r.error.message || 'خطأ'); e.code = r.error.code; e.hint = r.error.hint; throw e; } return r.data; };

    function applyOpts(q, o = {}) {
      for (const [k, v] of Object.entries(o.eq || {})) q = (v === null ? q.is(k, null) : q.eq(k, v));
      for (const [k, v] of Object.entries(o.in || {})) q = q.in(k, v);
      for (const [k, v] of Object.entries(o.gte || {})) q = q.gte(k, v);
      for (const [k, v] of Object.entries(o.lt || {})) q = q.lt(k, v);
      for (const [k, v] of Object.entries(o.lte || {})) q = q.lte(k, v);
      for (const [k, v] of Object.entries(o.gt || {})) q = q.gt(k, v);
      if (o.search && clean(o.search.q)) {
        const s = clean(o.search.q);
        q = q.or(o.search.cols.map((c) => `${c}.ilike.*${s}*`).join(','));
      }
      if (o.or) {
        const parts = o.or.flatMap((c) => [...Object.entries(c.eq || {}).map(([k, v]) => `${k}.eq.${v}`), ...Object.entries(c.gt || {}).map(([k, v]) => `${k}.gt.${v}`)]);
        q = q.or(parts.join(','));
      }
      if (o.order) q = q.order(o.order[0], { ascending: o.order[1] !== false, nullsFirst: false });
      if (o.limit) q = q.limit(o.limit);
      return q;
    }

    return {
      mode: 'live',
      async signIn(username, password) {
        const u = String(username).trim().toLowerCase();
        const email = u.includes('@') ? u : `${u}@clinic.local`;
        err(await sb.auth.signInWithPassword({ email, password }));
      },
      async signUpFirstAdmin(username, password, name) {
        const email = `${String(username).trim().toLowerCase()}@clinic.local`;
        const r = await sb.auth.signUp({ email, password });
        err(r);
        if (!r.data.session) throw new Error('فعّلي خيار "Confirm email = OFF" في إعدادات Supabase ثم أعيدي المحاولة');
        const ok = err(await sb.rpc('claim_admin', { p_name: name }));
        if (!ok) throw new Error('يوجد مدير مسبقاً، اطلبي منه إنشاء حساب لك');
      },
      async signOut() { await sb.auth.signOut(); },
      async me() {
        const { data } = await sb.auth.getSession();
        const uid = data.session?.user?.id;
        if (!uid) return null;
        const r = await sb.from('staff').select('*').eq('id', uid).maybeSingle();
        return r.data ? r.data : { id: uid, pending: true };
      },
      async rows(table, o = {}) { return err(await applyOpts(sb.from(table).select(o.select || '*'), o)); },
      async count(table, o = {}) { const r = await applyOpts(sb.from(table).select('id', { count: 'exact', head: true }), { ...o, order: null, limit: null }); if (r.error) throw r.error; return r.count || 0; },
      async one(table, id, select) { return err(await sb.from(table).select(select || '*').eq('id', id).maybeSingle()); },
      async insert(table, row) { return err(await sb.from(table).insert(row).select().single()); },
      async update(table, id, patch) { return err(await sb.from(table).update(patch).eq('id', id).select().single()); },
      async upsert(table, row, onConflict) { return err(await sb.from(table).upsert(row, { onConflict }).select()); },
      async remove(table, id) { err(await sb.from(table).delete().eq('id', id)); },
      async rpc(name, args) { return err(await sb.rpc(name, args)); },
      // a PDF made in the app: kept in the clinic's private storage, opened through a link that lasts 10 minutes
      async savePdf(name, blob) {
        const { data: u } = await sb.auth.getUser();
        const path = `${u.user.id}/${Date.now()}.pdf`;
        const up = await sb.storage.from('reports').upload(path, blob, { contentType: 'application/pdf', upsert: true });
        if (up.error) throw up.error;
        const s = await sb.storage.from('reports').createSignedUrl(path, 600, { download: name });
        if (s.error) throw s.error;
        return s.data.signedUrl;
      },
      async fn(name, body) {
        const r = await sb.functions.invoke(name, { body });
        if (r.error) {
          let detail = null;
          try { detail = await r.error.context.json(); } catch (_) { /* no body */ }
          const e = new Error(detail?.error || r.error.message);
          e.code = detail?.error; e.detail = detail;
          throw e;
        }
        return r.data;
      },
      async media(id) {
        const { data } = await sb.auth.getSession();
        const r = await fetch(`${cfg.url}/functions/v1/wa-media?id=${encodeURIComponent(id)}`, {
          headers: { Authorization: `Bearer ${data.session?.access_token}`, apikey: cfg.key },
        });
        if (!r.ok) throw new Error('تعذر تحميل الملف');
        return URL.createObjectURL(await r.blob());
      },
      subscribe(onChange) {
        const ch = sb.channel('clinic-live')
          .on('postgres_changes', { event: '*', schema: 'public', table: 'messages' }, (p) => onChange('messages', p))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'contacts' }, (p) => onChange('contacts', p))
          .subscribe();
        return () => sb.removeChannel(ch);
      },
    };
  }

  // ------------------------------------------------------------------ Demo (browser only)
  function DemoApi() {
    const KEY = 'clinic-demo-v4';
    const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id' + Math.random().toString(36).slice(2) + Date.now());
    const now = () => new Date().toISOString();
    const OFF = 3 * 3600000;
    const riyadhDate = (iso) => new Date(new Date(iso).getTime() + OFF).toISOString().slice(0, 10);
    const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    const at = (ymd, hm) => new Date(`${ymd}T${hm}:00+03:00`).toISOString();
    let db = null;
    const listeners = new Set();
    const TABLES = ['staff', 'doctors', 'services', 'quick_replies', 'channel_links', 'settings', 'contacts', 'messages', 'appointments',
                    'followups', 'calls', 'work_hours', 'blocks', 'offers', 'broadcasts', 'waitlist'];

    function seed() {
      const d = Object.fromEntries(TABLES.map((t) => [t, []]));
      db = d;
      d.staff.push({ id: 'demo-admin', name: 'د. نورة', role: 'admin', active: true, created_at: now() });
      d.doctors.push({ id: uid(), name: 'د. نورة', title: 'استشارية جلدية', color: '#0f766e', active: true });
      [['كشفية', 'استشارات', 10, 150, null, null],
       ['ليزر إزالة الشعر', 'ليزر', 45, 500, 30, 'تجنبي الشمس 48 ساعة، استخدمي واقي SPF50، لا تستخدمي مقشرات أسبوعاً.'],
       ['هيدرافيشل', 'نضارة', 60, 450, 30, 'تجنبي المكياج 12 ساعة واشربي ماء كافياً.'],
       ['تقشير كيميائي', 'نضارة', 45, 400, 21, 'لا تقشري الجلد بيدك، واقي شمس يومياً، مرطب لطيف فقط.'],
       ['بوتوكس', 'حقن', 30, 1200, 120, 'لا تستلقي 4 ساعات، لا رياضة ولا مساج للمنطقة 24 ساعة.'],
       ['فيلر', 'حقن', 45, 1500, 180, 'تجنبي الحرارة العالية والرياضة 48 ساعة.'],
       ['علاج حب الشباب', 'علاج', 30, 300, 14, null]].forEach(([name, category, duration_min, price, followup_days, aftercare]) =>
        d.services.push({ id: uid(), name, category, duration_min, price, followup_days, aftercare, active: true, price_mode: { 'ليزر إزالة الشعر': 'from', 'فيلر': 'after' }[name] || 'fixed' }));
      [['ترحيب', 'أهلاً {الاسم} 🌸 كيف أقدر أساعدك؟'], ['تحويل للحجز', 'تقدرين تحجزين موعدك مباشرة: اكتبي "حجز" واختاري الوقت المناسب 🌸'],
       ['بعد الجلسة', 'الحمد لله على السلامة {الاسم}، إذا لاحظتي أي احمرار زائد تواصلي معي.']]
        .forEach(([title, body], i) => d.quick_replies.push({ id: uid(), title, body, sort: i }));
      [['instagram', 'انستغرام', '#انستا'], ['snapchat', 'سناب شات', '#سناب'], ['tiktok', 'تيك توك', '#تيك'], ['google', 'قوقل ماب', '#قوقل']]
        .forEach(([source, label, keyword]) => d.channel_links.push({ id: uid(), source, label, keyword, prefill: `مرحباً، أرغب بحجز موعد ${keyword}` }));
      Object.entries({ clinic_name: 'عيادة د. نورة للجلدية', wa_number: '966500000000', address: 'الرياض – حي الياسمين', location_url: 'https://maps.google.com/?q=clinic',
        welcome: 'أهلاً بك في عيادة د. نورة للجلدية 🌸 كيف نقدر نخدمك؟', slot_step: '10', lead_minutes: '60', days_ahead: '14', bot_enabled: 'true', consult_fee: '150', consult_note: 'تنخصم من سعر الجلسة إذا سويتيها بنفس اليوم', smart_fill: 'true', fill_threshold: '6', waitlist_enabled: 'true', release_hours: '3', late_cancel_hours: '2', max_strikes: '2',
        reminder_template: 'appointment_reminder', reminder_lang: 'ar', offer_template: 'clinic_offer', followup_template: 'follow_up' })
        .forEach(([key, value]) => d.settings.push({ key, value }));
      for (let dow = 0; dow < 7; dow++) d.work_hours.push({ dow, active: dow !== 5, open1: '16:00', close1: '22:00', open2: null, close2: null });
      const today = riyadhDate(now());
      const laser = d.services[1], hydra = d.services[2], cons = d.services[0], acne = d.services[6];
      d.offers.push({ id: uid(), title: 'ليزر كامل الجسم', details: 'جلسة ليزر كامل الجسم بجهاز حديث', service_id: laser.id, price: 699, old_price: 900, ends_on: addDays(today, 10), active: true, created_at: now() });
      d.offers.push({ id: uid(), title: 'هيدرافيشل + تنظيف', details: null, service_id: hydra.id, price: 349, old_price: 450, ends_on: addDays(today, 5), active: true, created_at: now() });

      const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
      const mk = (phone, name, wa_name, source, extra = {}) => {
        const c = { id: uid(), phone, name, wa_name, gender: 'f', source, stage: 'new', interest: null, assigned_to: null, notes: null, file_no: null,
          last_message_at: null, last_inbound_at: null, last_preview: null, unread: 0, needs_reply: false, bot_state: null, opt_out: false, strikes: 0, booking_blocked: false, created_at: ago(60 * 24 * 40), ...extra };
        d.contacts.push(c); return c;
      };
      const appt = (c, svc, day, hm, status, via, extra = {}) => d.appointments.push({ id: uid(), contact_id: c.id, doctor_id: d.doctors[0].id, service_id: svc.id, offer_id: null,
        starts_at: at(day, hm), ends_at: new Date(new Date(at(day, hm)).getTime() + svc.duration_min * 60000).toISOString(), status, price: svc.price, booked_via: via,
        notes: null, reminder_sent_at: null, created_by: null, created_at: ago(300), ...extra });
      const c1 = mk('966551234567', 'ريم العتيبي', 'Reem', 'snapchat');
      const c2 = mk('966562345678', 'نوف القحطاني', 'Nouf', 'instagram');
      const c3 = mk('966533456789', 'سارة', 'Sara M', 'tiktok');
      const c4 = mk('966544567890', 'أم خالد', null, 'whatsapp', { strikes: 1 });
      const c5 = mk('966509876543', 'منيرة', 'منيرة', 'google');
      appt(c1, laser, today, '16:00', 'confirmed', 'bot');
      appt(c2, hydra, today, '17:00', 'booked', 'bot', { offer_id: d.offers[1].id, price: 349 });
      appt(c4, acne, today, '18:30', 'booked', 'manual');
      appt(c5, cons, today, '20:00', 'booked', 'bot');
      appt(c3, laser, addDays(today, 1), '16:30', 'booked', 'bot');
      appt(c1, laser, addDays(today, -30), '16:00', 'done', 'bot');
      appt(c2, hydra, addDays(today, -35), '17:00', 'done', 'manual');
      appt(c4, cons, addDays(today, -7), '19:00', 'no_show', 'manual');
      // conversations: two handled by the assistant, one waiting for the doctor
      const say = (c, dir, body, min, type) => addMsg({ contact_id: c.id, direction: dir, type: type || (dir === 'out' ? 'bot' : 'text'), body, status: dir === 'in' ? 'received' : 'read', created_at: ago(min) });
      say(c3, 'in', 'مرحباً، أرغب بحجز موعد #تيك', 180); say(c3, 'out', 'اختاري الخدمة المطلوبة…', 180); say(c3, 'out', 'تم حجز موعدك ✅\n💆‍♀️ ليزر إزالة الشعر', 176);
      say(c5, 'in', 'السلام عليكم كم سعر الاستشارة؟', 95); say(c5, 'out', '💰 الأسعار:\n• استشارة جلدية: 200 ر.س …', 95); say(c5, 'out', 'تم حجز موعدك ✅ استشارة جلدية', 92);
      say(c2, 'in', 'دكتورة بشرتي حساسة، هل يناسبني الهيدرافيشل؟', 25);
      c2.needs_reply = true; c2.unread = 1;
      return d;
    }

    function load() {
      if (db) return db;
      try { db = JSON.parse(localStorage.getItem(KEY)); } catch (_) { db = null; }
      if (db) TABLES.forEach((t) => { db[t] = db[t] || []; });
      if (!db) { db = seed(); save(); }
      return db;
    }
    function save() { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (_) { /* storage unavailable: keep in memory */ } }
    const emit = (t) => listeners.forEach((f) => { try { f(t, {}); } catch (_) {} });

    // --- emulate the database triggers ---
    function addMsg(m) {
      const row = { id: uid(), type: 'text', status: 'received', error: null, media_id: null, wa_message_id: null, sent_by: null, created_at: now(), ...m };
      db.messages.push(row);
      const c = db.contacts.find((x) => x.id === row.contact_id);
      if (c && row.direction === 'in') Object.assign(c, { last_message_at: row.created_at, last_inbound_at: row.created_at, last_preview: (row.body || '').slice(0, 120), unread: (c.unread || 0) + 1 });
      if (c && row.direction === 'out') Object.assign(c, { last_message_at: row.created_at, last_preview: (row.body || '').slice(0, 120), unread: 0, stage: c.stage === 'new' ? 'contacted' : c.stage });
      return row;
    }
    const live = (a) => !['cancelled', 'no_show'].includes(a.status);
    function overlap(a) {
      if (!live(a)) return false;
      return db.appointments.some((x) => x.id !== a.id && live(x) && new Date(x.starts_at) < new Date(a.ends_at) && new Date(a.starts_at) < new Date(x.ends_at));
    }
    function apptEffects(a, old) {
      const c = db.contacts.find((x) => x.id === a.contact_id);
      if (!old && ['booked', 'confirmed'].includes(a.status) && c && ['new', 'contacted', 'interested', 'no_show', 'lost'].includes(c.stage)) c.stage = 'booked';
      if (a.status === 'done' && (!old || old.status !== 'done')) {
        if (c) c.stage = 'attended';
        const s = db.services.find((x) => x.id === a.service_id);
        if (s && s.followup_days) db.followups.push({ id: uid(), contact_id: a.contact_id, appointment_id: a.id, due_date: addDays(riyadhDate(a.starts_at), s.followup_days), reason: 'موعد الجلسة التالية: ' + s.name, done: false, done_at: null, result: null, created_at: now() });
      }
      if (a.status === 'no_show' && (!old || old.status !== 'no_show') && c) c.stage = 'no_show';
      // strikes (same rules as the database trigger)
      if (old && c && old.status !== a.status) {
        const st = Object.fromEntries(db.settings.map((r) => [r.key, r.value]));
        if (a.status === 'cancelled') a.cancelled_at = a.cancelled_at || now();
        if (a.status === 'no_show') c.strikes = (c.strikes || 0) + 1;
        else if (a.status === 'cancelled' && a.cancelled_by === 'patient') {
          const late = new Date(a.starts_at).getTime() - Date.now() < Number(st.late_cancel_hours || 2) * 3600000;
          const before = db.appointments.filter((x) => x.contact_id === a.contact_id && x.id !== a.id && x.status === 'cancelled' && x.cancelled_by === 'patient' && x.cancelled_at > new Date(Date.now() - 60 * 864e5).toISOString()).length;
          if (late || before >= 1) c.strikes = (c.strikes || 0) + 1;
        } else if (old.status === 'no_show') c.strikes = Math.max(0, (c.strikes || 0) - 1);
      }
    }
    function insertAppt(a) {
      const row = { id: uid(), status: 'booked', price: null, notes: null, reminder_sent_at: null, offer_id: null, booked_via: 'manual', doctor_id: (db.doctors[0] || {}).id || null, created_by: null, created_at: now(), ...a };
      if (overlap(row)) { const e = new Error('DOUBLE_BOOKING'); e.hint = 'يوجد موعد آخر في نفس الوقت'; throw e; }
      db.appointments.push(row); apptEffects(row, null); return row;
    }

    function match(r, o) {
      for (const [k, v] of Object.entries(o.eq || {})) if ((r[k] ?? null) !== v) return false;
      for (const [k, v] of Object.entries(o.in || {})) if (!v.includes(r[k])) return false;
      for (const [k, v] of Object.entries(o.gte || {})) if (!(r[k] >= v)) return false;
      for (const [k, v] of Object.entries(o.gt || {})) if (!(r[k] > v)) return false;
      for (const [k, v] of Object.entries(o.lt || {})) if (!(r[k] < v)) return false;
      for (const [k, v] of Object.entries(o.lte || {})) if (!(r[k] <= v)) return false;
      if (o.or && !o.or.some((cond) => match(r, cond))) return false;
      if (o.search && clean(o.search.q)) {
        const s = clean(o.search.q).toLowerCase();
        if (!o.search.cols.some((c) => String(r[c] ?? '').toLowerCase().includes(s))) return false;
      }
      return true;
    }
    function expand(r, select) {
      const out = { ...r };
      const re = /(\w+)\(([^)]*)\)/g; let m;
      while ((m = re.exec(select || ''))) {
        const rel = m[1];
        const fk = { contacts: 'contact_id', doctors: 'doctor_id', services: 'service_id', offers: 'offer_id' }[rel];
        out[rel] = fk ? (db[rel].find((x) => x.id === r[fk]) || null) : null;
      }
      return out;
    }
    const copy = (x) => JSON.parse(JSON.stringify(x));

    // store used by the WhatsApp assistant (bot.js) in the demo
    function botStore(contact) {
      return {
        now: () => new Date(),
        settings: async () => Object.fromEntries(db.settings.map((r) => [r.key, r.value])),
        services: async () => db.services.filter((s) => s.active),
        offers: async (day) => db.offers.filter((o) => o.active && o.ends_on >= day),
        workHours: async () => db.work_hours,
        busy: async (f, t) => [...db.appointments.filter(live).map((a) => ({ ...a, kind: 'appt' })), ...db.blocks.map((b) => ({ ...b, kind: 'block' }))].filter((a) => a.starts_at < t && a.ends_at > f),
        saveContact: async (p) => { Object.assign(contact, p); Object.assign(db.contacts.find((c) => c.id === contact.id), p); },
        upcoming: async (cid, n) => db.appointments.filter((a) => a.contact_id === cid && ['booked', 'confirmed'].includes(a.status) && a.starts_at > n).sort((a, b) => (a.starts_at < b.starts_at ? -1 : 1)),
        book: async (a) => { insertAppt({ ...a, starts_at: new Date(a.starts_at).toISOString(), ends_at: new Date(a.ends_at).toISOString() }); },
        setApptStatus: async (id, status, cid) => {
          const a = db.appointments.find((x) => x.id === id && x.contact_id === cid && ['booked', 'confirmed'].includes(x.status));
          if (!a) return false; const old = { ...a }; a.status = status; if (status === 'cancelled') a.cancelled_by = 'patient'; apptEffects(a, old); return true;
        },
        waitJoin: async (service_id, before_day) => {
          db.waitlist.filter((w) => w.contact_id === contact.id && w.status === 'waiting').forEach((w) => (w.status = 'done'));
          db.waitlist.push({ id: uid(), contact_id: contact.id, service_id, before_day, status: 'waiting', offered_day: null, offered_at: null, created_at: now() });
        },
        waitEntry: async (id, cid) => db.waitlist.find((w) => w.id === id && w.contact_id === cid && w.offered_day) || null,
        waitDone: async (cid) => db.waitlist.filter((w) => w.contact_id === cid && w.status !== 'done').forEach((w) => (w.status = 'done')),
      };
    }

    const api = {
      mode: 'demo',
      async signIn() {}, async signUpFirstAdmin() {}, async signOut() {},
      async me() { load(); return db.staff[0]; },
      async rows(table, o = {}) {
        load();
        let r = db[table].filter((x) => match(x, o));
        if (o.order) {
          const [k, asc] = o.order;
          r = r.slice().sort((a, b) => { const x = a[k] ?? '', y = b[k] ?? ''; if (x === y) return 0; if (x === '') return 1; if (y === '') return -1; return (x < y ? -1 : 1) * (asc === false ? -1 : 1); });
        }
        if (o.limit) r = r.slice(0, o.limit);
        return copy(r.map((x) => expand(x, o.select)));
      },
      async count(table, o = {}) { return (await this.rows(table, { ...o, order: null, limit: null })).length; },
      async one(table, id, select) { load(); const r = db[table].find((x) => x.id === id); return r ? copy(expand(r, select)) : null; },
      async insert(table, row) {
        load();
        let r;
        if (table === 'appointments') r = insertAppt(row);
        else if (table === 'messages') r = addMsg(row);
        else {
          if (table === 'contacts' && db.contacts.some((x) => x.phone === row.phone)) { const e = new Error('duplicate key value violates unique constraint "contacts_phone_key"'); e.code = '23505'; throw e; }
          r = { id: uid(), created_at: now(), ...(table === 'contacts' ? { stage: 'new', source: 'whatsapp', unread: 0, needs_reply: false, opt_out: false } : {}),
                ...(table === 'followups' ? { done: false } : {}), ...(table === 'offers' ? { active: true } : {}), ...row };
          db[table].push(r);
        }
        save(); emit(table); return copy(r);
      },
      async update(table, id, patch) {
        load();
        const r = db[table].find((x) => x.id === id);
        if (!r) throw new Error('غير موجود');
        const old = { ...r };
        if (table === 'appointments' && overlap({ ...r, ...patch })) { const e = new Error('DOUBLE_BOOKING'); e.hint = 'يوجد موعد آخر في نفس الوقت'; throw e; }
        Object.assign(r, patch);
        if (table === 'appointments' && patch.status) apptEffects(r, old);
        if (table === 'followups' && 'done' in patch) r.done_at = patch.done ? now() : null;
        save(); emit(table); return copy(r);
      },
      async upsert(table, row, key) {
        load(); const k = key || 'id';
        const r = db[table].find((x) => x[k] === row[k]);
        if (r) Object.assign(r, row); else db[table].push({ ...row });
        save(); emit(table); return [row];
      },
      async remove(table, id) { load(); db[table] = db[table].filter((x) => x.id !== id); save(); emit(table); },
      async rpc(name, args) {
        load();
        if (name === 'import_contacts') {
          let added = 0, updated = 0, skipped = 0;
          for (const it of args.items || []) {
            const ph = String(it.phone || '').replace(/[^0-9]/g, ''); const nm = String(it.name || '').trim() || null;
            if (!/^[0-9]{8,15}$/.test(ph)) { skipped++; continue; }
            const c = db.contacts.find((x) => x.phone === ph);
            if (!c) { db.contacts.push({ id: uid(), phone: ph, name: nm, source: 'phonebook', stage: 'attended', unread: 0, created_at: now(), strikes: 0 }); added++; }
            else if (!c.name && nm) { c.name = nm; updated++; } else skipped++;
          }
          save(); emit('contacts'); return { added, updated, skipped };
        }
        if (name === 'mark_read') { const c = db.contacts.find((x) => x.id === args.p_contact); if (c) c.unread = 0; save(); return null; }
        const inR = (iso) => { const d = riyadhDate(iso); return d >= args.p_from && d <= args.p_to; };
        const by = (arr, f) => arr.reduce((o, x) => { const k = f(x); o[k] = (o[k] || 0) + 1; return o; }, {});
        if (name === 'report_summary') {
          const c = db.contacts.filter((x) => inR(x.created_at));
          const a = db.appointments.filter((x) => inR(x.starts_at));
          return {
            new_contacts: c.length, by_source: by(c, (x) => x.source),
            booked_contacts: c.filter((x) => db.appointments.some((y) => y.contact_id === x.id)).length,
            appointments: a.filter((x) => x.status !== 'cancelled').length,
            done: a.filter((x) => x.status === 'done').length, no_show: a.filter((x) => x.status === 'no_show').length,
            cancelled: a.filter((x) => x.status === 'cancelled').length,
            revenue: a.filter((x) => x.status === 'done').reduce((s, x) => s + Number(x.price || 0), 0),
            by_service: by(a.filter((x) => x.status !== 'cancelled'), (x) => (db.services.find((s) => s.id === x.service_id) || {}).name || '-'),
            inbound_msgs: db.messages.filter((m) => m.direction === 'in' && inR(m.created_at)).length,
            unanswered: db.contacts.filter((x) => x.needs_reply).length,
          };
        }
        if (name === 'report_booking') {
          const a = db.appointments.filter((x) => inR(x.starts_at) && x.status !== 'cancelled');
          return { bot: a.filter((x) => x.booked_via === 'bot').length, manual: a.filter((x) => x.booked_via !== 'bot').length,
                   by_offer: by(a.filter((x) => x.offer_id), (x) => (db.offers.find((o) => o.id === x.offer_id) || {}).title || '-') };
        }
        if (name === 'report_calls') return { in: 0, out: 0, missed: 0, by_reason: {} };
        throw new Error('rpc ' + name);
      },
      async fn(name, body) {
        load();
        if (name === 'wa-send') {
          const c = db.contacts.find((x) => x.id === body.contact_id);
          if (!body.template && (!c.last_inbound_at || Date.now() - new Date(c.last_inbound_at).getTime() > 864e5)) {
            const e = new Error('WINDOW_CLOSED'); e.code = 'WINDOW_CLOSED'; throw e;
          }
          const m = addMsg({ contact_id: c.id, direction: 'out', type: body.template ? 'template' : 'text',
                             body: body.template ? (body.template.preview || '[قالب] ' + body.template.name) : body.text, status: 'sent', sent_by: 'demo-admin' });
          save(); emit('messages');
          setTimeout(() => { m.status = 'delivered'; save(); emit('messages'); }, 1200);
          setTimeout(() => { m.status = 'read'; save(); emit('messages'); }, 3000);
          return { ok: true, message: m };
        }
        if (name === 'wa-broadcast') {
          const o = db.offers.find((x) => x.id === body.offer_id);
          let people = db.contacts.filter((c) => !c.opt_out);
          if (body.audience === 'service') people = people.filter((c) => db.appointments.some((a) => a.contact_id === c.id && a.service_id === body.service_id && a.status === 'done'));
          if (body.audience === 'inactive') {
            const lim = new Date(Date.now() - (Number(body.days) || 60) * 864e5).toISOString();
            people = people.filter((c) => db.appointments.some((a) => a.contact_id === c.id && a.status === 'done') &&
              !db.appointments.some((a) => a.contact_id === c.id && a.starts_at > lim && a.status !== 'cancelled'));
          }
          if (body.dry_run) return { ok: true, total: people.length };
          people.forEach((p) => addMsg({ contact_id: p.id, direction: 'out', type: 'template', body: '🔥 عرض: ' + o.title, status: 'sent', sent_by: 'demo-admin' }));
          db.broadcasts.push({ id: uid(), offer_id: o.id, audience: body.audience || 'all', total: people.length, sent: people.length, failed: 0, created_at: now() });
          save(); emit('messages');
          return { ok: true, total: people.length, sent: people.length, failed: 0 };
        }
        if (name === 'staff-admin') {
          if (body.action === 'create') {
            if (db.staff.some((x) => x.username === body.username)) { const e = new Error('User already registered'); throw e; }
            const id = uid(); db.staff.push({ id, name: body.name, username: body.username, role: body.role || 'reception', active: true, created_at: now() }); save(); emit('staff'); return { ok: true, id };
          }
          if (body.action === 'active') { const u = db.staff.find((x) => x.id === body.id); if (u) u.active = !!body.active; save(); emit('staff'); }
          return { ok: true };
        }
        throw new Error('fn ' + name);
      },
      async media() { return null; },
      subscribe(onChange) { listeners.add(onChange); return () => listeners.delete(onChange); },

      // ---- demo: chat as a patient with the WhatsApp assistant ----
      async patientSay(phone, input, shown) {
        load();
        let c = db.contacts.find((x) => x.phone === phone);
        if (!c) {
          const kw = db.channel_links.find((l) => (input.text || '').includes(l.keyword));
          c = { id: uid(), phone, name: null, wa_name: 'مريضة تجريبية', source: kw ? kw.source : 'whatsapp', stage: 'new', unread: 0, needs_reply: false, bot_state: null, opt_out: false, created_at: now() };
          db.contacts.push(c);
        }
        addMsg({ contact_id: c.id, direction: 'in', type: input.id ? 'interactive' : 'text', body: shown || input.text || '' });
        const { createBot } = await import('./bot.js?v=' + (window.CLINIC_V || ''));
        const contact = { ...c };
        const replies = await createBot(botStore(contact)).handle(contact, input);
        replies.forEach((r) => addMsg({ contact_id: c.id, direction: 'out', type: 'bot', body: r.preview, status: 'read' }));
        const fresh = db.contacts.find((x) => x.id === c.id);
        if (fresh.needs_reply) fresh.unread = Math.max(1, fresh.unread || 0);
        save(); emit('messages'); emit('appointments');
        return replies;
      },
      resetDemo() { try { localStorage.removeItem(KEY); } catch (_) {} db = null; load(); emit('contacts'); },
    };
    return api;
  }

  window.ClinicApi = { SupaApi, DemoApi };
})();
