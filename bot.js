// WhatsApp booking assistant for the clinic.
// Plain JavaScript module shared by the server (Supabase edge function) and the demo in the browser.
// The same file is copied to www/bot.js – edit it here and run tests/sync-bot.sh.

const OFFSET = 3 * 3600000; // Asia/Riyadh, no daylight saving
const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

export const ymd = (t) => new Date(new Date(t).getTime() + OFFSET).toISOString().slice(0, 10);
export const dowOf = (day) => new Date(day + 'T12:00:00Z').getUTCDay();
export const atRiyadh = (day, hm) => new Date(`${day}T${String(hm).slice(0, 5)}:00+03:00`);
export const addDays = (day, n) => { const d = new Date(day + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export function dayLabel(day) { const [, m, d] = day.split('-').map(Number); return `${DAYS[dowOf(day)]} ${d} ${MONTHS[m - 1]}`; }
export function timeLabel(t) {
  const r = new Date(new Date(t).getTime() + OFFSET); let h = r.getUTCHours(); const mi = r.getUTCMinutes();
  const ap = h < 12 ? 'ص' : 'م'; h = h % 12 || 12;
  return `${h}:${String(mi).padStart(2, '0')} ${ap}`;
}
const hmLabel = (hm) => timeLabel(atRiyadh('2026-01-01', hm));
const money = (n) => `${Number(n || 0).toLocaleString('en-US')} ر.س`;
/** Price as the patient sees it: fixed, "from", or decided after the consultation. */
export function priceText(svc) {
  if (!svc) return '';
  if (svc.price_mode === 'after') return 'السعر بعد الكشف';
  if (svc.price_mode === 'from') return `يبدأ من ${money(svc.price)}`;
  return money(svc.price);
}
const isAppt = (b) => b.kind !== 'block';
/** Free times of one day, the ones next to existing appointments first (no gaps in her day). */
export function orderCompact(slots, busy, duration, gapMin = 60) {
  const appts = (busy || []).filter(isAppt);
  if (!appts.length) return slots;
  const near = (t) => appts.some((b) => {
    const s = new Date(b.starts_at).getTime(), e = new Date(b.ends_at).getTime(), ts = t.getTime(), te = ts + duration * 60000;
    return Math.abs(ts - e) <= gapMin * 60000 || Math.abs(s - te) <= gapMin * 60000;
  });
  return [...slots.filter(near), ...slots.filter((t) => !near(t))];
}
/**
 * v3.2: show the patient only a few times per day (e.g. 3), `gapMin` apart, starting next to the
 * appointments already booked so the doctor's day stays compact. `slots` are Dates in day order.
 */
export function pickOptions(slots, busy, duration, max, gapMin = 30) {
  if (!(max > 0) || slots.length <= max) return slots;
  const day = [...slots].sort((a, b) => a - b);
  const appts = (busy || []).filter(isAppt).map((b) => [new Date(b.starts_at).getTime(), new Date(b.ends_at).getTime()]);
  const dist = (t) => appts.length ? Math.min(...appts.map(([s, e]) => { const ts = t.getTime(), te = ts + duration * 60000; return ts >= e ? ts - e : s >= te ? s - te : 0; })) : 0;
  let anchor = 0;
  if (appts.length) day.forEach((t, i) => { if (dist(t) < dist(day[anchor])) anchor = i; });
  const picked = [day[anchor]];
  for (let i = anchor + 1; i < day.length && picked.length < max; i++) if (day[i] - picked[picked.length - 1] >= gapMin * 60000) picked.push(day[i]);
  for (let i = anchor - 1; i >= 0 && picked.length < max; i--) if (picked[0] - day[i] >= gapMin * 60000) picked.unshift(day[i]);
  return picked;
}
const cut = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

/** Free start times on one day for a service of `duration` minutes. */
export function freeSlots({ day, duration, hours, busy, step = 30, now = new Date(), leadMin = 60 }) {
  const h = (hours || []).find((x) => x.dow === dowOf(day) && x.active);
  if (!h) return [];
  const shifts = [[h.open1, h.close1], [h.open2, h.close2]].filter(([o, c]) => o && c);
  const earliest = new Date(now).getTime() + leadMin * 60000;
  const out = [];
  for (const [o, c] of shifts) {
    const end = atRiyadh(day, c).getTime();
    for (let t = atRiyadh(day, o).getTime(); t + duration * 60000 <= end; t += step * 60000) {
      if (t < earliest) continue;
      const e = t + duration * 60000;
      if ((busy || []).some((b) => new Date(b.starts_at).getTime() < e && t < new Date(b.ends_at).getTime())) continue;
      out.push(new Date(t));
    }
  }
  return out;
}

/**
 * Fill the week in phases (v3.1): phase-1 weekdays are offered first; the next phase opens for a week
 * only when that week's earlier phases are at least `pct` % booked. Phase 0 = never offered by the assistant.
 * `phases` maps weekday (0=Sunday) to a phase number; a missing weekday counts as phase 1.
 * Returns the set of days (yyyy-mm-dd) the assistant may offer.
 */
export function phaseOpenDays({ first, ahead, hours, busy, phases, pct = 90, now = new Date() }) {
  const ph = (day) => { const v = phases ? phases[dowOf(day)] : null; return v == null || v === '' ? 1 : Number(v); };
  const weekOf = (day) => addDays(day, -((dowOf(day) + 1) % 7)); // weeks start on Saturday
  const nowMs = new Date(now).getTime();
  const mins = (day) => {
    const h = (hours || []).find((x) => x.dow === dowOf(day) && x.active);
    if (!h) return [0, 0];
    let open = 0, booked = 0;
    for (const [o, c] of [[h.open1, h.close1], [h.open2, h.close2]].filter(([o, c]) => o && c)) {
      const a = Math.max(atRiyadh(day, o).getTime(), nowMs), z = atRiyadh(day, c).getTime();
      if (z <= a) continue;
      const over = (b) => Math.max(0, Math.min(z, new Date(b.ends_at).getTime()) - Math.max(a, new Date(b.starts_at).getTime()));
      const blocked = (busy || []).filter((b) => !isAppt(b)).reduce((t, b) => t + over(b), 0);
      open += Math.max(0, z - a - blocked);
      booked += (busy || []).filter(isAppt).reduce((t, b) => t + over(b), 0);
    }
    return [open, booked];
  };
  const weeks = new Map();
  for (let i = 0; i <= ahead; i++) {
    const day = addDays(first, i), p = ph(day);
    if (!(p > 0)) continue;
    const [open, booked] = mins(day);
    if (!open) continue;
    const w = weekOf(day);
    if (!weeks.has(w)) weeks.set(w, new Map());
    const g = weeks.get(w).get(p) || { open: 0, booked: 0, days: [] };
    g.open += open; g.booked += booked; g.days.push(day);
    weeks.get(w).set(p, g);
  }
  const allowed = new Set();
  for (const groups of weeks.values()) {
    for (const p of [...groups.keys()].sort((a, b) => a - b)) {
      const g = groups.get(p);
      g.days.forEach((d) => allowed.add(d));
      if ((g.booked / g.open) * 100 < pct) break; // this phase still has room: later phases stay closed
    }
  }
  return allowed;
}
const parsePhases = (v) => { try { const o = JSON.parse(v || ''); return o && typeof o === 'object' && Object.values(o).some((x) => Number(x) !== 1) ? o : null; } catch (_) { return null; } };

/** Opening hours as short Arabic lines, days with the same hours grouped. */
export function hoursText(hours) {
  const groups = new Map();
  for (let d = 6; d < 13; d++) { // start the week on Saturday
    const h = (hours || []).find((x) => x.dow === d % 7);
    if (!h || !h.active) continue;
    const k = [[h.open1, h.close1], [h.open2, h.close2]].filter(([o, c]) => o && c).map(([o, c]) => `${hmLabel(o)} – ${hmLabel(c)}`).join(' و ');
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(DAYS[d % 7]);
  }
  return [...groups].map(([k, days]) => `${days.join('، ')}: ${k}`).join('\n') || 'يرجى التواصل لمعرفة أوقات العمل';
}

// ---------- WhatsApp message builders ----------
export const msgText = (body) => ({ type: 'text', text: { body }, preview: body });
export function msgList(body, button, rows, title = 'اختاري') {
  return {
    type: 'interactive',
    interactive: { type: 'list', body: { text: body }, action: { button: cut(button, 20), sections: [{ title: cut(title, 24), rows: rows.slice(0, 10).map((r) => ({ id: r.id, title: cut(r.title, 24), ...(r.description ? { description: cut(r.description, 72) } : {}) })) }] } },
    preview: body + '\n' + rows.slice(0, 10).map((r) => '▫️ ' + r.title).join('\n'),
  };
}
export const msgImage = (link, caption) => ({ type: 'image', image: { link, ...(caption ? { caption } : {}) }, preview: '🖼️ ' + (caption || 'صورة') });
/** Offer posters the doctor shows as picture boards (settings.offer_boards = JSON list). */
export function offerBoards(s) {
  try { return (JSON.parse((s && s.offer_boards) || '[]') || []).filter((x) => x && x.id && x.image && x.active !== false); } catch (_) { return []; }
}
export function msgButtons(body, buttons, image) {
  return {
    type: 'interactive',
    interactive: { type: 'button', ...(image ? { header: { type: 'image', image: { link: image } } } : {}), body: { text: body }, action: { buttons: buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: b.id, title: cut(b.title, 20) } })) } },
    preview: body + '\n' + buttons.slice(0, 3).map((b) => '🔘 ' + b.title).join('  '),
  };
}

