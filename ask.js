/* LavishTracker Ask: answers money questions typed in plain words, typos and all. No AI and nothing
   leaves the phone: a small parser picks out the amount, the time and what's being asked, and budget.js
   does the maths with the same rules as the rest of the app. Pure functions, no DOM; loaded by the app
   (as window.Ask) and by the node tests (via require). */
(function (root) {
  'use strict';

  // ---------- words ----------
  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  // Shorthand people type, mapped to the word it stands for.
  const SHORT = {
    nxt: 'next', nex: 'next', tmrw: 'tomorrow', tmr: 'tomorrow', tmrow: 'tomorrow', tomo: 'tomorrow', tdy: 'today', tday: 'today',
    mnth: 'month', mth: 'month', mnths: 'months', mths: 'months', yr: 'year', yrs: 'years', wk: 'week', wks: 'weeks',
    shud: 'should', shld: 'should', wat: 'what', wht: 'what', whats: 'what', hw: 'how', u: 'you', r: 'are', ur: 'your',
    bil: 'bill', crd: 'card', bnk: 'bank', sav: 'save', svng: 'saving', thousands: 'thousand', lac: 'lakh', lacs: 'lakh', lakhs: 'lakh',
    rupees: 'rs', rupee: 'rs', inr: 'rs', bucks: 'rs', tues: 'tue', thur: 'thu', thurs: 'thu', sept: 'sep',
  };
  const SAVE_W = ['save', 'saving', 'savings', 'saved', 'goal', 'aside', 'collect', 'accumulate'];
  const BUY_W = ['buy', 'buying', 'afford', 'purchase', 'get'];
  const SPEND_W = ['spend', 'spending', 'spent', 'buy', 'buying', 'afford', 'purchase', 'pay', 'paying', 'trip', 'travel', 'shopping', 'shop', 'order', 'splurge', 'go', 'get', 'use'];
  const NEED_W = ['should', 'need', 'must', 'want', 'plan', 'target', 'require'];
  const TOPICS = {
    card: ['card', 'credit', 'bill', 'bills', 'due', 'owe', 'owed', 'outstanding', 'statement', 'upi', 'utilisation', 'utilization'],
    bank: ['bank', 'balance', 'account', 'accounts'],
    emergency: ['emergency', 'fund', 'funds', 'piggy', 'piggybank'],
    plan: ['salary', 'salaries', 'income', 'fixed', 'emi', 'emis', 'wifi', 'hostel', 'rent'],
    limit: ['limit', 'limits', 'daily', 'left', 'remaining', 'budget', 'allowance'],
  };
  const QUESTION_W = ['how', 'what', 'when', 'why', 'which', 'who', 'can', 'could', 'should', 'much', 'help', 'hi', 'hello', 'hey'];
  const ARTICLES = ['a', 'an', 'the', 'my', 'our', 'new', 'some', 'this', 'that'];
  const MULT = { k: 1e3, thousand: 1e3, l: 1e5, lakh: 1e5, crore: 1e7, cr: 1e7 };
  const ORDINAL = ['st', 'nd', 'rd', 'th'];

  // Edit distance, counting two swapped letters as one slip ("toady" → today).
  function dist(a, b) {
    if (Math.abs(a.length - b.length) > 2) return 9;
    const d = [];
    for (let i = 0; i <= a.length; i++) { d[i] = [i]; for (let j = 1; j <= b.length; j++) d[i][j] = i ? 0 : j; }
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
    return d[a.length][b.length];
  }
  // A typed word matches a word we know when it's the same, or one slip away for words of 5+ letters
  // (two for 8+): "spnd" → spend, "limt" → limit, "emergancy" → emergency. Slips almost never hit the first
  // letter, and requiring it keeps real words apart ("having" isn't "saving").
  const like = (w, k) => w === k || (k.length >= 5 && w.length >= 4 && w[0] === k[0] && !/\d/.test(w) && dist(w, k) <= (k.length >= 8 ? 2 : 1));

  // ---------- dates ----------
  const pad = n => String(n).padStart(2, '0');
  const ym = (y, m) => { while (m > 12) { m -= 12; y++; } while (m < 1) { m += 12; y--; } return y + '-' + pad(m); };
  const shift = (mk, n) => ym(+mk.slice(0, 4), +mk.slice(5, 7) + n);
  const monthsFrom = (a, b) => (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
  const daysIn = mk => new Date(Date.UTC(+mk.slice(0, 4), +mk.slice(5, 7), 0)).getUTCDate();
  const addDays = (s, n) => { const t = new Date(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10) + n)); return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate()); };
  const utc = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 864e5);
  const weekday = s => new Date(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10))).getUTCDay();

  // ---------- reading a question ----------
  function tokens(text) {
    let s = ' ' + String(text == null ? '' : text).toLowerCase() + ' ';
    s = s.replace(/₹/g, ' rs ').replace(/[’'`]/g, '').replace(/(\d),(?=\d)/g, '$1')
      .replace(/\b2day\b/g, 'today').replace(/\b2morrow\b/g, 'tomorrow')
      .replace(/\brs\.?(?=\d)/g, 'rs ')
      .replace(/(\d)\s*(k|l|lakhs?|lacs?|cr|crore|rs|st|nd|rd|th)\b/g, '$1 $2');
    return (s.match(/\d+(?:\.\d+)?|[a-z]+/g) || []).map(w => ({ w: SHORT[w] || w, used: false }));
  }
  // Which month a word names, if any. "may" only counts next to a date word ("in may", "may 5").
  function monthIndex(T, i) {
    if (!T[i]) return -1;
    const w = T[i].w;
    if (w.length < 3 || /\d/.test(w)) return -1;
    for (let m = 0; m < 12; m++) {
      const name = MONTHS[m];
      if (name === 'may') {
        if (w !== 'may') continue;
        const p = T[i - 1] && T[i - 1].w, n = T[i + 1] && T[i + 1].w;
        if (['in', 'by', 'on', 'till', 'until', 'before', 'next', 'this', 'of', 'from', 'during', 'end'].includes(p) || /^\d+$/.test(p || '') || /^\d+$/.test(n || '')) return m;
        continue;
      }
      // Short names only by their start ("dec", "sept"), so "match" never reads as March.
      if (name.startsWith(w) || (name.length >= 7 && like(w, name))) return m;
    }
    return -1;
  }
  const weekdayIndex = w => WEEKDAYS.findIndex(d => w === d || (w.length >= 3 && d.startsWith(w) && w !== 'sun' && w !== 'sat' && w !== 'wed') || like(w, d));

  // Finds the first time the question mentions. Returns { type: 'day', date } or { type: 'month', month },
  // or { vague } for "next year"; `by` marks a deadline ("by June", "in 6 months"); `named` a month said by name.
  function findTime(T, today) {
    const cur = today.slice(0, 7), dayNo = +today.slice(8, 10);
    const w = i => (T[i] ? T[i].w : '');
    const use = (...ix) => ix.forEach(i => { if (T[i]) T[i].used = true; });
    const isNum = i => /^\d+$/.test(w(i));
    const count = i => (isNum(i) ? +w(i) : ['a', 'an', 'one'].includes(w(i)) ? 1 : null);
    const deadline = i => ['by', 'before', 'till', 'until', 'within'].includes(w(i));
    for (let i = 0; i < T.length; i++) {
      const x = w(i);
      if (x === 'today' || x === 'tonight' || x === 'now') { use(i); return { type: 'day', date: today, by: deadline(i - 1) }; }
      if (x === 'tomorrow') {
        const after = w(i - 1) === 'after' && w(i - 2) === 'day';
        use(i, after && i - 1, after && i - 2);
        return { type: 'day', date: addDays(today, after ? 2 : 1), by: deadline(i - (after ? 3 : 1)) };
      }
      if (x === 'weekend' || weekdayIndex(x) >= 0) {
        const target = x === 'weekend' ? 6 : weekdayIndex(x), wd = weekday(today);
        let ahead = (target - wd + 7) % 7;
        if (x === 'weekend' && wd === 0) ahead = 0; // it's Sunday: this weekend is today
        if (w(i - 1) === 'next' && ahead < 7 && x !== 'weekend') ahead += ahead === 0 ? 7 : 0;
        use(i); return { type: 'day', date: addDays(today, ahead), by: deadline(i - 1) };
      }
      if (x === 'week' || x === 'weeks') {
        const n = count(i - 1);
        if (w(i - 1) === 'next') { use(i - 1, i); return { type: 'day', date: addDays(today, 7) }; }
        if (w(i - 1) === 'this') { use(i - 1, i); return { type: 'month', month: cur }; }
        if (n != null) { use(i - 1, i); return { type: 'day', date: addDays(today, 7 * n), by: true }; }
      }
      if (x === 'month' || x === 'months') {
        const n = count(i - 1);
        const endOf = (w(i - 1) === 'the' && w(i - 2) === 'of' && w(i - 3) === 'end') || (w(i - 1) === 'of' && w(i - 2) === 'end');
        if (w(i - 1) === 'this' || endOf) { use(i - 1, i); return { type: 'month', month: cur, by: deadline(i - 2) || endOf }; }
        if (w(i + 1) === 'after' && w(i + 2) === 'next') { use(i, i + 1, i + 2); return { type: 'month', month: shift(cur, 2) }; }
        if (w(i - 1) === 'next' || w(i - 1) === 'coming') { use(i - 1, i); return { type: 'month', month: shift(cur, 1), by: deadline(i - 2) }; }
        if (n != null) { use(i - 1, i); return { type: 'month', month: shift(cur, n), by: true }; }
      }
      if (x === 'year' || x === 'years') {
        const n = count(i - 1);
        if (w(i - 2) === 'of' && w(i - 3) === 'end' && ['the', 'this'].includes(w(i - 1))) { use(i - 1, i); return { type: 'month', month: cur.slice(0, 4) + '-12', by: true }; }
        if (w(i - 1) === 'next' || w(i - 1) === 'this' || w(i - 1) === 'coming') { use(i - 1, i); return { vague: w(i - 1) === 'this' ? 'this year' : 'next year', by: true }; }
        if (n != null) { use(i - 1, i); return { type: 'month', month: shift(cur, 12 * n), by: true }; }
      }
      const m = monthIndex(T, i);
      if (m >= 0) {
        // A day of the month before or after it ("20 dec", "20th of december", "dec 20"), and a year after it.
        let day = null, year = null;
        const before = w(i - 1) === 'of' ? i - 2 : i - 1, beforeNum = ORDINAL.includes(w(before)) ? before - 1 : before;
        if (isNum(beforeNum) && +w(beforeNum) >= 1 && +w(beforeNum) <= 31) { day = +w(beforeNum); use(beforeNum, beforeNum + 1, before + 1 === i ? null : before + 1); }
        let j = i + 1;
        if (day == null && isNum(j) && +w(j) >= 1 && +w(j) <= 31) { day = +w(j); use(j); j++; if (ORDINAL.includes(w(j))) { use(j); j++; } }
        if (isNum(j) && +w(j) >= 2020 && +w(j) <= 2099) { year = +w(j); use(j); }
        use(i);
        const named = ym(year || +cur.slice(0, 4), m + 1);
        let month = named;
        if (!year && (month < cur || (w(i - 1) === 'next' && month <= cur))) month = shift(month, 12);
        if (w(i - 1) === 'next') use(i - 1);
        const by = deadline(i - 1) || deadline(i - 2);
        if (day) return { type: 'day', date: month + '-' + pad(Math.min(day, daysIn(month))), named: true, by, explicitYear: !!year };
        return { type: 'month', month, named: true, by, explicitYear: !!year || w(i - 1) === 'next' };
      }
      // "in 2027": a year, but not which month of it.
      if (isNum(i) && +x >= 2020 && +x <= 2099 && ['in', 'by', 'during', 'before', 'till', 'until'].includes(w(i - 1))) { use(i); return { vague: x, by: true }; }
      // "on the 20th": a day of this month (or next month, if it's already gone).
      const monthNext = monthIndex(T, i + 2) >= 0 || (w(i + 2) === 'of' && monthIndex(T, i + 3) >= 0);
      if (isNum(i) && ORDINAL.includes(w(i + 1)) && +x >= 1 && +x <= 31 && !monthNext) { // "20th of december" is the month's
        use(i, i + 1);
        const month = +x >= dayNo ? cur : shift(cur, 1);
        return { type: 'day', date: month + '-' + pad(Math.min(+x, daysIn(month))), by: deadline(i - 1) || deadline(i - 2) };
      }
    }
    return null;
  }

  // A stretch of past days, for what's been spent: { from, to, label }. It looks back: "the 20th" said on the
  // 2nd is last month's, "monday" is the last Monday, "november" the last November. The numbers it reads
  // ("the last 7 days", "3 days ago") are marked as used, so they're never taken for an amount.
  function findRange(T, today) {
    const w = i => (T[i] ? T[i].w : ''), isNum = i => /^\d+$/.test(w(i)), cur = today.slice(0, 7), N = namer(today);
    const use = (...ix) => ix.forEach(i => { if (T[i]) T[i].used = true; });
    const end = mk => mk + '-' + pad(daysIn(mk)), monday = d => addDays(d, -((weekday(d) + 6) % 7));
    const day = (d, label) => ({ from: d, to: d, label: label || 'on ' + N.day(d), day: true });
    const month = mk => ({ from: mk + '-01', to: mk === cur ? today : end(mk), label: mk === cur ? 'this month' : 'in ' + N.month(mk), month: mk });
    const back = ['last', 'past', 'previous'];
    for (let i = 0; i < T.length; i++) {
      const x = w(i);
      if (x === 'since') {
        const r = findRange(T.slice(i + 1), today);
        if (r && r.from <= today) return { from: r.from, to: today, label: 'since ' + (r.day ? N.day(r.from) : r.month ? N.month(r.month) : r.label) };
      }
      if (x === 'today' || x === 'tonight') return day(today, 'today');
      if (x === 'yesterday') {
        const twice = w(i - 1) === 'before' && w(i - 2) === 'day';
        return day(addDays(today, twice ? -2 : -1), twice ? 'the day before yesterday' : 'yesterday');
      }
      // "3 days ago", "a week ago".
      if (w(i + 1) === 'ago' && ['day', 'days', 'week', 'weeks'].includes(x)) {
        const k = isNum(i - 1) ? +w(i - 1) : ['a', 'an', 'one'].includes(w(i - 1)) ? 1 : 0;
        if (k) { use(i - 1); const dt = addDays(today, -(x.startsWith('week') ? 7 * k : k)); return day(dt, k === 1 && x === 'day' ? 'yesterday' : null); }
      }
      if (x === 'week' || x === 'weeks') {
        if (w(i - 1) === 'this') return { from: monday(today), to: today, label: 'this week' };
        if (back.includes(w(i - 1))) { const m = addDays(monday(today), -7); return { from: m, to: addDays(m, 6), label: 'last week' }; }
        if (isNum(i - 1) && back.includes(w(i - 2))) { use(i - 1); return { from: addDays(today, 1 - 7 * +w(i - 1)), to: today, label: `the last ${+w(i - 1)} weeks` }; }
      }
      if ((x === 'days' || x === 'day') && isNum(i - 1) && back.includes(w(i - 2))) { use(i - 1); return { from: addDays(today, 1 - +w(i - 1)), to: today, label: `the last ${+w(i - 1)} days` }; }
      if (x === 'month' || x === 'months') {
        if (w(i - 1) === 'this') return month(cur);
        if (back.includes(w(i - 1))) return month(shift(cur, -1));
        if (isNum(i - 1) && back.includes(w(i - 2))) { use(i - 1); return { from: shift(cur, 1 - +w(i - 1)) + '-01', to: today, label: `the last ${+w(i - 1)} months` }; }
      }
      if (x === 'year' && w(i - 1) === 'this') return { from: cur.slice(0, 4) + '-01-01', to: today, label: 'this year' };
      if (x === 'weekend') {
        // The latest Saturday (today, if it is one) and its Sunday; "last weekend", said at a weekend, is the one before.
        const last = back.includes(w(i - 1));
        let sat = addDays(today, -((weekday(today) + 1) % 7));
        if (last && (weekday(today) === 6 || weekday(today) === 0)) sat = addDays(sat, -7);
        const sun = addDays(sat, 1);
        return { from: sat, to: sun < today ? sun : today, label: last ? 'last weekend' : 'at the weekend' };
      }
      // "sat", "sun" and "wed" are words too: days only after "on", "last", "this" or "since".
      const wd = weekdayIndex(x) >= 0 ? weekdayIndex(x) : ['on', 'last', 'this', 'since'].includes(w(i - 1)) ? ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(x) : -1;
      if (wd >= 0) return day(addDays(today, -((weekday(today) - wd + 7) % 7) - (back.includes(w(i - 1)) && wd === weekday(today) ? 7 : 0)));
      const m = monthIndex(T, i);
      if (m >= 0) {
        let d = null, year = null;
        const before = w(i - 1) === 'of' ? i - 2 : i - 1, beforeNum = ORDINAL.includes(w(before)) ? before - 1 : before;
        if (isNum(beforeNum) && +w(beforeNum) >= 1 && +w(beforeNum) <= 31) { d = +w(beforeNum); use(beforeNum); }
        let j = i + 1;
        if (d == null && isNum(j) && +w(j) >= 1 && +w(j) <= 31) { d = +w(j); use(j); j++; if (ORDINAL.includes(w(j))) j++; }
        if (isNum(j) && +w(j) >= 2020 && +w(j) <= 2099) { year = +w(j); use(j); }
        let mk = ym(year || +cur.slice(0, 4), m + 1);
        if (!year && mk > cur) mk = shift(mk, -12);
        return d ? day(mk + '-' + pad(Math.min(d, daysIn(mk)))) : month(mk);
      }
      // "on the 31st": the latest month that has that day and has got to it.
      if (isNum(i) && ORDINAL.includes(w(i + 1)) && +x >= 1 && +x <= 31) {
        let mk = cur;
        for (let k = 0; k < 13 && !(+x <= daysIn(mk) && mk + '-' + pad(+x) <= today); k++) mk = shift(mk, -1);
        use(i);
        return day(mk + '-' + pad(+x));
      }
    }
    return null;
  }

  // The amount: one marked as money ("₹2,000", "80k", "1.2 lakh", "500 rs") wins, else the biggest number.
  function findAmount(T) {
    let best = null;
    for (let i = 0; i < T.length; i++) {
      if (T[i].used || !/^\d+(\.\d+)?$/.test(T[i].w)) continue;
      const next = T[i + 1] ? T[i + 1].w : '', prev = T[i - 1] ? T[i - 1].w : '';
      const mult = MULT[next] || 1, marked = mult > 1 || next === 'rs' || prev === 'rs';
      const value = Math.round(+T[i].w * mult * 100) / 100;
      if (!value) continue;
      if (!best || (marked && !best.marked) || (marked === best.marked && value > best.value)) best = { value, marked, i };
    }
    if (best) { T[best.i].used = true; return best.value; }
    return null;
  }

  // What it's for, in the asker's words: "for a trip" → trip, "buy an iphone" → iphone.
  function findLabel(T) {
    const stop = new Set(['of', 'for', 'worth', 'costing', 'cost', 'costs', 'price', 'by', 'in', 'on', 'at', 'next', 'this', 'today', 'tomorrow',
      'rs', 'k', 'lakh', 'and', 'with', 'me', 'us', 'i', 'we', 'it', 'which', 'that', 'is', 'will', 'would', 'can', 'month', 'months', 'year', 'years', 'week', 'within', 'before', 'till', 'until', 'then', 'now', 'so', 'how', 'much', 'should', 'to']);
    for (let i = 0; i < T.length; i++) {
      if (!['for', 'on', 'buy', 'buying', 'get', 'afford', 'towards', 'toward'].includes(T[i].w)) continue;
      let j = i + 1;
      while (T[j] && ARTICLES.includes(T[j].w)) j++;
      const words = [];
      while (T[j] && words.length < 3 && !T[j].used && /^[a-z]+$/.test(T[j].w) && !stop.has(T[j].w) && monthIndex(T, j) < 0) { words.push(T[j].w); j++; }
      if (words.length && !SPEND_W.concat(SAVE_W).includes(words[0]) || (words.length && words[0] === 'trip')) return words.join(' ');
    }
    return null;
  }

  // Beyond a spend, a saving or where we stand: why a number is what it is (explain), what's been spent
  // (history) or what's ahead (forecast). Each takes only a question it clearly has an answer for; anything
  // else (null) reads as it always has.
  const FEATURES = ['spread', 'carry', 'carried', 'carryover', 'dial', 'ring', 'colour', 'colours', 'color', 'colors', 'cap', 'fresh', 'piggy', 'piggybank'];
  const PLAN_W = ['fixed', 'emi', 'emis', 'rent', 'hostel', 'wifi', 'salary', 'salaries', 'income', 'investment'];
  const ASKING_W = ['can', 'could', 'should', 'shall', 'may', 'afford', 'allowed', 'ok', 'okay'];
  const PER_SPEND_W = ['spends', 'each', 'any', 'single', 'transactions', 'items', 'purchases', 'orders', 'ones'];
  const after = (words, x, i) => { const k = words.indexOf(x); return k >= 0 ? words[k + i] : undefined; };
  // A time still to come. A month said by name is the nearest one: in December, "November" is the one just
  // gone and "January" the next.
  function isFuture(time, today) {
    if (!time || time.vague) return false;
    if (time.type === 'day') return time.date > today;
    const cur = today.slice(0, 7);
    if (time.month <= cur) return false;
    if (!time.named || time.explicitYear || time.by) return true; // "by June" is always ahead
    return monthsFrom(cur, time.month) <= monthsFrom(shift(time.month, -12), cur);
  }
  function classify(words, amount, range, time, today) {
    const has = list => words.some(x => list.includes(x));
    if (has(['why', 'explain', 'explanation']) || after(words, 'how', 1) === 'come') return 'explain';
    if (!amount) {
      if (has(['meaning']) || (has(['what']) && (words[words.length - 1] === 'mean' || has(['means'])))) return 'explain';
      if (has(['how']) && has(['work', 'works', 'working', 'worked', 'calculated', 'calculate', 'computed', 'decided', 'counted', 'figured'])) return 'explain';
      const wi = words.findIndex(x => x === 'what' || x === 'whats');
      if (wi >= 0) {
        let j = wi + 1;
        while (['is', 'are', 's', 'a', 'an', 'the', 'this'].includes(words[j])) j++;
        if (FEATURES.includes(words[j]) && words.slice(j + 1).every(x => ['bank', 'it', 'over', 'start', 'mean', 'means', 'feature'].includes(x))) return 'explain';
      }
    }
    if (forecastTopic(words, amount, time, today)) return 'forecast';
    return isHistory(words, amount, range, time, today) ? 'history' : null;
  }
  // What's ahead that it has an answer for; null for anything else.
  function forecastTopic(words, amount, time, today) {
    const has = list => words.some(x => list.includes(x));
    const whenQ = (has(['when']) && has(['will', 'can', 'could', 'would', 'do', 'does', 'should', 'shall'])) || after(words, 'how', 1) === 'long' || (has(['by']) && has(['when']));
    if (has(['payback', 'repay', 'repaid', 'repaying']) || (has(['back']) && has(['pay', 'paid', 'paying'])) || (has(['spread']) && (whenQ || has(['off', 'owe', 'owed', 'still'])))) return 'payback';
    if (has(['payday', 'paycheck']) || (has(['salary', 'salaries']) && has(['when', 'come', 'comes', 'coming', 'credited', 'arrive', 'arrives'])) || (has(['when']) && has(['paid']) && has(['get', 'getting']))) return 'payday';
    if (amount && whenQ) return has(['have', 'save', 'saved', 'saving', 'collect', 'reach']) ? 'have' : 'spendWhen';
    if (has(['bill', 'statement']) && (whenQ || has(['next', 'coming', 'come', 'comes'])) && !has(['due', 'paid', 'pay', 'owe', 'owed'])) return 'bill';
    if (!amount && has(['piggy', 'piggybank', 'savings']) && !has(SPEND_W) && (has(['will']) || isFuture(time, today))) return 'piggy';
    if (!amount && has(['day']) && has(['per', 'a', 'each', 'daily']) && ((has(['rest']) && has(['month'])) || (has(['days']) && has(['left', 'remaining'])))) return 'restPerDay';
    if (after(words, 'how', 1) === 'many' && has(['days']) && has(['left', 'remaining']) && !has(['spend', 'spending', 'per'])) return 'days';
    if (!amount && has(['end']) && has(['month']) && has(['left', 'leftover', 'have', 'save', 'saved', 'over', 'short', 'remain', 'remaining'])) return 'monthEnd';
    if (has(['rate', 'pace', 'track', 'projected', 'projection', 'forecast', 'predict']) || (has(['stay', 'staying', 'end', 'finish']) && has(['under', 'within']) && !has(['yesterday', 'today', 'did', 'were', 'was']))) return 'pace';
    return null;
  }
  // A question about what's been spent. Not one asking leave to spend an amount, about a time still to come
  // (unless it says "spent" or "did … spend"), or about fixed costs, salaries, what's left or the card bill.
  function isHistory(words, amount, range, time, today) {
    const has = list => words.some(x => list.includes(x)), how = words.indexOf('how');
    if (amount && has(ASKING_W)) return false;
    if ((has(['spent']) || (has(['did']) && has(['spend', 'spending', 'buy', 'bought', 'order', 'ordered', 'purchase', 'shop', 'go', 'went', 'stay']))) && !has(['bill', 'salary', 'salaries', 'credited'])) return true;
    if (isFuture(time, today) || has(PLAN_W) || has(['left', 'remaining', 'owe', 'owed', 'due', 'bill', 'balance', 'save', 'saving', 'savings', 'can', 'could', 'should', 'shall', 'may'])) return false;
    if (how >= 0 && words[how + 2] === 'to') return false; // "how much to spend on food today" is what's left
    if (has(['streak']) || (has(['under', 'over', 'within']) && has(['limit', 'budget']))) return true;
    if (has(['limit'])) return false;
    if (has(['biggest', 'largest', 'highest', 'costliest', 'priciest', 'expensive', 'average', 'avg', 'breakdown', 'categories', 'category', 'transactions', 'history', 'compare', 'compared', 'comparison', 'vs', 'versus', 'spends', 'spendings', 'expenses', 'purchases'])) return true;
    if (has(['top']) && (/^\d+$/.test(after(words, 'top', 1) || '') || ['spends', 'spend', 'expenses', 'categories'].includes(after(words, 'top', 1)))) return true;
    if (has(['list', 'show']) && has(['spend', 'spends', 'spent', 'spending', 'expenses', 'transactions', 'purchases'])) return true;
    if (how >= 0 && words[how + 1] === 'many' && has(['spends', 'times', 'transactions', 'purchases', 'orders'])) return true;
    if (range && range.from === today && range.to === today) return false; // today, said in the present: what's left
    if (has(Object.keys(KINDS)) && (range || has(['how', 'what']))) return true; // "food this month", "how much on fuel"
    // "how much on petrol this week", "how much by UPI this week": what follows on/by, past "the", "my" and the like.
    // Card, bank or UPI only with a time said: "how much is on my card" is what's owed.
    if (how >= 0 && words[how + 1] === 'much' && !has(['spend', 'spending'])) {
      const pi = words.findIndex((x, i) => i > how && ['on', 'by', 'via', 'through', 'using', 'from', 'at', 'for'].includes(x));
      if (pi > 0) {
        let j = pi + 1;
        while (['my', 'our', 'the', 'a', 'an', 'credit', 'debit', 'this', 'that'].includes(words[j])) j++;
        const target = words[j];
        if (['card', 'bank', 'upi', 'account', 'cash'].includes(target)) return !!range;
        if (target && /^[a-z]{3,}$/.test(target) && !NOT_KIND.has(target)) return true;
      }
    }
    return !!range && range.to < today && (has(SPEND_W) || has(['how', 'what', 'which']));
  }

  function parse(text, today) {
    const T = tokens(text), cur = today.slice(0, 7);
    const time = findTime(T, today);
    const range = findRange(T, today); // before the amount: "the last 7 days" isn't ₹7
    const amount = findAmount(T);
    const has = list => T.some(t => list.some(k => like(t.w, k)));
    const word = list => T.some(t => list.includes(t.w));
    const saveW = has(SAVE_W), buyW = has(BUY_W), spendW = has(SPEND_W), piggyW = has(['piggy', 'piggybank']);
    // "piggy bank" is about the piggy bank even when the question also says card, UPI or bank.
    let topic = piggyW ? 'emergency' : null;
    if (!topic) for (const k of ['card', 'emergency', 'bank', 'plan', 'limit']) if (has(TOPICS[k])) { topic = k; break; }
    const longTime = time && (time.by || time.vague);
    // A bare "december" or "2k" (no question words) can be the answer to "When?" or "How much?".
    const explicit = saveW || spendW || !!topic || has(QUESTION_W) || T.length > 5;
    const words = T.map(t => t.w), kind = classify(words, amount, range, time, today);
    let intent;
    if (kind) intent = kind;
    else if (saveW && (amount || longTime || has(NEED_W) || buyW)) intent = 'save';
    // An amount with a deadline is a goal ("iphone for 80k by June"), unless it's clearly a spend.
    else if (amount && longTime && (buyW || !has(['spend', 'spending', 'trip', 'travel', 'shopping', 'splurge', 'pay']))) intent = 'save';
    else if (amount) intent = 'spend';
    else if (saveW) { intent = 'status'; topic = 'emergency'; }
    else if (spendW && word(['how']) && word(['much'])) { intent = 'status'; topic = piggyW ? 'emergency' : 'limit'; }
    else if (spendW && time && topic !== 'card') intent = 'spend';
    else if (topic) intent = 'status';
    else if (time) { intent = 'status'; topic = 'limit'; }
    else intent = 'help';
    const q = { text: String(text || ''), today, cur, intent, topic, amount, time, label: findLabel(T), explicit, piggy: piggyW, spendy: spendW, words, range };
    return settle(q);
  }
  // Fills `when` (a spend: a day or a month) and `by` (a saving: the month to have it by) from the time said.
  function settle(q) {
    const t = q.time;
    q.when = t && !t.vague ? t : null;
    q.by = null;
    if (q.intent === 'save' && t && !t.vague) {
      let by = t.type === 'day' ? t.date.slice(0, 7) : t.month;
      // "by November", said in November: next November.
      if (t.named && !t.explicitYear && by <= q.cur) by = shift(by, 12);
      q.by = by;
    }
    return q;
  }
  // A tapped option ("December", "6 months") fills in the question that asked for it.
  const choose = (pending, set) => settle(Object.assign({}, pending, set));
  // An answer to "How much?" or "When?" fills the question that asked it; anything else is a new question.
  function follow(pending, q) {
    if (!pending || q.explicit) return q;
    if (q.amount == null && !q.time) return q;
    const out = Object.assign({}, pending, { text: q.text });
    if (q.amount != null) out.amount = q.amount;
    if (q.time) out.time = q.time;
    return settle(out);
  }

  // ---------- answering ----------
  // Whole rupees as ₹500; amounts with paise as ₹99.50. A word joiner (U+2060) keeps a minus with its ₹
  // when a line wraps.
  const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
  const inr2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money = n => {
    const v = Math.round(n * 100) / 100, a = Math.abs(v);
    return (v < 0 ? '−\u2060₹' : '₹') + (a % 1 ? inr2.format(a) : inr.format(a));
  };
  const NAMES = MONTHS.map(m => m[0].toUpperCase() + m.slice(1));
  const plural = (n, one) => n + ' ' + one + (n === 1 ? '' : 's');
  const r2 = n => Math.round(n * 100) / 100;
  // A month ahead (from B.project or B.ahead): what its days have in all. A set month: its limit for every
  // day, plus what lands on its 1st (left over or overspent), less what its days pay back for a spread (only
  // as much as they can: the rest is the next month's). A worked-out month: its money for the days.
  const roomOf = m => (m.set ? m.set * m.days + (m.carry || 0) + (m.owed || 0) - (m.paysBack || 0) : m.pool);
  const perDayOf = m => Math.floor(roomOf(m) / m.days + 1e-9);
  // A month ahead after a spend (b) against before it (a): its days on average, or, once its money has run
  // out, how short it would be (never a minus amount a day).
  const averages = (AM, b, a) => (perDayOf(b) < 0
    ? `${AM} would be **${money(-roomOf(b))} short** for the month${perDayOf(a) < 0 ? ` instead of ${money(-roomOf(a))}` : ''}.`
    : `${AM} averages **${money(perDayOf(b))} a day** instead of ${money(perDayOf(a))}.`);
  // "The rest of December only has ₹900 (₹300 a day), so ₹2,000 would leave nothing for the other days"; when there's
  // nothing to begin with, just that (never a minus amount to spend).
  const nothingLeft = (what, total, perDay, X, others, whole) => (total > 0
    ? `${what} only has ${money(total)}${whole ? ' for the whole month' : ''} (${money(perDay)} a day), so ${money(X)} would leave nothing for ${others}.`
    : `${what} has nothing left to spend${total < 0 ? `: it's ${money(-total)} short already` : ''}.`);
  // What lands on a set month's 1st, as the Daily limit screen shows it: " · −₹3,000 on the 1st · ₹1,900 paid back from the 1st".
  const firstDays = m => {
    const lands = r2((m.carry || 0) + (m.owed || 0));
    return (lands ? ` · ${lands > 0 ? '+\u2060' : ''}${money(lands)} on the 1st` : '') + (m.owed > 0 ? ` · ${money(m.owed)} paid back from the 1st` : '');
  };

  function answer(q, c) {
    const run = { save, spend, status, history, explain, forecast }[q.intent] || (() => help(c));
    const out = run(q, c);
    // figures: the numbers behind the words (for the tests).
    return Object.assign({ verdict: null, text: [], lines: [], note: '', options: [], chips: [], pending: null, figures: {} }, out);
  }

  // Month and day names, with the year only when it isn't this year.
  function namer(today) {
    const year = today.slice(0, 4);
    const month = mk => NAMES[+mk.slice(5, 7) - 1] + (mk.slice(0, 4) !== year ? ' ' + mk.slice(0, 4) : '');
    const day = d => +d.slice(8, 10) + ' ' + NAMES[+d.slice(5, 7) - 1].slice(0, 3) + (d.slice(0, 4) !== year ? ' ' + d.slice(0, 4) : '');
    // "January to November 2027", "December to November 2027".
    const span = (a, b) => (a.slice(0, 4) === b.slice(0, 4) ? NAMES[+a.slice(5, 7) - 1] : month(a)) + ' to ' + month(b);
    return { month, day, span };
  }
  const inDays = n => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : 'in ' + n + ' days');

  // Yes or No against the floor: No when the daily limit would drop below it (or the money runs out).
  function verdict(after, floor, what) {
    if (after < 0) return { verdict: 'no', reason: `${what} doesn't have that much to spare: its money would run out.` };
    if (after < floor) return { verdict: 'no', reason: `That takes ${what}'s daily limit below ${money(floor)}.` };
    return { verdict: 'yes', reason: '' };
  }

  function whenOptions(c) {
    const N = namer(c.today), d = c.r.daily, cur = d.month, opts = [{ label: 'Today', set: { time: { type: 'day', date: c.today } } }];
    if (d.daysLeft > 1) opts.push({ label: 'Later in ' + N.month(cur), set: { time: { type: 'month', month: cur } } });
    for (let k = 1; k <= 3; k++) opts.push({ label: N.month(shift(cur, k)), set: { time: { type: 'month', month: shift(cur, k) } } });
    return opts;
  }
  function byOptions(c) {
    const N = namer(c.today), first = shift(c.r.daily.month, 1);
    return [3, 6, 12, 18].map(k => ({ label: `${N.month(shift(first, k - 1))} (${k} months)`, set: { time: { type: 'month', month: shift(first, k - 1) } } }));
  }

  function spend(q, c) {
    const B = c.B, r = c.r, d = r.daily, X = q.amount, F = c.floor, N = namer(c.today);
    if (!X) return { text: ['How much is it? Type the amount, like 2000 or 2k.'], pending: q };
    if (q.piggy) return piggySpend(q, c);
    if (!q.when) return { text: ['When would you spend it?'], options: whenOptions(c), pending: q };
    const mk = q.when.type === 'day' ? q.when.date.slice(0, 7) : q.when.month;
    if (q.when.type === 'day' && q.when.date < c.today) return { text: ['That day has already gone. Ask about today or a day ahead.'] };
    const M = N.month(d.month);
    if (mk === d.month) {
      const n = d.daysLeft - 1, onToday = q.when.type === 'day' && q.when.date === c.today, left = Math.max(0, d.left);
      if ((onToday || n === 0) && X <= left) {
        return { verdict: 'yes', text: [`**${money(X)}** fits in what's left today (${money(d.left)}). The rest of ${M} doesn't change.`], lines: [['Left today after it', money(d.left - X)]], figures: { leftAfter: d.left - X } };
      }
      // Today already has a "Spread it" spend that can take more of it: worked out by the engine. (On the last
      // day only when next month is set: a worked-out month takes what's owed into its money, as below.)
      if ((onToday || n === 0) && (d.spreadSpent || 0) - (d.borrowed || 0) > 0 && (n > 0 || d.nextMonth.fullUse.set)) return spreadDay(q, c, left);
      if (n === 0) { // the last day of the month: whatever goes over comes out of next month
        const over = X - left, nk = d.nextMonth.month, NM = N.month(nk), before = d.nextMonth.fullUse;
        const after = B.project(r.cfg, r.entries, nk, d.nextMonth.toSpend + over);
        const lead = left ? `Today has ${money(left)} left, so the other ${money(over)}` : `Nothing is left today, so all ${money(over)}`;
        if (after.mode === 'all') { // both months set: it carries into the 1st and comes off the first days, like any other day
          const was = perDayOf(before), avg = perDayOf(after);
          const v = verdict(avg, F, NM);
          return { verdict: v.verdict, text: [v.reason, `${lead} comes off ${NM}'s first days (it shows as carry on the 1st). ${averages(NM, after, before)}`].filter(Boolean), figures: { month: nk, before: was, after: avg } };
        }
        // Next month's limit doesn't move: it comes out of what that month puts in its piggy bank. (Only a set month
        // can borrow; a worked-out one whose money runs out is below.)
        if (after.set || (after.cap && after.limit >= before.limit && after.limit >= 0)) {
          const more = Math.round((after.borrow - before.borrow) * 100) / 100;
          if (more > 0) {
            return { verdict: 'no', text: [`${lead} would come out of ${NM}'s money, which is more than its piggy bank can give: ${NM} would have to borrow ${money(more)} from ${N.month(shift(nk, 1))}.`], figures: { month: nk, borrow: more } };
          }
          return { verdict: 'yes', text: [`${lead} comes out of ${NM}'s piggy bank: ${money(after.saved)} instead of ${money(before.saved)}. ${NM} stays at ${money(after.limit)} a day.`], figures: { month: nk, before: before.saved, after: after.saved } };
        }
        const v = verdict(after.limit, F, NM);
        const tail = after.limit < 0 ? `. ${averages(NM, after, before)}` : `: **${money(after.limit)} a day** instead of ${money(before.limit)}.`;
        return { verdict: v.verdict, text: [v.reason, `Today is the last day of ${M}, so ${money(over)} comes out of ${NM}${tail}`].filter(Boolean), figures: { month: nk, before: before.limit, after: after.limit } };
      }
      const rest = d.endOfToday - left; // planned money for the days after today
      const take = onToday ? X - left : X, before = Math.floor(rest / n), after = Math.floor((rest - take) / n);
      const v = verdict(after, F, 'the rest of ' + M);
      if (after < 0) return { verdict: 'no', text: [nothingLeft(`The rest of ${M}`, rest + left, before, X, 'the other days')], figures: { days: n, before, after } };
      const said = onToday
        ? `${left ? `Today has ${money(left)} left, so the other` : 'Nothing is left today, so all'} **${money(take)}** comes off the coming days (it shows as carry from tomorrow).`
        : `${money(X)}${q.when.type === 'day' ? ' on ' + N.day(q.when.date) : ''} comes off the rest of ${M}.`;
      return {
        verdict: v.verdict, text: [v.reason, said, `The next ${plural(n, 'day')} average **${money(after)} a day** instead of ${money(before)}.`].filter(Boolean),
        figures: { days: n, before, after },
      };
    }
    const months = B.ahead(r.cfg, r.entries, d, mk), m = months[months.length - 1];
    const room = roomOf(m), before = Math.floor(room / m.days), after = Math.floor((room - X) / m.days), v = verdict(after, F, N.month(mk));
    const note = `If ${months.length === 1 ? M : 'every month until then'} sticks to its daily limit.`;
    if (after < 0) return { verdict: 'no', text: [nothingLeft(N.month(mk), room, before, X, 'its other days', true)], note, figures: { month: mk, before, after } };
    return {
      verdict: v.verdict,
      text: [v.reason, `${N.month(mk)} would have **${money(after)} a day** instead of ${money(before)}: the ${money(X)}${q.when.type === 'day' ? ' on ' + N.day(q.when.date) : ''} comes off its other days.`].filter(Boolean),
      note, figures: { month: mk, before, after },
    };
  }

  // The engine's figures for today with X more spent (an ordinary spend), for answers where how the day's
  // spends add up matters.
  function withSpend(c, X) {
    const entries = c.r.entries.concat({ id: '__ask', type: 'spend', date: c.today, amount: X, method: 'bank', who: '1', ts: 0, t: 0 });
    return { h: c.B.daily(c.r.cfg, entries, c.today), entries };
  }
  // Today has a "Spread it" spend that can take more: what goes over joins its payback (each coming day keeps
  // its ₹300; the payback just runs longer, into next month's first days and beyond if it has to). Anything
  // past what the spread can take goes as any overspend would. The figures are the engine's, with it spent.
  function spreadDay(q, c, left) {
    const B = c.B, r = c.r, d = r.daily, X = q.amount, F = c.floor, N = namer(c.today), M = N.month(d.month), nk = d.nextMonth.month, NM = N.month(nk);
    const n = d.daysLeft - 1, { h, entries } = withSpend(c, X), nb = d.nextMonth.fullUse, na = h.nextMonth.fullUse;
    const paid = Math.min(r2(X - left), Math.max(0, r2(h.borrowed - (d.borrowed || 0)))), rest = r2(X - left - paid);
    const figures = { owedBefore: nb.owed || 0, owedAfter: na.owed || 0 }, checks = [];
    let before = 0, after = 0;
    if (n > 0) {
      before = Math.floor((d.endOfToday - left) / n); after = Math.floor((h.endOfToday - Math.max(0, h.left)) / n);
      Object.assign(figures, { days: n, before, after });
      // More than the coming days have, even with part of it added to the spread's payback.
      if (after < 0) return { verdict: 'no', text: [nothingLeft(`The rest of ${M}`, d.endOfToday, before, X, 'the other days')], figures };
    }
    // Paid back at the rate of the days that pay it: from tomorrow this month's, from the 1st next month's. What
    // the spread can't take: on the last day it lands on next month's 1st when both months are set, and comes
    // out of next month's money (its piggy bank) when only next month is.
    const lim = n ? d.limit : na.limit, rate = Math.max(0, lim > r.cfg.spreadKeep ? lim - r.cfg.spreadKeep : lim);
    const restGoes = n ? 'comes off the coming days' : na.mode === 'all' ? `comes off ${NM}'s first days` : `comes out of ${NM}'s piggy bank`;
    const text = [`${left ? `Today has ${money(left)} left, so the other` : 'Nothing is left today, so'} **${money(paid)}** is added to what today's spread pays back (${money(rate)} a day from ${n ? 'tomorrow' : 'the 1st'})${rest > 0 ? `, and ${money(rest)} ${restGoes}` : ''}.`];
    if (n > 0) {
      text.push(after < before ? `The next ${plural(n, 'day')} average **${money(after)} a day** instead of ${money(before)}.` : `The rest of ${M} doesn't change.`);
      if (after < before) checks.push(verdict(after, F, 'the rest of ' + M));
    }
    // The months ahead as they stand and with it spent. A big spread's payback can run for months, so what's
    // added to it may only show in the month it now ends in.
    const upTo = shift(nk, 11), was = B.ahead(r.cfg, r.entries, d, upTo), now = B.ahead(r.cfg, entries, h, upTo);
    const borrows = now.findIndex((m, k) => m.borrow > was[k].borrow + 0.005);
    if (borrows >= 0) {
      const m = now[borrows], AM = N.month(m.month);
      return { verdict: 'no', text: [`That's more than ${AM} can spare: it would have to borrow ${money(r2(m.borrow - was[borrows].borrow))} from ${N.month(shift(m.month, 1))}.`], figures };
    }
    const lower = now.findIndex((m, k) => perDayOf(m) < perDayOf(was[k]));
    if (lower >= 0) {
      const a = was[lower], b = now[lower], AM = N.month(b.month), p0 = perDayOf(a), p1 = perDayOf(b);
      const owes = (b.owed || 0) > (a.owed || 0) + 0.005;
      Object.assign(figures, { month: b.month, nextBefore: p0, nextAfter: p1 });
      text.push(`${owes ? `${AM}'s first days pay back ${money(b.owed)} instead of ${money(a.owed || 0)}, so ` : ''}${averages(AM, b, a)}`);
      checks.push(verdict(p1, F, AM));
    }
    const fromPiggy = now.findIndex((m, k) => m.saved < was[k].saved - 0.005);
    if (fromPiggy >= 0) {
      const a = was[fromPiggy], b = now[fromPiggy];
      text.push(`${N.month(b.month)}'s piggy bank: ${money(b.saved)} instead of ${money(a.saved)}.`);
    }
    const no = checks.find(v => v.verdict === 'no');
    return { verdict: no ? 'no' : 'yes', text: (no ? [no.reason] : []).concat(text), figures };
  }

  // This month's piggy bank and next month: what was chosen on the last day, or that it's still to choose.
  function piggyChoice(p, N) {
    const NX = N.month(p.next);
    if (p.choice === 'use') return `${NX} uses it (${money(p.endOfMonth)})`;
    if (p.choice === 'keep') return `it goes into ${NX}'s piggy bank`;
    return p.lastDay ? `tonight you choose whether ${NX} can use it` : `on the last day of ${N.month(p.month)} you choose whether ${NX} can use it`;
  }

  // A spend from the piggy bank: only in a month that's using last month's piggy bank, and only up to
  // what's left of it. It never touches today or the coming days.
  function piggySpend(q, c) {
    const r = c.r, p = r.piggy, X = q.amount, N = namer(c.today), cur = r.daily.month, M = N.month(cur), P = N.month(shift(cur, -1));
    const t = q.when, mk = !t ? cur : t.type === 'day' ? t.date.slice(0, 7) : t.month;
    if (t && t.type === 'day' && t.date < c.today) return { text: ['That day has already gone. Ask about today or a day ahead.'] };
    if (mk <= cur) {
      if (p.open && X <= p.toSpend) {
        return { verdict: 'yes', text: [`**${money(X)}** can come out of the piggy bank: ${money(p.toSpend)} of ${P}'s is left to spend this month. Today and the coming days don't change.`], lines: [['Left of it after', money(p.toSpend - X)]], figures: { toSpend: p.toSpend } };
      }
      if (p.open) return { verdict: 'no', text: [`The piggy bank only has ${money(p.toSpend)} of ${P}'s left to spend this month.`], figures: { toSpend: p.toSpend } };
      return { verdict: 'no', text: [`The piggy bank can't be spent in ${M}: ${piggyChoice(p, N)}.`], figures: { toSpend: 0 } };
    }
    const NM = N.month(mk);
    if (mk === p.next) { // next month can spend this month's piggy bank only if that's what's chosen on this month's last day
      if (p.choice === 'use') {
        return X <= p.endOfMonth
          ? { verdict: 'yes', text: [`**${money(X)}** can come out of the piggy bank in ${NM}: it will have about ${money(p.endOfMonth)} of ${M}'s to spend. Its days don't change.`], figures: { toSpend: p.endOfMonth } }
          : { verdict: 'no', text: [`In ${NM} the piggy bank will have about ${money(p.endOfMonth)} of ${M}'s to spend.`], figures: { toSpend: p.endOfMonth } };
      }
      if (p.choice === 'keep') return { verdict: 'no', text: [`${M}'s piggy bank is going into ${NM}'s, so none of it can be spent in ${NM}.`], figures: { toSpend: 0 } };
      return { text: [`That depends on the choice on the last day of ${M}: if ${NM} uses ${M}'s piggy bank, it will have about ${money(p.endOfMonth)} to spend${X <= p.endOfMonth ? ', enough for this' : `, less than ${money(X)}`}.`], figures: { toSpend: p.endOfMonth } };
    }
    return { text: [`That depends on the choice on the last day of ${N.month(shift(mk, -1))}: only then is it known whether ${NM} can spend from the piggy bank, and how much.`] };
  }

  function save(q, c) {
    const B = c.B, r = c.r, d = r.daily, X = q.amount, F = c.floor, N = namer(c.today);
    if (!X) return { text: ['How much does it cost? Type the amount, like 80000 or 80k.'], pending: q };
    if (!q.by) return { text: ['By when do you want to have it?'], options: byOptions(c), pending: q };
    // This month: nothing to save up over, it's a spend.
    if (q.by <= d.month) return spend(Object.assign({}, q, { intent: 'spend', piggy: false, when: { type: 'month', month: d.month } }), c);
    const first = shift(d.month, 1);
    const tryBy = by => {
      const n = monthsFrom(first, by) + 1, per = Math.ceil(X / n / 100) * 100, extra = {};
      for (let k = 0; k < n; k++) extra[shift(first, k)] = per;
      const was = B.ahead(r.cfg, r.entries, d, by), now = B.ahead(r.cfg, r.entries, d, by, extra);
      // With a set limit the days don't change: the saving comes out of what the month puts in the piggy bank,
      // and once that isn't enough the month has to borrow from the next one.
      const borrows = now.findIndex((m, i) => m.borrow > (was[i].borrow || 0) + 0.005);
      return { by, n, per, was, now, low: Math.min(...now.map(m => m.limit)), borrows };
    };
    const p = tryBy(q.by), lowAt = p.now.find(m => m.limit === p.low);
    const v = p.borrows >= 0
      ? { verdict: 'no', reason: `That's more than ${N.month(p.now[p.borrows].month)} can spare: it would have to borrow ${money(p.now[p.borrows].borrow - (p.was[p.borrows].borrow || 0))} from the month after.` }
      : verdict(p.low, F, N.month(lowAt.month));
    const setMonths = p.now.every(m => m.set);
    const range = list => { const lo = Math.min(...list), hi = Math.max(...list); return lo === hi ? money(lo) : money(lo) + '–' + money(hi); };
    // [month(s), daily limit (or, with a set limit, what goes into the piggy bank) while saving, what it is now]
    const fig = setMonths ? m => m.saved : m => m.limit, unit = setMonths ? ' into the piggy bank' : ' a day';
    const lines = [[N.month(first), `${money(fig(p.now[0]))}${unit}`, `now ${money(fig(p.was[0]))}`]];
    if (p.n > 1) {
      const label = p.n === 2 ? N.month(q.by) : N.span(shift(first, 1), q.by);
      lines.push([label, `${range(p.now.slice(1).map(fig))}${unit}`, `now ${range(p.was.slice(1).map(fig))}`]);
    }
    const text = [v.reason, `Save **${money(p.per)} a month** from ${N.span(first, q.by)} (${plural(p.n, 'month')}) and you'll have ${money(p.per * p.n)}${q.label ? ' for the ' + q.label : ''} by the end of ${N.month(q.by)}.`].filter(Boolean);
    if (v.verdict === 'no') {
      let alt = null;
      for (let k = p.n + 1; k <= 36 && !alt; k++) { const t = tryBy(shift(first, k - 1)); if (t.low >= F && t.borrows < 0) alt = t; }
      text.push(alt
        ? `To ${p.borrows >= 0 ? 'manage it without borrowing' : `keep every month above ${money(F)} a day`}, aim for ${N.month(alt.by)} instead: ${money(alt.per)} a month.`
        : `Even spread over 3 years it would ${p.borrows >= 0 ? 'need borrowing' : `take a month below ${money(F)} a day`}.`);
    }
    return {
      verdict: v.verdict, text, lines, note: `The saving comes out of each month's money before its daily limit is worked out, like a fixed cost. ${N.month(d.month)} isn't touched.`,
      figures: { per: p.per, months: p.n, low: p.low, borrows: p.borrows >= 0, limits: p.now.map(m => [m.month, m.limit]) },
    };
  }

  function status(q, c) {
    const B = c.B, r = c.r, d = r.daily, s = r.salary, k = r.card, N = namer(c.today), M = N.month(d.month);
    if (q.topic === 'card') {
      const u = k.util, pct = u.room >= 0 ? Math.floor(u.pct) : Math.ceil(u.pct * 10) / 10, text = [`**${money(k.owed)}** on the card.`];
      // Each bill is paid the day it comes (the 19th); the bank's own due date is later.
      const pay = addDays(k.cycle.end, 1);
      if (k.bill.overdue) text.push(`${money(k.bill.overdueAmount)} is overdue since ${N.day(k.bill.overdueSince)}.`);
      else if (k.bill.left > 0) text.push(`${money(k.bill.left)} of the last bill is still to pay: pay it now (the bank's due date is ${N.day(k.bill.due)}).`);
      else if (k.cycle.net > 0) text.push(`This cycle's ${money(k.cycle.net)} is paid on ${N.day(pay)}, the day its bill comes (${inDays(daysBetween(c.today, pay))}).`);
      if (u.limit) text.push(u.room >= 0 ? `That's ${pct}% of the card limit, under ${u.safePct}%.` : `That's ${pct}% of the card limit: pay ${money(-u.room)} to get under ${u.safePct}%.`);
      return { text };
    }
    if (q.topic === 'bank') {
      // What's kept aside: the emergency fund (if a month still has one) and the piggy bank.
      const kept = [s.emergencyPlanned ? `the ${money(s.emergencyPlanned)} emergency fund` : '', s.emergency - s.emergencyPlanned > 0 ? `the ${money(s.emergency - s.emergencyPlanned)} piggy bank` : '']
        .concat(s.inStart && s.fixed ? [`this month's ${money(s.fixed)} of fixed costs`] : []).filter(Boolean);
      return { text: [`Bank balance: **${money(s.left)}**${kept.length ? `, after keeping aside ${kept.join(' and ')}` : ''}.`] };
    }
    if (q.topic === 'emergency') {
      const p = r.piggy, text = [], P = N.month(shift(d.month, -1)), t = q.when;
      const mk = !t ? d.month : t.type === 'day' ? t.date.slice(0, 7) : t.month;
      // Next month can spend this month's piggy bank only if that's what's chosen on this month's last day.
      if (q.spendy && mk > d.month) {
        const AM = N.month(mk);
        if (mk !== p.next) text.push(`That depends on the choice on the last day of ${N.month(shift(mk, -1))}: only then is it known whether ${AM} can spend from the piggy bank, and how much.`);
        else if (p.choice === 'use') text.push(`**${money(p.endOfMonth)}** of ${M}'s piggy bank can be spent in ${AM}${p.lastDay ? ', from the 1st' : ` (about: it grows until the end of ${M})`}.`);
        else if (p.choice === 'keep') text.push(`None: ${M}'s piggy bank goes into ${AM}'s, so none of it can be spent in ${AM}.`);
        else text.push(`That depends on the choice on the last day of ${M}: if ${AM} uses ${M}'s piggy bank, it will have about ${money(p.endOfMonth)} to spend.`);
      } else if (p.open) text.push(`**${money(p.toSpend)}** of ${P}'s piggy bank is left to spend this month.`);
      else if (q.spendy) text.push(`None of the piggy bank can be spent in ${M}: ${piggyChoice(p, N)}.`);
      text.push(`Piggy bank: **${money(p.open ? p.growing : p.total)}**${p.perDay ? `, growing by ${money(p.perDay)} a day to ${money(p.open ? p.saved : p.endOfMonth)} by the end of ${M}` : ''}${p.open && p.toSpend > 0 ? ` (${money(p.endOfMonth)} with what's left of ${P}'s going back in)` : ''}.`);
      if (s.emergencyPlanned) text.push(`Emergency fund: ${money(s.emergencyPlanned)}.`);
      return { text };
    }
    if (q.topic === 'plan') {
      // Next month line by line, as the Daily limit screen shows it; the lines add up to its money.
      const p = r.plan.next, list = B.fixedFor(r.cfg, p.month), NM = N.month(p.month);
      const lines = [[`Left from ${M}`, money(p.carried)], ['+ Salaries', money(p.salary)], ...list.map(f => ['− ' + f.name, money(-f.amount)])];
      if (p.emergency) lines.push(['− Emergency fund', money(-p.emergency)]);
      if (p.savedBefore) lines.push(['− Piggy bank', money(-p.savedBefore)]);
      if (p.borrowed) lines.push([`− Borrowed by ${M}`, money(-p.borrowed)]);
      lines.push([`${NM}'s money`, money(p.money)]);
      // What of it lands on the 1st, and what its first days pay back (as the Daily limit screen shows it).
      const lands = r2((p.carry || 0) + (p.owed || 0));
      if (lands) lines.push(['Of it, carried into the 1st', money(lands)]);
      if (p.owed > 0) lines.push(['Still being paid back', money(-p.owed)]);
      return { text: [`${NM}: **${money(p.limit)} a day**${firstDays(p)}, if ${M} sticks to its limit.`], lines };
    }
    // The daily limit: today, tomorrow, this month or a month ahead.
    const t = q.when;
    if (t && t.type === 'day' && t.date === c.today || (!t && /\b(today|left)\b/.test(q.text.toLowerCase()))) {
      // Today's limit and everything on it, as the Daily limit screen shows it.
      const bits = [money(d.limit)];
      if (d.carry) bits.push(`${d.carry > 0 ? '+' : '−'} ${money(Math.abs(d.carry))} ${d.carry > 0 ? 'carried over' : 'overspent earlier'}`);
      if (d.repay) bits.push(`− ${money(d.repay)} paying back`);
      if (d.borrowed) bits.push(`+ ${money(d.borrowed)} spread`);
      if (d.in) bits.push(`+ ${money(d.in)} in`);
      const carry = bits.length > 1 ? bits.join(' ') : `daily limit ${money(d.limit)}`;
      if (d.left < 0) return { text: [`You're **${money(-d.left)} over** today (${carry}, ${money(d.spent)} spent). It comes off the coming days.`] };
      return { text: [`You have **${money(d.left)} left today** (${carry}${d.spent ? `, ${money(d.spent)} spent` : ''}).`] };
    }
    if (t && t.type === 'day' && t.date === addDays(c.today, 1)) {
      const tm = d.tomorrow;
      return { text: [`Tomorrow you'll have **${money(tm.available)}**${tm.fresh ? ` (${N.month(tm.date.slice(0, 7))} starts)` : ''}, if nothing more is spent today.`] };
    }
    const mk = t ? (t.type === 'day' ? t.date.slice(0, 7) : t.month) : (t === null && q.time && q.time.vague ? null : d.month);
    if (!mk) return { text: ['Which month?'], options: whenOptions(c).slice(1), pending: Object.assign({}, q, { intent: 'status', topic: 'limit' }) };
    if (mk <= d.month) {
      return { text: [`${M}'s daily limit is **${money(d.limit)} a day** (${B.dailyLimitFor(r.cfg, d.month) ? 'you set it' : `worked out from ${M}'s money`}). Today you have ${money(d.left)} left.`] };
    }
    const months = B.ahead(r.cfg, r.entries, d, mk), m = months[months.length - 1];
    const text = [`${N.month(mk)}: **${money(m.limit)} a day**${m.set ? ' (you set it)' : ''}${m.set ? firstDays(m) : ''}.`];
    if (m.saved > 0) text.push(`${m.set ? 'The' : "That's the most per day; the"} other ${money(m.saved)} goes into the piggy bank.`);
    if (m.borrow > 0) text.push(`It borrows ${money(m.borrow)} from ${N.month(shift(mk, 1))}.`);
    return { text, note: `If ${months.length === 1 ? M : 'every month until then'} sticks to its daily limit.` };
  }

  // ---------- what's been spent ----------
  const SPEND_TYPES = ['spend', 'spread', 'advance', 'piggy'];
  const METHOD_NAME = { card: 'Card', upi: 'UPI', bank: 'Bank' };
  const TYPE_TAG = { spread: 'spread', advance: 'from next month', piggy: 'from the piggy bank' };
  // Kinds of spends, found in the notes on them: a note with one of these words in it counts. Whole words, so
  // "rice" isn't "ice"; a plural counts ("eggs" for egg, "groceries" for grocer).
  const KINDS = {
    food: ['food', 'zomato', 'swiggy', 'breakfast', 'lunch', 'dinner', 'snack', 'restaurant', 'cafe', 'tea', 'coffee', 'meal'],
    groceries: ['grocer', 'grocery', 'zepto', 'blinkit', 'instamart', 'milk', 'egg', 'vegetable', 'fruit', 'rice', 'flour', 'atta'],
    fuel: ['petrol', 'diesel', 'fuel'],
    travel: ['travel', 'trip', 'uber', 'ola', 'rapido', 'cab', 'auto', 'bus', 'train', 'flight', 'metro', 'taxi'],
  };
  for (const [k, v] of [['eating', 'food'], ['meals', 'food'], ['grocery', 'groceries'], ['transport', 'travel'], ['commute', 'travel']]) KINDS[k] = KINDS[v];
  const noteWords = note => String(note || '').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const wordIs = (w, k) => w === k || w === k + 's' || w === k + 'es' || w === k + 'ies' || (k.endsWith('y') && w === k.slice(0, -1) + 'ies');
  const noteHas = (note, keys) => noteWords(note).some(w => keys.some(k => wordIs(w, k)));
  // Words of a question that are never a kind of spend.
  const NOT_KIND = new Set(['how', 'much', 'many', 'what', 'whats', 'which', 'who', 'whom', 'when', 'where', 'why', 'did', 'does', 'done', 'you',
    'mine', 'ours', 'both', 'the', 'and', 'from', 'with', 'are', 'was', 'were', 'been', 'its', 'this', 'that', 'these', 'those', 'there', 'any', 'some',
    'all', 'each', 'every', 'about', 'between', 'spend', 'spent', 'spending', 'spends', 'spendings', 'expense', 'expenses', 'money', 'total', 'totals',
    'far', 'today', 'yesterday', 'tomorrow', 'tonight', 'week', 'weeks', 'month', 'months', 'year', 'years', 'day', 'days', 'weekend', 'last', 'past',
    'previous', 'since', 'till', 'until', 'before', 'after', 'ago', 'biggest', 'largest', 'highest', 'costliest', 'priciest', 'expensive', 'most', 'least',
    'lowest', 'average', 'avg', 'per', 'daily', 'breakdown', 'categories', 'category', 'transactions', 'history', 'list', 'show', 'tell', 'give', 'see',
    'streak', 'compare', 'compared', 'comparison', 'versus', 'than', 'more', 'less', 'time', 'times', 'lakh', 'card', 'upi', 'bank', 'cash', 'credit',
    'debit', 'paid', 'pay', 'buy', 'bought', 'order', 'ordered', 'purchase', 'purchases', 'get', 'got', 'top', 'under', 'over', 'above', 'below',
    'limit', 'budget', 'within', 'went', 'gone', 'have', 'has', 'had', 'not', 'please', 'thing', 'things', 'stuff', 'item', 'items', 'out', 'one', 'ones',
    'can', 'could', 'should', 'will', 'would', 'into', 'our', 'kind', 'kinds', 'person', 'together', 'myself', 'spread', 'spreads', 'piggy',
    'piggybank', 'bigger', 'smaller', 'greater', 'worst', 'best', 'cheapest', 'smallest', 'often', 'usually', 'number', 'sat', 'sun', 'wed', 'wise',
    'stay', 'stayed', 'did', 'go'].concat(MONTHS, WEEKDAYS));

  // Which spends a question is about: whose, how they were paid, what kind (by their notes), and how big.
  function spendFilter(q, c) {
    const r = c.r, cfg = r.cfg, words = q.words || [], has = list => words.some(x => list.includes(x));
    // A name said (not a word like "me" that happens to be a name), or "I"/"my": this phone's owner. Not with "we".
    const names = ['1', '2'].map(k => String(cfg['name' + k] || '').toLowerCase().split(/\s+/)[0]).map(n => (['me', 'i', 'you', 'we', 'us'].includes(n) ? '' : n));
    const isName = x => names.some(n => n && (x === n || x === n + 's' || like(x, n)));
    let who = null;
    if (!has(['we', 'us', 'our', 'ours', 'both', 'together', 'everyone'])) {
      names.forEach((n, i) => { if (n && words.some(x => x === n || x === n + 's' || like(x, n))) who = who ? 'both' : String(i + 1); });
      if (!who && has(['i', 'my', 'mine', 'myself']) && c.me) who = String(c.me);
      if (who === 'both') who = null;
    }
    // "debit card" pays from the bank; "piggy bank" and "bank balance" aren't the Bank way of paying.
    const bankAt = words.findIndex((x, i) => (x === 'bank' || x === 'cash') && words[i - 1] !== 'piggy' && !['balance', 'account'].includes(words[i + 1]));
    const method = has(['debit']) ? 'bank' : has(['upi']) ? 'upi' : has(['card', 'credit']) ? 'card' : bankAt >= 0 ? 'bank' : null;
    const type = has(['piggy', 'piggybank']) ? 'piggy' : has(['spread', 'spreads']) ? 'spread' : null;
    // A kind: a word there's a list for, a word in some spend's note, or whatever follows "on", "for" or "at"
    // ("on the bike", "on Ravi's birthday"). Dates and the like are never kinds.
    const notes = r.entries.filter(e => SPEND_TYPES.includes(e.type) && e.note).map(e => e.note);
    const keysOf = x => KINDS[x] || [x, x.endsWith('ies') ? x.slice(0, -3) + 'y' : '', x.endsWith('es') ? x.slice(0, -2) : '', x.endsWith('s') ? x.slice(0, -1) : ''].filter(k => k.length >= 3);
    const skip = x => ['my', 'our', 'the', 'a', 'an', 'some', 'his', 'her', 'their'].includes(x) || isName(x);
    const kinds = [];
    words.forEach((x, i) => {
      if (!/^[a-z]{3,}$/.test(x) || NOT_KIND.has(x) || isName(x) || kinds.some(k => k.word === x)) return;
      if (MONTHS.some(m => m.startsWith(x)) || weekdayIndex(x) >= 0) return;
      let b = i - 1;
      while (b >= 0 && skip(words[b])) b--;
      const keys = keysOf(x);
      if (KINDS[x] || ['on', 'for', 'at'].includes(words[b]) || notes.some(n => noteHas(n, keys))) kinds.push({ word: x, keys });
    });
    // "spends over ₹500", "any spend above 500": only spends bigger (or, with under/below/less, smaller).
    const amt = q.amount, perSpend = has(PER_SPEND_W);
    const min = amt != null && perSpend && has(['over', 'above', 'more', 'bigger', 'greater', 'exceeding']) ? amt : null;
    const max = amt != null && perSpend && min == null && has(['under', 'below', 'less', 'smaller']) ? amt : null;
    const test = e => (!who || String(e.who) === who) && (!method || e.method === method) && (!type || e.type === type)
      && (!kinds.length || kinds.some(k => noteHas(e.note, k.keys))) && (min == null || e.amount > min) && (max == null || e.amount < max);
    const bits = [];
    if (kinds.length) bits.push('on ' + kinds.map(k => k.word).join(' and '));
    if (type) bits.push(type === 'piggy' ? 'from the piggy bank' : 'marked Spread it');
    if (method) bits.push(method === 'bank' ? 'from the bank' : method === 'card' ? 'on the card' : 'by UPI');
    if (min != null) bits.push('over ' + money(min));
    if (max != null) bits.push('under ' + money(max));
    return { who, name: who ? cfg['name' + who] : null, method, type, kinds, test, label: bits.join(' ') };
  }

  // What's being asked about them.
  function measureOf(words, rg, amount) {
    const has = list => words.some(x => list.includes(x)), how = words.indexOf('how');
    if (amount && !has(PER_SPEND_W) && has(['more', 'over', 'above', 'exceed', 'exceeded', 'crossed', 'cross', 'less', 'under', 'below'])) return 'vsAmount';
    if (has(['compare', 'compared', 'comparison', 'vs', 'versus']) || (has(['than']) && has(['last', 'previous', 'before']))) return 'compare';
    if (has(['streak']) || (has(['under', 'over', 'within']) && has(['limit', 'budget']))) return 'days';
    if (!amount && has(['over', 'under', 'within']) && has(['go', 'went', 'gone', 'stay', 'stayed', 'were', 'was', 'am', 'are', 'is'])) return 'days';
    if ((has(['each', 'every']) && has(['day'])) || (has(['daily']) && has(['breakdown'])) || (has(['day']) && has(['wise']))) return 'byDay';
    if (has(['day']) && has(['most', 'highest', 'biggest', 'worst', 'least', 'lowest', 'best', 'cheapest', 'which'])) return 'bestDay';
    if (has(['biggest', 'largest', 'highest', 'costliest', 'priciest', 'expensive', 'top'])) return 'biggest';
    if (has(['average', 'avg']) || (has(['per', 'a']) && has(['day']))) return 'avg';
    if (how >= 0 && words[how + 1] === 'many') return 'count';
    if (has(['breakdown', 'categories', 'category', 'kinds', 'where'])) return 'byNote';
    if (has(['who', 'whom', 'person']) || (has(['each', 'both']) && has(['us']))) return 'byWho';
    if (!(how >= 0 && words[how + 1] === 'much') && has(['list', 'show', 'transactions', 'history', 'items', 'which', 'what'])) return 'list';
    return rg && rg.day ? 'list' : 'total';
  }

  function history(q, c) {
    const r = c.r, cfg = r.cfg, N = namer(c.today), words = q.words || [], cur = c.today.slice(0, 7), start = cfg.start.date || '';
    const m = measureOf(words, q.range, q.amount);
    let rg = q.range || { from: cur + '-01', to: c.today, label: 'this month', month: cur };
    // Comparing "this month" (or week) with the one before, whichever way round it's said.
    if (m === 'compare' && words.includes('this')) {
      if (words.includes('week')) rg = { from: addDays(c.today, -((weekday(c.today) + 6) % 7)), to: c.today, label: 'this week' };
      else if (words.includes('month')) rg = { from: cur + '-01', to: c.today, label: 'this month', month: cur };
    }
    if (rg.to > c.today) rg = Object.assign({}, rg, { to: c.today });
    if (start && rg.to < start) return { text: [`Nothing was logged before the fresh start on ${N.day(start)}.`] };
    const since = start && rg.from < start ? `Counted from the fresh start on ${N.day(start)}.` : '';
    if (since) rg = Object.assign({}, rg, { from: start });
    const f = spendFilter(q, c), when = rg.label;
    const pick = (from, to) => r.entries.filter(e => SPEND_TYPES.includes(e.type) && e.date >= from && e.date <= to && f.test(e));
    const sum = l => r2(l.reduce((n, e) => n + e.amount, 0));
    const list = pick(rg.from, rg.to).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.ts || 0) - (a.ts || 0)));
    const total = sum(list), days = daysBetween(rg.from, rg.to) + 1, what = f.label ? ' ' + f.label : '', by = f.name ? ` by ${f.name}` : '';
    const sub = (e, withDate) => [withDate ? N.day(e.date) : '', METHOD_NAME[e.method] || 'Card', cfg['name' + e.who] || '', TYPE_TAG[e.type] || ''].filter(Boolean).join(' · ');
    const row = (e, withDate) => [e.note || METHOD_NAME[e.method] || 'Spend', money(e.amount), sub(e, withDate)];
    const off = list.filter(e => e.type === 'advance' || e.type === 'piggy');
    const note = [since, f.kinds.length ? `Counted: spends whose note has ${f.kinds.map(k => (KINDS[k.word] ? `${k.word} (${k.keys.slice(0, 6).join(', ')}…)` : `"${k.word}"`)).join(' or ')}.` : '',
      off.length ? `Includes ${money(sum(off))} paid from next month's money or the piggy bank, which doesn't count against the daily limit.` : ''].filter(Boolean).join(' ');
    const Cap = x => x[0].toUpperCase() + x.slice(1);
    if (m === 'days') return limitDays(c, rg, when);
    if (m === 'compare') {
      let prev, whole = null, label;
      if (rg.month) {
        const pm = shift(rg.month, -1), endPm = pm + '-' + pad(daysIn(pm)), to = addDays(pm + '-01', days - 1);
        prev = { from: pm + '-01', to: to < endPm ? to : endPm }; whole = { from: pm + '-01', to: endPm }; label = N.month(pm);
      } else { prev = { from: addDays(rg.from, -days), to: addDays(rg.from, -1) }; label = days === 7 ? 'the week before' : `the ${plural(days, 'day')} before`; }
      if (start && prev.to < start) return { text: [`Nothing was logged before the fresh start on ${N.day(start)}, so there's nothing to compare ${when} with yet.`] };
      const was = sum(pick(start && prev.from < start ? start : prev.from, prev.to)), diff = r2(total - was);
      const lines = [[Cap(rg.label), money(total)], [`${Cap(label)}${whole ? `, its first ${plural(days, 'day')}` : ''}`, money(was)]];
      if (whole && whole.to >= start) lines.push([`All of ${label}`, money(sum(pick(whole.from < start ? start : whole.from, whole.to)))]);
      return { text: [`${Cap(rg.label)}${by}${what}: **${money(total)}**, ${diff > 0 ? `${money(diff)} more than` : diff < 0 ? `${money(-diff)} less than` : 'the same as'} ${label}${whole ? ' by the same day' : ''} (${money(was)}).`], lines, note };
    }
    if (m === 'vsAmount') {
      const X = q.amount, below = words.some(x => ['less', 'under', 'below'].includes(x)), diff = r2(total - X);
      return { verdict: (below ? total < X : total > X) ? 'yes' : 'no', text: [`${f.name ? `${f.name} spent` : 'Spent'} **${money(total)}**${what} ${when}: ${diff > 0 ? `${money(diff)} more than` : diff < 0 ? `${money(-diff)} less than` : 'exactly'} ${money(X)}.`], note };
    }
    if (!list.length) return { text: [`Nothing spent${what}${by} ${when}.`], note };
    if (m === 'list') {
      const show = list.slice(0, 12);
      return { text: [`${Cap(plural(list.length, 'spend'))}${what}${by} ${when}, **${money(total)}** in all${show.length < list.length ? ` (the latest ${show.length}):` : ':'}`], lines: show.map(e => row(e, !rg.day)), note };
    }
    if (m === 'count') return { text: [`**${plural(list.length, 'spend')}**${what}${by} ${when}, ${money(total)} in all.`], note };
    if (m === 'avg') {
      // Whole days only (today isn't over), as the month's pace counts them.
      const lastWhole = rg.to < c.today ? rg.to : addDays(c.today, -1), whole = daysBetween(rg.from, lastWhole) + 1;
      if (whole < 1) return { text: [`No whole day has gone by yet ${when}: ${money(total)} spent so far.`], note };
      const done = sum(list.filter(e => e.date <= lastWhole));
      return { text: [`**${money(Math.round(done / whole))} a day** on average${what}${by} ${when}: ${money(done)} over ${plural(whole, 'whole day')}${lastWhole < rg.to ? ' (today not counted)' : ''}.`], note };
    }
    if (m === 'biggest') {
      const top = list.slice().sort((a, b) => b.amount - a.amount).slice(0, 5), e = top[0];
      return { text: [`The biggest spend${what}${by} ${when}: **${money(e.amount)}**${e.note ? ` (${e.note})` : ''} on ${N.day(e.date)}.`], lines: top.map(x => row(x, true)), note };
    }
    const byDate = {};
    for (const e of list) { byDate[e.date] = byDate[e.date] || [0, 0]; byDate[e.date][0] = r2(byDate[e.date][0] + e.amount); byDate[e.date][1]++; }
    if (m === 'byDay') return { text: [`Spent **${money(total)}**${what}${by} ${when}, day by day:`], lines: Object.keys(byDate).sort().map(dt => [N.day(dt), money(byDate[dt][0]), plural(byDate[dt][1], 'spend')]), note };
    if (m === 'bestDay') {
      const low = words.some(x => ['least', 'lowest', 'best', 'cheapest'].includes(x));
      const top = Object.entries(byDate).sort((a, b) => (low ? a[1][0] - b[1][0] : b[1][0] - a[1][0])).slice(0, 5);
      return { text: [`The ${low ? 'least' : 'most'} spent${what}${by} on a day ${when}: **${money(top[0][1][0])}** on ${N.day(top[0][0])}.`], lines: top.map(([dt, v]) => [N.day(dt), money(v[0]), plural(v[1], 'spend')]), note };
    }
    const groupLines = key => {
      const g = {};
      for (const e of list) { const k = key(e); g[k] = g[k] || [0, 0]; g[k][0] = r2(g[k][0] + e.amount); g[k][1]++; }
      return Object.entries(g).sort((a, b) => b[1][0] - a[1][0]).map(([k, [v, n]]) => [k, money(v), plural(n, 'spend')]);
    };
    if (m === 'byNote') return { text: [`Spent **${money(total)}**${what}${by} ${when}, by what it was for:`], lines: groupLines(e => e.note || 'No note'), note };
    if (m === 'byWho') return { text: [`Spent **${money(total)}**${what} ${when}:`], lines: groupLines(e => cfg['name' + e.who] || 'Someone'), note };
    const lines = [];
    if (!f.method) { const g = groupLines(e => METHOD_NAME[e.method] || 'Card'); if (g.length > 1) lines.push(...g); }
    if (!f.who) { const g = groupLines(e => cfg['name' + e.who] || 'Someone'); if (g.length > 1) lines.push(...g); }
    return { text: [`${f.name ? `${f.name} spent` : 'Spent'} **${money(total)}**${what} ${when} (${plural(list.length, 'spend')}).`], lines, note };
  }

  // Days that kept within their limit, and the run of them up to yesterday (today isn't over yet). A day "went
  // over" when it spent more than it had; a day that spent nothing never did, even when an earlier overspend left
  // it below ₹0.
  function limitDays(c, rg, when) {
    const r = c.r, N = namer(c.today), start = r.cfg.start.date || rg.from, yesterday = addDays(c.today, -1);
    const runOf = {}, day = dt => {
      const mk = dt.slice(0, 7);
      if (!runOf[mk]) { runOf[mk] = {}; for (const h of c.B.dayRun(r.cfg, r.entries, mk).days) runOf[mk][h.date] = h; }
      return runOf[mk][dt];
    };
    const over = h => h.spent > 0 && h.left < 0;
    if (rg.day) {
      const h = day(rg.from);
      if (!h) return { text: [`Nothing was logged for ${N.day(rg.from)}.`] };
      const head = rg.from === c.today ? 'Today so far' : rg.label[0].toUpperCase() + rg.label.slice(1);
      return { text: [`${head}: ${money(h.spent)} spent of ${money(h.available)}, ${over(h) ? `**${money(-h.left)} over** the limit` : `**within** the limit${h.left > 0 ? ` (${money(h.left)} to spare)` : ''}`}.`] };
    }
    const last = rg.to < yesterday ? rg.to : yesterday, list = [];
    for (let dt = rg.from; dt <= last; dt = addDays(dt, 1)) { const h = day(dt); if (h) list.push(h); }
    let streak = 0, from = null;
    for (let dt = yesterday; dt >= start; dt = addDays(dt, -1)) { const h = day(dt); if (!h || over(h)) break; streak++; from = dt; }
    const text = [];
    if (!list.length) text.push(`No whole day has gone by yet ${when}.`);
    else {
      const went = list.filter(over).length;
      text.push(`**${list.length - went} of ${plural(list.length, 'day')}** ${when} stayed within the limit${went ? `; ${plural(went, 'day')} went over` : ''}.`);
    }
    if (streak) text.push(`Within the limit ${plural(streak, 'day')} in a row, since ${N.day(from)}.`);
    else if (yesterday >= start && day(yesterday) && over(day(yesterday))) text.push('Yesterday went over the limit.');
    return { text, lines: list.filter(over).slice(-5).reverse().map(h => [N.day(h.date), money(h.left), `spent ${money(h.spent)} of ${money(h.available)}`]) };
  }

  // ---------- why a number is what it is ----------
  function explain(q, c) {
    const d = c.r.daily, words = q.words || [], has = list => words.some(x => list.includes(x));
    const t = q.time && !q.time.vague ? (q.time.type === 'day' ? q.time.date.slice(0, 7) : q.time.month) : null;
    if (has(['spread', 'payback']) || (has(['back']) && has(['pay', 'paying', 'paid']))) return whySpread(c);
    if (has(['piggy', 'piggybank', 'savings'])) return whyPiggy(c);
    if (has(['carry', 'carried', 'carryover', 'overspent'])) return whyCarry(c);
    if (has(['dial', 'ring', 'colour', 'colours', 'color', 'colors', 'green', 'amber', 'red', 'orange', 'yellow'])) return whyDial(c);
    if (has(['fresh'])) return whyFresh(c);
    if (has(['cap']) || (has(['most']) && has(['per']))) return whyCap(c);
    if (has(['bank', 'balance'])) return whyBank(c);
    if (has(['card', 'bill', 'upi', 'owed', 'owe', 'statement'])) return whyCard(c);
    if ((t && t > d.month) || has(['next'])) return whyMonth(q, c, t && t > d.month ? t : shift(d.month, 1));
    if (has(['ask'])) return { text: ['Ask works on this phone with the app\'s own numbers: no AI and nothing sent anywhere, and it never changes your numbers. It answers what you can spend (today, a day or a month ahead), what you\'ve spent (any day, week or month; by person, by Card, UPI or Bank, by note), why a number is what it is, and what\'s ahead (when a spread is paid back, the piggy bank by a month, when you can afford something).'] };
    if (has(['app', 'tracker', 'this', 'everything']) && has(['work', 'works', 'working'])) return whyApp(c);
    return whyToday(c);
  }
  const rateOf = (c, limit) => { const keep = c.r.cfg.spreadKeep || 0; return Math.max(0, limit > keep ? limit - keep : limit); };
  function whyToday(c) {
    const r = c.r, d = r.daily, N = namer(c.today), M = N.month(d.month), set = c.B.dailyLimitFor(r.cfg, d.month), end = paybackEnd(c);
    const lines = [[`${M}'s daily limit`, money(d.limit), set ? 'set in ⚙ Settings' : `worked out from ${M}'s money`]];
    if (d.carry > 0) lines.push(['+ Carried over', money(d.carry), 'what earlier days left']);
    if (d.carry < 0) lines.push(['− Overspent earlier', money(d.carry), 'what earlier days went over by']);
    if (d.repay) lines.push(['− Paying back', money(-d.repay), 'a spread']);
    if (d.borrowed) lines.push(['+ Spread today', money(d.borrowed), 'borrowed from the coming days']);
    if (d.in) lines.push(['+ Money in', money(d.in)]);
    lines.push(['= Today', money(d.available)]);
    if (d.spent) lines.push(['− Spent today', money(-d.spent)], [d.left < 0 ? 'Over' : 'Left', money(d.left)]);
    const why = d.repay ? `${money(d.repay)} of it goes to paying back a spread: each day keeps ${money(c.r.cfg.spreadKeep || 0)} of its limit and the rest pays it back${end && end.date ? `, until ${N.day(end.date)}` : ''}.`
      : d.carry < 0 ? `Earlier days went over by ${money(-d.carry)}, and going over comes off the next day.`
      : d.carry > 0 ? `Earlier days left ${money(d.carry)} unspent, and that carries into the next day.`
      : `It's just the daily limit${set ? ', set in ⚙ Settings' : `, worked out from ${M}'s money ÷ its days`}.`;
    return { text: [`Today has **${money(d.available)}**. ${why}`], lines };
  }
  function whyBank(c) {
    const s = c.r.salary, N = namer(c.today), P = N.month(shift(c.r.daily.month, -1));
    const lines = s.inStart
      ? [[`In the bank on ${N.day(s.startDate)}, before this month's fixed costs`, money(s.opening + s.fixed)]].concat(s.fixed ? [["− This month's fixed costs", money(-s.fixed)]] : [])
      : [[`Left over from ${P}`, money(s.carried)], ['+ Salaries', money(s.total)], ['− Fixed costs from the bank', money(-s.fixed)]];
    if (s.bankIn) lines.push(['+ Money in this month', money(s.bankIn)]);
    if (s.bank) lines.push(['− Bank spends this month', money(-s.bank)]);
    if (s.paid) lines.push(['− Card bills paid this month', money(-s.paid)]);
    const fund = s.emergencyPlanned || 0, pig = r2(s.emergency - fund);
    if (fund) lines.push(['− Emergency fund, kept aside', money(-fund)]);
    if (pig) lines.push(['− Piggy bank so far, kept aside', money(-pig)]);
    lines.push(['= Bank balance', money(s.left)]);
    const p = c.r.piggy, grows = p && p.perDay > 0 && !p.lastDay ? ` It goes down by ${money(p.perDay)} each morning, as that day's share goes into the piggy bank.` : '';
    return { text: [`Bank balance: **${money(s.left)}**. It's the bank account less what's kept aside in it (the piggy bank so far${fund ? ' and the emergency fund' : ''}). Card and UPI spends only leave the bank when the card bill is paid.${grows}`], lines };
  }
  function whyCard(c) {
    const k = c.r.card, N = namer(c.today), pay = addDays(k.cycle.end, 1);
    const lines = k.bill.left > 0 ? [['Last bill, still to pay', money(k.bill.left)]] : [];
    lines.push(['+ This cycle: Card', money(k.cycle.card)], ['+ This cycle: UPI on card', money(k.cycle.upi)]);
    if (k.cycle.other) lines.push(['+ Fees, refunds and fixed costs', money(k.cycle.other)]);
    if (k.credit) lines.push(['− Paid ahead', money(-k.credit)]);
    lines.push(['= Card owed', money(k.owed)]);
    return { text: [`Card owed: **${money(k.owed)}**. This cycle runs ${N.day(k.cycle.start)} to ${N.day(k.cycle.end)}; its bill comes on ${N.day(pay)} and is paid that day.`], lines };
  }
  function whyPiggy(c) {
    const r = c.r, p = r.piggy, cm = r.plan.cur, N = namer(c.today), M = N.month(r.daily.month), per = cm.set || cm.cap;
    const text = ['Each month, what its money has beyond its daily limits goes into the piggy bank, a little each morning. It stays in the bank, kept aside; spending never takes from it (going over comes off the next day).'];
    const have = r2(cm.money - (cm.carry || 0)), room = per * cm.days;
    if (per && have >= room) text.push(`${M}: ${money(have)} of money less ${money(per)} × ${plural(cm.days, 'day')} (${money(room)}) leaves **${money(cm.saved)}** for the piggy bank, ${money(p.perDay)} a morning.`);
    else if (per) text.push(`${M}'s money (${money(have)}) doesn't cover ${money(per)} × ${plural(cm.days, 'day')} (${money(room)}), so nothing goes into the piggy bank this month${cm.borrow > 0 ? `, and ${M} borrows ${money(cm.borrow)} from ${N.month(shift(r.daily.month, 1))}` : ''}.`);
    else text.push(`${M} has no set daily limit and no most-per-day, so nothing goes into the piggy bank this month.`);
    const choice = piggyChoice(p, N);
    text.push(`Piggy bank now: **${money(p.open ? p.growing : p.total)}**${p.open ? ` (and ${money(p.toSpend)} of ${N.month(shift(r.daily.month, -1))}'s left to spend)` : ''}. ${choice[0].toUpperCase() + choice.slice(1)}.`);
    return { text };
  }
  function whySpread(c) {
    const r = c.r;
    const text = [`**Spread it**: after a spend that takes the day over its limit, tap Spread it on the strip. The overspend is then paid back over the following days instead of all coming off tomorrow: each day keeps ${money(r.cfg.spreadKeep || 0)} of its limit and the rest pays it back. What's still owed at the end of the month is paid back from next month's first days (when it has a set limit).`];
    text.push(whenPaidBack(c).text[0].replace(/^Nothing is being paid back: there's no spread to pay back\.$/, 'Nothing is being paid back right now.'));
    return { text };
  }
  function whyCarry(c) {
    const d = c.r.daily;
    return { text: ['With a daily limit, what a day doesn\'t spend is added to the next day ("+ carried over"), and what it goes over by comes off the next day ("− overspent earlier"). With a set limit in both months, the last day of the month carries into the 1st the same way.',
      d.carry > 0 ? `Today has ${money(d.carry)} carried over.` : d.carry < 0 ? `Today has ${money(-d.carry)} taken off for going over earlier.` : 'Nothing carried into today.'] };
  }
  function whyDial() {
    return { text: ['The dial is today. The number inside is what\'s left today (or how much over), and the ring empties as today\'s money is spent: green while most of it is left, amber as it runs down, red when it\'s nearly gone or over. Tap it for the Daily limit screen.'] };
  }
  function whyFresh(c) {
    const st = c.r.cfg.start, N = namer(c.today);
    return { text: [`Start fresh (⚙ Settings) takes the numbers as they are right then: the bank balance (plus any of that month's fixed costs already paid), all of that month's fixed costs, this cycle's Card and UPI spends, any card bill not paid yet, and the daily limit. The app counts from there; anything logged before it is taken as already inside those numbers.${st.date ? ` The last fresh start was on ${N.day(st.date)}.` : ''}`] };
  }
  function whyCap(c) {
    const cap = c.r.cfg.dailyCap;
    return { text: [cap ? `Most per day (⚙ Settings): in a month without a set daily limit, the worked-out limit never goes above ${money(cap.amount)}; the rest goes into the piggy bank.` : 'Most per day (⚙ Settings) caps the worked-out daily limit in a month without a set one. None is set now.'] };
  }
  function whyMonth(q, c, mk) {
    const r = c.r, N = namer(c.today), M = N.month(r.daily.month), set = c.B.dailyLimitFor(r.cfg, mk), cap = r.cfg.dailyCap;
    const m = c.B.ahead(r.cfg, r.entries, r.daily, mk).pop() || {};
    const how = set && m.borrow > 0 ? `Its daily limit is set at ${money(set)}, but its money doesn't cover that: it borrows ${money(m.borrow)} from ${N.month(shift(mk, 1))}.`
      : set ? `Its daily limit is set at ${money(set)}, so what its money has beyond ${money(set)} a day goes into its piggy bank.`
      : `It has no set daily limit, so its limit is its money ÷ its days${cap && mk >= cap.from ? `, at most ${money(cap.amount)}` : ''}.`;
    if (mk !== shift(r.daily.month, 1)) {
      const base = status(Object.assign({}, q, { intent: 'status', topic: 'limit', when: { type: 'month', month: mk } }), c);
      return Object.assign(base, { text: base.text.concat(how) });
    }
    const base = status(Object.assign({}, q, { intent: 'status', topic: 'plan' }), c);
    return Object.assign(base, { text: [`${N.month(mk)}'s money is what's left in the bank at the end of ${M}, plus both salaries, less its fixed costs, the card bill still to pay and the piggy bank. ${how}`].concat(base.text) });
  }
  function whyApp(c) {
    return { text: ['Each month gets a daily limit (set in ⚙ Settings, or worked out from its money). Every spend, Card, UPI or Bank, comes off today; what a day doesn\'t spend carries into the next, and going over comes off the next. What the month has beyond its daily limits goes into the piggy bank, and on the last day you choose whether next month can spend it. The card is paid on the day its bill comes. Both phones stay in step through the Google Sheet.'] };
  }

  // ---------- what's ahead ----------
  // When what a spread still owes is paid back: from tomorrow each day pays its limit less what it keeps (this
  // month's rate, then each set month's). A month without a set limit takes what's left into its money.
  function paybackEnd(c) {
    const r = c.r, d = r.daily;
    let owe = d.owe || 0, dt = c.today, mk = d.month, rate = rateOf(c, d.limit);
    if (!(owe > 0)) return null;
    for (let n = 0; n < 1100 && owe > 0.005; n++) {
      dt = addDays(dt, 1);
      if (dt.slice(0, 7) !== mk) {
        mk = dt.slice(0, 7);
        const set = c.B.dailyLimitFor(r.cfg, mk);
        if (!set) return { date: null, month: mk, rest: owe };
        rate = rateOf(c, set);
      }
      if (!(rate > 0)) return { date: null, month: mk, rest: owe };
      owe = r2(owe - Math.min(owe, rate));
    }
    return owe > 0.005 ? null : { date: dt };
  }
  // What tomorrow pays back of a spread: this month's rate, or from the 1st next month's (null when next month
  // has no set limit: what's owed then goes into its money).
  function tomorrowRate(c) {
    const d = c.r.daily, t = addDays(c.today, 1);
    if (t.slice(0, 7) === d.month) return rateOf(c, d.limit);
    const set = c.B.dailyLimitFor(c.r.cfg, t.slice(0, 7));
    return set ? rateOf(c, set) : null;
  }
  function forecast(q, c) {
    const t = forecastTopic(q.words || [], q.amount, q.time, c.today), d = c.r.daily, N = namer(c.today);
    if (t === 'payday') return payday(c);
    if (t === 'payback') return whenPaidBack(c);
    if (t === 'have') return whenHave(q, c);
    if (t === 'spendWhen') return whenCanSpend(q, c);
    if (t === 'bill') return nextBill(c);
    if (t === 'piggy') return piggyBy(q, c);
    if (t === 'restPerDay') return restPerDay(c);
    if (t === 'days') return { text: [`**${plural(d.daysLeft, 'day')}** left in ${N.month(d.month)}, today included (to ${N.day(addDays(c.today, d.daysLeft - 1))}).`] };
    if (t === 'monthEnd') return monthEnd(c);
    if (t === 'pace') return pace(c);
    return status(Object.assign({}, q, { intent: 'status', topic: q.topic || 'limit' }), c);
  }
  function whenPaidBack(c) {
    const r = c.r, d = r.daily, N = namer(c.today), NM = N.month(d.nextMonth.month), rate = tomorrowRate(c), end = paybackEnd(c);
    if (!(d.owe > 0)) return { text: ['Nothing is being paid back: there\'s no spread to pay back.'] };
    if (rate == null) return { text: [`${money(d.owe)} of a spread is still owed. ${NM} has no set daily limit, so it goes into ${NM}'s money instead of being paid back a day at a time.`] };
    if (!end || !end.date) return { text: [`${money(d.owe)} is still to pay back, ${money(rate)} a day from tomorrow.${end ? ` ${N.month(end.month)} has no set daily limit, so the ${money(end.rest)} still owed then goes into its money instead.` : ''}`] };
    return { text: [`${money(d.owe)} is still to pay back, ${money(rate)} a day from tomorrow: done on **${N.day(end.date)}** (${inDays(daysBetween(c.today, end.date))}).`] };
  }
  function payday(c) {
    const r = c.r, N = namer(c.today), nk = shift(r.daily.month, 1), s1 = c.B.salaryFor(r.cfg, nk, 1), s2 = c.B.salaryFor(r.cfg, nk, 2), first = nk + '-01';
    return { text: [`Salaries are counted from the 1st: ${N.month(nk)}'s **${money(s1 + s2)}** comes in on ${N.day(first)} (${inDays(daysBetween(c.today, first))}).`], lines: [[r.cfg.name1 || 'Salary 1', money(s1)], [r.cfg.name2 || 'Salary 2', money(s2)]] };
  }
  function nextBill(c) {
    const k = c.r.card, N = namer(c.today), pay = addDays(k.cycle.end, 1);
    return { text: [`The card bill comes on **${N.day(pay)}** (${inDays(daysBetween(c.today, pay))}) and is paid that day: ${money(k.cycle.net)} so far this cycle${k.bill.left > 0 ? `, plus ${money(k.bill.left)} still to pay from the last bill` : ''}.`] };
  }
  // Every month sticking to its limit, each month's piggy bank added to the next one's and none of it spent.
  function piggyPath(c, upTo) {
    const r = c.r, p = r.piggy, d = r.daily, out = [{ month: d.month, add: p.endOfMonth, total: p.endOfMonth }];
    if (upTo > d.month) for (const m of c.B.ahead(r.cfg, r.entries, d, upTo)) out.push({ month: m.month, add: m.saved, total: r2(out[out.length - 1].total + m.saved) });
    return out;
  }
  function piggyBy(q, c) {
    const d = c.r.daily, N = namer(c.today);
    const t = q.time && !q.time.vague ? (q.time.type === 'day' ? q.time.date.slice(0, 7) : q.time.month) : d.month;
    const path = piggyPath(c, t > d.month ? t : d.month), last = path[path.length - 1];
    return { text: [`By the end of ${N.month(last.month)} the piggy bank would have about **${money(last.total)}**${path.length > 1 ? ', if every month sticks to its daily limit and each month\'s piggy bank is added to the next one\'s' : ''}.`],
      lines: path.map((m, i) => [i ? `+ ${N.month(m.month)}` : `${N.month(m.month)}, by its end`, money(m.add)]) };
  }
  // "When will we have ₹80,000": when the piggy bank gets there (what can be spent of it is next month's to spend).
  function whenHave(q, c) {
    const r = c.r, p = r.piggy, N = namer(c.today), X = q.amount, M = N.month(r.daily.month), NX = N.month(p.next);
    if (p.open && p.toSpend >= X) return { verdict: 'yes', text: [`**${money(p.toSpend)}** of ${N.month(shift(r.daily.month, -1))}'s piggy bank is left to spend this month: that's enough.`] };
    if (p.total >= X) return { verdict: 'yes', text: [`The piggy bank already has ${money(p.total)}. It can be spent from ${NX} if you choose "Use it in ${NX}" on the last day of ${M}.`] };
    const path = piggyPath(c, shift(r.daily.month, 36)), hit = path.find(m => m.total >= X);
    if (!hit) return { verdict: 'no', text: [`Not within 3 years from the piggy bank alone: by ${N.month(path[path.length - 1].month)} it would have about ${money(path[path.length - 1].total)}.`] };
    return { text: [`About **${N.month(hit.month)}**: by its end the piggy bank would have ${money(hit.total)}, if every month sticks to its daily limit and nothing is taken out of it.`, `To save up for it on purpose, ask "save ${money(X)} by <month>".`], figures: { month: hit.month, total: hit.total } };
  }
  // "When can I spend (or afford) ₹X": the first day or month whose days can take it; else when the piggy bank can.
  function whenCanSpend(q, c) {
    const d = c.r.daily, N = namer(c.today);
    const tries = [{ type: 'day', date: c.today }].concat(d.daysLeft > 1 ? [{ type: 'month', month: d.month }] : [], Array.from({ length: 12 }, (_, k) => ({ type: 'month', month: shift(d.month, k + 1) })));
    for (const t of tries) {
      const a = spend(Object.assign({}, q, { intent: 'spend', piggy: false, when: t }), c);
      if (a.verdict !== 'yes') continue;
      const name = t.type === 'day' ? 'today' : t.month === d.month ? `later in ${N.month(d.month)}` : N.month(t.month);
      return Object.assign({}, a, { text: [`The earliest is **${name}**.`].concat(a.text), figures: Object.assign({ earliest: t.date || t.month }, a.figures) });
    }
    // No month's days can take it: the piggy bank can, once it has that much and a month gets to use it.
    const path = piggyPath(c, shift(d.month, 36)), hit = path.find(m => m.total >= q.amount);
    const pig = hit ? ` The piggy bank would have it by the end of ${N.month(hit.month)} (about ${money(hit.total)}): choose "Use it in ${N.month(shift(hit.month, 1))}" on that month's last day and spend it from there.` : '';
    return { verdict: 'no', text: [`Not out of any month's days in the next 12 months without one going below ${money(c.floor)} a day.${pig}`] };
  }
  // What each of the other days of the month has, if today's left isn't spent.
  function restPerDay(c) {
    const d = c.r.daily, N = namer(c.today), M = N.month(d.month), n = d.daysLeft - 1;
    if (n <= 0) return { text: [`Today is the last day of ${M}: ${money(d.left)} left today.`] };
    if (d.endOfToday < 0) return { text: [`${M} is already ${money(-d.endOfToday)} short for the rest of the month: the other ${plural(n, 'day')} have nothing left.`] };
    return { text: [`The other ${plural(n, 'day')} of ${M} have about **${money(Math.floor(d.endOfToday / n))} a day** (${money(d.endOfToday)} between them${d.left > 0 ? `, with today's ${money(d.left)} if it isn't spent` : ''}).`] };
  }
  function monthEnd(c) {
    const r = c.r, d = r.daily, N = namer(c.today), M = N.month(d.month), last = addDays(c.today, d.daysLeft - 1), NM = N.month(d.nextMonth.month);
    const lands = d.nextMonth.mode === 'all';
    if (d.endOfToday < 0) return { text: [`${M} is already **${money(-d.endOfToday)} short**: even with nothing more spent, that ${lands ? `comes off ${NM}'s first days` : `comes out of ${NM}'s money`}.`] };
    return { text: [`If every day from now spends its limit, ${M} ends with nothing left over and ${money(r.piggy.endOfMonth)} in the piggy bank.`,
      `If nothing more is spent, ${money(d.endOfToday)} would be left over by ${N.day(last)}, and ${lands ? `it carries into ${N.day(addDays(last, 1))}` : `it goes into ${NM}'s money`}.`] };
  }
  // The month's pace: its whole days so far (today isn't over), against its limit. Spends from next month's money or
  // the piggy bank don't count against the limit, so they aren't in it either.
  function pace(c) {
    const r = c.r, d = r.daily, N = namer(c.today), M = N.month(d.month);
    const done = d.history.filter(h => h.date < c.today), n = d.daysLeft - 1;
    const text = [];
    if (!done.length) text.push(`No whole day of ${M} has gone by yet to go on.`);
    else {
      const spent = r2(done.reduce((t, h) => t + (h.spent || 0), 0)), avg = Math.round(spent / done.length), all = done.length + d.daysLeft;
      const plan = d.limit * all, at = avg * all;
      text.push(`So far ${M} has averaged **${money(avg)} a day** (${money(spent)} over ${plural(done.length, 'whole day')}), against a limit of ${money(d.limit)}.`,
        `At this pace ${M} comes to about ${money(at)}, ${at <= plan ? `${money(plan - at)} under` : `${money(at - plan)} over`} its daily limits (${money(plan)}).`);
    }
    if (d.endOfToday < 0) text.push(`It's already ${money(-d.endOfToday)} short for the rest of the month, so the other days have nothing left.`);
    else if (n > 0) text.push(`To end the month on track, keep to about ${money(Math.floor(d.endOfToday / n))} a day for the other ${plural(n, 'day')}.`);
    return { text };
  }

  function help(c) {
    const N = namer(c.today), nk = N.month(shift(c.r.daily.month, 1));
    return { text: ['I can answer things like these. Type your own, or tap one:'], chips: examples(nk) };
  }
  const examples = nk => [
    'How much is left today?', 'What did we spend this week?', 'Biggest spends this month?', `Can I spend ₹2,000 on a trip in ${nk}?`,
    'How is today worked out?', 'When will we have ₹80,000?', `What's my limit in ${nk}?`, "What's in the piggy bank?",
  ];

  const api = { parse, follow, choose, answer, examples, like, tokens };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Ask = api;
})(typeof self !== 'undefined' ? self : this);
