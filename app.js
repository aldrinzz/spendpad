/* LavishTracker screen: keypad, tiles, sheets, local storage and Google Sheet sync.
   All budget maths lives in budget.js. */
(function () {
  'use strict';

  const B = window.Budget, Ask = window.Ask;
  // An update arriving on a weak connection can leave the phone with some new files and some old ones. This
  // version needs the matching budget.js and index.html: if they aren't there, drop the cached copies and load
  // again from the network (once per tab, so a real outage can't loop).
  const fits = B && typeof B.dayRun === 'function' && typeof B.piggy === 'function' && typeof B.dailyLimitFor === 'function'
    && ['ringArc', 'piggyVal', 'asks', 'pigFill'].every(id => document.getElementById(id));
  if (!fits) {
    let again = false;
    try { again = !sessionStorage.getItem('spendpad.healed'); sessionStorage.setItem('spendpad.healed', '1'); } catch (e) { /* no storage: don't loop */ }
    if (again) {
      (window.caches ? caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k)))) : Promise.resolve())
        .catch(() => {}).then(() => location.reload());
    } else if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('controllerchange', () => location.reload());
    return;
  }
  try { sessionStorage.removeItem('spendpad.healed'); } catch (e) { /* no storage */ }
  const $ = sel => document.querySelector(sel);
  const $$ = sel => document.querySelectorAll(sel);
  // Whole rupees as ₹500; amounts with paise as ₹99.50. A word joiner (U+2060) keeps a minus with its ₹
  // when a line wraps.
  const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
  const inr2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money = n => {
    const v = Math.round(n * 100) / 100, a = Math.abs(v);
    return (v < 0 ? '−\u2060₹' : '₹') + (a % 1 ? inr2.format(a) : inr.format(a));
  };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function fmtDate(s, weekday) {
    const [y, m, d] = s.split('-').map(Number);
    return (weekday ? WEEKDAYS[new Date(y, m - 1, d).getDay()] + ', ' : '') + d + ' ' + MONTHS[m - 1].slice(0, 3);
  }
  const monthName = mk => MONTHS[Number(mk.slice(5, 7)) - 1];
  const timeOf = ts => new Date(ts).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  // Whole percent while under the safe line; one decimal once over, so 30.1% never reads as "30%".
  const pctText = u => (u.room >= 0 ? Math.floor(u.pct) : Math.ceil(u.pct * 10) / 10) + '%';
  const METHOD = { card: 'Card', upi: 'UPI', bank: 'Bank' };
  const inDays = n => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : 'in ' + n + ' days');
  function ago(ts) {
    const m = Math.round((Date.now() - ts) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60);
    return h < 24 ? h + ' h ago' : Math.round(h / 24) + ' d ago';
  }

  // ---------- storage ----------
  // data is shared with the other phone through sync; device stays on this phone.
  const DATA_KEY = 'spendpad.data';
  const DEVICE_KEY = 'spendpad.device';
  function read(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } }
  function write(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage blocked: keep working in memory */ } }

  const data = Object.assign({ entries: {}, settings: {}, dirty: { entries: {}, settings: {} } }, read(DATA_KEY));
  // The shared Google Sheet's script link. Useless without the sync key, which only the two phones know.
  const SYNC_URL = 'https://script.google.com/macros/s/AKfycbxncOaIJ4tajl9lpX_0k7XlqT2HOZEF6opALqG0VKam7CxDiDK75SEqpOyMn6Cv0cZx/exec';
  const device = Object.assign({ owner: '1', syncUrl: '', syncKey: '', lastSync: 0, syncError: '' }, read(DEVICE_KEY));
  if (!device.syncUrl) device.syncUrl = SYNC_URL;

  // The household's numbers (names, salaries, balances, fixed costs) live only in the Google Sheet
  // and on the phones, never in this code: the app is public. A phone without them gets them on
  // its first sync. Changing SEED_VERSION resets every phone the next time the app opens: its
  // settings and entries are cleared and come back from the sheet, where only settings stamped at
  // SEED_AT or later count, and entries logged before the sheet's startAt are ignored (they're
  // inside the starting numbers). For a new fresh start, put the new numbers in the sheet with
  // that stamp (or type them under ⚙ → Starting numbers after the reset). The quick-notes list
  // (KEEP) survives a reset.
  const SEED_VERSION = 4;
  const SEED_AT = 1793634300000; // 2 Nov 2026, 9:15 pm IST
  const KEEP = ['notes'];
  const SEED = {
    settings: {
      // Quick notes offered after each spend; editable under ⚙. "subs" open a second row.
      notes: [
        { name: 'Petrol' },
        { name: 'Zomato/Swiggy', subs: ['Breakfast', 'Lunch', 'Dinner'] },
        { name: 'Zepto' }, { name: 'Eggs' }, { name: 'Milk' }, { name: 'Vegetables' }, { name: 'Fruits' },
        { name: 'Groceries (rice, flour etc.)' },
      ],
    },
  };
  if (data.seed !== SEED_VERSION) {
    const kept = {};
    for (const k of KEEP) if (data.settings[k]) kept[k] = data.settings[k];
    data.settings = {};
    data.entries = {};
    data.dirty = { entries: {}, settings: {} };
    for (const k in SEED.settings) {
      if (kept[k]) { data.settings[k] = kept[k]; continue; }
      data.settings[k] = { v: SEED.settings[k], t: SEED_AT };
      data.dirty.settings[k] = true; // pushed to the Google Sheet so it resets too
    }
    data.seed = SEED_VERSION;
    write(DATA_KEY, data);
  }
  // Settings added to the seed later reach phones that were already set up, without a reset.
  for (const k in SEED.settings) if (!data.settings[k]) data.settings[k] = { v: SEED.settings[k], t: 1 };
  const saveData = () => write(DATA_KEY, data);
  const saveDevice = () => write(DEVICE_KEY, device);

  // ---------- changes ----------
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  function addEntry(fields) {
    const now = Date.now();
    const e = Object.assign({ id: newId(), date: B.today(), ts: now, who: device.owner, method: null, deleted: false, t: now }, fields);
    data.entries[e.id] = e;
    data.dirty.entries[e.id] = true;
    changed();
    return e;
  }
  // Deletes are kept as a flag (not removed) so the other phone learns about them.
  // An edit to a spend that's already in the sheet remembers the spend as it was before this phone's first
  // unsent edit, and which fields changed, so a different edit made on the other phone meanwhile isn't lost.
  function editEntry(id, field, value) {
    const e = data.entries[id];
    if (!e) return;
    const cur = data.dirty.entries[id];
    if (cur !== true) {
      const d = cur && cur.base ? cur : { base: Object.assign({}, e), fields: [] };
      if (!d.fields.includes(field)) d.fields.push(field);
      data.dirty.entries[id] = d;
    }
    e[field] = value;
    e.t = Math.max(Date.now(), (e.t || 0) + 1);
    changed();
  }
  // The sheet keeps a missing note as '', a missing type as 'spend' and deleted as true or false, so a field
  // counts as unchanged when it's the same that way (a spend typed on the keypad has no note at all).
  const sheetValue = (f, v) => (f === 'note' ? (v ? String(v) : '') : f === 'type' ? String(v || 'spend') : f === 'deleted' ? v === true || v === 'true' : v);
  const sameField = (f, a, b) => sheetValue(f, a) === sheetValue(f, b);
  function setDeleted(id, deleted) { editEntry(id, 'deleted', deleted); }
  function setNote(id, note) { editEntry(id, 'note', note || ''); }
  // A spend just entered can be switched to "from next month's money" ('advance') and back, from the strip.
  function setType(id, type) { editEntry(id, 'type', type); }
  function setSettings(pairs) {
    const t = Date.now();
    for (const k in pairs) {
      data.settings[k] = { v: pairs[k], t };
      data.dirty.settings[k] = true;
    }
    changed();
  }
  function changed() {
    rev++;
    saveData();
    render(true);
    scheduleSync(800);
  }

  // ---------- main screen ----------
  let view = null;      // last computed numbers
  let countDelay = 0;   // lets the big number wait for the flying amount to land

  const RING = 2 * Math.PI * 44; // the dial's length (r = 44)
  // The dial's colour: green while most of today is left, through amber, to red as it runs out.
  const dialHue = f => (f >= 0.6 ? 150 : f >= 0.25 ? 38 + (f - 0.25) / 0.35 * 112 : -4 + f / 0.25 * 42);
  function render(animate) {
    const day = B.today();
    view = B.compute(data, day);
    view.day = day;
    const { daily: d, card: c, salary: s, cfg } = view;

    $('#dateLabel').textContent = fmtDate(day, true);

    const over = d.left < 0;
    const frac = d.available > 0 ? Math.min(1, d.spent / d.available) : 1;
    $('#todayLabel').textContent = over ? 'over today' : 'left today';
    countTo($('#todayLeft'), d.left, animate, n => money(Math.abs(n)));
    const leftText = money(Math.abs(d.left));
    $('#todayLeft').classList.toggle('long', leftText.length > 7 && leftText.length <= 9);
    $('#todayLeft').classList.toggle('xlong', leftText.length > 9);
    $('#todayBreak').innerHTML = breakdownHTML(d);
    $('#todaySpent').textContent = d.spent ? money(d.spent) + ' spent' : '';
    // The ring: how much of today's money is still there.
    const leftFrac = d.available > 0 ? Math.max(0, Math.min(1, d.left / d.available)) : 0;
    $('#ringArc').style.strokeDashoffset = String(RING * (1 - leftFrac));
    $('#ringArc').classList.toggle('empty', leftFrac === 0);
    $('#todayCard').style.setProperty('--dial-h', dialHue(leftFrac).toFixed(1));
    $('#todayCard').dataset.left = String(Math.round(leftFrac * 100));
    $('#todayCard').classList.toggle('over', over);
    $('#todayCard').classList.toggle('warn', !over && frac >= 0.8);

    countTo($('#salaryLeft'), s.left, animate);
    $('#salaryLeft').classList.toggle('neg', s.left < 0);

    countTo($('#cardOwed'), c.owed, animate);
    // Each bill is paid the day it's generated (the statement day), so that's the day shown.
    $('#cardDue').textContent = c.bill.overdue ? 'Overdue since ' + fmtDate(c.bill.overdueSince)
      : c.bill.left > 0 ? 'Bill out · pay it now' : 'Pay on ' + fmtDate(payDay(c)) + ' · ' + inDays(c.cycle.closesIn + 1);
    $('#cardTile').classList.toggle('overdue', c.bill.overdue);
    paintPiggy(animate);

    countTo($('#cycleCard'), c.cycle.card, animate);
    countTo($('#cycleUpi'), c.cycle.upi, animate);
    countTo($('#monthBank'), s.bank, animate);
    const who = cfg['name' + device.owner];
    if ($('#whoChip').textContent !== who) { $('#whoChip').textContent = who; fitAmount(); }
    paintAlerts(B.alerts(view, day), day);

    if (sheetName) keepSheetFresh();
  }

  const payDay = c => B.addDays(c.cycle.end, 1); // the next statement day: the bill is paid then

  // The piggy bank tile: what's in it (or, in a month using last month's, what's left to spend of that),
  // and a little pig that fills up as it grows.
  function paintPiggy(animate) {
    const p = view.piggy;
    countTo($('#piggyVal'), p.open ? p.toSpend : p.total, animate);
    $('#piggyVal').classList.toggle('long', money(p.open ? p.toSpend : p.total).length >= 11);
    $('#piggySub').innerHTML = p.open ? `to spend · <span class="nw">+${money(p.growing)}</span>` : p.perDay ? `<span class="nw">+${money(p.perDay)}</span> a day` : 'grows with what’s left';
    const frac = p.open ? (p.saved > 0 ? p.growing / p.saved : 0) : (p.endOfMonth > 0 ? p.total / p.endOfMonth : 0);
    $('#pigFill').style.transform = `translateY(${(47 - Math.max(0, Math.min(1, frac)) * 41).toFixed(2)}px)`;
  }

  // The month's last day: use its piggy bank next month, or add it to next month's. Either phone can answer.
  function choosePiggy(v) {
    const p = view.piggy;
    setSettings({ ['piggy:' + p.month]: v });
    buzz(15);
    toast(v === 'use' ? `${monthName(p.month)}’s piggy bank is yours to spend in ${monthName(p.next)}` : `Added to ${monthName(p.next)}’s piggy bank`);
    if (sheetName) refreshSheet();
  }

  // ---------- which version each phone runs ----------
  // Each phone notes (synced) that it runs this version. "Spread it" is only offered once another phone has
  // too: an older version leaves a spread spend out of all its numbers.
  // A phone set up again (its storage cleared, so no sync key yet) gets a new id, and rows written before then
  // may be its own old ones: only a row written since counts. The other phone writes its row again when it
  // sees a phone set up after its row was written, so that happens on its next sync.
  const APP_VERSION = 31;
  if (!device.id) { device.id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36); device.since = device.syncKey ? 0 : Date.now(); saveDevice(); }
  const otherRows = () => Object.keys(data.settings).filter(k => k.startsWith('seen:') && k !== 'seen:' + device.id).map(k => (data.settings[k] || {}).v || {});
  function noteVersion() {
    const k = 'seen:' + device.id, cur = (data.settings[k] || {}).v;
    // Written after the newest phone's set-up even if the clocks differ a little, so it's written once.
    const newest = Math.max(0, ...otherRows().map(o => o.since || 0)), joined = !!cur && newest > (cur.at || 0);
    if (!cur || cur.v < APP_VERSION || joined || Date.now() - (cur.at || 0) > 7 * 864e5) setSettings({ [k]: { v: APP_VERSION, at: Math.max(Date.now(), newest + 1), since: device.since || 0 } });
  }
  const otherPhoneReady = () => !device.syncKey || otherRows().some(o => (o.v || 0) >= APP_VERSION && (o.at || 0) >= (device.since || 0));

  // ---------- little moments ----------
  // A coin drops into the pig (each morning, and when a spend is paid from it), and the pig wobbles.
  function coinDrop() {
    if (reduceMotion) return;
    restartAnim($('#pigCoin'), 'drop-in');
    setTimeout(() => restartAnim($('.pig'), 'wiggle'), 380);
  }
  // Sparkles burst from today's card; each one takes itself away when its animation ends.
  function sparkle() {
    if (reduceMotion) return;
    const r = $('#todayCard').getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const colours = ['var(--good)', 'var(--hi)', '#F5B93B', '#FF8FB1'];
    for (let i = 0; i < 24; i++) {
      const el = document.createElement('i'), a = i / 24 * Math.PI * 2 + Math.random() * .35, dist = 80 + Math.random() * 100;
      el.className = 'spark';
      el.style.left = x + 'px'; el.style.top = y + 'px';
      el.style.setProperty('--dx', (Math.cos(a) * dist).toFixed(1) + 'px');
      el.style.setProperty('--dy', (Math.sin(a) * dist * .65).toFixed(1) + 'px');
      el.style.background = el.style.color = colours[i % colours.length];
      if (i % 3 === 0) el.style.borderRadius = '50%';
      el.addEventListener('animationend', () => el.remove());
      document.body.appendChild(el);
    }
  }
  // The first time the app is seen each day: a celebration if yesterday stayed under its limit, then
  // that day's coin into the piggy bank.
  function dailyMoments() {
    if (!view || document.hidden || device.momentDay === view.day) return;
    device.momentDay = view.day;
    saveDevice();
    const yd = B.addDays(view.day, -1), st = view.cfg.start;
    let y = view.daily.history.find(h => h.date === yd);
    // On the 1st, yesterday is last month's last day (unless the app started counting today).
    if (!y && st.date && yd >= st.date) y = B.compute(data, yd).daily;
    let wait = 350;
    // A day that spread a spend went over, even though it shows ₹0 left.
    if (y && y.left >= 0 && !(y.borrowed > 0)) {
      // On the 1st, yesterday's money only carried if both months have a set limit.
      const carried = y.date && B.monthOf(y.date) === view.daily.month ? true : Math.abs((view.daily.carry || 0) - y.left) < 0.01;
      setTimeout(() => { sparkle(); buzz(20); toast(carried ? `Under the limit yesterday · ${money(y.left)} carried over` : 'Under the limit yesterday'); }, wait);
      wait += 900;
    }
    if (view.piggy.perDay > 0) setTimeout(coinDrop, wait);
  }

  // Cards tilt towards the finger and glow where it presses; keys ripple out from it.
  function pressable(el) {
    const at = ev => {
      const r = el.getBoundingClientRect(), x = (ev.clientX - r.left) / r.width, y = (ev.clientY - r.top) / r.height;
      el.style.setProperty('--gx', (x * 100).toFixed(1) + '%');
      el.style.setProperty('--gy', (y * 100).toFixed(1) + '%');
      el.style.setProperty('--rx', ((.5 - y) * 6).toFixed(2) + 'deg');
      el.style.setProperty('--ry', ((x - .5) * 6).toFixed(2) + 'deg');
    };
    el.addEventListener('pointerdown', ev => { if (!reduceMotion) { at(ev); el.classList.add('pressing'); } });
    el.addEventListener('pointermove', ev => { if (el.classList.contains('pressing')) at(ev); });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(type, () => el.classList.remove('pressing'));
  }
  function ripple(el, ev) {
    if (reduceMotion) return;
    const r = el.getBoundingClientRect(), size = Math.max(r.width, r.height) * 2.2, dot = document.createElement('span');
    dot.className = 'ripple';
    dot.style.width = dot.style.height = size + 'px';
    dot.style.left = ev.clientX - r.left - size / 2 + 'px';
    dot.style.top = ev.clientY - r.top - size / 2 + 'px';
    dot.addEventListener('animationend', () => dot.remove());
    el.appendChild(dot);
  }

  // "₹631 + ₹100 carried over" / "₹631 − ₹200 overspent": the month's fixed daily limit plus what earlier days left.
  function breakdownHTML(d) {
    const more = !!(d.in || d.repay || d.borrowed);
    const moneyIn = d.in ? ` + <b class="pos">${money(d.in)}</b> in` : '';
    const repay = d.repay ? ` − <b class="neg">${money(d.repay)}</b> paying back` : '';
    const spread = d.borrowed ? ` + <b>${money(d.borrowed)}</b> spread` : '';
    if (!d.carry) return more ? `<b>${money(d.limit)}</b>${repay}${spread}${moneyIn}` : `Daily limit <b>${money(d.limit)}</b>`;
    const plus = d.carry > 0;
    // With more on the line, the shorter words keep it to as few lines as possible on a phone.
    const label = plus ? (more ? 'carried' : 'carried over') : (more ? 'over' : 'overspent');
    return `<b>${money(d.limit)}</b> ${plus ? '+' : '−'} <b class="${plus ? 'pos' : 'neg'}">${money(Math.abs(d.carry))}</b> ${label}${repay}${spread}${moneyIn}`;
  }
  // The same as a sum, for the Daily limit screen: "₹1,000 + ₹650 − ₹700 paying back = ₹950".
  function dayEquation(d) {
    let s = money(d.limit);
    if (d.carry) s += ` ${d.carry > 0 ? '+' : '−'} ${money(Math.abs(d.carry))}`;
    if (d.repay) s += ` − ${money(d.repay)} paying back`;
    if (d.borrowed) s += ` + ${money(d.borrowed)} spread`;
    if (d.in) s += ` + ${money(d.in)} in`;
    return s === money(d.limit) ? money(d.available) : `${s} = ${money(d.available)}`;
  }
  // Days until what's owed today is paid back: the rest of this month, then next month's days when they carry
  // on paying it back. 0 when it can't be told (the rest goes into a worked-out month's money).
  function paybackDays() {
    const d = view.daily;
    if (!(d.owe > 0)) return 0;
    let n = 0;
    for (const mk of [d.month, B.shiftMonth(d.month, 1)]) {
      for (const h of B.dayRun(view.cfg, view.entries, mk).days) {
        if (h.date <= view.day) continue;
        if (!(h.repay > 0)) return 0;
        n++;
        if (!(h.owe > 0)) return n;
      }
    }
    return 0;
  }

  // Warnings at the top. ✕ hides one until tomorrow; tapping it opens the matching sheet.
  function alertText(a) {
    if (a.id === 'card-overdue') return `Card bill ${money(a.amount)} overdue by ${a.days} day${a.days === 1 ? '' : 's'}`;
    if (a.id === 'card-due') return `Card bill ${money(a.amount)} due ${inDays(a.days)} (${fmtDate(a.date)})`;
    if (a.id === 'card-util') return `Card at ${pctText({ pct: a.pct, room: -1 })} of limit: pay ${money(a.amount)} to get back under ${a.safePct}%`;
    if (a.id === 'card-out') return `Card bill ${money(a.amount)} is out: pay it now`;
    if (a.id === 'over-today') return `Over today’s limit by ${money(a.amount)}`;
    return a.amount > 0 ? `This month’s money is used up: ${money(a.amount)} over` : 'This month’s money is used up';
  }
  let askShown = null; // the day and alerts the last-day question was last brought into view with
  function paintAlerts(list, day) {
    const hidden = device.dismissed || {}, shown = list.filter(a => a.id !== 'piggy-ask' && hidden[a.id] !== day);
    $('#alerts').innerHTML = shown.map(a =>
      `<div class="alert ${a.level}"><button type="button" class="alert-msg" data-sheet="${a.sheet}">${esc(alertText(a))}</button><button type="button" class="alert-x" data-dismiss="${a.id}" aria-label="Hide until tomorrow">✕</button></div>`
    ).join('');
    // The month's last day: the one question that needs an answer. It sits under today's card (so today's
    // number stays at the top), with its buttons right there.
    const ask = list.find(a => a.id === 'piggy-ask');
    $('#asks').innerHTML = ask
      ? `<div class="alert piggy-ask"><span class="alert-msg"><b>${monthName(ask.month)}’s piggy bank: ${money(ask.amount)} tonight.</b> Use it in ${monthName(ask.next)}?</span>
          <span class="alert-btns"><button type="button" class="btn small" data-piggy="use">Use it in ${monthName(ask.next)}</button><button type="button" class="btn small ghost" data-piggy="keep">Add to ${monthName(ask.next)}’s</button></span></div>`
      : '';
    // With alerts above it, its buttons can end up below the fold on a smaller phone: brought into view (after
    // the alerts have dropped in) when it first shows and whenever the alerts above it change, never otherwise,
    // so it doesn't fight scrolling back up to read them.
    const key = ask ? day + '|' + shown.map(a => a.id).join(',') : null;
    if (key && askShown !== key) {
      askShown = key;
      setTimeout(() => {
        const info = $('.info'), q = $('#asks'), box = info.getBoundingClientRect(), r = q.getBoundingClientRect();
        if (q.firstChild && r.bottom > box.bottom) info.scrollTop += Math.min(r.bottom - box.bottom + 8, r.top - box.top);
      }, 420);
    }
  }

  // Rolls a number from what is on screen to its new value.
  function countTo(el, to, animate, fmt) {
    fmt = fmt || money;
    const from = el._shown;
    cancelAnimationFrame(el._raf);
    if (!animate || reduceMotion || from == null || from === to) { el._shown = to; el.textContent = fmt(to); return; }
    const start = performance.now() + countDelay, dur = 600;
    const step = now => {
      const p = Math.max(0, Math.min(1, (now - start) / dur));
      el._shown = from + (to - from) * (1 - Math.pow(1 - p, 3));
      el.textContent = fmt(Number.isInteger(Math.round(to * 100) / 100) ? Math.round(el._shown) : el._shown);
      if (p < 1) el._raf = requestAnimationFrame(step);
    };
    el._raf = requestAnimationFrame(step);
  }

  function restartAnim(el, cls) { el.classList.remove(cls); void el.getBoundingClientRect(); el.classList.add(cls); }

  // ---------- haptics ----------
  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function buzz(ms) {
    if (navigator.vibrate) navigator.vibrate(ms);
    else if (isIOS) $('#hapLabel').click();
  }

  // ---------- keypad ----------
  const MAX_DIGITS = 7; // up to ₹99,99,999, plus up to 2 digits of paise
  let amount = '';

  function press(k) {
    hideStrip();
    const [whole, paise] = amount.split('.');
    if (k === 'del') amount = amount === '0.' ? '' : amount.slice(0, -1);
    else if (k === '.') { if (paise != null) return nudge(); amount = (amount || '0') + '.'; }
    else if (!amount && k === '0') return nudge();
    else if (paise != null ? paise.length >= 2 : whole.length >= MAX_DIGITS) return nudge();
    else amount += k;
    buzz(5);
    paintAmount(true);
  }
  function nudge() { restartAnim($('#amount'), 'shake'); buzz(25); }
  const typedAmount = () => Math.round(Number(amount) * 100) / 100 || 0;
  function paintAmount(bump) {
    const el = $('#amount');
    // While typing, show exactly what's been typed: "₹99." then "₹99.5".
    const [whole, paise] = amount.split('.');
    el.textContent = paise == null ? money(typedAmount()) : '₹' + inr.format(Number(whole) || 0) + '.' + paise;
    el.classList.toggle('empty', !amount);
    el.classList.toggle('long', el.textContent.length > 8);
    $('#pad').classList.toggle('ready', !!amount);
    fitAmount();
    if (bump && amount) restartAnim(el, 'bump');
  }
  // A long amount beside a long name: smaller digits, never cut off. (Widths here are whole pixels, so text a
  // fraction of a pixel too wide still counts as fitting; the box clips that fraction instead of drawing "…".)
  function fitAmount() {
    const el = $('#amount');
    el.style.fontSize = '';
    for (let fs = parseFloat(getComputedStyle(el).fontSize); el.scrollWidth > el.clientWidth && fs > 18;) {
      fs -= 2;
      el.style.fontSize = fs + 'px';
    }
  }

  // Card / UPI: one tap saves the amount; there is no separate "done" step.
  function log(method) {
    const n = typedAmount();
    if (!n) return nudge();
    const wasOver = view.daily.left < 0;
    fly();
    amount = '';
    paintAmount();
    countDelay = 320;
    const e = addEntry({ type: 'spend', amount: n, method });
    countDelay = 0;
    buzz(15);
    floatDelta(n);
    showStrip(e, money(n) + ' · ' + METHOD[method], !wasOver && view.daily.left < 0);
  }
  // The month whose money pays for a spend marked "from next month".
  const payMonth = e => monthName(B.shiftMonth(B.monthOf(e.date), 1));

  // ---------- quick notes ----------
  // rawNotes keeps unfinished rows for the editor; quickNotes is what the strip offers.
  const rawNotes = () => {
    const s = data.settings.notes;
    const list = s && Array.isArray(s.v) ? s.v : SEED.settings.notes;
    return list.filter(n => n && typeof n === 'object').map(n => ({ name: String(n.name || ''), subs: (Array.isArray(n.subs) ? n.subs : []).map(x => String(x).trim()).filter(Boolean) }));
  };
  const quickNotes = () => rawNotes().filter(n => n.name.trim()).map(n => ({ name: n.name.trim(), subs: n.subs }));
  // The meal that fits the time of day goes first and is highlighted: breakfast before 11, lunch until 4, then dinner.
  function orderSubs(subs) {
    const h = new Date().getHours();
    const want = h < 11 ? 'breakfast' : h < 16 ? 'lunch' : 'dinner';
    const i = subs.findIndex(x => x.toLowerCase() === want);
    if (i < 0) return subs.map(name => ({ name, hi: false }));
    return [{ name: subs[i], hi: true }].concat(subs.filter((x, j) => j !== i).map(name => ({ name, hi: false })));
  }

  // The strip after a spend: what was saved, Undo, and optional quick notes. It goes away when
  // the next amount is typed; picking a note attaches it and closes the strip.
  let strip = null; // { id, msg, over, mode: 'list' | 'subs' | 'type', parent }
  function showStrip(e, msg, over) {
    strip = { id: e.id, msg, over, mode: 'list', parent: null };
    paintStrip();
  }
  function hideStrip() {
    if (!strip) return;
    strip = null;
    const el = $('#strip');
    el.hidden = true;
    el.classList.remove('typing');
    el.innerHTML = '';
  }
  function paintStrip() {
    const el = $('#strip');
    if (!strip) { hideStrip(); return; }
    const e = data.entries[strip.id];
    const adv = !!e && e.type === 'advance', pig = !!e && e.type === 'piggy', spr = !!e && e.type === 'spread';
    const d = view.daily, backDays = paybackDays();
    const spreadMsg = backDays ? ` · paid back over ${backDays} day${backDays === 1 ? '' : 's'}` : d.owe > 0 ? ' · paid back from tomorrow' : ' · spread';
    const saved = esc(strip.msg) + (adv ? ' · from ' + payMonth(e) : pig ? ' · from the piggy bank' : spr ? spreadMsg : strip.over ? ' · over limit' : '') + (e && e.note ? ' · ' + esc(e.note) : '');
    let body;
    if (strip.mode === 'subs') {
      body = `<div class="chips"><button type="button" class="nchip back" data-strip="back">‹ Back</button>` +
        orderSubs(strip.parent.subs).map(x => `<button type="button" class="nchip${x.hi ? ' hi' : ''}" data-sub="${esc(x.name)}">${esc(x.name)}</button>`).join('') + '</div>';
    } else if (strip.mode === 'type') {
      body = `<div class="strip-type"><input id="stripInput" type="text" placeholder="Type a note" maxlength="60" autocomplete="off" enterkeyhint="done"><button type="button" class="nchip hi" data-strip="save">Save</button></div>`;
    } else {
      // First chip: pay for this spend out of next month's money instead of today's limit (tap again to undo).
      const nextChip = e ? `<button type="button" class="nchip next${adv ? ' hi' : ''}" data-strip="next" aria-pressed="${adv}">${adv ? '✓ ' : ''}From ${payMonth(e)}</button>` : '';
      // In a month using last month's piggy bank: pay for this spend out of it (only if it has enough).
      const p = view.piggy;
      const pigChip = e && p.open && (pig || p.toSpend >= e.amount)
        ? `<button type="button" class="nchip next${pig ? ' hi' : ''}" data-strip="piggy" aria-pressed="${pig}">${pig ? '✓ ' : ''}From piggy bank</button>` : '';
      // A spend that takes today over: pay the overspend back slowly instead of all of it tomorrow.
      const spreadChip = e && (spr || (e.type === 'spend' && e.date === view.day && d.left < 0))
        ? `<button type="button" class="nchip next${spr ? ' hi' : ''}" data-strip="spread" aria-pressed="${spr}">${spr ? '✓ ' : ''}Spread it</button>` : '';
      body = '<div class="chips">' + pigChip + spreadChip + nextChip + quickNotes().map((n, i) => `<button type="button" class="nchip${n.subs.length ? ' more' : ''}" data-note="${i}">${esc(n.name)}</button>`).join('') +
        '<button type="button" class="nchip type" data-strip="type">✎ Type</button></div>';
    }
    el.innerHTML = `<div class="strip-head"><span class="saved"><span class="ok">✓</span>${saved}</span><button type="button" data-strip="undo">Undo</button><button type="button" class="strip-x" data-strip="close" aria-label="Close">✕</button></div>` + body;
    el.hidden = false;
    el.classList.toggle('typing', strip.mode === 'type');
    if (strip.mode === 'type') { const inp = $('#stripInput'); inp.focus(); }
  }
  function noteDone(text) {
    if (!strip) return;
    const id = strip.id;
    setNote(id, text);
    buzz(10);
    strip.mode = 'list';
    $('#strip').classList.remove('typing');
    paintStrip();
    const keep = strip;
    setTimeout(() => { if (strip === keep) hideStrip(); }, 1100);
  }

  // The typed amount flies up into "left today".
  function fly() {
    if (reduceMotion) return;
    const src = $('#amount'), dst = $('#todayLeft');
    const a = src.getBoundingClientRect(), b = dst.getBoundingClientRect();
    const ghost = src.cloneNode(true);
    ghost.removeAttribute('id');
    ghost.className = 'amount fly';
    Object.assign(ghost.style, { left: a.left + 'px', top: a.top + 'px', height: a.height + 'px', lineHeight: a.height + 'px' });
    document.body.appendChild(ghost);
    const dx = b.left - a.left, dy = b.top + b.height / 2 - (a.top + a.height / 2);
    ghost.animate(
      [{ transform: 'translate(0, 0) scale(1)', opacity: 1 }, { transform: `translate(${dx}px, ${dy}px) scale(.5)`, opacity: 0 }],
      { duration: 460, easing: 'cubic-bezier(.3, .7, .2, 1)' }
    ).onfinish = () => ghost.remove();
    setTimeout(() => restartAnim($('#todayCard'), 'pop'), 330);
  }

  function floatDelta(n) {
    if (reduceMotion) return;
    const r = $('#todayCard').getBoundingClientRect();
    const el = document.createElement('span');
    el.className = 'delta';
    el.textContent = money(-n);
    el.style.right = innerWidth - r.right + 16 + 'px';
    el.style.top = r.top + 40 + 'px';
    el.addEventListener('animationend', () => el.remove());
    document.body.appendChild(el);
  }

  // ---------- toast ----------
  let toastTimer = 0;
  function toast(msg, undo) {
    const el = $('#toast');
    el.style.setProperty('--toast-bottom', innerHeight - $('#pad').getBoundingClientRect().top + 72 + 'px');
    el.innerHTML = `<span>${esc(msg)}</span>` + (undo ? '<button type="button">Undo</button>' : '');
    if (undo) el.querySelector('button').onclick = () => { el.classList.remove('show'); undo(); };
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), undo ? 5000 : 1800);
  }

  // ---------- sheets ----------
  let sheetName = null;

  const head = title => `<div class="sheet-head"><h2>${title}</h2><button class="x" type="button" data-act="close" aria-label="Close">✕</button></div>`;
  const calc = (key, cls) => `<span class="${cls || ''}" data-calc="${key}"></span>`;

  function moneyField(label, key, value, opts) {
    opts = opts || {};
    const hint = opts.hint ? `<small>${opts.hint}</small>` : '';
    const type = opts.signed ? 'type="number" data-signed="1"' : 'type="text" inputmode="decimal"';
    // Calculator fields (data-ckey) only change its draft; everything else saves straight away.
    return `<label class="field"><span>${label}${hint}</span><span class="money-in"><input ${type} ${opts.calc ? 'data-ckey' : 'data-key'}="${key}" value="${value == null ? '' : esc(value)}" placeholder="${esc(opts.placeholder || '0')}" autocomplete="off"></span></label>`;
  }
  const freshField = (label, id, value, hint) =>
    `<label class="field"><span>${label}${hint ? `<small>${hint}</small>` : ''}</span><span class="money-in"><input id="${id}" type="text" inputmode="decimal" value="${value == null ? '' : esc(value)}" placeholder="0" autocomplete="off"></span></label>`;
  const dayField = (label, key, value, hint) =>
    `<label class="field"><span>${label}<small>${hint}</small></span><input type="text" inputmode="numeric" pattern="[0-9]*" data-key="${key}" value="${esc(value)}" autocomplete="off"></label>`;
  const textField = (label, key, value, placeholder) =>
    `<label class="field"><span>${label}</span><input class="text" type="text" data-type="text" data-key="${key}" value="${esc(value)}" placeholder="${esc(placeholder || '')}" autocomplete="off"></label>`;

  function entryRow(e) {
    const name = view.cfg['name' + e.who] || '';
    if (e.type === 'in') {
      return `<li><i class="pill in">In</i><span class="meta">${fmtDate(e.date)}, ${timeOf(e.ts)} · ${esc(name)}${e.note ? `<span class="note-text">${esc(e.note)}</span>` : ''}</span><b class="pos">+\u2060${money(e.amount)}</b><button class="del" type="button" data-act="del" data-id="${esc(e.id)}" aria-label="Delete">✕</button></li>`;
    }
    const pill = e.type === 'pay' ? '<i class="pill pay">Paid</i>' : `<i class="pill ${METHOD[e.method] ? e.method : 'card'}">${METHOD[e.method] || 'Card'}</i>`;
    const when = (e.type === 'pay' ? fmtDate(e.date) + ', ' : '') + timeOf(e.ts);
    const spend = e.type === 'spend' || e.type === 'spread' || e.type === 'advance' || e.type === 'piggy', adv = e.type === 'advance' || e.type === 'piggy';
    const note = spend
      ? (e.note ? `<span class="note-text">${esc(e.note)}</span>` : '<span class="note-add">+ note</span>')
      : '';
    // A spend paid from next month's money is listed on its day but not added to the day's total.
    const tag = adv ? `<span class="next-tag">${e.type === 'piggy' ? 'From the piggy bank' : `From ${payMonth(e)}’s money`} · not in today’s total</span>`
      : e.type === 'spread' ? '<span class="next-tag">Spread · paid back over the next days</span>' : '';
    const main = `${pill}<span class="meta">${when} · ${esc(name)}${tag}${note}</span>`;
    const left = spend
      ? `<button class="note-btn" type="button" data-act="noteEdit" data-id="${esc(e.id)}">${main}</button>`
      : main;
    return `<li${adv ? ' class="next"' : ''}>${left}<b>${money(e.amount)}</b><button class="del" type="button" data-act="del" data-id="${esc(e.id)}" aria-label="Delete">✕</button></li>`;
  }

  function dayBlock(h, list, isToday) {
    const tag = h.borrowed > 0 ? `<span class="tag neg">${money(-h.borrowed)} spread</span>`
      : `<span class="tag ${h.left < 0 ? 'neg' : 'pos'}">${h.left < 0 ? money(h.left) : '+' + money(h.left)}</span>`;
    const items = list.length ? list.map(entryRow).join('') : '<li class="empty-note">No spends</li>';
    return `<details${isToday ? ' open' : ''}><summary><span class="d">${isToday ? 'Today' : fmtDate(h.date, true)}</span><span class="num">${money(h.spent)} of ${money(h.available)}</span>${tag}</summary><ul class="list">${items}</ul></details>`;
  }

  const live = type => view.entries.filter(e => e.type === type);

  let freshArmed = 0; // until when a first tap on "Start fresh" waits for the second (kept across screen rebuilds)
  let noteTarget = null, noteReturn = null; // entry being given a note, and the sheet to go back to

  // The card bill that existed when the app was started (paid from the next month's money).
  const oldBill = () => { const st = view.cfg.start; return st.bill + st.cycleCard + st.cycleUpi; };
  // Salaries and fixed costs are edited for this month or from next month on (next by default).
  // In the start month only "from next month" exists: October runs on the bank balance it started with.
  let editWhen = 'next';
  const editTarget = () => {
    const mk = view.daily.month;
    return view.salary.inStart || editWhen === 'next' ? B.shiftMonth(mk, 1) : mk;
  };
  // The statement day now in force (changes are dated, so bills already made keep theirs).
  const statementDayNow = () => {
    const ch = view.cfg.statementChanges || [];
    return ch.length ? ch[ch.length - 1].day : view.cfg.statementDay;
  };
  // Editing only this month must not change next month: if next month has no amount of its own yet,
  // pin it to what it inherits now. The pin carries the source's timestamp, so it never beats an edit
  // the other phone made to next month.
  function pinNextMonth(prefix, inherited) {
    const nmk = B.shiftMonth(view.daily.month, 1), key = prefix + ':' + nmk;
    const cur = data.settings[key];
    if (cur && cur.v != null && cur.v !== '') return;
    const earlier = Object.keys(data.settings).filter(k => k.startsWith(prefix + ':') && /^\d{4}-\d{2}$/.test(k.slice(prefix.length + 1)) && k.slice(prefix.length + 1) < nmk).sort();
    const src = earlier.length ? data.settings[earlier[earlier.length - 1]] : data.settings[prefix];
    data.settings[key] = { v: JSON.parse(JSON.stringify(inherited)), t: Math.max(src ? src.t : 1, cur ? cur.t : 0) };
    data.dirty.settings[key] = true;
    // Show the kept amount in next month's box, if it's on screen (and not being typed in).
    const box = $(`#sheetBody [data-key="${key}"]`);
    if (box && box !== document.activeElement && typeof inherited !== 'object') box.value = inherited;
  }
  function setFixed(list) {
    const target = editTarget();
    if (target === view.daily.month) pinNextMonth('fixed', B.fixedFor(view.cfg, B.shiftMonth(target, 1)));
    setSettings({ ['fixed:' + target]: list });
  }

  // ---------- daily limit calculator ----------
  // A what-if copy of the settings: change any number and watch the daily limits move. Nothing in the
  // app changes until Save; closing keeps the changes for when it's opened again. The numbers come from
  // the same rules the app runs on (budget.js plan), so what it shows is what the app will do.
  let calcState = null; // { month, which: 'cur' | 'next', over: { settingKey: value } }
  // ---------- ask ----------
  // The conversation lives in memory only: it's gone when the app is closed, and never synced.
  const askState = { log: [], pending: null, draft: '' };
  const askCtx = () => ({ r: view, B, today: view.day, floor: view.cfg.askFloor });
  const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  function askBubble(m, last) {
    if (m.you) return `<div class="msg you">${esc(m.text)}</div>`;
    const a = m.a;
    return `<div class="msg bot">
      ${a.verdict ? `<span class="verdict ${a.verdict}">${a.verdict === 'yes' ? 'Yes' : 'No'}</span>` : ''}
      ${a.text.map(t => `<p>${md(t)}</p>`).join('')}
      ${a.lines.length ? `<div class="msg-lines">${a.lines.map(l => `<div class="row"><span>${esc(l[0])}</span><b class="num">${esc(l[1])}${l[2] ? `<small>${esc(l[2])}</small>` : ''}</b></div>`).join('')}</div>` : ''}
      ${a.note ? `<p class="msg-note">${esc(a.note)}</p>` : ''}
      ${a.options.length && last ? `<div class="msg-opts">${a.options.map((o, j) => `<button type="button" class="nchip" data-act="askOpt" data-j="${j}">${esc(o.label)}</button>`).join('')}</div>` : ''}
      ${a.chips.length ? `<div class="msg-opts">${a.chips.map(c => `<button type="button" class="nchip" data-act="askChip" data-q="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : ''}
    </div>`;
  }
  function runAsk(text, q) {
    text = String(text || '').trim();
    if (!text) return;
    q = q || Ask.follow(askState.pending, Ask.parse(text, view.day));
    const a = Ask.answer(q, askCtx());
    askState.log.push({ you: true, text }, { a });
    if (askState.log.length > 40) askState.log.splice(0, askState.log.length - 40);
    askState.pending = a.pending;
    askState.draft = '';
    refreshSheet();
    const sheet = $('.sheet');
    sheet.scrollTop = sheet.scrollHeight;
  }

  const PINNED = ['salary1', 'salary2', 'emergency', 'fixed'];
  const inheritedFor = (cfg, prefix, mk) => prefix === 'fixed' ? B.fixedFor(cfg, mk)
    : prefix === 'emergency' ? B.emergencyFor(cfg, mk) : B.salaryFor(cfg, mk, prefix === 'salary1' ? 1 : 2);
  const calcMonth = () => (calcState.which === 'cur' ? view.daily.month : B.shiftMonth(view.daily.month, 1));
  // The settings as they'd be after Save. Changing this month only keeps next month's amount, as the other screens do.
  function calcSettings() {
    const s = Object.assign({}, data.settings), mk = view.daily.month, nmk = B.shiftMonth(mk, 1), over = calcState.over;
    for (const p of PINNED) {
      const k = p + ':' + nmk, cur = data.settings[k];
      if ((p + ':' + mk) in over && !(k in over) && !(cur && cur.v != null && cur.v !== '')) s[k] = { v: inheritedFor(view.cfg, p, nmk), t: 0 };
    }
    for (const k in over) s[k] = { v: over[k], t: 0 };
    return s;
  }
  const calcView = () => B.compute({ settings: calcSettings(), entries: data.entries }, view.day);
  // What a key holds now, so typing the same amount back isn't counted as a change.
  function realValue(key) {
    const cfg = view.cfg, m = /^(\w+):(\d{4}-\d{2})$/.exec(key);
    if (m && m[1] === 'dailyLimit') {
      // What that month gets in the draft without this edit: an earlier month's draft limit carries into it.
      const s = calcSettings();
      if (key in data.settings) s[key] = data.settings[key]; else delete s[key];
      return B.dailyLimitFor(B.configFrom(s), m[2]);
    }
    if (m) return inheritedFor(cfg, m[1], m[2]);
    return { dailyCap: cfg.dailyCap, startBank: cfg.start.bank, startFixedDue: cfg.start.fixedDue }[key];
  }
  function setOver(key, v) {
    if (JSON.stringify(v) === JSON.stringify(realValue(key))) delete calcState.over[key];
    else calcState.over[key] = v;
  }
  // The fixed-cost rows as typed (an unfinished new row is kept).
  function calcFixedRows() {
    const now = B.fixedFor(B.configFrom(calcSettings()), calcMonth());
    return Array.from($$('#sheetBody [data-cfield="name"]'), el => {
      const i = el.dataset.cfixed, n = B.parseMoney($(`#sheetBody [data-cfixed="${i}"][data-cfield="amount"]`).value);
      return { name: el.value.trim(), amount: n == null ? 0 : n, via: (now[i] && now[i].via) || 'bank' };
    });
  }
  function onCalcInput(inp) {
    if (inp.dataset.ckey) {
      const key = inp.dataset.ckey, n = B.parseMoney(inp.value);
      // A set limit carries into later months, so emptying the box saves 0: "work it out" from this month on.
      if (key.startsWith('dailyLimit:')) setOver(key, n > 0 ? n : realValue(key) ? 0 : null);
      else if (key === 'dailyCap') {
        const c = view.cfg.dailyCap;
        setOver(key, n > 0 ? { from: c ? c.from : view.daily.month, amount: n } : null);
      } else setOver(key, n == null ? 0 : n); // an empty box is ₹0
    } else if (inp.dataset.cfixed != null) setOver('fixed:' + calcMonth(), calcFixedRows());
    else return;
    updateCalc();
  }
  // With the daily limit box empty: money ÷ days, under the cap.
  function autoLimit(p, cfg) {
    const cap = cfg.dailyCap && p.month >= cfg.dailyCap.from ? cfg.dailyCap.amount : null;
    return cap != null && p.auto > cap ? cap : p.auto;
  }
  const CV = {
    carried: p => money(p.carried),
    leftNote: (p, q) => {
      if (p === q.cur) return 'in the bank on the 1st, piggy bank included';
      return p.carried >= q.cur.emergency + q.cur.savedBefore + q.cur.saved ? 'its piggy bank, still in the bank' : 'less than its piggy bank: overspent';
    },
    fixedTotal: p => money(-(p.fixed + p.fixedCard)),
    savedBefore: p => money(-p.savedBefore),
    card: p => money(-p.card),
    borrowed: p => money(-p.borrowed),
    money: p => money(p.money),
    carry: p => money((p.carry || 0) + (p.owed || 0)),
    owed: p => money(-(p.owed || 0)),
    perDayLabel: p => `÷ ${p.days} days`,
    perDay: p => money(p.auto) + ' a day',
    result: p => {
      const M = monthName(p.month), N = monthName(B.shiftMonth(p.month, 1));
      if (p.set) {
        const total = `${money(p.set)} × ${p.days} days = ${money(p.set * p.days)}.`;
        if (p.borrow > 0) return `${total} That’s ${money(p.borrow)} more than ${M} has, so it comes out of ${N}.`;
        if (p.saved > 0) return `${total} The other ${money(p.saved)} goes into the piggy bank.`;
        return `${total} That uses exactly ${M}’s money.`;
      }
      if (p.money <= 0) return `${M} has no money left to spend${p.money < 0 ? ` (${money(-p.money)} short)` : ''}. Set a daily limit to borrow it from ${N}.`;
      if (p.saved > 0) return `Works itself out: capped at ${money(p.cap)} a day, and the other ${money(p.saved)} goes into the piggy bank.`;
      return `Works itself out: ${money(p.limit)} a day. Whatever isn’t spent carries into ${N}.`;
    },
    thenLabel: (p, q) => `${monthName(q.next.month)} then`,
    then: (p, q) => `${money(q.next.limit)}/day` + (q.next.borrow > 0 ? ` · ${money(q.next.borrow)} from ${monthName(B.shiftMonth(q.next.month, 1)).slice(0, 3)}` : q.next.saved > 0 ? ` · +\u2060${money(q.next.saved)} saved` : ''),
  };
  const CSHOW = { borrowed: p => p.borrowed > 0, savedBefore: p => p.savedBefore > 0, carry: p => Math.abs((p.carry || 0) + (p.owed || 0)) >= 0.01, owed: p => p.owed > 0 };
  function updateCalc() {
    if (sheetName !== 'calc' || !calcState) return;
    const cv = calcView(), q = cv.plan, p = q[calcState.which];
    for (const el of $$('#sheetBody [data-cv]')) el.textContent = CV[el.dataset.cv](p, q);
    for (const el of $$('#sheetBody [data-cshow]')) el.hidden = !CSHOW[el.dataset.cshow](p, q);
    const lim = $(`#sheetBody [data-ckey="dailyLimit:${p.month}"]`);
    if (lim) lim.placeholder = inr.format(autoLimit(p, cv.cfg));
    const foot = $('#calcFoot'), dirty = String(Object.keys(calcState.over).length > 0);
    if (foot && foot.dataset.dirty !== dirty) { foot.dataset.dirty = dirty; foot.innerHTML = calcFootInner(dirty === 'true'); }
  }
  const calcFootInner = dirty => dirty
    ? '<button class="btn ghost" type="button" data-act="calcReset">Undo changes</button><button class="btn save" type="button" data-act="calcSave">Save</button>'
    : '<button class="btn done" type="button" data-act="close">Done</button>';

  const SHEETS = {
    ask() {
      const log = askState.log;
      const intro = Ask.answer({ intent: 'help' }, askCtx());
      intro.text = [`Ask about your money in your own words: a spend, something to save up for, or where you stand. It works it out with the same rules as the calculator, on this phone.`]
        .concat(`It says **No** when a month's daily limit would drop below ${money(view.cfg.askFloor)} (change that in ⚙).`, intro.text);
      return head('Ask') + `<div id="askLog" class="ask-log">${log.length ? log.map((m, i) => askBubble(m, i === log.length - 1)).join('') : askBubble({ a: intro }, true)}</div>`;
    },
    note() {
      const e = data.entries[noteTarget];
      if (!e) return head('Note') + '<p class="note">That spend is gone.</p>';
      const picks = quickNotes().flatMap(n => (n.subs.length ? n.subs.map(x => n.name + ' · ' + x) : [n.name]));
      return head('Note') + `
        <p class="note">${money(e.amount)} · ${METHOD[e.method] || 'Card'} · ${fmtDate(e.date, true)}, ${timeOf(e.ts)}${e.type === 'advance' ? ` · from ${payMonth(e)}’s money` : e.type === 'piggy' ? ' · from the piggy bank' : e.type === 'spread' ? ' · spread' : ''}</p>
        <div class="group"><div class="note-pick">${picks.map(p => `<button type="button" class="nchip${p === e.note ? ' hi' : ''}" data-act="notePick" data-note="${esc(p)}">${esc(p)}</button>`).join('')}</div></div>
        <div class="group"><div class="strip-type"><input id="noteInput" type="text" value="${esc(e.note || '')}" placeholder="Or type a note" maxlength="60" autocomplete="off" enterkeyhint="done"><button type="button" class="nchip hi" data-act="noteSave">Save</button></div></div>
        ${e.note ? '<button class="btn ghost wide" type="button" data-act="noteClear">Remove the note</button>' : ''}`;
    },

    today() {
      const d = view.daily, mk = d.month;
      const byDay = {};
      for (const e of live('spend').concat(live('spread'), live('advance'), live('piggy'), live('in'))) if (B.monthOf(e.date) === mk) (byDay[e.date] = byDay[e.date] || []).push(e);
      const days = d.history.map(h => dayBlock(h, (byDay[h.date] || []).sort((a, b) => b.ts - a.ts), h.date === view.day)).join('');
      return head('Daily limit') + `
        <div class="group">
          <div class="row"><span>Left today</span><b class="big">${calc('todayLeft')}</b></div>
          <div class="row"><span>${monthName(mk)}’s daily limit</span>${calc('monthLimit', 'num')}</div>
          <div class="row"><span>Today</span>${calc('todayAvail', 'num wrap')}</div>
          <div class="row"><span>Tomorrow (if nothing more today)</span>${calc('tomorrow', 'num wrap')}</div>
          ${d.owe > 0 ? `<div class="row"><span>Still to pay back<small class="sub-note">${d.tomorrow.repay > 0 ? `${money(d.tomorrow.repay)} tomorrow` : `the rest goes into ${monthName(d.nextMonth.month)}’s money`}</small></span>${calc('oweLeft', 'num')}</div>` : ''}
        </div>
        <h3>${monthName(d.nextMonth.month)}, as it stands</h3>
        <div class="group">
          <div class="row"><span>Left in the bank (piggy bank included)</span>${calc('npCarried', 'num')}</div>
          <div class="row"><span>+ Salaries</span>${calc('npSalary', 'num pos')}</div>
          <div class="row"><span>− Fixed costs</span>${calc('npFixed', 'num neg')}</div>
          ${d.nextMonth.parts.fixedCard ? `<div class="row"><span>− Fixed costs on the card</span>${calc('npFixedCard', 'num neg')}</div>` : ''}
          <div class="row"><span>− Piggy bank${d.nextMonth.parts.emergencyPlanned ? ' and emergency fund' : ''}</span>${calc('npEmerg', 'num neg')}</div>
          ${d.nextMonth.parts.cardDebt < 0
            ? `<div class="row"><span>+ Card credit (paid ahead)</span>${calc('npCardCredit', 'num pos')}</div>`
            : `<div class="row"><span>− Card bill still to pay</span>${calc('npCard', 'num neg')}</div>`}
          <div class="row total"><span>Money for ${monthName(d.nextMonth.month)}</span><b class="num">${calc('npPool')}</b></div>
        </div>
        <div class="group">
          <div class="row"><span>If nothing more is spent in ${monthName(mk)}</span>${calc('nextStop', 'num wrap')}</div>
          <div class="row"><span>If every day’s limit gets used</span>${calc('nextFull', 'num wrap')}</div>
        </div>
        <h3>Daily limits</h3>
        <div class="group">
          <div class="row"><span>${monthName(mk)}</span>${calc('limCur', 'num')}</div>
          <div class="row"><span>${monthName(d.nextMonth.month)}<small class="sub-note">if ${monthName(mk)} sticks to its limit</small></span>${calc('limNext', 'num')}</div>
          <div class="row"><span>Most per day</span>${calc('limCap', 'num')}</div>
        </div>
        ${d.borrow > 0 ? `<div class="group"><div class="row"><span>Coming out of ${monthName(d.nextMonth.month)}</span><b class="num neg">${money(d.borrow)}</b></div></div>` : ''}
        <h3>${monthName(mk)} so far</h3>
        <div class="group days">${days}</div>`;
    },

    calc() {
      if (!calcState || calcState.month !== view.daily.month) calcState = { month: view.daily.month, which: 'cur', over: {} };
      const cv = calcView(), q = cv.plan, p = q[calcState.which], cfg = cv.cfg, mk = p.month, M = monthName(mk);
      const prev = monthName(B.shiftMonth(mk, -1)), isCur = p === q.cur;
      const f = (label, key, value, opts) => moneyField(label, key, value, Object.assign({ calc: true }, opts));
      const seg = `<div class="seg">${[['cur', q.cur.month], ['next', q.next.month]].map(([k, m]) =>
        `<button type="button" data-act="calcWhich" data-which="${k}" class="${calcState.which === k ? 'on' : ''}">${monthName(m)}</button>`).join('')}</div>`;
      const card = p.card > 0 ? `<div class="row"><span>− Card bill to pay</span><b class="num neg" data-cv="card"></b></div>`
        : p.card < 0 ? `<div class="row"><span>+ Card credit (paid ahead)</span><b class="num pos" data-cv="card"></b></div>` : '';
      const total = `<div class="row" data-cshow="borrowed"><span>− Borrowed by ${prev}</span><b class="num neg" data-cv="borrowed"></b></div>
          <div class="row total"><span>${M}’s money</span><b class="num" data-cv="money"></b></div>
          <div class="row" data-cshow="carry"><span>Of it, carried into the 1st<small class="sub-note">${prev}’s last day</small></span><b class="num" data-cv="carry"></b></div>
          <div class="row" data-cshow="owed"><span>Still being paid back<small class="sub-note">a spread, from the 1st</small></span><b class="num neg" data-cv="owed"></b></div>
          <div class="row"><span data-cv="perDayLabel"></span><b class="num" data-cv="perDay"></b></div>`;
      const grow = isCur ? 0 : p.emergency - q.cur.emergency;
      // The emergency fund was replaced by the piggy bank; it only shows if a month still has one.
      const emergency = p.emergency ? f('− Emergency fund', 'emergency:' + mk, p.emergency, { hint: grow > 0 ? `${money(grow)} more than ${prev}` : 'kept aside in the bank' }) : '';
      let lines;
      if (p.start) {
        lines = `<div class="group">
            ${f(`In the bank on ${fmtDate(p.from)}`, 'startBank', cfg.start.bank)}
            ${f('− Fixed costs still to pay', 'startFixedDue', cfg.start.fixedDue, { hint: 'this month' })}
            ${emergency}
            ${card}${total}
          </div>`;
      } else {
        const rows = B.fixedFor(cfg, mk).map((x, i) => `<div class="field fixed-row">
            <input class="text" type="text" data-cfixed="${i}" data-cfield="name" value="${esc(x.name)}" placeholder="Name" autocomplete="off">
            <span class="money-in"><input type="text" inputmode="numeric" data-cfixed="${i}" data-cfield="amount" value="${esc(x.amount)}" placeholder="0" autocomplete="off"></span>
            <button class="via ${x.via}" type="button" data-act="cFixedVia" data-i="${i}" aria-label="Paid by">${x.via === 'card' ? 'Card' : 'Bank'}</button>
            <button class="del" type="button" data-act="cFixedDel" data-i="${i}" aria-label="Remove">✕</button></div>`).join('');
        lines = `<div class="group">
            <div class="row"><span>Left from ${prev}<small class="sub-note" data-cv="leftNote"></small></span><b class="num" data-cv="carried"></b></div>
            ${f('+ ' + esc(cfg.name1), 'salary1:' + mk, p.s1, { hint: 'salary' })}
            ${f('+ ' + esc(cfg.name2), 'salary2:' + mk, p.s2, { hint: 'salary' })}
          </div>
          <h3>Fixed costs</h3>
          <div class="group">
            ${rows || '<p class="empty-note">No fixed costs</p>'}
            <div class="row total"><span>− Fixed costs</span><b class="num neg" data-cv="fixedTotal"></b></div>
          </div>
          <button class="btn ghost wide" type="button" data-act="cFixedAdd">Add a fixed cost</button>
          <h3>Kept aside</h3>
          <div class="group">
            ${emergency}
            <div class="row" data-cshow="savedBefore"><span>− Piggy bank<small class="sub-note">kept aside in the bank</small></span><b class="num neg" data-cv="savedBefore"></b></div>
            ${card}${total}
          </div>`;
      }
      return head('Daily limit calculator') + seg + `
        ${lines}
        <h3>${M}’s daily limit</h3>
        <div class="group">
          ${f('Daily limit', 'dailyLimit:' + mk, p.set || '', { placeholder: inr.format(autoLimit(p, cfg)), hint: 'leave empty to work it out' })}
          <p class="calc-out" data-cv="result"></p>
          ${isCur ? `<div class="row total"><span><span data-cv="thenLabel"></span><small class="sub-note">if ${M} sticks to it</small></span><b class="num wrap" data-cv="then"></b></div>` : ''}
        </div>
        <h3>Every month</h3>
        <div class="group">
          ${f('Most per day', 'dailyCap', cfg.dailyCap ? cfg.dailyCap.amount : '', { placeholder: 'none', hint: 'anything beyond goes to the piggy bank' })}
        </div>`;
    },

    salary() {
      const cfg = view.cfg, s = view.salary, mk = view.daily.month, nmk = B.shiftMonth(mk, 1);
      const target = editTarget();
      const fixed = B.fixedFor(cfg, target);
      const fixedRows = fixed.map((f, i) => `<div class="field fixed-row">
          <input class="text" type="text" data-fixed="${i}" data-field="name" value="${esc(f.name)}" placeholder="Name" autocomplete="off">
          <span class="money-in"><input type="text" inputmode="decimal" data-fixed="${i}" data-field="amount" value="${esc(f.amount)}" placeholder="0" autocomplete="off"></span>
          <button class="via ${f.via}" type="button" data-act="fixedVia" data-i="${i}" aria-label="Paid by">${f.via === 'card' ? 'Card' : 'Bank'}</button>
          <button class="del" type="button" data-act="fixedDel" data-i="${i}" aria-label="Remove">✕</button></div>`).join('');
      const seg = s.inStart ? '' : `<div class="seg">${[['this', monthName(mk)], ['next', monthName(nmk) + ' onwards']].map(([k, label]) =>
        `<button type="button" data-act="editWhen" data-when="${k}" class="${editWhen === k ? 'on' : ''}">${label}</button>`).join('')}</div>`;
      const moneyIns = live('in').filter(e => B.monthOf(e.date) === mk).sort((a, b) => b.ts - a.ts);
      return head('Bank balance') + `
        <div class="group">
          ${s.inStart
            ? `<div class="row"><span>In the bank on ${fmtDate(s.startDate)}</span>${calc('salOpening', 'num')}</div>
               ${s.fixed ? `<div class="row"><span>Fixed costs still to pay</span>${calc('salFixed', 'num neg')}</div>` : ''}`
            : `<div class="row"><span>Left over from ${monthName(B.shiftMonth(mk, -1))}</span>${calc('salCarried', 'num')}</div>
               <div class="row"><span>Combined salary</span>${calc('salTotal', 'num')}</div>
               <div class="row"><span>Fixed costs from the bank</span>${calc('salFixed', 'num neg')}</div>`}
          ${s.bankIn ? `<div class="row"><span>Money in this month</span>${calc('salIn', 'num pos')}</div>` : ''}
          <div class="row"><span>Bank spends this month</span>${calc('salBank', 'num neg')}</div>
          <div class="row small">${calc('salWho')}</div>
          <div class="row"><span>Card bills paid this month</span>${calc('salPaid', 'num neg')}</div>
          <div class="row"><span>Piggy bank (kept aside)</span>${calc('salEmerg', 'num neg')}</div>
          <div class="row total"><span>Bank balance</span><b class="big">${calc('salLeft')}</b></div>
        </div>
        <h3>Money in or out</h3>
        <div class="group">
          <div class="pay-row"><input id="bankAmount" type="text" inputmode="decimal" placeholder="₹ amount" autocomplete="off"></div>
          <div class="pay-row" style="margin-top:8px"><input id="bankNote" class="text" type="text" placeholder="Note (optional), like Interest" autocomplete="off"></div>
          <div class="pay-row" style="margin-top:8px"><button class="btn small grow" type="button" data-act="bankMove" data-sign="1">+ Add to bank</button><button class="btn small ghost grow" type="button" data-act="bankMove" data-sign="-1">− Take from bank</button></div>
          ${moneyIns.length ? `<ul class="list" style="margin-top:8px">${moneyIns.map(entryRow).join('')}</ul>` : ''}
        </div>
        <h3>Salaries and fixed costs</h3>
        ${seg}
        <div class="group">${textField('Name', 'name1', cfg.name1)}${moneyField('Salary', 'salary1:' + target, B.salaryFor(cfg, target, 1))}</div>
        <div class="group">${textField('Name', 'name2', cfg.name2)}${moneyField('Salary', 'salary2:' + target, B.salaryFor(cfg, target, 2))}</div>
        <div class="group">
          ${fixedRows || '<p class="empty-note">No fixed costs</p>'}
          <div class="row total"><span>Fixed costs, taken off on the 1st</span>${calc('fxTotal', 'num')}</div>
        </div>
        <button class="btn ghost wide" type="button" data-act="fixedAdd">Add a fixed cost</button>`;
    },

    card() {
      const cfg = view.cfg;
      const pays = live('pay').sort((a, b) => b.ts - a.ts);
      return head('Credit card') + `
        <div class="group"><div class="row"><span>Total owed</span><b class="big">${calc('cardOwed')}</b></div></div>
        <div class="group">
          <h4>Last bill · due ${calc('billDue')}</h4>
          <div class="row"><span>${calc('billState')}</span><b class="num">${calc('billLeft')}</b></div>
        </div>
        <div class="group">
          <h4>This cycle · ${calc('cycleRange')}</h4>
          <div class="row"><span><i class="pill card">Card</i></span>${calc('cycCard', 'num')}</div>
          <div class="row"><span><i class="pill upi">UPI on card</i></span>${calc('cycUpi', 'num')}</div>
          ${view.card.cycle.other ? `<div class="row"><span><i class="pill fee">Fees, refunds &amp; fixed costs</i></span>${calc('cycOther', 'num')}</div>` : ''}
          ${view.card.cycle.paidAhead ? `<div class="row"><span>Paid ahead</span>${calc('cycAhead', 'num pos')}</div>` : ''}
          <div class="row total"><span>Pay on ${calc('cycPayDay')}</span><b class="num">${calc('cycTotal')}</b></div>
        </div>
        <h3>Credit limit</h3>
        <div class="group">
          ${moneyField('Card limit', 'cardLimit', cfg.cardLimit)}
          ${dayField('Keep usage under', 'safePct', cfg.safePct, '% of the limit')}
          <div class="row"><span>Used</span>${calc('utilUsed', 'num')}</div>
          <span class="bar" data-bar="util"><i></i></span>
          <div class="row total"><span>Room before ${cfg.safePct}%</span><b class="num">${calc('utilRoom')}</b></div>
        </div>
        <h3>Billing cycle</h3>
        <div class="group">
          ${dayField('Statement day', 'statementDay', statementDayNow(), 'from the next statement')}
          ${dayField('Due day', 'dueDay', cfg.dueDay, 'pay the bill by')}
        </div>
        <h3>Record a bill payment</h3>
        <div class="group">
          <div class="pay-row"><input id="payAmount" type="text" inputmode="decimal" placeholder="₹ amount paid" autocomplete="off"><button class="btn small" type="button" data-act="pay">Paid</button></div>
          ${pays.length ? `<ul class="list" style="margin-top:8px">${pays.map(entryRow).join('')}</ul>` : ''}
        </div>`;
    },

    piggy() {
      const p = view.piggy, M = monthName(p.month), N = monthName(p.next), P = monthName(B.shiftMonth(p.month, -1));
      const choice = p.choice === 'use' ? `Using it in ${N}` : p.choice === 'keep' ? `Adding it to ${N}’s` : '';
      // Months gone by: what each piggy bank came to, and what was chosen for it.
      const first = view.cfg.start.date ? B.monthOf(view.cfg.start.date) : '';
      const past = Object.keys(view.cfg.piggyUse).filter(m => m < p.month && m >= first).sort().reverse().map(m => {
        const end = B.piggy(view.cfg, view.entries, B.addDays(B.shiftMonth(m, 1) + '-01', -1)).endOfMonth;
        return `<div class="row"><span>${monthName(m)}<small class="sub-note">${view.cfg.piggyUse[m] === 'use' ? `used in ${monthName(B.shiftMonth(m, 1))}` : `added to ${monthName(B.shiftMonth(m, 1))}’s`}</small></span><b class="num">${money(end)}</b></div>`;
      }).join('');
      return head('Piggy bank') + `
        ${p.open ? `<div class="group">
          <div class="row"><span>${P}’s, to spend</span><b class="big">${money(p.toSpend)}</b></div>
          ${p.spent ? `<div class="row"><span>Spent from it</span><b class="num">${money(p.spent)}</b></div>` : ''}
        </div>` : ''}
        <div class="group">
          <div class="row"><span>${p.open ? `${M}’s piggy bank` : 'In the piggy bank'}</span><b class="big">${money(p.open ? p.growing : p.total)}</b></div>
          ${!p.open && p.before ? `<div class="row"><span>From before ${M}</span><b class="num">${money(p.before)}</b></div>` : ''}
          <div class="row"><span>Grows by</span><b class="num">${money(p.perDay)} a day</b></div>
          <div class="row total"><span>By the end of ${M}</span><b class="num">${money(p.open ? p.saved : p.endOfMonth)}</b></div>
          ${p.open && p.toSpend > 0 ? `<div class="row small"><span>With ${P}’s left over going back in</span><span>${money(p.endOfMonth)}</span></div>` : ''}
        </div>
        ${p.lastDay && p.endOfMonth > 0 ? `<h3>${choice || `Use it in ${N}?`}</h3>
        <div class="pay-row"><button class="btn small grow${p.choice === 'use' ? '' : ' ghost'}" type="button" data-act="piggyChoose" data-v="use">Use it in ${N}</button><button class="btn small grow${p.choice === 'keep' ? '' : ' ghost'}" type="button" data-act="piggyChoose" data-v="keep">Add to ${N}’s</button></div>` : ''}
        ${past ? `<h3>Earlier months</h3><div class="group">${past}</div>` : ''}`;
    },

    settings() {
      const cfg = view.cfg, st = cfg.start;
      return head('Settings') + `
        <h3>This phone belongs to</h3>
        <div class="seg">${['1', '2'].map(k => `<button type="button" data-act="owner" data-owner="${k}" class="${device.owner === k ? 'on' : ''}">${esc(cfg['name' + k])}</button>`).join('')}</div>
        <h3>Sync with the other phone</h3>
        <div class="group">
          <label class="field col"><span>Sync link</span><input data-dev="syncUrl" type="url" value="${esc(device.syncUrl)}" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
          <label class="field col"><span>Sync key</span><input data-dev="syncKey" type="text" value="${esc(device.syncKey)}" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
          <div class="sync-row">${calc('syncStatus', 'note')}<button class="btn small" type="button" data-act="sync">Sync now</button></div>
        </div>
        <h3>Quick notes</h3>
        <div class="group">${rawNotes().map((n, i) => `<div class="qn-row">
            <div class="qn-line">
              <input type="text" data-qn="${i}" data-qn-field="name" value="${esc(n.name)}" placeholder="Note" autocomplete="off">
              <button class="move" type="button" data-act="qnUp" data-i="${i}" aria-label="Move up"${i === 0 ? ' disabled' : ''}>↑</button>
              <button class="del" type="button" data-act="qnDel" data-i="${i}" aria-label="Remove">✕</button>
            </div>
            <input type="text" data-qn="${i}" data-qn-field="subs" value="${esc(n.subs.join(', '))}" placeholder="Options, comma-separated" autocomplete="off">
          </div>`).join('') || '<p class="empty-note">None yet</p>'}</div>
        <button class="btn ghost wide" type="button" data-act="qnAdd">Add a quick note</button>
        <h3>Ask</h3>
        <div class="group">${moneyField('Say No below', 'askFloor', cfg.askFloor, { hint: 'a month’s daily limit' })}</div>
        <h3>Start fresh</h3>
        <div class="group">
          ${freshField('Bank balance now', 'fBank')}
          ${freshField('Fixed costs still to pay', 'fFixed', '', 'this month')}
          ${freshField('Card spends this cycle', 'fCard')}
          ${freshField('UPI spends this cycle', 'fUpi')}
          ${freshField('Card bill not paid yet', 'fBill')}
          ${freshField('Daily limit', 'fLimit', B.dailyLimitFor(cfg, view.daily.month) || '')}
          ${st.date ? `<div class="row small"><span>Last fresh start</span><span>${fmtDate(st.date)}${st.at ? ', ' + timeOf(st.at) : ''}</span></div>` : ''}
        </div>
        ${Date.now() < freshArmed ? '<button class="btn wide confirm" type="button" data-act="startFresh">Tap again to start fresh</button>' : '<button class="btn wide" type="button" data-act="startFresh">Start fresh from now</button>'}
        <button class="btn ghost wide" type="button" data-act="backup">Download backup</button>`;
    },
  };

  // A set month's start: its limit, what lands on its 1st (left over or overspent), and what its first days
  // still pay back for a spread. `carry` has the payback in it (it comes off the 1st too), so it's shown apart.
  const firstDays = (limit, carry, owed) => {
    const lands = Math.round(((carry || 0) + (owed || 0)) * 100) / 100;
    return `${money(limit)} a day` + (lands ? ` · ${lands > 0 ? '+\u2060' : ''}${money(lands)} on the 1st` : '') + (owed > 0 ? ` · ${money(owed)} paid back from the 1st` : '');
  };
  // Numbers inside an open sheet, refreshed in place so typing in a field is never interrupted.
  const CALC = {
    todayLeft: v => money(v.daily.left),
    nextStop: v => {
      const n = v.daily.nextMonth;
      return n.set ? firstDays(n.limit, n.carry, n.owed) : `${money(n.pool)} ÷ ${n.daysLeft} = ${money(n.limit)}`;
    },
    nextFull: v => {
      const n = v.daily.nextMonth, f = n.fullUse;
      return f.set ? firstDays(f.limit, f.carry, f.owed) : `${money(f.pool)} ÷ ${n.daysLeft} = ${money(f.limit)}`;
    },
    nextPer1000: v => money(1000 / v.daily.nextMonth.daysLeft),
    todayAvail: v => dayEquation(v.daily),
    tomorrow: v => {
      const t = v.daily.tomorrow;
      return (t.fresh ? 'new month: ' : '') + dayEquation(t);
    },
    oweLeft: v => money(v.daily.owe),
    monthLimit: v => `${money(v.daily.limit)} a day`,
    salTotal: v => money(v.salary.total),
    salOpening: v => money(v.salary.opening + (v.salary.inStart ? v.salary.fixed : 0)),
    limCur: v => `${money(v.plan.cur.limit)}/day${v.plan.cur.set ? '' : ' · auto'}`,
    limNext: v => `${money(v.plan.next.limit)}/day${v.plan.next.set ? '' : ' · auto'}`,
    limCap: v => (v.cfg.dailyCap ? money(v.cfg.dailyCap.amount) : 'none'),
    salCarried: v => money(v.salary.carried),
    salFixed: v => money(-v.salary.fixed),
    salBank: v => money(-v.salary.bank),
    salIn: v => '+' + money(v.salary.bankIn),
    salWho: v => `${v.cfg.name1} ${money(v.salary.byWho[1] || 0)} · ${v.cfg.name2} ${money(v.salary.byWho[2] || 0)}`,
    salPaid: v => money(-v.salary.paid),
    salOnCard: v => money(v.salary.onCard),
    salEmerg: v => money(-v.salary.emergency),
    salLeft: v => money(v.salary.left),
    cardOwed: v => money(v.card.owed),
    billDue: v => fmtDate(v.card.bill.due),
    billState: v => {
      const c = v.card;
      if (c.bill.overdue) return `${money(c.bill.overdueAmount)} overdue by ${c.bill.lateBy} day${c.bill.lateBy === 1 ? '' : 's'}`;
      if (c.bill.left > 0) return 'Left to pay · due ' + inDays(c.next.inDays);
      return c.credit ? `Paid · ${money(c.credit)} extra` : 'Paid ✓';
    },
    billLeft: v => money(v.card.bill.left),
    cycleRange: v => fmtDate(v.card.cycle.start) + ' – ' + fmtDate(v.card.cycle.end),
    cycCard: v => money(v.card.cycle.card),
    cycUpi: v => money(v.card.cycle.upi),
    cycDue: v => fmtDate(v.card.cycle.due),
    cycPayDay: v => fmtDate(payDay(v.card)),
    cycTotal: v => money(v.card.cycle.net),
    cycOther: v => money(v.card.cycle.other),
    cycAhead: v => money(-v.card.cycle.paidAhead),
    npCarried: v => money(v.daily.nextMonth.parts.carried),
    npSalary: v => money(v.daily.nextMonth.parts.salary),
    npFixed: v => money(-v.daily.nextMonth.parts.fixed),
    npFixedCard: v => money(-v.daily.nextMonth.parts.fixedCard),
    npEmerg: v => money(-v.daily.nextMonth.parts.emergency),
    npCard: v => money(-v.daily.nextMonth.parts.cardDebt),
    npCardCredit: v => money(-v.daily.nextMonth.parts.cardDebt),
    fxTotal: () => money(B.fixedFor(view.cfg, editTarget()).reduce((n, f) => n + f.amount, 0)),
    npPool: v => money(v.daily.nextMonth.pool),
    utilUsed: v => `${money(v.card.util.used)} · ${pctText(v.card.util)}`,
    utilRoom: v => money(v.card.util.room),
    syncStatus: () => syncText(),
  };
  function updateCalcs() {
    for (const el of $$('#sheetBody [data-calc]')) el.textContent = CALC[el.dataset.calc](view);
    // The card's usage bar: full at the safe line (e.g. 30% of the limit), amber from 80% of it, red past it.
    for (const el of $$('#sheetBody [data-bar="util"]')) {
      const u = view.card.util, f = u.safe ? u.used / u.safe : 0;
      el.hidden = !u.limit;
      el.firstChild.style.width = Math.max(0, Math.min(1, f)) * 100 + '%';
      el.firstChild.className = f > 1 ? 'bad' : f >= 0.8 ? 'warn' : '';
    }
    updateCalc();
  }

  const DONE = '<div class="foot"><button class="btn done" type="button" data-act="close">Done</button></div>';
  // The buttons pinned to the bottom of a sheet, in the thumb's reach.
  function footer() {
    if (sheetName === 'ask') return `<div class="foot ask-foot"><input id="askInput" type="text" enterkeyhint="send" placeholder="Can I spend ₹2,000 next month?" value="${esc(askState.draft)}" autocomplete="off" autocapitalize="sentences"><button class="btn" type="button" data-act="askSend">Ask</button></div>`;
    if (sheetName === 'today') return '<div class="foot"><button class="btn ghost" type="button" data-act="openCalc">Calculator</button><button class="btn done" type="button" data-act="close">Done</button></div>';
    if (sheetName === 'calc') {
      const dirty = Object.keys(calcState.over).length > 0;
      return `<div id="calcFoot" class="foot" data-dirty="${dirty}">${calcFootInner(dirty)}</div>`;
    }
    return DONE;
  }
  let rev = 0, sheetStamp = '', selfEdit = false;
  const stampNow = () => view.day + '|' + rev;
  const inSheetInput = el => el && el.tagName === 'INPUT' && $('#sheetBody').contains(el);
  // Rebuild only once focus has left the sheet's fields, never under a finger moving to the next field.
  function rebuildWhenLeft(el) {
    el.addEventListener('focusout', ev => {
      if (inSheetInput(ev.relatedTarget)) { updateCalcs(); rebuildWhenLeft(ev.relatedTarget); return; }
      setTimeout(() => {
        if (!sheetName || sheetStamp === stampNow()) return;
        if (inSheetInput(document.activeElement)) { updateCalcs(); rebuildWhenLeft(document.activeElement); return; }
        refreshSheet();
      }, 250); // after the tap that moved focus has landed
    }, { once: true });
  }
  function keepSheetFresh() {
    if (!sheetName) return;
    // An edit made in this sheet only updates its numbers; the sheet is already showing the new value.
    if (selfEdit) { sheetStamp = stampNow(); updateCalcs(); return; }
    if (sheetStamp === stampNow()) { updateCalcs(); return; }
    const active = document.activeElement;
    if (inSheetInput(active)) {
      updateCalcs();
      if (!active._rebuildArmed) { active._rebuildArmed = true; rebuildWhenLeft(active); }
    } else refreshSheet();
  }
  function openSheet(name) {
    hideStrip();
    sheetName = name;
    if (name === 'calc' && calcState && !Object.keys(calcState.over).length) calcState.which = 'cur'; // nothing unsaved: start on this month
    $('#sheetBody').innerHTML = SHEETS[name]() + footer();
    sheetStamp = stampNow();
    updateCalcs();
    const wrap = $('#sheetWrap');
    wrap.hidden = false;
    $('.sheet').scrollTop = 0;
    requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.add('open')));
  }
  function closeSheet() {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); // commits a pending edit
    sheetName = null;
    const wrap = $('#sheetWrap');
    wrap.classList.remove('open');
    setTimeout(() => { if (!sheetName) wrap.hidden = true; }, 300);
  }
  // Full rebuild, used only right after a button inside the sheet was tapped.
  function refreshSheet() {
    if (!sheetName) return;
    const sheet = $('.sheet'), top = sheet.scrollTop;
    const sameDay = sheetStamp.split('|')[0] === view.day;
    const open = Array.from($$('#sheetBody details'), el => el.open);
    // Half-typed amounts survive a refresh (a sync arriving while you type).
    const typed = ['payAmount', 'bankAmount', 'bankNote', 'fBank', 'fFixed', 'fCard', 'fUpi', 'fBill', 'fLimit']
      .map(id => $('#' + id)).filter(el => el && el.value !== el.defaultValue).map(el => [el.id, el.value]);
    $('#sheetBody').innerHTML = SHEETS[sheetName]() + footer();
    sheetStamp = stampNow();
    if (sameDay) $$('#sheetBody details').forEach((el, i) => { if (open[i] != null) el.open = open[i]; });
    for (const [id, v] of typed) if ($('#' + id)) $('#' + id).value = v;
    updateCalcs();
    sheet.scrollTop = top;
  }

  // Swipe a sheet down to close it (when it's scrolled to the top).
  (function swipeToClose() {
    const sheet = $('.sheet');
    let y0 = null, dy = 0;
    sheet.addEventListener('touchstart', ev => {
      if (sheet.scrollTop > 0 || ev.touches.length > 1 || ev.target.closest('input')) { y0 = null; return; }
      y0 = ev.touches[0].clientY; dy = 0;
    }, { passive: true });
    sheet.addEventListener('touchmove', ev => {
      if (y0 == null) return;
      dy = ev.touches[0].clientY - y0;
      if (dy <= 0) { sheet.style.transform = ''; return; }
      ev.preventDefault();
      sheet.style.transition = 'none';
      sheet.style.transform = `translateY(${dy}px)`;
    }, { passive: false });
    sheet.addEventListener('touchend', () => {
      if (y0 == null) return;
      sheet.style.transition = '';
      sheet.style.transform = '';
      if (dy > 90) closeSheet();
      y0 = null;
    });
  })();

  function readInput(inp) {
    const raw = inp.value.trim();
    if (inp.dataset.type === 'text') return raw || null;
    if (raw === '') return null;
    if (!inp.dataset.signed) return B.parseMoney(raw);
    const n = Math.round(Number(raw.replace(/[^\d.-]/g, '')));
    return Number.isFinite(n) ? n : null;
  }

  function saveNotesFromEditor() {
    const list = Array.from($$('#sheetBody [data-qn-field="name"]'), el => {
      const subs = $(`#sheetBody [data-qn="${el.dataset.qn}"][data-qn-field="subs"]`).value;
      return { name: el.value.trim(), subs: subs.split(',').map(x => x.trim()).filter(Boolean) };
    });
    setSettings({ notes: list });
  }
  const finishNote = text => {
    setNote(noteTarget, text);
    buzz(10);
    if (noteReturn) openSheet(noteReturn); else closeSheet();
  };

  const ACTIONS = {
    close: () => closeSheet(),
    askSend() { const inp = $('#askInput'); runAsk(inp ? inp.value : ''); },
    askChip(btn) { runAsk(btn.dataset.q); },
    askOpt(btn) {
      const last = askState.log[askState.log.length - 1], o = last && last.a && last.a.options[+btn.dataset.j];
      if (o && askState.pending) runAsk(o.label, Ask.choose(askState.pending, o.set));
    },
    openCalc: () => openSheet('calc'),
    calcWhich(btn) {
      calcState.which = btn.dataset.which;
      refreshSheet();
      $('.sheet').scrollTop = 0;
    },
    calcSave() {
      const over = calcState.over, mk = view.daily.month, nmk = B.shiftMonth(mk, 1);
      for (const p of PINNED) if ((p + ':' + mk) in over && !((p + ':' + nmk) in over)) pinNextMonth(p, inheritedFor(view.cfg, p, nmk));
      calcState.over = {};
      setSettings(over);
      buzz(15);
      toast('Saved');
      refreshSheet();
    },
    calcReset() { calcState.over = {}; refreshSheet(); },
    cFixedVia(btn) {
      setOver('fixed:' + calcMonth(), calcFixedRows().map((x, i) => (i === +btn.dataset.i ? Object.assign({}, x, { via: x.via === 'card' ? 'bank' : 'card' }) : x)));
      refreshSheet();
    },
    cFixedDel(btn) {
      setOver('fixed:' + calcMonth(), calcFixedRows().filter((x, i) => i !== +btn.dataset.i));
      refreshSheet();
    },
    cFixedAdd() {
      setOver('fixed:' + calcMonth(), calcFixedRows().concat({ name: '', amount: 0, via: 'bank' }));
      refreshSheet();
      const rows = $$('#sheetBody [data-cfield="name"]');
      if (rows.length) rows[rows.length - 1].focus();
    },
    noteEdit(btn) {
      noteTarget = btn.dataset.id;
      noteReturn = sheetName;
      openSheet('note');
    },
    notePick: btn => finishNote(btn.dataset.note),
    noteSave: () => finishNote($('#noteInput').value.trim()),
    noteClear: () => finishNote(''),
    qnAdd() {
      setSettings({ notes: rawNotes().concat({ name: '', subs: [] }) });
      refreshSheet();
      const rows = $$('#sheetBody [data-qn-field="name"]');
      if (rows.length) rows[rows.length - 1].focus();
    },
    qnDel(btn) {
      setSettings({ notes: rawNotes().filter((n, i) => i !== +btn.dataset.i) });
      refreshSheet();
    },
    qnUp(btn) {
      const list = rawNotes(), i = +btn.dataset.i;
      if (i < 1) return;
      [list[i - 1], list[i]] = [list[i], list[i - 1]];
      setSettings({ notes: list });
      refreshSheet();
    },
    editWhen(btn) { editWhen = btn.dataset.when; refreshSheet(); },
    fixedVia(btn) {
      const list = B.fixedFor(view.cfg, editTarget()).map((f, i) => (i === +btn.dataset.i ? Object.assign({}, f, { via: f.via === 'card' ? 'bank' : 'card' }) : f));
      setFixed(list);
      refreshSheet();
    },
    // Money in is its own entry; money out is simply a Bank spend for today, so it counts as spending.
    piggyChoose(btn) { choosePiggy(btn.dataset.v); },
    // Start fresh from now: the numbers as they are right now. Anything logged before this moment is taken
    // as already inside them. The emergency fund was replaced by the piggy bank, so none is kept from now on.
    startFresh(btn) {
      const val = id => B.parseMoney(($('#' + id) || {}).value);
      const bank = val('fBank'), limit = val('fLimit');
      if (bank == null) { restartAnim($('#fBank'), 'shake'); $('#fBank').focus(); return; }
      if (Date.now() > freshArmed) {
        freshArmed = Date.now() + 4000;
        btn.classList.add('confirm');
        btn.textContent = 'Tap again to start fresh';
        setTimeout(() => { const b = $('[data-act="startFresh"]'); if (b && Date.now() > freshArmed) { b.classList.remove('confirm'); b.textContent = 'Start fresh from now'; } }, 4100);
        return;
      }
      freshArmed = 0;
      const day = B.today(), mk = B.monthOf(day), box = $('#fLimit');
      const pairs = {
        startDate: day, startAt: Date.now(), startBank: bank, startMonthSpent: 0, startBillLater: false,
        startFixedDue: val('fFixed') || 0, startCycleCard: val('fCard') || 0, startCycleUpi: val('fUpi') || 0, startBill: val('fBill') || 0,
        ['emergency:' + mk]: 0, emergencyGrowth: { from: mk, amount: 0 },
      };
      // The limit only when it was changed here, so an untouched box never overwrites a newer one from the other phone.
      if (box && box.value !== box.defaultValue) pairs['dailyLimit:' + mk] = limit > 0 ? limit : 0;
      setSettings(pairs);
      buzz(20);
      closeSheet();
      toast('Started fresh from now');
    },
    bankMove(btn) {
      const input = $('#bankAmount'), noteInput = $('#bankNote'), n = B.parseMoney(input.value);
      if (!(n > 0) || n > 9999999) { restartAnim(input, 'shake'); return; }
      const into = btn.dataset.sign === '1', note = noteInput.value.trim().slice(0, 60);
      input.value = ''; noteInput.value = ''; // before addEntry rebuilds the sheet, so a second tap can't record it twice
      addEntry(into ? { type: 'in', amount: n, note } : { type: 'spend', method: 'bank', amount: n, note });
      buzz(15);
      toast(into ? money(n) + ' added to the bank' : money(n) + ' taken from the bank · Bank spend');
      refreshSheet();
    },
    fixedAdd() {
      setFixed(B.fixedFor(view.cfg, editTarget()).concat({ name: '', amount: 0, via: 'bank' }));
      refreshSheet();
      const rows = $$('#sheetBody [data-field="name"]');
      if (rows.length) rows[rows.length - 1].focus();
    },
    fixedDel(btn) {
      setFixed(B.fixedFor(view.cfg, editTarget()).filter((f, i) => i !== +btn.dataset.i));
      refreshSheet();
    },
    del(btn) {
      if (!btn.classList.contains('confirm')) {
        btn.classList.add('confirm');
        btn.textContent = 'Delete';
        setTimeout(() => { if (btn.isConnected) { btn.classList.remove('confirm'); btn.textContent = '✕'; } }, 3000);
        return;
      }
      const id = btn.dataset.id;
      setDeleted(id, true);
      refreshSheet();
      toast('Deleted', () => { setDeleted(id, false); refreshSheet(); });
    },
    pay() {
      const input = $('#payAmount');
      const n = B.parseMoney(input.value);
      if (!(n > 0) || n > 9999999) { restartAnim(input, 'shake'); return; }
      input.value = ''; // before addEntry rebuilds the sheet, so a second tap can't record it twice
      addEntry({ type: 'pay', amount: n });
      buzz(15);
      toast(money(n) + ' payment recorded');
      refreshSheet();
    },
    owner(btn) {
      device.owner = btn.dataset.owner;
      saveDevice();
      render(false);
      refreshSheet();
    },
    sync() { syncNow().then(refreshSheet); },
    backup() {
      const blob = new Blob([JSON.stringify({ exported: new Date().toISOString(), entries: data.entries, settings: data.settings }, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'lavishtracker-backup-' + B.today() + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },
  };

  // ---------- sync with the Google Sheet ----------
  // Send what changed here, get everything back, keep the newer edit of each item.
  let syncTimer = 0, syncBusy = false, notesTried = false;
  const hasDirty = () => Object.keys(data.dirty.entries).length + Object.keys(data.dirty.settings).length > 0;

  function scheduleSync(ms) {
    clearTimeout(syncTimer);
    if (device.syncUrl && device.syncKey) syncTimer = setTimeout(syncNow, ms);
    paintSync();
  }

  async function syncNow() {
    if (!device.syncUrl || !device.syncKey || syncBusy) return;
    syncBusy = true;
    paintSync();
    // Notes on spends only reach the other phone through a sheet script from 20 Oct 2026 or later; an
    // older one drops them. Until this phone has seen the sheet keep a note, it sends its noted spends
    // again (once each time the app opens), so they get through as soon as the script is updated.
    if (!data.notesSynced && !notesTried) {
      notesTried = true;
      const t = Date.now();
      // Always newer than the copy the sheet has, even if this phone's clock has gone back.
      for (const e of Object.values(data.entries)) if (e.note && !e.deleted) { e.t = Math.max(t, e.t + 1); data.dirty.entries[e.id] = true; }
    }
    // Spends edited here (not new ones): fetch the sheet's copies first. Each changed field goes to whichever
    // phone changed it; if both changed the same field, the later edit wins.
    const edited = Object.keys(data.dirty.entries).filter(id => data.entries[id] && (data.dirty.entries[id] || {}).base);
    let pulledOk = !edited.length, mergedAny = false;
    if (edited.length) {
      try {
        const res = await fetch(device.syncUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ key: device.syncKey, entries: [], settings: {} }) });
        const pulled = await res.json();
        if (pulled && pulled.ok) {
          pulledOk = true;
          const sheetCopy = new Map((pulled.entries || []).map(e => [e.id, e]));
          for (const id of edited) {
            const d = data.dirty.entries[id], mine = data.entries[id], theirs = sheetCopy.get(id);
            if (!d || !d.base || !theirs || !(theirs.t > d.base.t)) continue; // nobody else changed it
            const merged = Object.assign({}, theirs);
            for (const f of d.fields) if (sameField(f, theirs[f], d.base[f]) || mine.t > theirs.t) merged[f] = mine[f];
            merged.t = Math.max(Date.now(), theirs.t + 1, mine.t);
            data.entries[id] = merged;
            data.dirty.entries[id] = true;
            mergedAny = true;
          }
        }
      } catch (e) { /* offline: the usual sync below reports it */ }
    }
    // What the other phone changed is on screen at once (the push below may bring nothing new).
    if (mergedAny) { rev++; saveData(); render(true); }
    // Copies, so edits made while the request is out are still seen as unsent. If the sheet's copies couldn't
    // be fetched, spends edited here wait for the next try: sent whole, they could undo the other phone's edit.
    const held = pulledOk ? [] : edited.filter(id => (data.dirty.entries[id] || {}).base);
    const sentE = Object.keys(data.dirty.entries).filter(id => data.entries[id] && !held.includes(id)).map(id => Object.assign({}, data.entries[id]));
    const sentS = {};
    for (const k of Object.keys(data.dirty.settings)) if (data.settings[k]) sentS[k] = Object.assign({}, data.settings[k]);
    try {
      const res = await fetch(device.syncUrl, {
        method: 'POST',
        // text/plain keeps this a "simple" request: Apps Script can't answer a CORS preflight.
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ key: device.syncKey, entries: sentE, settings: sentS }),
      });
      const out = await res.json().catch(() => ({ ok: false, error: 'Unexpected reply. Check the sync link.' }));
      if (!out.ok) throw new Error(out.error || 'Sync failed');
      for (const e of sentE) if (data.entries[e.id] && data.entries[e.id].t === e.t) delete data.dirty.entries[e.id];
      for (const k in sentS) if (data.settings[k] && data.settings[k].t === sentS[k].t) delete data.dirty.settings[k];
      // Settings from before the fresh start belong to the old numbers (e.g. an old month's daily limit).
      const got = out.settings || {};
      for (const k in got) if (!KEEP.includes(k) && !(got[k] && got[k].t >= SEED_AT)) delete got[k];
      // Did the sheet keep the notes it was sent?
      const noted = sentE.filter(e => e.note);
      // Only seeing a note come back counts: until then every note this phone has is sent again next time.
      if (noted.length) {
        const back = new Map((out.entries || []).map(e => [e.id, e]));
        const kept = noted.every(e => { const b = back.get(e.id); return !b || b.t !== e.t || b.note === e.note; });
        device.notesOld = !kept;
        data.notesSynced = kept;
      }
      // A spend held back keeps this phone's edit until it's merged next time (the sheet's copy would replace it).
      const gotNews = B.merge(data, held.length ? Object.assign({}, out, { entries: (out.entries || []).filter(e => !held.includes(e.id)) }) : out);
      if (gotNews) rev++;
      saveData();
      device.lastSync = Date.now();
      device.syncError = held.length ? 'Couldn’t check the other phone’s changes; trying again' : '';
      if (gotNews) { render(true); noteVersion(); }
    } catch (err) {
      device.syncError = err instanceof TypeError ? 'Couldn’t reach the sync link (offline?)' : err.message;
    } finally {
      syncBusy = false;
      saveDevice();
      paintSync();
      if (sheetName) keepSheetFresh();
      if (hasDirty()) scheduleSync(device.syncError ? 30000 : 1000);
    }
  }

  function paintSync() {
    const state = !device.syncUrl || !device.syncKey ? '' : syncBusy ? 'busy' : device.syncError || device.notesOld ? 'error' : hasDirty() ? 'pending' : 'ok';
    $('#syncDot').className = 'dot ' + state;
  }
  function syncText() {
    if (!device.syncUrl) return 'Not connected. Only this phone has the data.';
    if (!device.syncKey) return 'Type the sync key to connect the two phones.';
    if (syncBusy) return 'Syncing…';
    if (device.syncError) return device.syncError;
    if (device.notesOld) return 'Syncing, but notes aren’t: the Google Sheet’s script is out of date. Paste the new one (Extensions → Apps Script) and deploy a new version.';
    if (hasDirty()) return 'Waiting to sync';
    return device.lastSync ? 'Synced ' + ago(device.lastSync) : 'Not synced yet';
  }

  // ---------- events ----------
  document.addEventListener('touchstart', () => {}, { passive: true }); // lets :active styles show on iPhone

  let holdTimer = 0;
  $('#pad').addEventListener('pointerdown', ev => {
    const act = ev.target.closest('.act');
    if (act) ripple(act, ev);
    const key = ev.target.closest('[data-k]');
    if (!key) return;
    ripple(key, ev);
    ev.preventDefault();
    key.classList.add('down');
    setTimeout(() => key.classList.remove('down'), 110);
    press(key.dataset.k);
    // Hold ⌫ to clear the whole amount.
    if (key.dataset.k === 'del') holdTimer = setTimeout(() => { if (amount) { amount = ''; paintAmount(); buzz(20); } }, 500);
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) $('#pad').addEventListener(type, () => clearTimeout(holdTimer));
  for (const btn of $$('.act')) btn.addEventListener('click', () => log(btn.dataset.method));

  $('#strip').addEventListener('click', ev => {
    if (!strip) return;
    const b = ev.target.closest('button');
    if (!b) return;
    const act = b.dataset.strip;
    if (act === 'undo') {
      const id = strip.id;
      hideStrip();
      setDeleted(id, true);
      toast('Undone');
    } else if (act === 'close') hideStrip();
    else if (act === 'next' || act === 'piggy' || act === 'spread') {
      const e = data.entries[strip.id];
      if (!e || e.deleted) return;
      if (act === 'spread' && e.type !== 'spread' && !otherPhoneReady()) {
        toast('Spread it works once the other phone has this update: open the app there once');
        return;
      }
      const to = act === 'next' ? 'advance' : act === 'piggy' ? 'piggy' : 'spread';
      setType(e.id, e.type === to ? 'spend' : to);
      buzz(10);
      paintStrip();
      if (e.type === 'piggy') coinDrop(); // straight out of the pig
    }
    else if (act === 'back') { strip.mode = 'list'; paintStrip(); }
    else if (act === 'type') { strip.mode = 'type'; paintStrip(); }
    else if (act === 'save') noteDone($('#stripInput').value.trim());
    else if (b.dataset.sub) noteDone(strip.parent.name + ' · ' + b.dataset.sub);
    else if (b.dataset.note != null) {
      const n = quickNotes()[+b.dataset.note];
      if (!n) return;
      if (n.subs.length) { strip.mode = 'subs'; strip.parent = n; paintStrip(); }
      else noteDone(n.name);
    }
  });
  $('#strip').addEventListener('keydown', ev => {
    if (ev.key === 'Enter' && ev.target.id === 'stripInput') { ev.preventDefault(); noteDone(ev.target.value.trim()); }
    if (ev.key === 'Escape') hideStrip();
  });
  // While typing a note, keep the strip just above the on-screen keyboard.
  if (window.visualViewport) {
    const fit = () => document.documentElement.style.setProperty('--kb', Math.max(0, innerHeight - visualViewport.height - visualViewport.offsetTop) + 'px');
    visualViewport.addEventListener('resize', fit);
    visualViewport.addEventListener('scroll', fit);
  }

  for (const btn of $$('main [data-sheet]')) btn.addEventListener('click', () => openSheet(btn.dataset.sheet));
  for (const el of $$('.press')) pressable(el);
  $('#settingsBtn').addEventListener('click', () => openSheet('settings'));
  $('#calcBtn').addEventListener('click', () => openSheet('calc'));
  $('#askBtn').addEventListener('click', () => openSheet('ask'));
  $('#alerts').addEventListener('click', ev => {
    const x = ev.target.closest('[data-dismiss]'), open = ev.target.closest('[data-sheet]');
    if (x) {
      device.dismissed = Object.assign({}, device.dismissed, { [x.dataset.dismiss]: view.day });
      saveDevice();
      render(false);
    } else if (open) openSheet(open.dataset.sheet);
  });
  $('#asks').addEventListener('click', ev => {
    const pick = ev.target.closest('[data-piggy]');
    if (pick) choosePiggy(pick.dataset.piggy);
  });
  $('#whoChip').addEventListener('click', () => {
    device.owner = device.owner === '1' ? '2' : '1';
    saveDevice();
    render(false);
    buzz(10);
    toast('Logging as ' + view.cfg['name' + device.owner]);
  });

  $('.scrim').addEventListener('click', () => closeSheet());
  $('#sheetBody').addEventListener('click', ev => {
    const btn = ev.target.closest('[data-act]');
    if (btn) ACTIONS[btn.dataset.act](btn);
  });
  $('#sheetBody').addEventListener('input', ev => {
    if (sheetName === 'calc') onCalcInput(ev.target);
    if (ev.target.id === 'askInput') askState.draft = ev.target.value;
  });
  $('#sheetBody').addEventListener('change', ev => {
    selfEdit = true;
    try { onSheetChange(ev); } finally { selfEdit = false; }
  });
  function onSheetChange(ev) {
    const inp = ev.target;
    if (inp.dataset.key) {
      let key = inp.dataset.key, v = readInput(inp);
      // An open sheet built for another month (e.g. left open past midnight on the 31st) is rebuilt instead.
      const m = /:(\d{4}-\d{2})$/.exec(key);
      if (m && sheetStamp.split('|')[0].slice(0, 7) !== view.day.slice(0, 7)) { refreshSheet(); return; }
      // Starting numbers can be corrected but not emptied: an empty one would quietly rebuild the start month.
      const START = { startDate: 'date', startBank: 'bank', startCycleCard: 'cycleCard', startCycleUpi: 'cycleUpi', startBill: 'bill' };
      if (START[key] && v == null) { const cur = view.cfg.start[START[key]]; inp.value = cur == null ? '' : cur; return; }
      if ((key === 'statementDay' || key === 'dueDay') && v == null) { inp.value = key === 'statementDay' ? statementDayNow() : view.cfg.dueDay; return; }
      if (key === 'statementDay' || key === 'dueDay') { v = Math.min(31, Math.max(1, v)); inp.value = v; }
      if (key === 'statementDay') key = 'statementDay:' + view.day; // bills already made keep their dates
      if (key === 'safePct') { v = Math.min(100, Math.max(1, v || 30)); inp.value = v; }
      if (key === 'dailyCap') {
        const c = view.cfg.dailyCap;
        setSettings({ dailyCap: v ? { from: c ? c.from : B.shiftMonth(view.daily.month, 1), amount: v } : null });
        return;
      }
      if (key === 'emergencyGrowth') {
        const g = view.cfg.emergencyGrowth;
        const from = /^\d{4}-\d{2}$/.test(g.from) && g.from !== '9999-12' ? g.from : B.shiftMonth(view.daily.month, 1);
        setSettings({ emergencyGrowth: { from, amount: v == null ? 0 : v } });
        return;
      }
      // Editing this month only: keep next month's amount as it was.
      const pm = /^(emergency|salary1|salary2):(\d{4}-\d{2})$/.exec(key);
      if (pm && pm[2] === view.daily.month) {
        const nmk = B.shiftMonth(pm[2], 1);
        pinNextMonth(pm[1], pm[1] === 'emergency' ? B.emergencyFor(view.cfg, nmk) : B.salaryFor(view.cfg, nmk, pm[1] === 'salary1' ? 1 : 2));
      }
      setSettings({ [key]: v });
    } else if (inp.dataset.qn != null) {
      saveNotesFromEditor();
    } else if (inp.dataset.fixed) {
      // Rebuild the list from every row, so an unfinished new row (no amount yet) isn't lost.
      const now = B.fixedFor(view.cfg, editTarget());
      const list = Array.from($$('#sheetBody [data-field="name"]'), el => {
        const i = el.dataset.fixed, amt = $(`#sheetBody [data-fixed="${i}"][data-field="amount"]`);
        const n = B.parseMoney(amt.value);
        return { name: el.value.trim(), amount: n == null ? 0 : n, via: (now[i] && now[i].via) || 'bank' };
      });
      setFixed(list);
    } else if (inp.dataset.dev) {
      device[inp.dataset.dev] = inp.value.trim();
      device.syncError = '';
      saveDevice();
      scheduleSync(200);
    }
  }
  $('#sheetBody').addEventListener('keydown', ev => {
    if (ev.key !== 'Enter' || ev.target.tagName !== 'INPUT') return;
    if (ev.target.id === 'payAmount') ACTIONS.pay();
    else if (ev.target.id === 'askInput') ACTIONS.askSend();
    else if (ev.target.id === 'noteInput') ACTIONS.noteSave();
    else ev.target.blur();
  });

  // A hardware keyboard works too: digits, Backspace, Enter/C for Card, U for UPI, B for Bank.
  document.addEventListener('keydown', ev => {
    if (sheetName) { if (ev.key === 'Escape') closeSheet(); return; }
    if (ev.target.tagName === 'INPUT') return;
    if (ev.key === 'Escape') { hideStrip(); return; }
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (/^\d$/.test(ev.key)) press(ev.key);
    else if (ev.key === 'Backspace') press('del');
    else if (ev.key === '.' || ev.key === ',') press('.');
    else if (ev.key === 'Enter' || ev.key === 'c') log('card');
    else if (ev.key === 'u') log('upi');
    else if (ev.key === 'b') log('bank');
    else return;
    ev.preventDefault();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    render(false);
    syncNow();
    dailyMoments();
  });
  addEventListener('online', () => syncNow());
  setInterval(() => { if (view && B.today() !== view.day) { render(false); dailyMoments(); } }, 30000); // past midnight
  setInterval(() => { if (!document.hidden) syncNow(); }, 60000);

  // ---------- start ----------
  render(false);
  paintAmount();
  paintSync();
  syncNow();
  noteVersion();
  setTimeout(dailyMoments, 600);

  // Updates install themselves: each time the app is opened or brought back, it checks for a new
  // version; once that's downloaded it takes over and the page reloads onto it, but never while
  // an amount is being typed or a sheet is open (then it waits until the app is next put away).
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const hadController = !!navigator.serviceWorker.controller;
    let reloadPending = false;
    const reloadNow = () => { reloadPending = false; location.reload(); };
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return; // first install: nothing old to replace
      if (!amount && !sheetName && !strip) reloadNow();
      else reloadPending = true;
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && reloadPending) reloadNow();
      else if (!document.hidden) navigator.serviceWorker.getRegistration().then(r => r && r.update()).catch(() => {});
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
})();