const KW = [
  [/(الغاء|إلغاء|الغي|ألغي|اكنسل|كنسل)/, 'm:mine'],
  [/(مواعيدي|موعدي)/, 'm:mine'],
  [/(حجز|احجز|أحجز|موعد|ابغى موعد|ابي موعد)/, 'm:book'],
  [/(عرض|عروض|خصم|تخفيض)/, 'm:offers'],
  [/(سعر|اسعار|أسعار|بكم|كم السعر|تكلفة)/, 'm:prices'],
  [/(موقع|وين|لوكيشن|عنوان|خريطة|خريطه)/, 'm:loc'],
  [/(دوام|اوقات|أوقات|متى تفتح)/, 'm:info'],
  [/(دكتور|الدكتوره|منسق|موظف|اكلم|أكلم|تواصل مع)/, 'm:human'],
];

export function createBot(store) {
  async function menu(intro) {
    const s = await store.settings();
    const offers = await store.offers(ymd(store.now()));
    const rows = [{ id: 'm:book', title: '📅 حجز موعد', description: 'اختاري الخدمة واليوم والساعة' }];
    const nOff = offers.length + offerBoards(s).length;
    if (nOff) rows.push({ id: 'm:offers', title: '🔥 العروض', description: `${nOff} عرض متاح الآن` });
    rows.push({ id: 'm:prices', title: '💰 الأسعار' }, { id: 'm:info', title: '📍 الموقع والأوقات' },
      { id: 'm:mine', title: '🗓️ مواعيدي', description: 'عرض أو إلغاء موعدك' }, { id: 'm:human', title: '👩‍💼 التحدث مع المنسقة' });
    return [msgList(intro || 'اختاري من القائمة ما يناسبك 👇', 'القائمة', rows, s.clinic_name || 'العيادة')];
  }

  // first message of a chat: logo on top, a warm line (by name when we know her), opening hours, three quick buttons
  async function welcome(contact) {
    const s = await store.settings();
    const first = String((contact && contact.name) || '').trim().split(/\s+/)[0] || '';
    const known = first.length > 1 && !/\d/.test(first);
    let body = known
      ? (s.welcome_back || 'أهلاً بعودتك يا *{name}* 🌸\nسعيدين بتواصلك مع *{clinic}*\n\nتبين نحجز لك موعد جديد، أو تشوفين مواعيدك؟ 👇')
      : (s.welcome || 'هلا وغلا بجميلتنا 💕\nنورتي *{clinic}*\n\nكيف نقدر ندلّلك اليوم؟ 👇');
    body = body.replaceAll('{name}', first).replaceAll('{clinic}', s.clinic_name || 'العيادة');
    if (s.welcome_hours) body += '\n\n🕐 ' + s.welcome_hours;
    if (s.location_url) body += '\n\nلباقي الخدمات اكتبي *القائمة* 📋';
    const second = known ? { id: 'm:mine', title: '🗓️ مواعيدي' }
      : (offerBoards(s).length || (await store.offers(ymd(store.now()))).length) ? { id: 'm:offers', title: '🔥 العروض' } : { id: 'm:prices', title: '💰 الأسعار' };
    return [msgButtons(body, [{ id: 'm:book', title: '📅 حجز موعد' }, second, s.location_url ? { id: 'm:loc', title: '📍 موقع العيادة' } : { id: 'm:menu', title: '📋 القائمة الكاملة' }], s.welcome_logo || '')];
  }

  // the doctor arranges the services herself (settings.service_order = JSON list of ids); new ones go last
  async function services() {
    const list = (await store.services()).filter((x) => x.active !== false);
    let order = []; try { order = JSON.parse((await store.settings()).service_order || '[]') || []; } catch (_) { order = []; }
    if (!order.length) return list;
    const at = (x) => { const i = order.indexOf(x.id); return i < 0 ? 1e6 : i; };
    return list.map((x, i) => [x, i]).sort((a, b) => at(a[0]) - at(b[0]) || a[1] - b[1]).map((x) => x[0]);
  }

  async function chooseService() {
    const list = await services();
    if (!list.length) return [msgText('الحجز غير متاح حالياً، يرجى التواصل لاحقاً.')];
    if (list.length === 1) return chooseDay({ service: list[0].id });
    const st0 = await store.settings();
    // shown before every booking; '-' hides it
    const repNote = st0.booking_note === '-' ? '' : (st0.booking_note || 'ℹ️ مواعيد مندوبي الشركات الطبية (Medical Rep) تؤخذ عن طريق المنسقة حصراً، وأي حجز لهم من هنا يعتبر ملغياً.');
    return [msgList('اختاري الخدمة المطلوبة:' + (repNote ? '\n\n' + repNote : ''), 'الخدمات', list.map((x) => ({ id: 's:' + x.id, title: x.name, description: `${priceText(x)} · ${x.duration_min} دقيقة` })), 'الخدمات')];
  }

  async function ctxSlots(st, fromDay, toDay) {
    const s = await store.settings();
    const svc = (await store.services()).find((x) => x.id === st.service);
    if (!svc) return null;
    const now = store.now();
    const first = ymd(now);
    const busy = await store.busy(atRiyadh(fromDay || first, '00:00').toISOString(), atRiyadh(addDays(toDay || first, 1), '00:00').toISOString());
    const hours = await store.workHours();
    const opt = { duration: svc.duration_min, hours, busy, step: Number(s.slot_step) || 30, now, leadMin: Number(s.lead_minutes ?? 60) };
    return { svc, first, opt };
  }

  async function chooseDay(st, contact, intro) {
    const s = await store.settings();
    const ahead = Number(s.days_ahead) || 14;
    const c = await ctxSlots(st, null, addDays(ymd(store.now()), ahead));
    if (!c) return chooseService();
    const smart = s.smart_fill === 'true';
    const phases = parsePhases(s.day_phases);
    const openSet = phases ? phaseOpenDays({ first: c.first, ahead, hours: c.opt.hours, busy: c.opt.busy, phases, pct: Number(s.phase_pct) || 90, now: store.now() }) : null;
    const days = [];
    for (let i = 0; i <= ahead; i++) {
      const day = addDays(c.first, i);
      if (openSet && !openSet.has(day)) continue;
      let n = freeSlots({ day, ...c.opt }).length;
      if (!n) continue;
      if (Number(s.max_options) > 0) n = Math.min(n, Number(s.max_options));
      const from = atRiyadh(day, '00:00').getTime(), to = atRiyadh(addDays(day, 1), '00:00').getTime();
      const booked = c.opt.busy.some((b) => isAppt(b) && new Date(b.starts_at).getTime() < to && new Date(b.ends_at).getTime() > from);
      days.push({ day, i, n, booked });
    }
    let shown = days;
    if (smart) {
      // fill the days she already comes in for; open one new day only when those are nearly full
      const busyDays = days.filter((d) => d.booked);
      const freeThere = busyDays.reduce((t, d) => t + d.n, 0);
      const firstEmpty = days.find((d) => !d.booked);
      shown = busyDays.slice();
      if (firstEmpty && (freeThere < (Number(s.fill_threshold) || 6))) shown.push(firstEmpty);
      shown.sort((a, b) => a.i - b.i);
    }
    const wait = s.waitlist_enabled !== 'false';
    const rows = shown.slice(0, wait ? 9 : 10).map(({ day, i, n }) => ({ id: 'd:' + day, title: (i === 0 ? 'اليوم · ' : i === 1 ? 'بكرة · ' : '') + dayLabel(day), description: `${n} ${n > 10 ? 'وقتاً متاحاً' : n > 2 ? 'أوقات متاحة' : 'وقت متاح'}` }));
    const before = rows.length ? rows[0].id.slice(2) : addDays(c.first, ahead + 1);
    if (contact) await store.saveContact({ bot_state: { service: st.service, offer: st.offer || null, wait_before: before } });
    if (wait && contact) rows.push({ id: 'w:join', title: '🔔 أبغى وقت أقرب', description: 'نبلغك أول ما يفضى وقت قبل هذي الأيام' });
    if (!rows.length) return [msgText(`للأسف لا توجد مواعيد متاحة لـ ${c.svc.name} خلال الأيام القادمة. اختاري "التحدث مع المنسقة" من القائمة وسنتواصل معك.`)];
    if (!shown.length) return [msgButtons(`للأسف لا توجد مواعيد متاحة لـ ${c.svc.name} خلال الأيام القادمة.`, [{ id: 'w:join', title: '🔔 بلغيني إذا فضى' }, { id: 'm:human', title: '👩‍⚕️ الدكتورة' }])];
    return [msgList(`${intro ? intro + '\n\n' : ''}${c.svc.name}\nاختاري اليوم المناسب:`, 'الأيام', rows, 'الأيام المتاحة')];
  }

  async function chooseTime(st, day, page, intro) {
    const c = await ctxSlots(st, day, day);
    if (!c) return chooseService();
    let all = freeSlots({ day, ...c.opt });
    const s = await store.settings();
    const maxOpt = Number(s.max_options) || 0;
    if (maxOpt > 0) all = pickOptions(all, c.opt.busy, c.svc.duration_min, maxOpt, Number(s.option_gap) || 30);
    else if (s.smart_fill === 'true') all = orderCompact(all, c.opt.busy, c.svc.duration_min);
    if (!all.length) return chooseDay(st, null, 'هذا اليوم امتلأ، اختاري يوماً آخر.');
    const per = 9; const p = Math.max(0, page || 0);
    const slice = all.slice(p * per, p * per + per);
    const rows = slice.map((t) => ({ id: 't:' + t.toISOString(), title: timeLabel(t) }));
    if (all.length > (p + 1) * per) rows.push({ id: `d:${day}:${p + 1}`, title: '⏭️ أوقات أخرى' });
    else if (p > 0) rows.push({ id: `d:${day}:0`, title: '⏮️ الأوقات الأولى' });
    return [msgList(`${intro ? intro + '\n\n' : ''}${dayLabel(day)}\nاختاري الساعة:`, 'الأوقات', rows, 'الأوقات المتاحة')];
  }

  async function confirmCard(st) {
    const svc = (await store.services()).find((x) => x.id === st.service);
    const offer = st.offer ? (await store.offers(ymd(store.now()))).find((o) => o.id === st.offer) : null;
    const price = offer ? money(offer.price) : priceText(svc);
    return [msgButtons(`تأكيد الحجز؟\n💆‍♀️ ${svc.name}${offer ? `\n🔥 ${offer.title}` : ''}\n📅 ${dayLabel(ymd(st.slot))}\n⏰ ${timeLabel(st.slot)}\n💰 ${price}`,
      [{ id: 'b:yes', title: '✅ تأكيد الحجز' }, { id: 'd:' + ymd(st.slot), title: '🔄 تغيير الوقت' }])];
  }

  async function book(contact, st) {
    const s = await store.settings();
    const svc = (await store.services()).find((x) => x.id === st.service);
    if (!svc || !st.slot) return chooseService();
    const offer = st.offer ? (await store.offers(ymd(store.now()))).find((o) => o.id === st.offer) : null;
    const starts = new Date(st.slot);
    if (starts.getTime() < store.now().getTime()) return chooseDay(st, contact, 'هذا الوقت فات، اختاري وقتاً آخر.');
    try {
      await store.book({ contact_id: contact.id, service_id: svc.id, offer_id: offer ? offer.id : null, starts_at: starts.toISOString(),
        ends_at: new Date(starts.getTime() + svc.duration_min * 60000).toISOString(), price: offer ? offer.price : (svc.price_mode === 'after' ? null : svc.price), booked_via: 'bot', status: 'booked' });
    } catch (e) {
      if (String(e && (e.message || e)).includes('DOUBLE_BOOKING')) return chooseTime(st, ymd(starts), 0, 'عذراً، هذا الوقت انحجز قبل لحظات 🙏');
      throw e;
    }
    await store.saveContact({ bot_state: null });
    if (store.waitDone) await store.waitDone(contact.id);
    const loc = s.location_url ? `\n📍 الموقع: ${s.location_url}` : '';
    return [msgText(`تم حجز موعدك ✅\n💆‍♀️ ${svc.name}\n📅 ${dayLabel(ymd(starts))}\n⏰ ${timeLabel(starts)}\n💰 ${offer ? money(offer.price) : priceText(svc)}${loc}\n\nنرسل لك تذكيراً قبل الموعد بيوم. للإلغاء اكتبي: إلغاء`)];
  }

  async function mine(contact) {
    const list = await store.upcoming(contact.id, store.now().toISOString());
    if (!list.length) return [msgButtons('لا توجد لديك مواعيد قادمة.', [{ id: 'm:book', title: '📅 حجز موعد' }, { id: 'm:menu', title: '↩️ القائمة' }])];
    const svcs = await store.services();
    const lines = list.map((a) => `• ${(svcs.find((x) => x.id === a.service_id) || {}).name || 'موعد'}: ${dayLabel(ymd(a.starts_at))} الساعة ${timeLabel(a.starts_at)}`).join('\n');
    const btns = list.slice(0, 3).map((a) => { const [, m, d] = ymd(a.starts_at).split('-').map(Number); return { id: 'c:' + a.id, title: `إلغاء ${d}/${m} ${timeLabel(a.starts_at).replace(' ', '')}` }; });
    return [msgButtons(`مواعيدك القادمة:\n${lines}\n\nلإلغاء موعد اضغطي عليه:`, btns)];
  }

  async function blocked(contact) {
    const s = await store.settings();
    const max = Number(s.max_strikes ?? 2);
    return contact.booking_blocked || (max > 0 && Number(contact.strikes || 0) >= max);
  }
  function blockedReply() {
    return [msgText('للحجز تواصلي مع المنسقة مباشرة 🌸 تم تحويل رسالتك لها وبترد عليك بأقرب وقت.')];
  }

  /** Used by the server when a time frees up for a patient on the waiting list. */
  async function offerTimes(contact, serviceId, day, intro) {
    await store.saveContact({ bot_state: { service: serviceId } });
    return chooseTime({ service: serviceId }, day, 0, intro);
  }

  async function handle(contact, input) {
    const id = String(input.id || '');
    const text = String(input.text || '').trim();
    const st = contact.bot_state || {};
    const s = await store.settings();
    if (s.bot_enabled === 'false') return [];

    // talking to the doctor: stay silent unless the patient asks for the menu again (or 24h passed)
    if (contact.needs_reply) {
      const back = id.startsWith('m:') || /^(القائمة|قائمة|menu|0)$/i.test(text);
      if (!back && !id.startsWith('r:') && !id.startsWith('o:')) return [];
      await store.saveContact({ needs_reply: false, bot_state: null });
    }

    // buttons from templates (reminder, offers)
    if (id.startsWith('r:confirm:')) { const ok = await store.setApptStatus(id.slice(10), 'confirmed', contact.id); return [msgText(ok ? 'تم تأكيد موعدك ✅ ننتظرك 🌸' : 'لم نجد الموعد، اكتبي "مواعيدي" للتأكد.')]; }
    if (id.startsWith('r:cancel:') || id.startsWith('c:')) {
      const ok = await store.setApptStatus(id.startsWith('c:') ? id.slice(2) : id.slice(9), 'cancelled', contact.id);
      return [msgButtons(ok ? 'تم إلغاء موعدك. تحبين نحجز لك وقتاً آخر؟' : 'لم نجد الموعد.', [{ id: 'm:book', title: '📅 حجز موعد جديد' }, { id: 'm:menu', title: '↩️ القائمة' }])];
    }
    if (id === 'o:stop') { await store.saveContact({ opt_out: true }); return [msgText('تم إيقاف رسائل العروض. نقدر نخدمك في أي وقت 🌸')]; }
    if (id.startsWith('o:')) {
      const offer = (await store.offers(ymd(store.now()))).find((o) => o.id === id.slice(2));
      if (!offer) return menu('هذا العرض انتهى 🙏 هذه القائمة:');
      if (!offer.service_id) { await store.saveContact({ needs_reply: true }); return [msgText(`🔥 ${offer.title}\n${offer.details || ''}\nتم تحويلك للدكتورة لإكمال الحجز.`)]; }
      return chooseDay({ service: offer.service_id, offer: offer.id }, contact, `🔥 ${offer.title}\n${offer.details ? offer.details + '\n' : ''}💰 ${money(offer.price)}${offer.old_price ? ` بدل ${money(offer.old_price)}` : ''}`);
    }

    // booking is closed for patients with too many late cancellations / no-shows
    if (/^(m:book|s:|d:|t:|b:yes|w:)/.test(id) && await blocked(contact)) {
      await store.saveContact({ needs_reply: true, bot_state: null });
      return blockedReply();
    }

    // waiting list
    if (id === 'w:join') {
      if (!st.service || !store.waitJoin) return chooseService();
      const before = st.wait_before || addDays(ymd(store.now()), 15);
      await store.waitJoin(st.service, before);
      await store.saveContact({ bot_state: null });
      return [msgButtons(`تم ✅ أول ما يفضى وقت قبل ${dayLabel(before)} نرسل لك رسالة وتختارين الوقت.`, [{ id: 'm:menu', title: '↩️ القائمة' }])];
    }
    if (id.startsWith('w:')) {
      const e = store.waitEntry ? await store.waitEntry(id.slice(2), contact.id) : null;
      if (!e) return chooseService();
      return offerTimes(contact, e.service_id, e.offered_day, '🔔 هذي الأوقات الفاضية:');
    }

    // list / button replies of our own messages
    if (id === 'm:menu') return menu();
    if (id === 'm:book') return chooseService();
    if (id.startsWith('s:')) return chooseDay({ service: id.slice(2) }, contact);
    if (id.startsWith('d:')) {
      const [, day, page] = id.split(':');
      if (!st.service) return chooseService();
      return chooseTime(st, day, Number(page) || 0);
    }
    if (id.startsWith('t:')) {
      if (!st.service) return chooseService();
      const next = { ...st, slot: id.slice(2) };
      if (!contact.name) { await store.saveContact({ bot_state: { ...next, step: 'name' } }); return [msgText('ممتاز 👍 اكتبي اسمك الكامل لإكمال الحجز:')]; }
      await store.saveContact({ bot_state: next });
      return confirmCard(next);
    }
    if (id === 'b:yes') return book(contact, st);
    if (id === 'm:prices') {
      const list = await services();
      const fee = s.consult_fee ? `\n\n🩺 الكشفية: ${money(s.consult_fee)}${s.consult_note ? `\n${s.consult_note}` : ''}` : '';
      return [msgButtons(`💰 الأسعار:\n${list.map((x) => `• ${x.name}: ${priceText(x)}`).join('\n')}${fee}\n\n${s.price_note || 'ℹ️ الأسعار متغيرة حسب العروض المتاحة، ويمكنكم الاطلاع على العروض والأسعار من خانة العروض 🔥'}`, [{ id: 'm:book', title: '📅 حجز موعد' }, { id: 'm:offers', title: '🔥 العروض' }, { id: 'm:menu', title: '↩️ القائمة' }])];
    }
    // patients ask for the location all the time: one tap, the map link alone
    if (id === 'm:loc') {
      return [msgButtons(`📍 موقع ${s.clinic_name || 'العيادة'}${s.address ? '\n' + s.address : ''}\n\n${s.location_url || 'سنرسل لك الموقع حالاً 🌸'}${s.welcome_hours ? '\n\n🕐 ' + s.welcome_hours : ''}`, [{ id: 'm:book', title: '📅 حجز موعد' }, { id: 'm:menu', title: '📋 القائمة الكاملة' }])];
    }
    if (id === 'm:info') {
      const hours = await store.workHours();
      return [msgButtons(`📍 ${s.clinic_name || 'العيادة'}${s.address ? '\n' + s.address : ''}${s.location_url ? '\nالموقع: ' + s.location_url : ''}\n\n🕐 أوقات العمل:\n${hoursText(hours)}`, [{ id: 'm:book', title: '📅 حجز موعد' }, { id: 'm:menu', title: '↩️ القائمة' }])];
    }
    if (id.startsWith('b:')) {
      const x = offerBoards(s).find((y) => y.id === id.slice(2));
      if (!x) return handle(contact, { id: 'm:offers' });
      return [msgImage(x.image, '🔥 ' + x.title), msgButtons('حابة تحجزين من هذا العرض؟ اضغطي "حجز موعد" واختاري الوقت اللي يناسبك 🌸', [{ id: 'm:book', title: '📅 حجز موعد' }, { id: 'm:offers', title: '🔥 عروض أخرى' }, { id: 'm:human', title: '👩‍💼 اسألي المنسقة' }])];
    }
    if (id === 'm:offers') {
      const offers = await store.offers(ymd(store.now()));
      const bs = offerBoards(s);
      if (!offers.length && !bs.length) return menu('لا توجد عروض حالياً، تابعينا قريباً 🌸');
      return [msgList(bs.length ? (s.offers_intro || '🔥 عروضنا الحالية\nاختاري القسم وتوصلك لوحة العرض كاملة 👇') : '🔥 العروض الحالية:', 'العروض', bs.map((x) => ({ id: 'b:' + x.id, title: x.title, description: x.note || '' })).concat(offers.map((o) => { const [, m, d] = o.ends_on.split('-').map(Number); return { id: 'o:' + o.id, title: o.title, description: `${money(o.price)}${o.old_price ? ' بدل ' + money(o.old_price) : ''} · حتى ${d}/${m}` }; })), 'العروض')];
    }
    if (id === 'm:mine') return mine(contact);
    if (id === 'm:human') {
      await store.saveContact({ needs_reply: true, bot_state: null });
      return [msgText('تم تحويل رسالتك للدكتورة 👩‍⚕️ بترد عليك بأقرب وقت.\nاكتبي سؤالك هنا.\n(للرجوع للقائمة اكتبي: القائمة)')];
    }

    // free text
    if (st.step === 'name' && text) {
      const name = text.replace(/[\r\n]+/g, ' ').slice(0, 40);
      if (name.length < 2) return [msgText('اكتبي اسمك من فضلك:')];
      contact.name = name;
      const next = { ...st, step: null };
      await store.saveContact({ name, bot_state: next });
      return confirmCard(next);
    }
    // typed answers to the reminder: "تأكيد" / "إلغاء" / "تأجيل"
    if (/^[\s(*]*(تأكيد|تاكيد|أكد|اكد|أؤكد|مؤكد|confirm)/i.test(text)) {
      const up = (await store.upcoming(contact.id, store.now().toISOString())).filter((a) => a.status === 'booked').sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
      if (up.length && await store.setApptStatus(up[0].id, 'confirmed', contact.id)) return [msgText(`تم تأكيد موعدك ✅ ${dayLabel(ymd(up[0].starts_at))} الساعة ${timeLabel(up[0].starts_at)}\nننتظرك 🌸`)];
      return mine(contact);
    }
    if (/^[\s(*]*(إلغاء|الغاء|تأجيل|تاجيل|تغيير)/.test(text)) return mine(contact);
    if (/^(القائمة|قائمة|menu|0)$/i.test(text)) return menu();
    if (text) for (const [re, to] of KW) if (re.test(text)) return handle(contact, { id: to });
    return welcome(contact);
  }

  return { handle, offerTimes };
}
