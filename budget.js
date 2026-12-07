/* LavishTracker budget maths: pure functions, no DOM.
   Loaded by the app (as window.Budget) and by the node tests (via require). */
(function (root) {
  'use strict';

  // ---------- calendar days ----------
  // Days are local 'YYYY-MM-DD' strings, so they compare and sort as plain text.
  const pad = n => String(n).padStart(2, '0');
  // Amounts can have paise: totals are rounded to the paisa so 0.1 + 0.2 never shows up as 0.30000000000000004.
  const r2 = n => Math.round(n * 100) / 100;
  const ymd = (y, m, d) => y + '-' + pad(m) + '-' + pad(d); // m is 1-12
  const parts = s => s.split('-').map(Number);
  const toUTC = s => { const [y, m, d] = parts(s); return Date.UTC(y, m - 1, d); };
  const fromUTC = ms => { const d = new Date(ms); return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); };

  function today(now) {
    const d = now || new Date();
    return ymd(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }
  const addDays = (s, n) => fromUTC(toUTC(s) + n * 86400000);
  const daysBetween = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 86400000);
  const monthOf = s => s.slice(0, 7);
  const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

  // A day of the month, clamped to the month's length (the 31st of a 30-day month is the 30th).
  function dayIn(y, m, day) {
    while (m < 1) { m += 12; y--; }
    while (m > 12) { m -= 12; y++; }
    return ymd(y, m, Math.min(day, daysInMonth(y, m)));
  }
  const shiftMonth = (mk, n) => { const [y, m] = parts(mk); return dayIn(y, m + n, 1).slice(0, 7); };

  // ---------- settings ----------
  const DEFAULTS = {
    name1: 'Me', name2: 'Friend', salary1: 0, salary2: 0,
    emergency: 2000, statementDay: 19, dueDay: 8, cardLimit: 0, safePct: 30,
    fixed: [], // monthly fixed costs, [{ name, amount }], taken off on the 1st of every month after the start month
    // Where things stood when the app was first used. startBank (the bank balance that day) wins over startMonthSpent.
    startDate: null, startAt: 0, startBank: null, startMonthSpent: 0, startCycleCard: 0, startCycleUpi: 0, startBill: 0,
    // Fixed costs still to be paid in the start month, and whether the card debt from before the start is
    // paid from the next month's money instead of the start month's (October 2026, before the salaries came).
    startFixedDue: 0, startBillLater: false,
    // Ask says No to a spend or a saving that would take a month's daily limit below this.
    askFloor: 500,
    // A spend marked "Spread it" is paid back over the following days, each day keeping this much of its limit.
    spreadKeep: 300,
  };

  // settings is { key: { v, t } } as stored and synced; this flattens it to plain values.
  function configFrom(settings) {
    const v = k => { const s = settings[k]; return s && s.v != null && s.v !== '' ? s.v : DEFAULTS[k]; };
    // 'emergency:2026-11' sets one month's emergency fund; months without one use the latest earlier one.
    const emergencies = {};
    for (const k in settings) if (k.startsWith('emergency:') && settings[k].v != null && settings[k].v !== '') emergencies[k.slice(10)] = +settings[k].v;
    const cleanFixed = list => (Array.isArray(list) ? list : []).filter(f => f && typeof f === 'object').map(f => ({ name: String(f.name || ''), amount: Math.max(0, +f.amount || 0), via: f.via === 'card' ? 'card' : 'bank' }));
    const fixed = cleanFixed(v('fixed'));
    // 'salary1:2027-02', 'salary2:2027-02', 'fixed:2027-02' set the value from that month on.
    const byMonth = { salary1: {}, salary2: {}, fixed: {} };
    for (const k in settings) {
      const m = /^(salary1|salary2|fixed):(\d{4}-\d{2})$/.exec(k);
      if (!m || settings[k].v == null || settings[k].v === '') continue;
      byMonth[m[1]][m[2]] = m[1] === 'fixed' ? cleanFixed(settings[k].v) : +settings[k].v;
    }
    // 'statementDay:2026-10-20' = 15: the bank moved the statement day on that date; statements already made keep theirs.
    const statementChanges = Object.keys(settings).filter(k => /^statementDay:\d{4}-\d{2}-\d{2}$/.test(k) && settings[k].v != null && settings[k].v !== '')
      .sort().map(k => ({ at: k.slice(13), day: +settings[k].v }));
    // { from: 'YYYY-MM', amount }: the emergency fund grows by `amount` every month from `from`.
    // { from: 'YYYY-MM', amount }: the daily limit is capped at `amount` from `from`; whatever a month
    // has beyond that goes into the emergency fund and stays there.
    // 'dailyLimit:2026-11' = 1000: that month's daily limit, set by hand. If the month's money can't cover
    // it, the difference is borrowed from the next month (which then opens with less); if it has more,
    // the rest goes to the emergency fund.
    const dailyLimits = {};
    // It stays for the months after, until a month sets its own; 0 means "work it out" from that month on.
    // A cleared one (null or empty: what older versions of the app saved for "work it out") means 0 too.
    for (const k in settings) {
      if (!/^dailyLimit:\d{4}-\d{2}$/.test(k)) continue;
      const v = (settings[k] || {}).v;
      dailyLimits[k.slice(11)] = v == null || v === '' || !(+v > 0) ? 0 : +v;
    }
    // 'piggy:2026-12' = 'use': December's piggy bank can be spent in January; 'keep' adds it to January's.
    const piggyUse = {};
    for (const k in settings) if (/^piggy:\d{4}-\d{2}$/.test(k) && settings[k] && (settings[k].v === 'use' || settings[k].v === 'keep')) piggyUse[k.slice(6)] = settings[k].v;
    const c = v('dailyCap');
    const dailyCap = c && typeof c === 'object' && /^\d{4}-\d{2}$/.test(c.from) && +c.amount > 0 ? { from: c.from, amount: +c.amount } : null;
    const g = v('emergencyGrowth');
    const emergencyGrowth = g && typeof g === 'object' && /^\d{4}-\d{2}$/.test(g.from) ? { from: g.from, amount: Math.max(0, +g.amount || 0) } : { from: '9999-12', amount: 0 };
    return {
      emergencies, fixed, byMonth, statementChanges, emergencyGrowth, dailyCap, dailyLimits, piggyUse,
      name1: v('name1'), name2: v('name2'), salary1: +v('salary1'), salary2: +v('salary2'),
      emergency: +v('emergency'),
      statementDay: +v('statementDay'), dueDay: +v('dueDay'), cardLimit: +v('cardLimit'), safePct: +v('safePct'),
      askFloor: Math.max(0, +v('askFloor') || 0),
      spreadKeep: Math.max(0, +v('spreadKeep') || 0),
      start: {
        date: v('startDate'), at: +v('startAt'), bank: v('startBank') == null ? null : +v('startBank'), monthSpent: +v('startMonthSpent'),
        cycleCard: +v('startCycleCard'), cycleUpi: +v('startCycleUpi'), bill: +v('startBill'),
        fixedDue: Math.max(0, +v('startFixedDue') || 0), billLater: v('startBillLater') === true,
      },
    };
  }

  // ---------- daily limit ----------
  // Each morning: money left this month ÷ days left (today included). Spend less and every
  // remaining day rises a little; spend more and they all drop. The month always ends at ₹0.
  //
  // Money left = bank balance (salary − Bank spends − card bills paid − emergency fund)
  //            − Card/UPI spends that haven't been paid off yet,
  // so a card spend lowers it straight away and the bill payment doesn't lower it again.
  // Payments go first towards the card debt that existed when the month (or the app) started.
  const latestFor = (map, mk, base) => {
    if (map[mk] != null) return map[mk];
    const earlier = Object.keys(map).filter(k => k < mk).sort().pop();
    return earlier ? map[earlier] : base;
  };
  const dailyLimitFor = (cfg, mk) => latestFor(cfg.dailyLimits || {}, mk, null) || null; // null: worked out
  const salaryFor = (cfg, mk, who) => latestFor((cfg.byMonth || {})['salary' + who] || {}, mk, cfg['salary' + who]);
  const fixedFor = (cfg, mk) => latestFor((cfg.byMonth || {}).fixed || {}, mk, cfg.fixed);
  // The emergency fund for a month: the latest amount set for it or an earlier month, plus the monthly
  // growth for every month after that one (from the growth's start). Set 0 growth to keep it flat.
  function emergencyFor(cfg, mk) {
    const set = cfg.emergencies[mk] != null ? mk : Object.keys(cfg.emergencies).filter(k => k < mk).sort().pop();
    let amount = set ? cfg.emergencies[set] : cfg.emergency;
    const g = cfg.emergencyGrowth || { amount: 0 };
    if (g.amount) for (let m = set ? shiftMonth(set, 1) : g.from; m <= mk; m = shiftMonth(m, 1)) if (m >= g.from) amount += g.amount;
    return amount;
  }

  // What a month's money allows per day. A daily limit set for the month is used as it is: money it can't
  // cover is borrowed from the next month, money beyond it is saved into the emergency fund. Otherwise it's
  // money ÷ days, capped from the cap's month on, with anything beyond the cap saved too.
  // A daily limit set for a month stays for the months after it, until another month sets its own.
  function share(cfg, mk, money, days) {
    const set = dailyLimitFor(cfg, mk);
    const cap = !set && cfg.dailyCap && mk >= cfg.dailyCap.from ? cfg.dailyCap.amount : null;
    const room = (set || cap || 0) * days;
    return { set, cap, base: set, saved: set || cap ? Math.max(0, money - room) : 0, borrow: set ? Math.max(0, room - money) : 0 };
  }

  // How a month opens. The start month opens on the starting bank balance, minus the fixed costs still
  // to pay that month. Every later month opens on whatever was left in the bank at the end of the month
  // before (emergency fund included, since it never left), plus both salaries, minus the fixed costs; it
  // then keeps aside its own emergency fund and the card debt that's still unpaid.
  // Months are worked out once per set of settings and entries, wherever the engine is called from: each
  // month opens on the one before it (and its last day), so without this, months far from the start would
  // redo every month before them many times over.
  let memo = null;
  function memoFor(cfg, entries) {
    if (!memo || memo.cfg !== cfg || memo.entries !== entries) memo = { cfg, entries, map: new Map(), runs: new Map() };
    return memo;
  }
  function monthOpen(cfg, entries, mk) {
    const m = memoFor(cfg, entries);
    if (m.map.has(mk)) return m.map.get(mk);
    const r = monthOpenRaw(cfg, entries, mk);
    m.map.set(mk, r);
    return r;
  }
  function monthOpenRaw(cfg, entries, mk) {
    const st = cfg.start;
    const inStart = !!st.date && monthOf(st.date) === mk;
    const s1 = salaryFor(cfg, mk, 1), s2 = salaryFor(cfg, mk, 2), fixedList = fixedFor(cfg, mk);
    const salary = s1 + s2;
    const fixed = inStart ? st.fixedDue : fixedList.filter(f => f.via !== 'card').reduce((n, f) => n + f.amount, 0);
    const fixedCard = inStart ? 0 : fixedList.filter(f => f.via === 'card').reduce((n, f) => n + f.amount, 0);
    const from = inStart ? st.date : mk + '-01';
    let carried = 0, savedBefore = 0, carryIn = 0, oweIn = 0;
    // With a set daily limit, last month's last day carries into the 1st like any other day into the next:
    // what it left is added to the 1st, what it overspent comes off the 1st (never the piggy bank), and
    // anything still being paid back from a "Spread it" spend keeps being paid back.
    // (Only between months that both have a set limit: a worked-out month's end goes into the next month's money.)
    const setNow = !inStart && !!st.date && monthOf(st.date) < mk && !!dailyLimitFor(cfg, mk);
    const carries = setNow && !!dailyLimitFor(cfg, shiftMonth(mk, -1));
    if (!inStart && st.date && monthOf(st.date) < mk) {
      const pk = shiftMonth(mk, -1), prev = monthOpen(cfg, entries, pk);
      const t = monthTotals(entries, prev.from, from);
      carried = prev.opening - t.bankOut - t.paid + t.bankIn;
      savedBefore = r2(prev.savedTotal - piggySpent(entries, prev.from, from));
      if (setNow) {
        // Both months set: all of the last day's result lands on the 1st. Only this one set: last month's end
        // goes into this month's money, except what a "Spread it" spend still owes, which its days pay back.
        const run = monthEnd(cfg, entries, pk);
        oweIn = run.oweOut;
        carryIn = carries ? run.leftEnd : r2(-oweIn);
      }
    }
    const opening = inStart ? (st.bank != null ? st.bank : salary - st.monthSpent) - fixed : carried + salary - fixed;
    const debtBefore = inStart ? st.bill + st.cycleCard + st.cycleUpi : card(cfg, entries, addDays(from, -1)).owed; // signed: negative = paid ahead
    // The card debt kept aside out of this month's money (all of it, except the October 2026 start).
    const keptDebt = inStart && st.billLater ? 0 : debtBefore;
    // The emergency fund: its planned amount, plus every earlier month's extra savings (still in the bank).
    const planned = emergencyFor(cfg, mk) + savedBefore;
    const money = opening - planned - keptDebt - fixedCard; // the month's money on its first day
    // The carried part is the 1st's, so the month's limit and piggy bank are worked out without it.
    const days = daysLeftIn(from), sh = share(cfg, mk, money - carryIn, days);
    return {
      inStart, from, days, salary, s1, s2, fixedList, fixed, fixedCard, carried, opening, debtBefore, keptDebt, money,
      carries, carryMode: carries ? 'all' : setNow ? 'owed' : null, carryIn, oweIn,
      set: sh.set, cap: sh.cap, base: sh.base, borrow: sh.borrow,
      emergency: planned + sh.saved, emergencyPlanned: emergencyFor(cfg, mk), savedBefore, saved: sh.saved, savedTotal: savedBefore + sh.saved,
      piggyOpen: !inStart && (cfg.piggyUse || {})[shiftMonth(mk, -1)] === 'use',
    };
  }
  // Entries by month, worked out once per list of entries, so a month's figures only look at its own entries
  // (otherwise every day of every month would go through everything ever logged).
  const monthIndex = new WeakMap();
  function inMonth(entries, mk) {
    let idx = monthIndex.get(entries);
    if (!idx) {
      idx = new Map();
      for (const e of entries) { const k = String(e.date).slice(0, 7); if (!idx.has(k)) idx.set(k, []); idx.get(k).push(e); }
      monthIndex.set(entries, idx);
    }
    return idx.get(mk) || [];
  }
  // The entries that can fall between `from` and the day before `until`.
  const within = (entries, from, until) => (monthOf(from) === monthOf(addDays(until, -1)) ? inMonth(entries, monthOf(from)) : entries);
  // Spent from the piggy bank between `from` and the day before `until`.
  function piggySpent(entries, from, until) {
    let n = 0;
    for (const e of within(entries, from, until)) if (e.type === 'piggy' && e.date >= from && e.date < until) n += e.amount;
    return r2(n);
  }

  // ---------- piggy bank ----------
  // What a month has beyond its daily limit (a set limit × its days) goes into the piggy bank a day at a
  // time: each morning it grows by that month's share. It stays in the bank, kept aside, and is never part
  // of a daily limit. On a month's last day you choose: use it next month (it can then be spent, a spend
  // at a time, with "From piggy bank", and next month's own piggy bank starts from ₹0), or keep it (it's
  // added to next month's piggy bank). Whatever of it isn't spent goes back into the piggy bank.
  function piggy(cfg, entries, day) {
    const mk = monthOf(day), o = monthOpen(cfg, entries, mk);
    const spent = piggySpent(entries, o.from, addDays(day, 1));
    const elapsed = Math.min(o.days, daysBetween(o.from, day) + 1);
    // This month's so far: the day's share each morning, and on the last day exactly what's left of it.
    const perDay = r2(o.saved / o.days);
    const growing = elapsed >= o.days ? r2(o.saved) : Math.min(r2(o.saved), r2(perDay * elapsed));
    const before = r2(o.savedBefore - spent); // from earlier months, less what's been spent of it
    return {
      month: mk, next: shiftMonth(mk, 1), open: o.piggyOpen,
      toSpend: o.piggyOpen ? before : 0, before, growing, total: r2(before + growing),
      perDay, saved: r2(o.saved), spent,
      endOfMonth: r2(before + o.saved), lastDay: elapsed === o.days,
      choice: (cfg.piggyUse || {})[mk] || null,
    };
  }

  // Anything that changes what's owed on the card: Card/UPI spends and card adjustments
  // ('adj': + interest or fees, − refunds or cashback). Adjustments aren't spending, so they
  // never count against a day's limit, but they do change the card debt and so the month's money.
  // 'advance': a spend paid from next month's money. It's real spending (on the card, or out of the bank),
  // but its own month carries on as if it hadn't happened: it never counts against a day's limit and the
  // Bank balance screen leaves it out. The month after opens with it gone, so that month pays for it.
  // 'piggy': a spend paid from the piggy bank (last month's, once it was chosen to be used this month). Like
  // 'advance' it never counts against a day's limit; it comes out of the piggy bank instead.
  // 'spread': an ordinary spend for its day, except that what it takes the day over by is paid back over the
  // following days (keeping cfg.spreadKeep of each day's limit) instead of all coming off tomorrow.
  const isDaySpend = e => e.type === 'spend' || e.type === 'spread';
  const isSpend = e => isDaySpend(e) || e.type === 'advance' || e.type === 'piggy';
  const offLimit = e => e.type === 'advance' || e.type === 'piggy';
  const isCardCharge = e => (isSpend(e) && e.method !== 'bank') || e.type === 'adj';

  // Fixed costs marked 'paid by card' are charged to the card on the 1st of every month after the start month.
  function fixedCardCharges(cfg, upTo) {
    const st = cfg.start, out = [];
    if (!st.date) return out;
    for (let mk = shiftMonth(monthOf(st.date), 1); mk <= monthOf(upTo); mk = shiftMonth(mk, 1)) {
      const amount = fixedFor(cfg, mk).filter(f => f.via === 'card').reduce((n, f) => n + f.amount, 0);
      if (amount) out.push({ date: mk + '-01', amount });
    }
    return out;
  }

  // Totals for the month from its first tracked day up to (but not including) `until`.
  // 'in' entries are money that came into the bank (interest, a transfer in): not spending, just more money.
  // skip(e) leaves entries out (the daily limit leaves out spends paid from next month or the piggy bank).
  function monthTotals(entries, from, until, skip) {
    const t = { bankOut: 0, paid: 0, onCard: 0, bankIn: 0, byWho: { 1: 0, 2: 0 } };
    for (const e of within(entries, from, until)) {
      if (e.date < from || e.date >= until) continue;
      if (skip && skip(e)) continue;
      if (e.type === 'pay') t.paid += e.amount;
      else if (e.type === 'in') t.bankIn += e.amount;
      else if (isSpend(e) && e.method === 'bank') { t.bankOut += e.amount; t.byWho[e.who] = (t.byWho[e.who] || 0) + e.amount; }
      else if (isCardCharge(e)) t.onCard += e.amount;
    }
    for (const k of ['bankOut', 'paid', 'onCard', 'bankIn']) t[k] = r2(t[k]);
    for (const k in t.byWho) t.byWho[k] = r2(t.byWho[k]);
    return t;
  }

  // Money left at the start of day d = bank balance − card debt that's being kept aside.
  // When the debt from before the start is paid from next month (October 2026), the start month keeps
  // aside only new card spends (payments go to the old bill first), as it was worked out by
  // hand. Otherwise all unpaid card debt is kept aside.
  // Spends paid from next month's money are left out here: they come off next month's opening instead.
  function moneyLeft(cfg, entries, d, mk) {
    const o = monthOpen(cfg, entries, mk || monthOf(d));
    const t = monthTotals(entries, o.from, d, offLimit);
    const bank = o.opening - o.emergency - t.bankOut - t.paid + t.bankIn;
    const unpaid = o.inStart && cfg.start.billLater
      ? t.onCard - Math.max(0, t.paid - o.debtBefore)
      : o.debtBefore + o.fixedCard + t.onCard - t.paid;
    return r2(bank - unpaid);
  }

  function daysLeftIn(d) {
    const [y, m] = parts(d);
    return daysBetween(d, ymd(y, m, daysInMonth(y, m))) + 1;
  }

  function limitOn(cfg, entries, d) {
    const pool = moneyLeft(cfg, entries, d), daysLeft = daysLeftIn(d);
    return { pool, daysLeft, limit: Math.floor(pool / daysLeft) };
  }

  // The daily limit is fixed for the month: the month's money ÷ its days, set on its first day.
  // Each day gets that limit plus whatever earlier days left (or minus what they overspent), so
  // ₹200 over today shows tomorrow as "limit − ₹200". Anything else that changes the month's money
  // (fees, refunds, a salary edit) lands in the same running carry. Day = money left − the limit
  // kept for every later day, so the month still ends at exactly ₹0.
  function monthBase(cfg, entries, mk, from) {
    const o = monthOpen(cfg, entries, mk);
    return o.base != null ? o.base : moneyLeft(cfg, entries, from, mk) / daysLeftIn(from);
  }
  // borrow: money planned for this month that isn't there yet (a set limit above what the month has).
  function dayFigures(cfg, entries, d, base, borrow) {
    const pool = moneyLeft(cfg, entries, d), daysLeft = daysLeftIn(d);
    const raw = pool + (borrow || 0) - base * (daysLeft - 1); // before rounding down to whole rupees
    const available = Math.floor(raw + 1e-9);
    const limit = Math.floor(base + 1e-9);
    return { pool, daysLeft, limit, available, carry: available - limit, raw };
  }

  // A whole month, day by day: each day's limit, what earlier days carried into it, what it spent and what
  // it left. Money that comes into the bank counts on its own day, the way spends do: it's added to that
  // day's limit at once, and whatever of it isn't spent carries into the next day like any other money.
  // "Spread it": what a day goes over by because of spends marked so is borrowed from the coming days, not
  // all taken off tomorrow; from the next day each day pays back its limit minus cfg.spreadKeep (₹300)
  // until it's paid. What's still owed after the last day carries into next month the same way.
  // leftEnd is the month's last day result (+ left, − overspent, still-owed payback included), for the 1st.
  function dayRun(cfg, entries, mk) {
    const cache = memoFor(cfg, entries);
    if (cache.runs.has(mk)) return cache.runs.get(mk);
    const o = monthOpen(cfg, entries, mk), from = o.from, [y, m] = parts(mk + '-01'), last = ymd(y, m, daysInMonth(y, m));
    const base = monthBase(cfg, entries, mk, from), borrow = o.borrow || 0, keep = cfg.spreadKeep || 0;
    const spentOn = {}, spreadOn = {}, inOn = {};
    for (const e of inMonth(entries, mk)) {
      if (e.date < from || e.date > last) continue;
      if (isDaySpend(e)) {
        spentOn[e.date] = (spentOn[e.date] || 0) + e.amount;
        if (e.type === 'spread') spreadOn[e.date] = (spreadOn[e.date] || 0) + e.amount;
      } else if (e.type === 'in') inOn[e.date] = (inOn[e.date] || 0) + e.amount;
    }
    const limit = Math.floor(base + 1e-9), rate = Math.max(0, limit > keep ? limit - keep : limit);
    const days = [];
    let owe = r2(o.oweIn || 0);
    for (let d = from; d <= last; d = addDays(d, 1)) {
      const f = dayFigures(cfg, entries, d, base, borrow), spent = r2(spentOn[d] || 0), moneyIn = r2(inOn[d] || 0);
      const oweBefore = owe, repay = r2(Math.min(owe, rate));
      owe = r2(owe - repay);
      // The pool already has all of what's owed taken off; only today's payback should be. Whole rupees,
      // worked out after that (so paise in a spread don't show up as a made-up ₹0.50 over).
      const whole = Math.floor(f.raw + owe + 1e-9);
      let available = r2(whole + moneyIn);
      // Borrowed in whole rupees (rounded up), so what's owed and every payback is too: a last payback day of
      // ₹499.50 would leave a made-up ₹0.50 over on that day's sum.
      const over = r2(Math.min(spreadOn[d] || 0, Math.max(0, spent - available)));
      const borrowed = over > 0 ? Math.ceil(over - 1e-9) : 0;
      available = r2(available + borrowed);
      owe = r2(owe + borrowed);
      days.push(Object.assign(f, {
        date: d, spent, in: moneyIn, available, left: r2(available - spent),
        carry: r2(whole - f.limit + repay), repay, borrowed, owe, spreadSpent: r2(spreadOn[d] || 0),
      }));
    }
    const run = { days, oweOut: owe, leftEnd: r2(moneyLeft(cfg, entries, addDays(last, 1), mk) + borrow) };
    cache.runs.set(mk, run);
    return run;
  }

  // How a month ends, for the month after it. Only a month with "Spread it" in it (or still paying one
  // back) needs walking day by day; any other month's end is just its money left after its last day.
  function monthEnd(cfg, entries, mk) {
    const o = monthOpen(cfg, entries, mk);
    if (!(o.oweIn > 0) && !inMonth(entries, mk).some(e => e.type === 'spread')) {
      const [y, m] = parts(mk + '-01');
      return { oweOut: 0, leftEnd: r2(moneyLeft(cfg, entries, addDays(ymd(y, m, daysInMonth(y, m)), 1), mk) + (o.borrow || 0)) };
    }
    return dayRun(cfg, entries, mk);
  }

  function daily(cfg, entries, day) {
    const mk = monthOf(day), o = monthOpen(cfg, entries, mk), run = dayRun(cfg, entries, mk);
    const base = monthBase(cfg, entries, mk, o.from), borrow = o.borrow || 0;
    let history = run.days.filter(h => h.date <= day);
    if (!history.length) { // a day before the start date: nothing to go on but its own figures
      const f = dayFigures(cfg, entries, day, base, borrow);
      history = [Object.assign(f, { date: day, spent: 0, in: 0, left: f.available, repay: 0, borrowed: 0, owe: 0 })];
    }
    const now = history[history.length - 1];
    const next = addDays(day, 1);
    const fresh = monthOf(next) !== mk;
    const nextRun = fresh ? dayRun(cfg, entries, monthOf(next)) : run;
    const t = nextRun.days.find(h => h.date === next)
      || dayFigures(cfg, entries, next, monthBase(cfg, entries, monthOf(next), next), monthOpen(cfg, entries, monthOf(next)).borrow);
    const tomorrow = Object.assign({ date: next, fresh }, t);
    // Next month's daily limit as things stand: if nothing more is spent this month, everything left
    // carries over. Every spend lowers it right away; card bill payments don't (that debt is already kept aside).
    const nm = shiftMonth(mk, 1), n = limitOn(cfg, entries, nm + '-01');
    // And if every remaining day's limit gets used (borrowed money included), none of it carries over,
    // except what a "Spread it" spend still has to pay back after the last day.
    const toSpend = Math.max(0, fresh ? now.left : t.pool + borrow + run.oweOut);
    const no = monthOpen(cfg, entries, nm), full = project(cfg, entries, nm, toSpend);
    const nextMonth = {
      month: nm, pool: n.pool, daysLeft: n.daysLeft, limit: no.base != null ? no.base : n.limit, borrow: no.borrow,
      set: no.set, carry: no.carryMode ? no.carryIn : 0, owed: no.carryMode ? no.oweIn : 0, mode: no.carryMode,
      parts: { carried: no.carried, salary: no.salary, fixed: no.fixed, fixedCard: no.fixedCard, emergency: no.emergency, emergencyPlanned: no.emergencyPlanned, savedBefore: no.savedBefore, saved: no.saved, cardDebt: no.debtBefore },
      toSpend, fullUse: full,
    };
    // Planned money left after today (what's being paid back next month isn't missing from this one).
    const endOfToday = r2(moneyLeft(cfg, entries, next, mk) + borrow + run.oweOut);
    return Object.assign({ month: mk, base, borrow, history: history.slice().reverse(), tomorrow, nextMonth, endOfToday, oweOut: run.oweOut }, now);
  }

  // A month that hasn't started yet, if the month before it spends `toSpend` more before it ends, and `extra`
  // is taken out of this month's own money (a planned spend or saving): its money and the daily limit it
  // opens with (a set limit, or money ÷ days under the cap). With a set limit, what the month before
  // leaves or overspends lands on the 1st (carry), not on the month's limit or piggy bank.
  function project(cfg, entries, mk, toSpend, extra) {
    const o = monthOpen(cfg, entries, mk);
    const money = o.money - toSpend - (extra || 0);
    // What lands on the 1st (signed): the last day's result when both months are set (less what this month
    // still spends), or just what a spread still owes when only this one is.
    const carry = o.carryMode === 'all' ? r2(o.carryIn - toSpend) : o.carryMode === 'owed' ? o.carryIn : 0;
    const sh = share(cfg, mk, money - carry, o.days), pool = money - sh.saved;
    const limit = sh.base != null ? Math.floor(sh.base + 1e-9) : Math.floor(pool / o.days + 1e-9);
    const owed = o.carryMode ? o.oweIn : 0, paysBack = repaidIn(cfg, owed, limit, o.days);
    return { money, days: o.days, pool, limit, set: sh.set, cap: sh.cap, saved: sh.saved, borrow: sh.borrow, carry, owed, mode: o.carryMode, paysBack, spill: r2(owed - paysBack) };
  }
  // How much of `owed` a set month's days pay back (each its limit less cfg.spreadKeep); the rest carries
  // on into the month after it.
  function repaidIn(cfg, owed, limit, days) {
    if (!(owed > 0)) return 0;
    const keep = cfg.spreadKeep || 0, rate = Math.max(0, limit > keep ? limit - keep : limit);
    return r2(Math.min(owed, rate * days));
  }

  // The months after this one, up to `upTo`, if every month from today on spends exactly its daily limit
  // (what the calculator assumes for next month). Each later month opens with what the month before kept
  // in the bank: its emergency fund (extra savings stay put and stay kept aside, so they cancel out) less
  // whatever it borrowed; then both salaries come in and its fixed costs and its emergency fund go out.
  // `extra` ({ 'YYYY-MM': amount }) takes money out of a month before its limit is worked out, like a fixed
  // cost for that month only: a planned trip, or a monthly saving.
  function ahead(cfg, entries, d, upTo, extra) {
    extra = extra || {};
    const out = [];
    for (let mk = d.nextMonth.month, prev = null; mk <= upTo; mk = shiftMonth(mk, 1)) {
      let m;
      if (!prev) m = project(cfg, entries, mk, d.nextMonth.toSpend, extra[mk] || 0);
      else {
        const days = daysLeftIn(mk + '-01'), fixed = fixedFor(cfg, mk).reduce((n, f) => n + f.amount, 0);
        let money = emergencyFor(cfg, prev.month) - prev.borrow + salaryFor(cfg, mk, 1) + salaryFor(cfg, mk, 2)
          - fixed - emergencyFor(cfg, mk) - (extra[mk] || 0);
        // A spread the month before couldn't finish paying back: a set month's days carry on paying it back
        // (it lands on its 1st, as in the real month); a worked-out month just has that much less money.
        const spillIn = prev.spill || 0, carries = spillIn > 0 && !!dailyLimitFor(cfg, mk);
        if (spillIn > 0 && !carries) money = r2(money - spillIn);
        const sh = share(cfg, mk, money, days), pool = money - sh.saved;
        const limit = sh.base != null ? Math.floor(sh.base + 1e-9) : Math.floor(pool / days + 1e-9);
        const owed = carries ? spillIn : 0, paysBack = repaidIn(cfg, owed, limit, days);
        m = { money: carries ? r2(money - spillIn) : money, days, pool, limit, set: sh.set, cap: sh.cap, saved: sh.saved, borrow: sh.borrow, carry: owed ? -owed : 0, owed, paysBack, spill: r2(owed - paysBack) };
      }
      prev = Object.assign({ month: mk }, m);
      out.push(prev);
    }
    return out;
  }

  // ---------- daily limit calculator ----------
  // This month's and next month's money line by line, and the daily limit each comes to. Next month
  // assumes this month spends exactly its daily limit every day from today on. Each month's lines add up:
  // bank (or left from last month + salaries) − fixed − emergency − card (− borrowed) = money.
  function plan(cfg, entries, d) {
    const o = monthOpen(cfg, entries, d.month), nm = d.nextMonth.month, no = monthOpen(cfg, entries, nm), f = d.nextMonth.fullUse;
    const lines = x => ({
      salary: x.salary, s1: x.s1, s2: x.s2, fixed: x.fixed, fixedCard: x.fixedCard,
      emergency: x.emergencyPlanned, savedBefore: x.savedBefore,
    });
    const cur = Object.assign(lines(o), {
      month: d.month, start: o.inStart, from: o.from, days: o.days,
      bank: o.inStart ? o.opening + o.fixed : null, carried: o.carried, card: o.keptDebt, borrowed: 0,
      money: o.money, auto: Math.floor(o.money / o.days + 1e-9), set: o.set, cap: o.cap, saved: o.saved, borrow: o.borrow, limit: d.limit,
      carry: o.carryMode ? o.carryIn : 0, owed: o.carryMode ? o.oweIn : 0,
    });
    // Left from this month: its emergency fund (and earlier savings), once the card is paid and every day's limit spent.
    const next = Object.assign(lines(no), {
      month: nm, start: false, from: no.from, days: f.days,
      bank: null, carried: no.carried - no.keptDebt - d.nextMonth.toSpend + d.borrow, card: 0, borrowed: d.borrow,
      money: f.money, auto: Math.floor(f.money / f.days + 1e-9), set: f.set, cap: f.cap, saved: f.saved, borrow: f.borrow, limit: f.limit,
      carry: f.carry || 0, owed: f.owed || 0,
    });
    return { cur, next };
  }
  // ---------- credit card ----------
  // The cycle containing `day`: statement day to the day before the next statement day.
  function cycleOf(day, statementDay) {
    const [y, m] = parts(day);
    let start = dayIn(y, m, statementDay);
    if (start > day) start = dayIn(y, m - 1, statementDay);
    const [sy, sm] = parts(start);
    return { start, end: addDays(dayIn(sy, sm + 1, statementDay), -1) };
  }

  // Cycles when the statement day has been changed: the old day runs until the first new-day date after the change.
  function cycleFor(cfg, day) {
    const rules = [{ E: '', day: cfg.statementDay }];
    for (const c of cfg.statementChanges || []) { // already in the order they were made
      const [y, m] = parts(c.at); const same = dayIn(y, m, c.day);
      // A later change replaces an earlier one whose first new-day statement hadn't come yet.
      while (rules.length > 1 && rules[rules.length - 1].E > c.at) rules.pop();
      rules.push({ E: same > c.at ? same : dayIn(y, m + 1, c.day), day: c.day });
    }
    let i = 0; while (i + 1 < rules.length && rules[i + 1].E <= day) i++;
    const c = cycleOf(day, rules[i].day), nextE = rules[i + 1] && rules[i + 1].E;
    return { start: c.start, end: nextE && nextE <= c.end ? addDays(nextE, -1) : c.end };
  }

  // First due day strictly after the statement date.
  function dueAfter(statement, dueDay) {
    const [y, m] = parts(statement);
    const same = dayIn(y, m, dueDay);
    return same > statement ? same : dayIn(y, m + 1, dueDay);
  }

  // bill  = statements already generated (everything before this cycle) minus every payment.
  // cycle = spends since this cycle started, split Card / UPI; it becomes the next bill.
  function card(cfg, entries, day) {
    const cyc = cycleFor(cfg, day);
    const st = cfg.start;
    let billed = st.bill, paid = 0, cardAmt = 0, upiAmt = 0, otherAmt = 0;
    const fixedOnCard = fixedCardCharges(cfg, day);
    if (st.date && st.date >= cyc.start) { cardAmt += st.cycleCard; upiAmt += st.cycleUpi; }
    else billed += st.cycleCard + st.cycleUpi;

    for (const e of entries) {
      if (e.date > day) continue;
      if (e.type === 'pay') paid += e.amount;
      else if (isCardCharge(e)) { // bank payments never touch the card
        if (e.date < cyc.start) billed += e.amount;
        else if (e.type === 'adj') otherAmt += e.amount;
        else if (e.method === 'upi') upiAmt += e.amount;
        else cardAmt += e.amount;
      }
    }
    for (const f of fixedOnCard) {
      if (f.date < cyc.start) billed += f.amount; else otherAmt += f.amount;
    }
    cardAmt = r2(cardAmt); upiAmt = r2(upiAmt); otherAmt = r2(otherAmt);
    const billLeft = r2(billed - paid); // negative means paid ahead
    const total = r2(cardAmt + upiAmt + otherAmt);
    const owed = r2(billLeft + total);
    const billDue = dueAfter(cyc.start, cfg.dueDay);
    // Each statement keeps its own due date; payments clear the oldest first.
    const stmts = {}; const add = (sd, a) => { if (a) stmts[sd] = (stmts[sd] || 0) + a; };
    const sOf = new Map(), stmtOf = d => { if (!sOf.has(d)) sOf.set(d, addDays(cycleFor(cfg, d).end, 1)); return sOf.get(d); };
    add(st.date ? cycleFor(cfg, st.date).start : cyc.start, st.bill);
    if (!(st.date && st.date >= cyc.start)) add(st.date ? stmtOf(st.date) : cyc.start, st.cycleCard + st.cycleUpi);
    for (const e of entries) if (e.date <= day && isCardCharge(e) && e.date < cyc.start) add(stmtOf(e.date), e.amount);
    for (const f of fixedOnCard) if (f.date < cyc.start) add(stmtOf(f.date), f.amount);
    // Refunds and cashback act like payments: they clear the oldest statement first.
    let rest = paid, overdueAmount = 0, overdueSince = null;
    for (const sd in stmts) if (stmts[sd] < 0) { rest -= stmts[sd]; delete stmts[sd]; }
    for (const e of entries) if (e.type === 'adj' && e.amount < 0 && e.date >= cyc.start && e.date <= day) rest -= e.amount;
    for (const sd of Object.keys(stmts).sort()) {
      const left = Math.max(0, stmts[sd] - rest); rest = Math.max(0, rest - stmts[sd]);
      const due = dueAfter(sd, cfg.dueDay);
      if (left > 0 && day > due) { overdueAmount += left; if (!overdueSince) overdueSince = due; }
    }
    const cap = Math.max(0, Math.min(billLeft, owed));
    if (overdueAmount > cap) overdueAmount = cap;
    if (!overdueAmount) overdueSince = null;
    const paidAhead = Math.min(total, Math.max(0, -billLeft));
    // What's still to pay of this cycle's Card, UPI and other charges. Payments clear older statements first; what a
    // payment has beyond them pays the part it was for (its method: 'upi', else Card), and anything more than that
    // part owes goes on to the others (Card, UPI, then fees and fixed costs).
    const left = { card: cardAmt, upi: upiAmt, other: otherAmt };
    let older = r2(billed);
    const payments = entries.filter(e => e.type === 'pay' && e.date <= day)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.ts || 0) - (b.ts || 0)));
    for (const p of payments) {
      const toOlder = Math.max(0, Math.min(older, p.amount));
      older = r2(older - toOlder);
      let ahead = r2(p.amount - toOlder);
      for (const k of p.method === 'upi' ? ['upi', 'card', 'other'] : ['card', 'upi', 'other']) {
        const x = Math.min(ahead, Math.max(0, left[k]));
        left[k] = r2(left[k] - x);
        ahead = r2(ahead - x);
      }
    }
    const cycleDue = dueAfter(addDays(cyc.end, 1), cfg.dueDay);
    const next = billLeft > 0 ? { date: billDue, amount: billLeft } : { date: cycleDue, amount: Math.max(0, owed) };
    next.inDays = daysBetween(day, next.date);
    // Credit utilisation: what's owed against the card limit; staying under safePct helps the credit score.
    const used = Math.max(0, owed), safe = Math.round(cfg.cardLimit * cfg.safePct / 100);
    const util = { limit: cfg.cardLimit, safePct: cfg.safePct, safe, used, pct: cfg.cardLimit ? used / cfg.cardLimit * 100 : 0, room: safe - used };
    return {
      util,
      owed,
      paid,
      credit: Math.max(0, -billLeft),
      bill: { left: Math.max(0, billLeft), due: billDue, overdue: overdueAmount > 0, overdueAmount, overdueSince, lateBy: overdueAmount > 0 ? daysBetween(overdueSince, day) : 0 },
      cycle: { start: cyc.start, end: cyc.end, card: cardAmt, upi: upiAmt, other: otherAmt, total, paidAhead, net: total - paidAhead, due: cycleDue, closesIn: daysBetween(day, cyc.end), left },
      next,
    };
  }

  // ---------- bank balance ----------
  // Works like the bank account: combined salary + money in - Bank spends - card bill payments - emergency fund.
  // Card and UPI-on-card spends leave the bank only when the card bill is paid, so they aren't taken off twice.
  // The piggy bank is kept aside in the bank. Money spent from it leaves the bank when the spend does (Bank)
  // or when the card bill that holds it is paid (Card/UPI), so what's kept aside drops at that moment and the
  // Bank balance doesn't move. Spends paid from next month's money show from the 1st.
  // This month's share is kept aside as it goes into the piggy bank, a day's share each morning (not the whole
  // month's on its first day), so the Bank balance steps down by that share each morning.
  function salary(cfg, entries, day) {
    const o = monthOpen(cfg, entries, monthOf(day)), next = addDays(day, 1);
    const t = monthTotals(entries, o.from, next, e => e.type === 'advance');
    let piggyOut = 0;
    for (const e of entries) if (e.type === 'piggy' && e.method === 'bank' && e.date >= o.from && e.date <= day) piggyOut += e.amount;
    const pc = piggyCard(cfg, entries, o.from, day);
    const kept = r2(o.emergency - o.saved + piggy(cfg, entries, day).growing - piggyOut - pc.paidNow + pc.owedBefore);
    return {
      total: o.salary, s1: o.s1, s2: o.s2, inStart: o.inStart, opening: o.opening, carried: o.carried, startDate: o.from,
      fixed: o.fixed, fixedCard: o.fixedCard, fixedList: o.inStart ? [] : o.fixedList, emergency: kept,
      emergencyPlanned: o.emergencyPlanned, savedBefore: o.savedBefore, saved: o.saved,
      bank: t.bankOut, paid: t.paid, onCard: t.onCard, bankIn: t.bankIn, byWho: t.byWho,
      left: r2(o.opening - kept - t.bankOut - t.paid + t.bankIn),
    };
  }
  // Card payments clear the oldest card charges first (what was owed at the start, then each charge in the
  // order it was made). Of the piggy-bank spends put on the card: how much of this month's is paid off by
  // `day` (paidNow), and how much of earlier months' isn't yet (owedBefore).
  function piggyCard(cfg, entries, from, day) {
    const st = cfg.start, charges = [];
    const startOwed = st.bill + st.cycleCard + st.cycleUpi;
    if (startOwed > 0) charges.push({ date: st.date || '', ts: -Infinity, amount: startOwed, piggy: false });
    let paid = 0;
    for (const e of entries) {
      if (e.date > day) continue;
      if (e.type === 'pay') paid += e.amount;
      else if (e.type === 'adj' && e.amount < 0) paid -= e.amount; // refunds and cashback act like payments
      else if (isCardCharge(e)) charges.push({ date: e.date, ts: e.ts || 0, amount: e.amount, piggy: e.type === 'piggy' });
    }
    for (const f of fixedCardCharges(cfg, day)) charges.push({ date: f.date, ts: -1, amount: f.amount, piggy: false });
    charges.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.ts - b.ts));
    let paidNow = 0, owedBefore = 0;
    for (const c of charges) {
      const part = Math.max(0, Math.min(c.amount, paid));
      paid -= part;
      if (!c.piggy) continue;
      if (c.date >= from) paidNow += part; else owedBefore += c.amount - part;
    }
    return { paidNow: r2(paidNow), owedBefore: r2(owedBefore) };
  }

  // Anything logged before the starting numbers were taken is already inside them.
  function liveEntries(data, cfg) {
    cfg = cfg || configFrom(data.settings);
    return Object.values(data.entries).filter(e => !e.deleted && !(cfg.start.at && e.ts < cfg.start.at));
  }
  function compute(data, day) {
    const cfg = configFrom(data.settings);
    const entries = liveEntries(data, cfg);
    memo = { cfg, entries, map: new Map(), runs: new Map() };
    try {
      const d = daily(cfg, entries, day);
      return { cfg, entries, daily: d, card: card(cfg, entries, day), salary: salary(cfg, entries, day), plan: plan(cfg, entries, d), piggy: piggy(cfg, entries, day) };
    }
    finally { memo = null; }
  }

  // ---------- alerts ----------
  // Warnings shown at the top of the screen. Numbers only; the app words them.
  function alerts(r, day) {
    const out = [], c = r.card, d = r.daily, s = r.salary;
    if (c.bill.overdue) out.push({ id: 'card-overdue', level: 'bad', sheet: 'card', amount: c.bill.overdueAmount, date: c.bill.overdueSince, days: c.bill.lateBy });
    const dueSoon = c.next.amount - (c.bill.overdueAmount || 0);
    if (dueSoon > 0 && c.next.inDays >= 0 && c.next.inDays <= 3) out.push({ id: 'card-due', level: 'warn', sheet: 'card', amount: dueSoon, date: c.next.date, days: c.next.inDays });
    // The bill is paid the day it's generated (the 19th), not on its due date: say so as soon as it's out.
    else if (c.bill.left > 0 && !c.bill.overdue) out.push({ id: 'card-out', level: 'warn', sheet: 'card', amount: c.bill.left, date: c.bill.due });
    if (c.util.limit && c.util.room < 0) out.push({ id: 'card-util', level: 'bad', sheet: 'card', amount: -c.util.room, pct: c.util.pct, safePct: c.util.safePct });
    if (d.left < 0 && d.spent > 0) out.push({ id: 'over-today', level: 'bad', sheet: 'today', amount: -d.left });
    // The formula always stretches what's left over the remaining days, so the only shortfall is none left at all.
    const end = d.endOfToday != null ? d.endOfToday : d.pool;
    // (Not on the month's last day: what it goes over by is today's overspend, already said, and comes off the 1st.)
    if (d.daysLeft > 1 && (end < 0 || end === 0)) out.push({ id: 'short', level: 'bad', sheet: 'today', amount: end < 0 ? -end : 0 });
    // The month's last day: use its piggy bank next month, or add it to next month's? Asked until someone answers.
    const p = r.piggy;
    if (p && p.lastDay && !p.choice && p.endOfMonth > 0) out.push({ id: 'piggy-ask', level: 'piggy', sheet: 'piggy', amount: p.endOfMonth, month: p.month, next: p.next });
    return out;
  }

  // ---------- sync ----------
  // Entries merge by id and settings by key; the newer edit (higher t) wins.
  function merge(into, incoming) {
    let changed = false;
    for (const e of incoming.entries || []) {
      const cur = into.entries[e.id];
      if (!cur || e.t > cur.t) { into.entries[e.id] = e; changed = true; }
    }
    const s = incoming.settings || {};
    for (const k in s) {
      const cur = into.settings[k];
      if (!cur || s[k].t > cur.t) { into.settings[k] = s[k]; changed = true; }
    }
    return changed;
  }

  function parseMoney(text) {
    const raw = String(text == null ? '' : text).trim();
    if (raw === '') return null;
    const cleaned = raw.replace(/[^\d.]/g, '');
    if (!/\d/.test(cleaned)) return null;
    const n = Math.round(Number(cleaned) * 100) / 100; // to the paisa
    return Number.isFinite(n) ? n : null;
  }

  const api = {
    DEFAULTS, today, addDays, daysBetween, monthOf, shiftMonth,
    configFrom, cycleOf, moneyLeft, piggy, dailyLimitFor, dayRun, emergencyFor, salaryFor, fixedFor, dueAfter, daily, card, salary, compute, plan, project, ahead, liveEntries, alerts, merge, parseMoney, fixedCardCharges,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Budget = api;
})(typeof self !== 'undefined' ? self : this);
