'use strict';
// Private event worksheet: the one page a client fills in to book and plan a
// private event, the staff pages that read it, and the emails and reminders
// around it.
//
// How it works
//   1. Staff send the client the public link (/event-details) once the date and
//      packages are agreed (the inquiry form on /private-events starts that talk).
//   2. The client fills in everything: contact, date, space, guest count, tables,
//      drinks, food and timing, allergies, extras. Sending it saves it in the
//      database (event_worksheets), emails events@ a record and emails the client
//      a copy with a private link (/event-details/<id>) to come back and change it.
//   3. Staff open /admin/events, see every worksheet, print the event sheet, and
//      click Confirm once the 20% deposit is paid (it goes on the events calendar
//      and the client is told the date is confirmed). Staff can also Cancel.
//   4. Reminders: the client is nudged for final details, and the team gets the
//      final-count email (7 to 5 days before) and the event brief (the day before).
//
// There is no e-signed agreement. Prices live here only so the staff sheet can
// show an estimate; the client never sees a price on this page.

const crypto = require('crypto');
const E = require('./emails.cjs');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const VENUE = {
  name: 'The Ivy Bar and Kitchen',
  address: '1625 W Irving Park Rd, Chicago, IL 60613',
  phone: '(773) 799-8160',
  eventsEmail: 'events@theivybk.com',
  notifyTo: ['events@theivybk.com'],
  // Every event email is sent from, and answered at, events@ (never info@).
  from: 'The Ivy Bar and Kitchen <events@theivybk.com>',
  origin: 'https://theivybk.com',
  logo: 'https://theivybk.com/assets/img/logo/logo-gold.png',
};

const DEPOSIT_RATE = 0.2;
const SERVICE_RATE = 0.2; // the required minimum gratuity (tip)
const STANDARD_SEATS = 32; // eight 4-top tables
const FINAL_COUNT_DAYS = 7; // final guest count is due this many days before

const SPACES = ['The Ivy Rooftop', 'The Ivy Room', 'The Gathering Room', 'The Ivy Bundle (Rooftop + Ivy Room)', 'Full Buyout'];
const SPACE_CHOICES = SPACES.concat(['Not sure yet, help me choose']);

const EVENT_TYPES = [
  'Anniversary', 'Baby Shower', 'Bachelor/Bachelorette Party', 'Bar/Bat Mitzvah', 'Birthday',
  'Bridal Shower', 'Family Reunion', 'Graduation', 'Rehearsal Dinner', 'Reception', 'Retirement',
  'Holiday Party', 'Business/Corporate Function', 'Game Day Watch Party', 'Other',
];

const PIZZAS = ['Cheese', 'Pepperoni', 'Sausage', 'Veggie'];
const SAUCES = ['Buffalo', 'BBQ', 'Butter Chicken', 'Giardiniera Hot Honey'];
const BUFFET_SALADS = ['Caesar', 'House', 'Crispy chicken chopped'];
const TRAY_SALADS = ['Caesar', 'House'];
const DIETS = ['Vegetarian', 'Vegan', 'Gluten-free', 'Dairy-free'];
const MAX_PIZZAS = 3;

// Prices come from the Event Packages menu. They are used ONLY for the staff
// estimate; the worksheet never shows a price to the client.
const BUFFET = { label: 'Classic Buffet, 2 hours (per guest)', price: 30 };
const BAR_PACKAGES = [
  { id: 'classic2', name: 'The Classic open bar, 2 hours', blurb: 'beer, wine & seltzers', hours: 2, price: 35 },
  { id: 'classic3', name: 'The Classic open bar, 3 hours', blurb: 'beer, wine & seltzers', hours: 3, price: 45 },
  { id: 'signature2', name: 'The Signature open bar, 2 hours', blurb: 'call spirits, classic cocktails & standard pours', hours: 2, price: 55 },
  { id: 'signature3', name: 'The Signature open bar, 3 hours', blurb: 'call spirits, classic cocktails & standard pours', hours: 3, price: 80 },
  { id: 'premium2', name: 'The Premium open bar, 2 hours', blurb: 'premium spirits & signature cocktails', hours: 2, price: 70 },
  { id: 'premium3', name: 'The Premium open bar, 3 hours', blurb: 'premium spirits & signature cocktails', hours: 3, price: 95 },
];
const BAR_BY_ID = {};
BAR_PACKAGES.forEach((p) => { BAR_BY_ID[p.id] = p; });

const TRAYS = [
  { id: 'fries_h', label: 'Fries, half tray', price: 15 },
  { id: 'fries_f', label: 'Fries, full tray', price: 25 },
  { id: 'tenders_h', label: 'Chicken tenders, half tray (20 pcs)', price: 35 },
  { id: 'tenders_f', label: 'Chicken tenders, full tray (40 pcs)', price: 70 },
  { id: 'wings_h', label: 'Wings, half tray (25 pcs)', price: 35, wings: true },
  { id: 'wings_f', label: 'Wings, full tray (50 pcs)', price: 70, wings: true },
  { id: 'salad_h', label: 'House or Caesar salad, half tray', price: 25, salad: true },
  { id: 'salad_f', label: 'House or Caesar salad, full tray', price: 45, salad: true },
  { id: 'salad_chk', label: 'Add grilled chicken to a salad tray', price: 15 },
  { id: 'quesa_h', label: 'Cheese quesadillas, half tray (16 pcs)', price: 45 },
  { id: 'quesa_f', label: 'Cheese quesadillas, full tray (32 pcs)', price: 75 },
  { id: 'quesa_chk', label: 'Add chicken to a quesadilla tray', price: 15 },
];
const TRAY_BY_ID = {};
TRAYS.forEach((t) => { TRAY_BY_ID[t.id] = t; });

// ---------------------------------------------------------------- formatting

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function multiline(s) { return esc(s).replace(/\n/g, '<br>'); }
function r2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function fmtMoney(n) {
  const v = r2(n);
  return '$' + v.toLocaleString('en-US', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
}
function fmtDate(ymd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd || '')) return ymd || '';
  return new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}
function fmtDateShort(ymd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd || '')) return ymd || '';
  return new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}
function fmtTime(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '');
  if (!m) return hhmm || '';
  const h = parseInt(m[1], 10);
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h >= 12 ? 'PM' : 'AM'}`;
}
function fmtStamp(iso) {
  return new Date(iso).toLocaleString('en-US', { timeZone: 'America/Chicago', dateStyle: 'long', timeStyle: 'short' }) + ' CT';
}
function chicagoToday() { return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }); }
function chicagoHour() {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }).format(new Date())) % 24;
}
function addDays(ymd, n) { return new Date(Date.parse(ymd + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10); }
function daysUntilYmd(ymd, today) { return Math.round((Date.parse(ymd + 'T12:00:00Z') - Date.parse(today + 'T12:00:00Z')) / 86400000); }
function validYmd(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const d = new Date(s + 'T12:00:00Z');
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
function t2m(t) { const p = String(t).split(':'); return parseInt(p[0], 10) * 60 + parseInt(p[1], 10); }
function m2t(m) { m = ((m % 1440) + 1440) % 1440; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); }
function fmtMin(m) { return fmtTime(m2t(m)); }
function timeOk(v) { return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v); }
function durationMins(start, end) { return ((t2m(end) - t2m(start)) + 1440) % 1440; }
function relMins(t, start) { return ((t2m(t) - t2m(start)) + 1440) % 1440; }
function refOf(id) { return 'EVT-' + String(id || '').slice(0, 6).toUpperCase(); }
function cleanLine(v, max) { return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : ''; }
function cleanText(v, max) { return typeof v === 'string' ? v.replace(/\r/g, '').trim().slice(0, max) : ''; }
function digits(s) { return String(s || '').replace(/\D/g, ''); }
function toInt(v, min, max) {
  if (v === '' || v == null) return null;
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= min && n <= max ? n : NaN;
}
function pick(v, list) { return list.indexOf(v) > -1 ? v : ''; }
function jsonForScript(value) { return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026'); }

// ------------------------------------------------------------------- answers
//
// Everything except the core booking facts (kept in table columns) lives in one
// JSON object, shaped like this. blankAnswers() is the empty version.
function blankAnswers() {
  return {
    setup: 'standard', setupNotes: '',
    bar: { pkg: '', wrist: null, start: '', after: 'cash', tabLimit: null },
    food: { kind: '', pizza: [], sauce: '', salad: '', timing: 'split', tApps: '', tMains: '', tAll: '', trays: {} },
    allergy: '', allergyCount: null, allergyText: '',
    diet: [],
    deco: '', cake: '', vendors: '', av: '',
    notes: '',
    lateChangeAt: '',
  };
}

// Reads what the client sent and returns { core, a } or { error }. `row` is the
// stored event when the client is changing one that already exists. Once staff
// have confirmed an event, the date, space and times are fixed (call us to
// change them), so the stored ones are kept whatever is sent.
function parseSubmission(b, row, today) {
  today = today || chicagoToday();
  const locked = !!(row && row.status === 'confirmed');

  const name = cleanLine(b.name, 80);
  if (name.length < 2 || /https?:\/\/|www\./i.test(name)) return { error: 'Please enter your full name.' };
  const email = cleanLine(b.email, 120);
  if (!EMAIL_RE.test(email)) return { error: 'Please enter a valid email address.' };
  const phone = cleanLine(b.phone, 30);
  if (digits(phone).length < 7 || digits(phone).length > 15) return { error: 'Please enter a phone number we can reach you at.' };
  const dayPhone = cleanLine(b.dayPhone, 30);
  if (dayPhone && (digits(dayPhone).length < 7 || digits(dayPhone).length > 15)) return { error: 'The day-of contact phone number does not look right.' };
  const celebrate = cleanLine(b.celebrate, 60);
  if (EVENT_TYPES.indexOf(celebrate) < 0) return { error: 'Please choose what you are celebrating.' };

  let date; let start; let end; let space;
  if (locked) {
    date = row.event_date; start = row.start_time; end = row.end_time; space = row.space;
  } else {
    date = cleanLine(b.date, 10);
    if (!validYmd(date)) return { error: 'Please choose your event date.' };
    if (date <= today) return { error: 'Please choose a date after today. For something sooner, call us at ' + VENUE.phone + '.' };
    if (date > addDays(today, 800)) return { error: 'That date is too far ahead. Please call us at ' + VENUE.phone + '.' };
    start = cleanLine(b.start, 5);
    end = cleanLine(b.end, 5);
    if (!timeOk(start) || !timeOk(end)) return { error: 'Please choose when your event starts and ends.' };
    if (start === end) return { error: 'The event start and end times cannot be the same.' };
    if (durationMins(start, end) > 16 * 60) return { error: 'An event can run at most 16 hours. Please call us for longer.' };
    space = cleanLine(b.space, 80);
    if (SPACE_CHOICES.indexOf(space) < 0) return { error: 'Please choose a space.' };
  }
  const dur = durationMins(start, end);
  const inWindow = (t) => timeOk(t) && relMins(t, start) <= dur;

  const count = toInt(b.count, 1, 1000);
  if (count == null || Number.isNaN(count)) return { error: 'Please tell us how many guests are coming.' };
  const countFinal = b.countFinal === true || b.countFinal === 'on' || b.countFinal === 'true';

  const setup = pick(b.setup, ['standard', 'custom']) || 'standard';
  const setupNotes = cleanText(b.setupNotes, 1000);

  // Drinks
  const barPkg = pick(b.barPkg, BAR_PACKAGES.map((p) => p.id));
  let wrist = null; let barStart = '';
  if (barPkg) {
    wrist = toInt(b.wrist, 0, 1000);
    if (Number.isNaN(wrist)) return { error: 'Please check the number of wristbands.' };
    barStart = cleanLine(b.barStart, 5);
    if (barStart && !inWindow(barStart)) return { error: 'The open bar has to start during your event.' };
  }
  const after = pick(b.after, ['cash', 'tab']) || 'cash';
  let tabLimit = null;
  if (after === 'tab') {
    tabLimit = toInt(b.tabLimit, 0, 100000);
    if (Number.isNaN(tabLimit)) return { error: 'Please check the spending limit for the tab.' };
  }

  // Food
  const kind = pick(b.foodKind, ['buffet', 'alc', 'none', 'tbd']);
  if (!kind) return { error: 'Please tell us about food: pick the buffet, trays, no food, or "not decided yet".' };
  const food = { kind, pizza: [], sauce: '', salad: '', timing: 'split', tApps: '', tMains: '', tAll: '', trays: {} };
  const timeField = (key) => {
    const v = cleanLine(b[key], 5);
    if (!v) return '';
    if (!inWindow(v)) return null;
    return v;
  };
  if (kind === 'buffet') {
    const pz = Array.isArray(b.pizza) ? b.pizza.filter((p) => PIZZAS.indexOf(p) > -1) : [];
    food.pizza = pz.filter((p, i) => pz.indexOf(p) === i);
    if (food.pizza.length > MAX_PIZZAS) return { error: 'Three pizzas is the most we can fit on the buffet.' };
    food.sauce = pick(b.sauce, SAUCES);
    food.salad = pick(b.salad, BUFFET_SALADS);
    food.timing = pick(b.timing, ['split', 'all']) || 'split';
    for (const key of ['tApps', 'tMains', 'tAll']) {
      const v = timeField(key);
      if (v === null) return { error: 'The food times have to fall during your event.' };
      food[key] = v;
    }
  } else if (kind === 'alc') {
    const t = b.trays && typeof b.trays === 'object' && !Array.isArray(b.trays) ? b.trays : {};
    for (const tray of TRAYS) {
      const q = toInt(t[tray.id], 0, 30);
      if (Number.isNaN(q)) return { error: 'Please check the tray quantities.' };
      if (q) food.trays[tray.id] = q;
    }
    if (!Object.keys(food.trays).length) return { error: 'Please choose at least one tray, or pick "Not decided yet".' };
    food.sauce = pick(b.traySauce, SAUCES);
    food.salad = pick(b.traySalad, TRAY_SALADS);
    const v = timeField('tTrays');
    if (v === null) return { error: 'The tray time has to fall during your event.' };
    food.tAll = v;
  }

  // Allergies
  const allergy = pick(b.allergy, ['yes', 'no']);
  if (!allergy) return { error: 'Please tell us whether anyone has an allergy (this one matters for the kitchen).' };
  let allergyCount = null; let allergyText = '';
  if (allergy === 'yes') {
    allergyCount = toInt(b.allergyCount, 1, 1000);
    if (Number.isNaN(allergyCount)) return { error: 'Please check the number of guests with allergies.' };
    allergyText = cleanText(b.allergyText, 1000);
    if (allergyText.length < 3) return { error: 'Please tell us which allergies, so the kitchen and bar can plan.' };
  }
  const diet = (Array.isArray(b.diet) ? b.diet : []).filter((d, i, arr) => DIETS.indexOf(d) > -1 && arr.indexOf(d) === i);

  if (locked && row.guests && count < row.guests && today > addDays(date, -FINAL_COUNT_DAYS)) {
    return { error: `The final-count deadline has passed, so the guest count can only go up now. Please call us at ${VENUE.phone} to lower it.` };
  }

  const a = {
    setup, setupNotes,
    bar: { pkg: barPkg, wrist, start: barStart, after, tabLimit },
    food, allergy, allergyCount, allergyText, diet,
    deco: cleanText(b.deco, 600), cake: cleanText(b.cake, 600), vendors: cleanText(b.vendors, 600), av: cleanText(b.av, 600),
    notes: cleanText(b.notes, 1500),
    lateChangeAt: '',
  };
  return {
    core: {
      name, company: cleanLine(b.company, 100), phone, email,
      dayName: cleanLine(b.dayName, 100), dayPhone,
      date, start, end, space, celebrate, honoree: cleanLine(b.honoree, 120), count, countFinal,
    },
    a,
  };
}

// -------------------------------------------------------------- derived data

// Open bar window in absolute minutes since midnight: { pkg, s, e, capped }.
function barWindow(ev) {
  const p = BAR_BY_ID[ev.a.bar.pkg];
  if (!p) return null;
  const s = ev.a.bar.start || ev.start;
  const rel = relMins(s, ev.start);
  const dur = durationMins(ev.start, ev.end);
  const eRel = Math.min(rel + p.hours * 60, dur);
  return { pkg: p, s: t2m(ev.start) + rel, e: t2m(ev.start) + eRel, capped: rel + p.hours * 60 > dur };
}

function wristbands(ev) {
  return ev.a.bar.pkg ? (ev.a.bar.wrist != null ? ev.a.bar.wrist : ev.count) : 0;
}

// The lines a staff estimate is built from: [label, qty, unit price, kind].
function estimateLines(ev) {
  const lines = [];
  const f = ev.a.food;
  if (f.kind === 'buffet') lines.push([BUFFET.label, ev.count, BUFFET.price, 'food']);
  if (f.kind === 'alc') {
    for (const tray of TRAYS) if (f.trays[tray.id]) lines.push([tray.label, f.trays[tray.id], tray.price, 'alc']);
  }
  const p = BAR_BY_ID[ev.a.bar.pkg];
  if (p) lines.push([`${p.name} (per wristband)`, wristbands(ev), p.price, 'bev']);
  return lines;
}

function computeTotals(ev) {
  const lines = estimateLines(ev);
  const est = r2(lines.reduce((n, l) => n + l[1] * l[2], 0));
  const min = r2(ev.min || 0);
  const base = Math.max(est, min);
  const deposit = r2(base * DEPOSIT_RATE);
  return { lines, est, min, base, deposit, depositReceived: r2(ev.depAmount || 0), service: r2(base * SERVICE_RATE) };
}

function foodLines(ev) {
  const f = ev.a.food;
  if (f.kind === 'buffet') {
    return [`Classic Buffet for ${ev.count} guests`,
      `Pizzas: ${f.pizza.length ? f.pizza.join(', ') : 'not chosen yet'}`,
      `Wing sauce: ${f.sauce || 'not chosen yet'}`,
      `Salad: ${f.salad || 'not chosen yet'}`];
  }
  if (f.kind === 'alc') {
    const out = TRAYS.filter((t) => f.trays[t.id]).map((t) => `${f.trays[t.id]} x ${t.label}`);
    if (f.sauce) out.push(`Wing sauce: ${f.sauce}`);
    if (f.salad) out.push(`Salad: ${f.salad}`);
    return out;
  }
  if (f.kind === 'none') return ['No food ordered'];
  return ['Food not decided yet'];
}

function afterText(ev) {
  return ev.a.bar.after === 'tab'
    ? `One tab for the host on one card${ev.a.bar.tabLimit ? `, limit ${fmtMoney(ev.a.bar.tabLimit)}` : ', no limit given'}.`
    : 'Cash bar: guests pay on their own tabs.';
}

function barLine(ev) {
  const w = barWindow(ev);
  if (!w) return `No bar package. ${afterText(ev)}`;
  return `${w.pkg.name} (${w.pkg.blurb}), ${wristbands(ev)} wristbands. Open bar ${fmtMin(w.s)} to ${fmtMin(w.e)}, the same for every guest. After it ends: ${afterText(ev)}`;
}

function setupLine(ev) {
  return (ev.a.setup === 'standard' ? `Standard: eight 4-top tables (seats ${STANDARD_SEATS}).` : 'Custom setup requested.') + (ev.a.setupNotes ? ' ' + ev.a.setupNotes : '');
}

function allergyLine(ev) {
  if (ev.a.allergy === 'yes') return `${ev.a.allergyCount || '?'} guest${ev.a.allergyCount === 1 ? '' : 's'}: ${ev.a.allergyText}`;
  return ev.a.allergy === 'no' ? 'None' : 'Not answered';
}

// The run of show, as [minutes since midnight | null, title, detail] sorted by
// time (rows with no time chosen yet go last).
function runOfShow(ev) {
  const s0 = t2m(ev.start);
  const rows = [[s0 - 30, 'Setup begins', 'Room set to the table plan']];
  rows.push([s0, 'Event starts', 'Guests arrive']);
  const w = barWindow(ev);
  const f = ev.a.food;
  const at = (t) => (t ? s0 + relMins(t, ev.start) : null);
  if (w) rows.push([w.s, 'Open bar starts', `${w.pkg.name}, ${wristbands(ev)} wristbands`]);
  else rows.push([s0, 'Bar', ev.a.bar.after === 'tab' ? 'Everything on the host\'s one tab' + (ev.a.bar.tabLimit ? ` (limit ${fmtMoney(ev.a.bar.tabLimit)})` : '') : 'Cash bar: guests pay on their own tabs']);
  if (f.kind === 'buffet') {
    const pz = f.pizza.length ? f.pizza.join(', ') : 'varieties not chosen';
    const ws = f.sauce || 'sauce not chosen';
    const sl = f.salad || 'salad not chosen';
    if (f.timing === 'split') {
      rows.push([at(f.tApps), 'Appetizers out', `Wings (${ws}), fries, hummus with veggies`]);
      rows.push([at(f.tMains), 'Mains out', `Pizza (${pz}), ${sl} salad`]);
    } else rows.push([at(f.tAll), 'Buffet opens', `Wings (${ws}), fries, hummus, pizza (${pz}), ${sl} salad`]);
  } else if (f.kind === 'alc') {
    rows.push([at(f.tAll), 'Trays out', foodLines(ev).join('; ')]);
  }
  if (w && w.e < s0 + durationMins(ev.start, ev.end)) rows.push([w.e, 'Open bar ends', afterText(ev)]);
  else if (w) rows.push([w.e, 'Open bar ends', 'Event ends at the same time']);
  rows.push([s0 + durationMins(ev.start, ev.end), 'Event ends', 'Decorations and belongings out by now']);
  const timed = rows.filter((r) => r[0] != null).sort((x, y) => x[0] - y[0]);
  return timed.concat(rows.filter((r) => r[0] == null));
}

// Things staff should look at before the night.
function flagsFor(ev, today) {
  today = today || chicagoToday();
  const flags = [];
  const deadline = addDays(ev.date, -FINAL_COUNT_DAYS);
  if (ev.status === 'new') flags.push('Date not confirmed: the deposit has not been received. Confirm it on the Events page when it is paid.');
  if (!ev.countFinal) flags.push(`The client has not marked the guest count as final (${ev.count} so far). Final count is due ${fmtDateShort(deadline)}.`);
  if (ev.count > STANDARD_SEATS && ev.a.setup === 'standard') flags.push(`${ev.count} guests is more than the ${STANDARD_SEATS} seats in the standard setup. Confirm tables with the client.`);
  const w = barWindow(ev);
  if (w && wristbands(ev) !== ev.count) flags.push(`${wristbands(ev)} wristbands for ${ev.count} guests. Check with the client.`);
  if (ev.a.food.kind === 'tbd') flags.push('Food is not decided yet.');
  if (ev.a.food.kind === 'buffet' && (!ev.a.food.pizza.length || !ev.a.food.sauce || !ev.a.food.salad)) flags.push('Buffet choices are not complete (pizzas, wing sauce or salad).');
  if (ev.a.cake) flags.push('Outside cake or food needs written approval from us.');
  if (ev.a.deco) flags.push('Decorations need our approval in advance.');
  if (ev.a.vendors) flags.push('Outside vendors need our approval in advance.');
  if (ev.a.lateChangeAt) flags.push(`Changed after the final-count deadline (${fmtStamp(ev.a.lateChangeAt)}). Read it again.`);
  if (ev.space === SPACE_CHOICES[SPACE_CHOICES.length - 1]) flags.push('The client has not chosen a space yet.');
  return flags;
}

// --------------------------------------------------------------------- pages

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,600;1,500;1,600&family=Outfit:wght@400;500;600&display=swap');
:root { --ivy:#1F3D2A; --ivy-deep:#16301F; --brass:#B8923D; --brass-deep:#7A5F27; --ink:#14140F; --ink-soft:#4A4A42; --ink-mute:#686860; --cream:#F5EFE3; --cream-warm:#EBE3D2; --cream-pure:#FBF7EE; --border:rgba(31,61,42,.18); --brick:#8C2F1B; --ok:#2E6B45; }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin:0; background:var(--cream); color:var(--ink); font:16px/1.6 'Outfit',-apple-system,'Segoe UI',Arial,sans-serif; }
.top { background:var(--ivy); color:var(--cream); padding:16px 24px; display:flex; align-items:center; gap:14px; }
.top img { height:40px; width:auto; display:block; }
.top span { font-family:'Cormorant Garamond',Georgia,serif; font-style:italic; font-size:22px; }
.sheet { max-width:800px; margin:28px auto 80px; padding:0 16px; }
.notice { border:1px solid var(--border); border-left:3px solid var(--brass); background:var(--cream-pure); border-radius:2px; padding:14px 18px; margin:0 0 20px; font-size:15px; }
.notice.ok { border-left-color:var(--ok); }
.notice.bad { border-left-color:var(--brick); }
.notice strong { color:var(--ivy); }
.doc { background:var(--cream-pure); border:1px solid var(--border); border-radius:4px; padding:48px 52px; }
.eyebrow { display:block; font-size:11px; letter-spacing:.14em; text-transform:uppercase; color:var(--brass-deep); font-weight:600; margin-bottom:6px; }
h1 { font-family:'Cormorant Garamond',Georgia,serif; font-style:italic; font-weight:600; font-size:40px; line-height:1.1; color:var(--ivy); margin:0 0 14px; }
.lede { color:var(--ink-soft); margin:0 0 8px; }
h2 { font-family:'Cormorant Garamond',Georgia,serif; font-style:italic; font-weight:600; font-size:26px; color:var(--ivy); margin:38px 0 10px; padding-bottom:6px; border-bottom:1px solid var(--border); display:flex; gap:10px; align-items:baseline; break-after:avoid; }
h2 .n { font-family:'Outfit',sans-serif; font-style:normal; font-size:13px; font-weight:600; color:var(--brass-deep); min-width:22px; }
p { margin:0 0 12px; }
ul { margin:0 0 12px; padding-left:20px; }
li { margin:0 0 6px; }
.facts { width:100%; border-collapse:collapse; }
.facts th { text-align:left; vertical-align:top; width:36%; padding:7px 16px 7px 0; font-size:12px; letter-spacing:.06em; text-transform:uppercase; color:var(--brass-deep); font-weight:600; }
.facts td { padding:7px 0; border-bottom:1px solid var(--border); }
.facts tr:last-child td, .facts tr:last-child th { border-bottom:0; }
.facts .sub { display:block; font-size:12px; color:var(--ink-mute); }
.tbl { width:100%; border-collapse:collapse; margin:0 0 14px; font-variant-numeric:tabular-nums; }
.tbl th { text-align:left; font-size:11px; letter-spacing:.06em; text-transform:uppercase; color:var(--brass-deep); font-weight:600; padding:6px 8px; border-bottom:1px solid var(--border); }
.tbl td { padding:7px 8px; border-bottom:1px solid var(--border); vertical-align:top; }
.tbl .r { text-align:right; white-space:nowrap; }
.callout { background:var(--cream); border:1px solid var(--border); border-radius:2px; padding:12px 16px; margin:0 0 14px; }
.grid2 { display:grid; grid-template-columns:1fr 1fr; gap:14px 18px; margin-bottom:18px; }
.check { display:flex; gap:10px; align-items:flex-start; margin:0 0 10px; font-size:14px; line-height:1.5; }
.check input { margin-top:4px; width:18px; height:18px; flex:none; accent-color:var(--ivy); }
.btn { display:inline-block; width:100%; margin-top:8px; padding:15px 20px; font:600 15px 'Outfit',sans-serif; letter-spacing:.04em; color:var(--cream); background:var(--ivy); border:0; border-radius:2px; cursor:pointer; text-align:center; text-decoration:none; }
.btn:hover { background:var(--ivy-deep); }
.btn[disabled] { opacity:.6; cursor:default; }
.btn.ghost { width:auto; background:transparent; color:var(--ivy); border:1px solid var(--ivy); padding:10px 18px; }
.err { color:var(--brick); font-size:14px; margin:8px 0 0; }
.fine { font-size:13px; color:var(--ink-mute); margin:12px 0 0; }
.foot { text-align:center; font-size:13px; color:var(--ink-mute); margin-top:24px; }
.status { max-width:520px; margin:12vh auto; padding:0 20px; text-align:center; }
.status h1 { font-size:34px; }
.ws label.f { display:block; font-size:11px; letter-spacing:.07em; text-transform:uppercase; color:var(--ivy); font-weight:600; margin:0 0 14px; }
.ws .opt { font-weight:400; text-transform:none; letter-spacing:0; color:var(--ink-mute); }
.ws input[type=text], .ws input[type=email], .ws input[type=tel], .ws input[type=date], .ws input[type=number], .ws select, .ws textarea { display:block; width:100%; margin-top:5px; padding:11px 12px; font:inherit; font-size:16px; color:var(--ink); background:#fff; border:1px solid var(--border); border-radius:2px; }
.ws textarea { min-height:84px; resize:vertical; }
.ws input:focus, .ws select:focus, .ws textarea:focus { outline:2px solid var(--ivy); outline-offset:1px; }
.ws .grid2 { margin-bottom:4px; }
.hp { position:absolute; left:-5000px; width:1px; height:1px; overflow:hidden; }
.choice { display:flex; gap:12px; align-items:flex-start; padding:12px 14px; border:1px solid var(--border); border-radius:2px; background:#fff; margin:0 0 8px; cursor:pointer; }
.choice input { margin-top:4px; width:18px; height:18px; accent-color:var(--ivy); flex:none; }
.choice.on { border-color:var(--ivy); box-shadow:inset 0 0 0 1px var(--ivy); }
.choice strong { display:block; color:var(--ivy); font-weight:600; }
.choice small { display:block; color:var(--ink-mute); font-size:13px; line-height:1.45; }
.ws .check span { font-size:15px; }
.checks3 { display:grid; grid-template-columns:repeat(auto-fill,minmax(170px,1fr)); gap:2px 16px; margin:0 0 6px; }
.group-h { font-size:11px; letter-spacing:.07em; text-transform:uppercase; color:var(--ivy); font-weight:600; margin:16px 0 8px; }
.barwin { border:1px solid var(--border); border-left:3px solid var(--brass); background:var(--cream); border-radius:2px; padding:14px 18px; margin:0 0 16px; }
.barwin .k { font-size:11px; letter-spacing:.1em; text-transform:uppercase; color:var(--brass-deep); font-weight:600; }
.barwin .v { font-family:'Cormorant Garamond',Georgia,serif; font-style:italic; font-weight:600; font-size:34px; line-height:1.15; color:var(--ivy); }
.barwin .s { font-size:13px; color:var(--ink-soft); margin-top:4px; }
.tables { display:flex; gap:22px; align-items:center; flex-wrap:wrap; margin:0 0 14px; }
.tables svg { width:290px; max-width:100%; height:auto; flex:none; }
.tables p { margin:0; flex:1 1 220px; font-size:14px; color:var(--ink-soft); }
.warn { color:var(--brick); font-size:14px; margin:0 0 12px; }
.warn.ok { color:var(--ok); }
.sub-indent { margin:0 0 10px 30px; }
.trays { display:grid; grid-template-columns:1fr 84px; gap:6px 14px; align-items:center; margin:0 0 12px; }
.trays select { margin:0; padding:8px 10px; }
details.extras { border:1px solid var(--border); border-radius:2px; background:#fff; padding:2px 16px; margin:0 0 14px; }
details.extras summary { cursor:pointer; padding:12px 0; font-weight:600; color:var(--ivy); }
details.extras[open] summary { border-bottom:1px solid var(--border); margin-bottom:14px; }
.stafftop { display:grid; grid-template-columns:1fr; gap:10px; margin:0 0 6px; }
.alert { border:1px solid var(--brick); border-left:5px solid var(--brick); background:#FAEDE8; border-radius:2px; padding:12px 16px; }
.alert .k { font-size:11px; letter-spacing:.1em; text-transform:uppercase; color:var(--brick); font-weight:600; }
.alert p { margin:4px 0 0; }
.flag { border:1px solid var(--border); border-left:3px solid var(--brass); background:var(--cream-pure); border-radius:2px; padding:9px 14px; font-size:14px; }
.tbl.ros td:first-child { white-space:nowrap; font-weight:600; color:var(--ivy); width:92px; }
.tbl.ros td.miss { color:var(--ink-mute); font-style:italic; }
.small { font-size:13px; color:var(--ink-mute); }
.sheet.wide { max-width:860px; }
.es-actions { display:flex; gap:10px; margin:0 0 16px; flex-wrap:wrap; }
.es-actions a, .es-actions button { font:600 13px 'Outfit',sans-serif; padding:9px 16px; border-radius:2px; border:1px solid var(--ivy); background:var(--ivy); color:var(--cream); cursor:pointer; text-decoration:none; }
.es-actions a { background:transparent; color:var(--ivy); }
.es h1 { font-size:34px; margin:0 0 4px; }
.es h2 { font-size:22px; margin:26px 0 8px; }
.es .lede { margin:0 0 14px; }
.pill { display:inline-block; padding:2px 10px; border-radius:2px; font-size:12px; font-weight:600; background:#F3E6BF; color:#6B5316; }
.pill.confirmed { background:#DCEBDD; color:#1F5A34; }
.pill.cancelled { background:#E7E5E0; color:#555; }
.checks { list-style:none; padding:0; margin:0; columns:2; column-gap:28px; }
.checks li { margin:0 0 8px; break-inside:avoid; }
.box { display:inline-block; width:14px; height:14px; border:1.5px solid #14140F; margin-right:9px; vertical-align:-2px; }
.blank { display:inline-block; min-width:90px; border-bottom:1px solid #14140F; }
.adm { max-width:1100px; }
.adm h1 { font-size:34px; }
.chips { display:flex; gap:8px; flex-wrap:wrap; margin:0 0 14px; }
.chips button { font:600 13px 'Outfit',sans-serif; padding:7px 14px; border-radius:2px; border:1px solid var(--ivy); background:transparent; color:var(--ivy); cursor:pointer; }
.chips button.on { background:var(--ivy); color:var(--cream); }
.adm input[type=search], .adm input[type=text], .adm input[type=number], .adm input[type=date], .adm select, .adm textarea { font:inherit; font-size:14px; padding:8px 10px; border:1px solid var(--border); border-radius:2px; background:#fff; }
.adm .tablewrap { overflow-x:auto; }
.adm table.list { width:100%; min-width:760px; border-collapse:collapse; background:var(--cream-pure); border:1px solid var(--border); }
.adm table.list th { text-align:left; font-size:11px; letter-spacing:.06em; text-transform:uppercase; color:var(--brass-deep); padding:9px 10px; border-bottom:1px solid var(--border); }
.adm table.list td { padding:10px; border-bottom:1px solid var(--border); vertical-align:top; font-size:14px; }
.adm .acts { display:flex; gap:6px; flex-wrap:wrap; }
.adm .acts a, .adm .acts button { font:600 12px 'Outfit',sans-serif; padding:6px 10px; border-radius:2px; border:1px solid var(--ivy); background:transparent; color:var(--ivy); cursor:pointer; text-decoration:none; }
.adm .acts .go { background:var(--ivy); color:var(--cream); }
.adm .panel { background:var(--cream); border:1px solid var(--border); border-radius:2px; padding:14px 16px; margin:8px 0 0; display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:10px 14px; }
.adm .panel label { font-size:11px; letter-spacing:.06em; text-transform:uppercase; color:var(--ivy); font-weight:600; display:block; }
.adm .panel label input, .adm .panel label select, .adm .panel label textarea { display:block; width:100%; margin-top:4px; font-weight:400; text-transform:none; letter-spacing:0; }
.adm .panel .wide { grid-column:1 / -1; }
.adm .msg { font-size:14px; margin:6px 0 0; }
@media (max-width:640px) {
  .doc { padding:28px 20px; }
  h1 { font-size:32px; }
  .facts th, .facts td { display:block; width:auto; }
  .facts th { padding:8px 0 0; }
  .facts td { padding:2px 0 8px; }
  .grid2 { grid-template-columns:1fr; }
  .tbl.ros td:first-child { width:auto; }
}
@media print {
  body { background:#fff; font-size:13px; }
  .top { background:none; color:#000; border-bottom:1px solid #000; padding:8px 0; }
  .top img { display:none; }
  .top span { color:#000; }
  .sheet { margin:12px auto; max-width:none; padding:0; }
  .doc { border:0; padding:0; background:#fff; }
  .noprint, .es-actions { display:none !important; }
  h2 { margin-top:24px; }
  .facts tr, .callout, .alert, .flag { break-inside:avoid; }
}
`;

function shell({ title, body, script, label }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<header class="top"><img src="${esc(VENUE.logo)}" alt="${esc(VENUE.name)}"><span>${esc(label || 'Private Event Worksheet')}</span></header>
<main class="sheet${label === 'Events' ? ' wide' : ''}">
${body}
<p class="foot">${esc(VENUE.name)} &middot; ${esc(VENUE.address)} &middot; ${esc(VENUE.phone)}</p>
</main>
${script ? `<script>${script}</script>` : ''}
</body>
</html>`;
}

function statusPage(heading, message) {
  return shell({ title: heading, body: `<div class="status"><span class="eyebrow">Private Events</span><h1>${esc(heading)}</h1><p>${message}</p></div>` });
}

function factRow(label, value, sub) {
  if (value == null || value === '') return '';
  return `<tr><th>${label}</th><td>${value}${sub ? `<span class="sub">${sub}</span>` : ''}</td></tr>`;
}

// ------------------------------------------------------------ client worksheet

const TIME_GRID = [];
for (let m = 10 * 60; m <= 26 * 60; m += 15) TIME_GRID.push(m2t(m));

const optHtml = (value, label, cur) => `<option value="${esc(value)}"${value === cur ? ' selected' : ''}>${esc(label)}</option>`;
const radioHtml = (name, val, title, small, cur) => `<label class="choice${cur === val ? ' on' : ''}"><input type="radio" name="${esc(name)}" value="${esc(val)}"${cur === val ? ' checked' : ''}><span><strong>${title}</strong>${small ? `<small>${small}</small>` : ''}</span></label>`;
const checkHtml = (name, val, arr) => `<label class="check"><input type="checkbox" name="${esc(name)}" value="${esc(val)}"${arr.indexOf(val) > -1 ? ' checked' : ''}><span>${esc(val)}</span></label>`;
const radioPlain = (name, val, cur) => `<label class="check"><input type="radio" name="${esc(name)}" value="${esc(val)}"${cur === val ? ' checked' : ''}><span>${esc(val)}</span></label>`;

function tablesSvg() {
  let g = '';
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 4; c++) {
      const x = 30 + c * 76; const y = 34 + r * 70;
      g += `<rect x="${x}" y="${y}" width="34" height="24" rx="2" fill="#FBF7EE" stroke="#1F3D2A" stroke-width="1.5"/>`
        + [[x + 17, y - 9], [x + 17, y + 33], [x - 9, y + 12], [x + 43, y + 12]].map((p) => `<circle cx="${p[0]}" cy="${p[1]}" r="5" fill="#EBE3D2" stroke="#1F3D2A" stroke-width="1"/>`).join('');
    }
  }
  return `<svg viewBox="0 0 330 160" role="img" aria-label="Eight four-top tables in two rows of four">${g}</svg>`;
}

const WS_SCRIPT = `
(function () {
  var f = document.getElementById('wsform');
  if (!f) return;
  var S = window.__WS || {};
  var token = '';
  fetch('/api/form-token', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) { token = j.token || ''; }).catch(function () {});
  function all(sel, root) { return Array.prototype.slice.call((root || f).querySelectorAll(sel)); }
  function val(n) { var e = f.elements[n]; return e ? e.value : ''; }
  function radio(n) { var e = f.querySelector('input[name="' + n + '"]:checked'); return e ? e.value : ''; }
  function t2m(t) { var p = String(t || '').split(':'); return p.length === 2 ? (+p[0]) * 60 + (+p[1]) : NaN; }
  function hhmm(m) { m = ((m % 1440) + 1440) % 1440; return ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2); }
  function fmt(m) { m = ((m % 1440) + 1440) % 1440; var h = Math.floor(m / 60), mm = m % 60, ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return h + ':' + ('0' + mm).slice(-2) + ' ' + ap; }
  function show(id, on) { var e = document.getElementById(id); if (e) e.hidden = !on; }
  function windowTimes() {
    var s = t2m(val('start')), e = t2m(val('end'));
    if (isNaN(s) || isNaN(e) || s === e) return [];
    var dur = ((e - s) + 1440) % 1440, out = [];
    for (var m = 0; m <= dur; m += 15) out.push(s + m);
    return out;
  }
  function fillTimes() {
    var times = windowTimes();
    all('select.tsel').forEach(function (sel) {
      var cur = sel.value || sel.getAttribute('data-val') || '';
      var html = '<option value="">' + (sel.getAttribute('data-blank') || 'Choose a time') + '</option>';
      times.forEach(function (m) { html += '<option value="' + hhmm(m) + '"' + (hhmm(m) === cur ? ' selected' : '') + '>' + fmt(m) + '</option>'; });
      sel.innerHTML = html;
      sel.setAttribute('data-val', '');
    });
  }
  function update() {
    all('.choice').forEach(function (l) { l.classList.toggle('on', l.querySelector('input').checked); });
    var n = parseInt(val('count'), 10) || 0, hint = document.getElementById('seatHint');
    var std = radio('setup') !== 'custom';
    if (n > S.seats && std) { hint.hidden = false; hint.className = 'warn'; hint.textContent = 'With ' + n + ' guests, the standard setup (' + S.seats + ' seats) will be a little short. Choose "Something different" and tell us what you would like, and we will add tables or suggest a cocktail-style layout.'; }
    else if (n && std) { hint.hidden = false; hint.className = 'warn ok'; hint.textContent = 'The standard setup seats ' + S.seats + ', so it fits ' + n + ' guests.'; }
    else hint.hidden = true;
    var pkg = val('barPkg'), opt = f.elements.barPkg.options[f.elements.barPkg.selectedIndex];
    show('barBox', !!pkg);
    if (pkg && opt) {
      var hrs = +opt.getAttribute('data-hours'), st = t2m(val('barStart') || val('start')), s0 = t2m(val('start')), e0 = t2m(val('end'));
      var w = document.getElementById('barWin');
      if (!isNaN(st) && !isNaN(s0) && !isNaN(e0)) {
        var rel = ((st - s0) + 1440) % 1440, dur = ((e0 - s0) + 1440) % 1440, endRel = Math.min(rel + hrs * 60, dur);
        w.textContent = fmt(s0 + rel) + ' to ' + fmt(s0 + endRel);
      } else w.textContent = 'Choose your event times first';
    }
    show('tabBox', radio('after') === 'tab');
    var kind = radio('foodKind');
    show('foodBuffet', kind === 'buffet'); show('foodAlc', kind === 'alc');
    show('tSplit', kind === 'buffet' && radio('timing') !== 'all'); show('tAllBox', kind === 'buffet' && radio('timing') === 'all');
    show('allergyBox', radio('allergy') === 'yes');
    var pz = all('input[name=pizza]:checked').length; show('pizzaWarn', pz > S.maxPizzas);
    var wings = 0, salad = 0;
    all('select[data-tray]').forEach(function (s) { var q = parseInt(s.value, 10) || 0; if (q && s.getAttribute('data-wings')) wings += q; if (q && s.getAttribute('data-salad')) salad += q; });
    show('traySauceBox', wings > 0); show('traySaladBox', salad > 0);
  }
  f.addEventListener('input', update);
  f.addEventListener('change', function (e) {
    if (e.target.name === 'pizza' && all('input[name=pizza]:checked').length > S.maxPizzas) e.target.checked = false;
    if (e.target.id === 'start' || e.target.id === 'end') fillTimes();
    update();
  });
  function collect() {
    var d = { trays: {}, pizza: [], diet: [] };
    all('input, select, textarea').forEach(function (el) {
      var n = el.name; if (!n) return;
      if (el.type === 'checkbox') {
        if (n === 'pizza' || n === 'diet') { if (el.checked) d[n].push(el.value); }
        else d[n] = el.checked;
      } else if (el.type === 'radio') { if (el.checked) d[n] = el.value; }
      else if (n.indexOf('tray_') === 0) { d.trays[n.slice(5)] = el.value; }
      else d[n] = el.value;
    });
    return d;
  }
  var busy = false, errEl = document.getElementById('wsErr'), btn = document.getElementById('sendBtn');
  function fail(msg) { errEl.textContent = msg; errEl.hidden = false; errEl.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  f.addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy) return;
    errEl.hidden = true;
    var d = collect();
    if (S.id) d.id = S.id;
    d.form_token = token;
    busy = true; btn.disabled = true; btn.textContent = 'Sending...';
    fetch('/api/event-details', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (x.ok && x.j.ok) {
          var t = document.getElementById('thanks');
          t.hidden = false;
          var link = document.getElementById('thanksLink');
          if (link && x.j.editUrl) { link.href = x.j.editUrl; link.textContent = x.j.editUrl; document.getElementById('thanksLinkWrap').hidden = false; }
          if (!S.id && x.j.id) S.id = x.j.id;
          window.scrollTo({ top: 0, behavior: 'smooth' });
          btn.textContent = 'Send my changes';
        } else {
          fail(x.j.error || 'Something went wrong. Please try again, or call us at ' + S.phone + '.');
          btn.textContent = S.id ? 'Send my changes' : 'Send my event details';
          if (x.j.refresh) { fetch('/api/form-token', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) { token = j.token || ''; }); }
        }
      })
      .catch(function () { fail('We could not reach the server. Please try again, or call us at ' + S.phone + '.'); btn.textContent = S.id ? 'Send my changes' : 'Send my event details'; })
      .then(function () {
        busy = false; btn.disabled = false;
        fetch('/api/form-token', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) { token = j.token || ''; }).catch(function () {});
      });
  });
  fillTimes(); update();
})();
`;

function blankEvent() {
  return { id: '', status: 'new', name: '', company: '', phone: '', email: '', dayName: '', dayPhone: '', date: '', start: '', end: '', space: '', celebrate: 'Birthday', honoree: '', count: '', countFinal: false, a: blankAnswers() };
}

// The worksheet form. `ev` is null for a new one. Once an event is confirmed the
// date, space and times are shown as fixed facts.
function worksheetHtml(ev, opts) {
  opts = opts || {};
  const isNew = !ev;
  const e = ev || blankEvent();
  const a = e.a;
  const locked = !isNew && e.status === 'confirmed';
  const today = chicagoToday();
  const deadlineYmd = !isNew ? addDays(e.date, -FINAL_COUNT_DAYS) : '';
  const first = e.name ? e.name.split(' ')[0] : '';
  const barOpts = optHtml('', 'No bar package (drinks are bought at the bar)', a.bar.pkg)
    + BAR_PACKAGES.map((p) => `<option value="${p.id}" data-hours="${p.hours}"${p.id === a.bar.pkg ? ' selected' : ''}>${esc(p.name)}: ${esc(p.blurb)}</option>`).join('');
  const typeOpts = EVENT_TYPES.map((t) => optHtml(t, t, e.celebrate)).join('');
  const spaceOpts = '<option value="">Choose a space</option>' + SPACE_CHOICES.map((s) => optHtml(s, s, e.space)).join('');
  const gridOpts = (cur) => '<option value="">Choose a time</option>' + TIME_GRID.map((t) => optHtml(t, fmtTime(t), cur)).join('');
  const tsel = (name, cur, blank) => `<select name="${name}" class="tsel" data-val="${esc(cur)}"${blank ? ` data-blank="${esc(blank)}"` : ''}></select>`;
  const f = a.food;

  let notice;
  if (isNew) {
    notice = '<div class="notice"><strong>Your private event, in one page.</strong> Fill this in once you have talked dates and packages with our events team. It takes about ten minutes. We email you a copy and a private link, so you can come back and change anything until the day before your event.</div>';
  } else if (e.status === 'cancelled') {
    notice = '<div class="notice bad"><strong>This event was cancelled.</strong> If that is a mistake, please call us at ' + esc(VENUE.phone) + '.</div>';
  } else if (e.status === 'confirmed') {
    notice = `<div class="notice ok"><strong>Your date is confirmed.</strong> Please send your final details by <strong>${esc(fmtDate(deadlineYmd))}</strong>. Until the day before your event you can come back to this link and change them${today > deadlineYmd ? '. The final-count deadline has passed, so the guest count can only go up now.' : '.'}</div>`;
  } else {
    notice = `<div class="notice"><strong>We have your details.</strong> Your date is confirmed once we receive your 20% deposit (we email a secure invoice). You can change anything below until the day before your event.</div>`;
  }

  const thanks = `<div id="thanks" class="notice ok noprint" hidden><strong>Thank you. Your details are in.</strong> We emailed a copy to you and to our events team. You can come back and change anything until the day before your event.<span id="thanksLinkWrap" hidden><br>Your private link, keep it: <a id="thanksLink" href="#"></a></span></div>`;

  const coreHtml = locked
    ? `<table class="facts">
        ${factRow('Date', esc(fmtDate(e.date)))}
        ${factRow('Space', esc(e.space))}
        ${factRow('Event starts', esc(fmtTime(e.start)), 'Setup begins 30 minutes earlier')}
        ${factRow('Event ends', esc(fmtTime(e.end)))}
      </table>
      <p class="fine">Need to change the date, space or times? Call ${esc(VENUE.phone)} or email ${esc(VENUE.eventsEmail)} and we will update it.</p>
      <input type="hidden" name="start" id="start" value="${esc(e.start)}"><input type="hidden" name="end" id="end" value="${esc(e.end)}">`
    : `<div class="grid2">
        <label class="f">Event date<input type="date" name="date" value="${esc(e.date)}" min="${esc(addDays(today, 1))}" required></label>
        <label class="f">Space<select name="space">${spaceOpts}</select></label>
        <label class="f">Event starts<select name="start" id="start">${gridOpts(e.start)}</select></label>
        <label class="f">Event ends<select name="end" id="end">${gridOpts(e.end)}</select></label>
      </div>
      <p class="fine" style="margin-top:-6px">A 30-minute setup window comes right before your start time. Your event has to end at your end time, and decorations and belongings are out by then.</p>`;

  const barBlock = `
    <label class="f">Open bar package <span class="opt">(optional)</span><select name="barPkg" id="barPkg">${barOpts}</select></label>
    <div id="barBox" hidden>
      <div class="grid2">
        <label class="f">Open bar starts at <span class="opt">(the same for every guest)</span>${tsel('barStart', a.bar.start, 'Same as event start')}</label>
        <label class="f">Wristbands needed <span class="opt">(everyone who will drink at the open bar; they cannot be shared)</span><input type="number" name="wrist" min="0" max="1000" inputmode="numeric" placeholder="${esc(e.count || 'Your guest count')}" value="${esc(a.bar.wrist == null ? '' : a.bar.wrist)}"></label>
      </div>
      <div class="barwin"><div class="k">Open bar window</div><div class="v" id="barWin"></div>
        <div class="s">The bar runs for the hours in your package and does not pause if guests arrive late. Shots are not part of any package.</div></div>
    </div>
    <div class="group-h">When the open bar ends, or if you have no package</div>
    ${radioHtml('after', 'cash', 'Cash bar', 'Guests pay for their own drinks on their own tabs.', a.bar.after)}
    ${radioHtml('after', 'tab', 'One tab for the host', 'All drinks go on one tab on your card, settled at the end of the night with your final bill.', a.bar.after)}
    <div class="sub-indent" id="tabBox" hidden><label class="f">Spending limit for the tab <span class="opt">(optional)</span><input type="number" name="tabLimit" min="0" max="100000" step="50" inputmode="numeric" placeholder="For example 500" value="${esc(a.bar.tabLimit == null ? '' : a.bar.tabLimit)}"></label></div>`;

  const trayRows = TRAYS.map((t) => `<label for="tray_${t.id}">${esc(t.label)}</label><select id="tray_${t.id}" name="tray_${t.id}" data-tray="1"${t.wings ? ' data-wings="1"' : ''}${t.salad ? ' data-salad="1"' : ''}>${Array.from({ length: 21 }, (_, i) => `<option value="${i}"${(f.trays[t.id] || 0) === i ? ' selected' : ''}>${i}</option>`).join('')}</select>`).join('');

  const foodBlock = `
    ${radioHtml('foodKind', 'buffet', 'Classic Buffet', 'A 2-hour buffet for the group: pizza, wings, fries, hummus with veggies and a salad.', f.kind)}
    ${radioHtml('foodKind', 'alc', 'A la carte trays', 'Trays of wings, tenders, fries, salad and quesadillas, in half or full trays.', f.kind)}
    ${radioHtml('foodKind', 'none', 'No food', 'Drinks only.', f.kind)}
    ${radioHtml('foodKind', 'tbd', 'Not decided yet', 'We will follow up with you before the final-count deadline.', f.kind)}

    <div id="foodBuffet" hidden>
      <div class="group-h">Pizzas <span class="opt" style="text-transform:none;letter-spacing:0;font-weight:400">(pick up to ${MAX_PIZZAS})</span></div>
      <div class="checks3">${PIZZAS.map((p) => checkHtml('pizza', p, f.pizza)).join('')}</div>
      <p class="warn" id="pizzaWarn" hidden>${MAX_PIZZAS === 3 ? 'Three' : MAX_PIZZAS} is the most we can fit on the buffet. Untick one to change it.</p>
      <div class="group-h">Wing sauce <span class="opt" style="text-transform:none;letter-spacing:0;font-weight:400">(one)</span></div>
      <div class="checks3">${SAUCES.map((s) => radioPlain('sauce', s, f.sauce)).join('')}</div>
      <div class="group-h">Salad</div>
      <div class="checks3">${BUFFET_SALADS.map((s) => radioPlain('salad', s, f.salad)).join('')}</div>
      <div class="group-h">When should the food come out?</div>
      ${radioHtml('timing', 'split', 'Appetizers first, then mains', 'Appetizers: wings, fries, hummus and veggies. Mains: pizza and salad.', f.timing)}
      ${radioHtml('timing', 'all', 'Everything at once', 'The whole buffet opens together.', f.timing)}
      <div class="grid2" id="tSplit"><label class="f">Appetizers at${tsel('tApps', f.tApps)}</label><label class="f">Mains at${tsel('tMains', f.tMains)}</label></div>
      <div class="grid2" id="tAllBox" hidden><label class="f">Buffet opens at${tsel('tAll', f.tAll)}</label></div>
    </div>

    <div id="foodAlc" hidden>
      <div class="group-h">How many of each?</div>
      <div class="trays">${trayRows}</div>
      <div id="traySauceBox" hidden><div class="group-h">Wing sauce <span class="opt" style="text-transform:none;letter-spacing:0;font-weight:400">(one)</span></div><div class="checks3">${SAUCES.map((s) => radioPlain('traySauce', s, f.sauce)).join('')}</div></div>
      <div id="traySaladBox" hidden><div class="group-h">Salad</div><div class="checks3">${TRAY_SALADS.map((s) => radioPlain('traySalad', s, f.salad)).join('')}</div></div>
      <div class="grid2"><label class="f">Trays come out at${tsel('tTrays', f.tAll)}</label></div>
    </div>`;

  const body = `
  ${notice}
  ${thanks}
  <form id="wsform" class="doc ws" autocomplete="off" novalidate>
    <span class="eyebrow">${isNew ? 'Private event worksheet' : 'Event details &middot; ' + esc(refOf(e.id))}</span>
    <h1>Your event details</h1>
    <p class="lede">${isNew ? 'Tell us how you would like your event to run.' : `${esc(first)}, tell us how you would like your ${esc(e.celebrate.toLowerCase())} to run.`} Skip anything you do not know yet. You can come back and finish it.</p>

    <h2><span class="n">1</span>About you</h2>
    <div class="grid2">
      <label class="f">Your name<input type="text" name="name" maxlength="80" autocomplete="name" value="${esc(e.name)}" required></label>
      <label class="f">Company or group <span class="opt">(optional)</span><input type="text" name="company" maxlength="100" value="${esc(e.company)}"></label>
      <label class="f">Phone<input type="tel" name="phone" maxlength="30" autocomplete="tel" value="${esc(e.phone)}" required></label>
      <label class="f">Email<input type="email" name="email" maxlength="120" autocomplete="email" value="${esc(e.email)}" required></label>
      <label class="f">Day-of contact <span class="opt">(if not you)</span><input type="text" name="dayName" maxlength="100" value="${esc(e.dayName)}"></label>
      <label class="f">Day-of phone <span class="opt">(optional)</span><input type="tel" name="dayPhone" maxlength="30" value="${esc(e.dayPhone)}"></label>
    </div>

    <h2><span class="n">2</span>Your celebration</h2>
    <div class="grid2">
      <label class="f">What are you celebrating?<select name="celebrate">${typeOpts}</select></label>
      <label class="f">Who is it for, or what should we know? <span class="opt">(optional)</span><input type="text" name="honoree" maxlength="120" placeholder="For example: Dana turns 40" value="${esc(e.honoree)}"></label>
    </div>

    <h2><span class="n">3</span>Date, time and space</h2>
    ${coreHtml}

    <h2><span class="n">4</span>Guests</h2>
    <label class="f">How many guests are coming?<input type="number" name="count" min="1" max="1000" inputmode="numeric" value="${esc(e.count)}" required></label>
    <label class="check"><input type="checkbox" name="countFinal"${e.countFinal ? ' checked' : ''}><span>This is my final guest count.</span></label>
    <p class="fine" style="margin-top:0">Your final count is due 7 days before the event. After that we can add guests if there is room, but the count cannot go down. Per-guest food is billed on the final count or actual attendance, whichever is greater.</p>

    <h2><span class="n">5</span>Tables and chairs</h2>
    <div class="tables">${tablesSvg()}<p><strong>Our standard setup is eight 4-top tables</strong> (seats ${STANDARD_SEATS}). Want something different? More tables, a head table, high-tops, open space for mingling or dancing? Tell us below.</p></div>
    ${radioHtml('setup', 'standard', 'Standard setup', 'Eight 4-top tables.', a.setup)}
    ${radioHtml('setup', 'custom', 'Something different', 'Describe it in the box below.', a.setup)}
    <p class="warn" id="seatHint" hidden></p>
    <label class="f">Setup requests <span class="opt">(optional)</span><textarea name="setupNotes" maxlength="1000" placeholder="For example: two extra 4-tops, a long table for cake and gifts, space for a DJ">${esc(a.setupNotes)}</textarea></label>

    <h2><span class="n">6</span>Drinks</h2>
    ${barBlock}

    <h2><span class="n">7</span>Food</h2>
    ${foodBlock}

    <h2><span class="n">8</span>Allergies and dietary needs</h2>
    ${radioHtml('allergy', 'no', 'No allergies we need to know about', '', a.allergy)}
    ${radioHtml('allergy', 'yes', 'Yes, someone has an allergy', 'Tell us who and what, so the kitchen and bar can plan.', a.allergy)}
    <div class="sub-indent" id="allergyBox" hidden>
      <div class="grid2"><label class="f">How many guests?<input type="number" name="allergyCount" min="1" max="1000" inputmode="numeric" value="${esc(a.allergyCount == null ? '' : a.allergyCount)}"></label><span></span></div>
      <label class="f">Which allergies? <span class="opt">(names help)</span><textarea name="allergyText" maxlength="1000" placeholder="For example: one guest, shellfish; one guest, tree nuts">${esc(a.allergyText)}</textarea></label>
    </div>
    <div class="group-h">Dietary needs in your group <span class="opt" style="text-transform:none;letter-spacing:0;font-weight:400">(tick any)</span></div>
    <div class="checks3">${DIETS.map((d) => checkHtml('diet', d, a.diet)).join('')}</div>
    <p class="fine">Our kitchen handles common allergens, and we cannot guarantee that any item is free of them.</p>

    <h2><span class="n">9</span>A few extras</h2>
    <details class="extras"${(a.deco || a.cake || a.vendors || a.av) ? ' open' : ''}><summary>Decorations, cake, vendors and TVs (optional)</summary>
      <label class="f">Decorations <span class="opt">(we approve them in advance; no tape, confetti, glitter or open flames)</span><textarea name="deco" maxlength="600" placeholder="What are you bringing, and when does your helper arrive?">${esc(a.deco)}</textarea></label>
      <label class="f">Outside cake or food <span class="opt">(needs our written approval)</span><textarea name="cake" maxlength="600" placeholder="What, and when will it arrive?">${esc(a.cake)}</textarea></label>
      <label class="f">Vendors <span class="opt">(DJ, photographer; we approve them in advance)</span><textarea name="vendors" maxlength="600" placeholder="Who, and when do they arrive?">${esc(a.vendors)}</textarea></label>
      <label class="f">TVs or music <span class="opt">(slideshow, a game on the TV)</span><textarea name="av" maxlength="600">${esc(a.av)}</textarea></label>
    </details>
    <label class="f">Anything else we should know? <span class="opt">(optional)</span><textarea name="notes" maxlength="1500">${esc(a.notes)}</textarea></label>

    <div class="callout"><strong>How the bill works.</strong> Your final bill is paid on the day of the event with one credit card, less your deposit. Tax, a required minimum gratuity (tip) of 20% and a 3% credit card surcharge are added. The 20% deposit holds your date, and we email you a secure invoice for it.</div>

    <div class="hp" aria-hidden="true"><label>Leave this empty<input type="text" name="hp_note" tabindex="-1" autocomplete="off"></label></div>
    <p class="err" id="wsErr" role="alert" hidden></p>
    <button class="btn" type="submit" id="sendBtn"${opts.readOnly ? ' disabled' : ''}>${isNew ? 'Send my event details' : 'Send my changes'}</button>
    <p class="fine">Questions? Call us at ${esc(VENUE.phone)} or email ${esc(VENUE.eventsEmail)}.</p>
  </form>`;

  const script = `window.__WS = ${jsonForScript({ id: e.id || '', seats: STANDARD_SEATS, maxPizzas: MAX_PIZZAS, phone: VENUE.phone })};\n${WS_SCRIPT}`;
  return shell({ title: 'Event details | ' + VENUE.name, body, script });
}

// ------------------------------------------------------------ staff event sheet

const SHEET_STATUS = { new: 'Deposit pending', confirmed: 'Confirmed', cancelled: 'Cancelled' };

function eventSheetHtml(ev, links) {
  links = links || {};
  const t = computeTotals(ev);
  const today = chicagoToday();
  const s0 = t2m(ev.start); const s1 = s0 + durationMins(ev.start, ev.end);
  const deadline = addDays(ev.date, -FINAL_COUNT_DAYS);
  const flags = flagsFor(ev, today);
  const w = barWindow(ev);
  const ros = runOfShow(ev);
  const rosHtml = ros.map((r) => (r[0] == null
    ? `<tr><td class="miss">Not chosen</td><td><strong>${esc(r[1])}</strong><br><span class="small">${esc(r[2])}</span></td></tr>`
    : `<tr><td>${esc(fmtMin(r[0]))}</td><td><strong>${esc(r[1])}</strong><br><span class="small">${esc(r[2])}</span></td></tr>`)).join('');

  const allergyAlert = ev.a.allergy === 'yes'
    ? `<div class="alert"><div class="k">Allergies &middot; ${esc(ev.a.allergyCount || '?')} guest${ev.a.allergyCount === 1 ? '' : 's'}</div><p><strong>${multiline(ev.a.allergyText)}</strong></p><p class="small">Tell the kitchen and the bar before the event.</p></div>`
    : `<div class="flag">Allergies: ${ev.a.allergy === 'no' ? 'client says none.' : 'not answered yet.'}</div>`;

  const dayOf = ev.dayName ? `${ev.dayName}${ev.dayPhone ? `, ${ev.dayPhone}` : ''}` : (ev.dayPhone || 'Same as client');
  const extras = [['Decorations', ev.a.deco], ['Outside cake or food', ev.a.cake], ['Vendors', ev.a.vendors], ['TVs and music', ev.a.av]].filter((x) => x[1]);
  const linesHtml = t.lines.length
    ? `<table class="tbl"><thead><tr><th>Qty</th><th>Item</th></tr></thead><tbody>${t.lines.map((l) => `<tr><td class="r">${esc(l[1])}</td><td>${esc(l[0])}</td></tr>`).join('')}</tbody></table>`
    : '';

  const depStatus = ev.status === 'confirmed'
    ? `${fmtMoney(ev.depAmount)} received${ev.depOn ? ' on ' + fmtDateShort(ev.depOn) : ''}${ev.depMethod ? ' by ' + esc(ev.depMethod) : ''}`
    : ev.status === 'cancelled' ? 'cancelled' : `not received yet (20% of the estimate: ${fmtMoney(t.deposit)})`;
  const money = [
    factRow('Estimated food &amp; beverage', esc(fmtMoney(t.est)), 'From the selections above at current menu prices'),
    factRow('Minimum', t.min > 0 ? esc(fmtMoney(t.min)) : ''),
    factRow('Deposit', depStatus),
    factRow('Minimum gratuity (20%)', esc(fmtMoney(t.service))),
    factRow('Card surcharge', '3% on every credit card payment, including the deposit and final payment'),
  ].join('');

  const box = (label) => `<li><span class="box"></span>${label}</li>`;
  const body = `
    <div class="es">
      <div class="es-actions noprint"><button type="button" onclick="window.print()">Print</button><a href="/admin/events">Back to events</a>${links.client ? `<a href="${esc(links.client)}" target="_blank" rel="noopener">Open the client's worksheet</a>` : ''}</div>
      <div class="doc">
        <span class="eyebrow">Event sheet &middot; ${esc(ev.ref)} &middot; <span class="pill ${esc(ev.status)}">${esc(SHEET_STATUS[ev.status] || ev.status)}</span></span>
        <h1>${esc(ev.celebrate)}: ${esc(ev.name)}</h1>
        <p class="lede">${esc(fmtDate(ev.date))} &middot; ${esc(fmtTime(ev.start))} to ${esc(fmtTime(ev.end))} &middot; ${esc(ev.space)}</p>
        <div class="stafftop">${allergyAlert}${flags.map((f) => `<div class="flag">${esc(f)}</div>`).join('')}</div>

        <h2>Run of show</h2>
        <table class="tbl ros"><tbody>${rosHtml}</tbody></table>

        <h2>Event</h2>
        <table class="facts">
          ${factRow('Date', esc(fmtDate(ev.date)))}
          ${factRow('Celebration', esc(ev.celebrate) + (ev.honoree ? ' &middot; ' + esc(ev.honoree) : ''))}
          ${factRow('Space', esc(ev.space))}
          ${factRow('Guests', `<strong>${esc(ev.count)}</strong> ${ev.countFinal ? '(client says final)' : '(estimate, not final)'}`, `Final count due ${esc(fmtDateShort(deadline))}`)}
          ${factRow('Client', esc(ev.name + (ev.company ? ` (${ev.company})` : '')))}
          ${factRow('Phone', esc(ev.phone))}
          ${factRow('Email', esc(ev.email))}
          ${factRow('Day-of contact', esc(dayOf))}
        </table>

        <h2>Tables and chairs</h2>
        <p>${esc(ev.a.setup === 'standard' ? `Standard: eight 4-top tables (seats ${STANDARD_SEATS}).` : 'Custom setup requested.')}${ev.a.setupNotes ? '<br>' + multiline(ev.a.setupNotes) : ''}</p>

        <h2>Food &amp; drink</h2>
        <p><strong>${ev.a.food.kind === 'buffet' ? `Buffet for ${esc(ev.count)} guests` : ev.a.food.kind === 'alc' ? 'A la carte trays' : ev.a.food.kind === 'none' ? 'No food' : 'Food not decided yet'}${w ? ` &middot; ${esc(wristbands(ev))} beverage wristbands` : ''}</strong></p>
        ${linesHtml}
        <p><strong>Menu selections.</strong><br>${ev.a.food.kind === 'buffet' ? foodLines(ev).slice(1).map(esc).join('<br>') : ev.a.food.kind === 'alc' ? (ev.a.food.sauce || ev.a.food.salad ? [ev.a.food.sauce ? 'Wing sauce: ' + esc(ev.a.food.sauce) : '', ev.a.food.salad ? 'Salad: ' + esc(ev.a.food.salad) : ''].filter(Boolean).join('<br>') : 'Trays as listed above.') : 'None.'}</p>
        <p><strong>Bar plan.</strong><br>${esc(barLine(ev))}</p>

        <h2>Dietary needs</h2>
        <p>${ev.a.diet.length ? esc(ev.a.diet.join(', ')) : 'None ticked.'}${ev.a.allergy === 'yes' ? ' See the allergy alert at the top.' : ''}</p>

        <h2>Extras</h2>
        ${extras.length ? `<table class="facts">${extras.map((x) => `<tr><th>${esc(x[0])}</th><td>${multiline(x[1])}</td></tr>`).join('')}</table>` : '<p>None.</p>'}
        ${ev.a.notes ? `<p><strong>Anything else.</strong><br>${multiline(ev.a.notes)}</p>` : ''}
        ${ev.note ? `<p><strong>Staff note.</strong><br>${multiline(ev.note)}</p>` : ''}

        <h2>Money</h2>
        <table class="facts">${money}</table>

        <h2>Checklist</h2>
        <ul class="checks">
          ${box('Deposit received')}${box('Final guest count received')}${box('Menu selections received')}${box('Table plan set')}
          ${box('Allergies told to kitchen and bar')}${box('Tab arrangement noted')}${box('Wristbands counted')}${box('Decorations approved')}
          ${box('Outside vendors approved')}${box('Space set up')}${box('Final payment taken')}
        </ul>
        <p class="small">Worksheet sent ${esc(fmtStamp(ev.createdAt))}${ev.updatedAt && ev.updatedAt !== ev.createdAt ? `, last changed ${esc(fmtStamp(ev.updatedAt))}` : ''}.</p>
      </div>
    </div>`;
  return shell({ title: `Event sheet ${ev.ref} | ${VENUE.name}`, body, label: 'Event Sheet' });
}

// ------------------------------------------------------------ staff events list

const ADMIN_SCRIPT = `
(function () {
  var rows = Array.prototype.slice.call(document.querySelectorAll('tr[data-id]'));
  var chips = Array.prototype.slice.call(document.querySelectorAll('.chips button'));
  var search = document.getElementById('q');
  var filter = 'upcoming';
  function matches(tr) {
    var st = tr.getAttribute('data-status'), past = tr.getAttribute('data-past') === '1';
    var okF = filter === 'all' || (filter === 'upcoming' && !past && st !== 'cancelled') || (filter === 'pending' && st === 'new' && !past) || (filter === 'confirmed' && st === 'confirmed' && !past) || (filter === 'past' && (past || st === 'cancelled'));
    var q = (search.value || '').trim().toLowerCase();
    return okF && (!q || tr.getAttribute('data-text').indexOf(q) > -1);
  }
  function apply() {
    var shown = 0;
    rows.forEach(function (tr) {
      var ok = matches(tr); tr.hidden = !ok;
      var p = document.getElementById('panel-' + tr.getAttribute('data-id')); if (p) p.hidden = !ok || !p.getAttribute('data-open');
      if (ok) shown++;
    });
    document.getElementById('none').hidden = shown > 0;
    chips.forEach(function (c) { c.className = c.getAttribute('data-f') === filter ? 'on' : ''; });
  }
  chips.forEach(function (c) { c.addEventListener('click', function () { filter = c.getAttribute('data-f'); apply(); }); });
  search.addEventListener('input', apply);
  function post(body) {
    return fetch('/admin/events/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(function (r) { return r.json().catch(function () { return {}; }); });
  }
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function closePanel(id) { var p = document.getElementById('panel-' + id); if (p) p.parentNode.removeChild(p); }
  function field(label, input) { var l = el('label', '', label); l.appendChild(input); return l; }
  function input(type, name, value, attrs) { var i = document.createElement('input'); i.type = type; i.name = name; i.value = value == null ? '' : value; Object.keys(attrs || {}).forEach(function (k) { i.setAttribute(k, attrs[k]); }); return i; }
  function openPanel(tr, mode) {
    var id = tr.getAttribute('data-id'); closePanel(id);
    var panelRow = el('tr', ''); panelRow.id = 'panel-' + id; panelRow.setAttribute('data-open', '1');
    var td = el('td', ''); td.colSpan = 6; panelRow.appendChild(td);
    var box = el('div', 'panel'); td.appendChild(box);
    var f = {};
    if (mode === 'cancel') {
      f.note = el('textarea', ''); f.note.name = 'note'; f.note.rows = 2;
      var wn = field('Reason (kept on the record)', f.note); wn.className = 'wide'; box.appendChild(wn);
    } else {
      f.amount = input('number', 'amount', tr.getAttribute('data-dep') || '', { min: '0', step: '0.01' });
      f.on = input('date', 'on', tr.getAttribute('data-on') || new Date().toISOString().slice(0, 10));
      f.method = document.createElement('select');
      ['Toast invoice (card)', 'Cash', 'Check', 'Other'].forEach(function (m) { var o = document.createElement('option'); o.textContent = m; if (m === tr.getAttribute('data-method')) o.selected = true; f.method.appendChild(o); });
      f.min = input('number', 'min', tr.getAttribute('data-min') || '', { min: '0', step: '50', placeholder: 'Optional' });
      f.note = el('textarea', ''); f.note.rows = 2; f.note.value = tr.getAttribute('data-note') || '';
      box.appendChild(field('Deposit received ($)', f.amount)); box.appendChild(field('Received on', f.on)); box.appendChild(field('How it was paid', f.method)); box.appendChild(field('Food &amp; beverage minimum ($)', f.min));
      var wn2 = field('Staff note (shows on the event sheet)', f.note); wn2.className = 'wide'; box.appendChild(wn2);
      if (mode === 'confirm') {
        f.email = input('checkbox', 'email', '1'); f.email.checked = true; f.email.style.width = 'auto'; f.email.style.display = 'inline-block'; f.email.style.marginRight = '8px';
        var we = el('label', 'wide'); we.appendChild(f.email); we.appendChild(document.createTextNode('Email the client that their date is confirmed')); we.style.textTransform = 'none'; we.style.letterSpacing = '0'; box.appendChild(we);
      }
    }
    var actions = el('div', 'acts wide'); var go = el('button', 'go', mode === 'confirm' ? 'Confirm the date' : mode === 'cancel' ? 'Cancel this event' : 'Save'); go.type = 'button';
    var no = el('button', '', 'Close'); no.type = 'button'; var msg = el('div', 'msg wide'); actions.appendChild(go); actions.appendChild(no); box.appendChild(actions); box.appendChild(msg);
    no.addEventListener('click', function () { closePanel(id); });
    go.addEventListener('click', function () {
      if (mode === 'cancel' && !window.confirm('Cancel this event? The calendar entry will be marked cancelled.')) return;
      go.disabled = true; msg.textContent = 'Working...'; msg.style.color = '';
      var body = { id: id, action: mode };
      if (mode === 'cancel') body.note = f.note.value;
      else { body.amount = f.amount.value; body.on = f.on.value; body.method = f.method.value; body.min = f.min.value; body.note = f.note.value; if (f.email) body.email = f.email.checked; }
      post(body).then(function (j) {
        if (j.ok) { msg.style.color = '#2E6B45'; msg.textContent = j.message || 'Saved.'; setTimeout(function () { location.reload(); }, 900); }
        else { go.disabled = false; msg.style.color = '#8C2F1B'; msg.textContent = j.error || 'That did not work.'; }
      }).catch(function () { go.disabled = false; msg.style.color = '#8C2F1B'; msg.textContent = 'Could not reach the server.'; });
    });
    tr.parentNode.insertBefore(panelRow, tr.nextSibling);
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]'); if (!b) return;
    var tr = b.closest('tr[data-id]');
    var act = b.getAttribute('data-act');
    if (act === 'copy') {
      var url = b.getAttribute('data-url');
      (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(function () { b.textContent = 'Copied'; }, function () { window.prompt('Copy this link:', url); });
      setTimeout(function () { b.textContent = 'Copy client link'; }, 1800);
    } else if (act === 'delete' && tr) {
      if (!window.confirm('Delete this event for good? It cannot be undone.')) return;
      b.disabled = true; b.textContent = 'Deleting...';
      post({ id: tr.getAttribute('data-id'), action: 'delete' }).then(function (j) {
        if (j.ok) { var p = document.getElementById('panel-' + tr.getAttribute('data-id')); if (p) p.parentNode.removeChild(p); tr.parentNode.removeChild(tr); rows = rows.filter(function (r) { return r !== tr; }); apply(); }
        else { b.disabled = false; b.textContent = 'Delete'; window.alert(j.error || 'That did not work.'); }
      }).catch(function () { b.disabled = false; b.textContent = 'Delete'; window.alert('Could not reach the server.'); });
    } else if (tr) openPanel(tr, act);
  });
  document.getElementById('copyBlank').addEventListener('click', function (e) {
    var url = e.target.getAttribute('data-url');
    (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(function () { e.target.textContent = 'Copied'; }, function () { window.prompt('Copy this link:', url); });
    setTimeout(function () { e.target.textContent = 'Copy the link to send a new client'; }, 1800);
  });
  apply();
})();
`;

function eventsListHtml(evs) {
  const today = chicagoToday();
  const blankUrl = `${VENUE.origin}/event-details`;
  const rows = evs.map((ev) => {
    const past = ev.date < today;
    const t = computeTotals(ev);
    const editUrl = `${VENUE.origin}/event-details/${ev.id}`;
    const text = [ev.name, ev.company, ev.email, ev.phone, ev.celebrate, ev.space, ev.date, ev.ref].join(' ').toLowerCase();
    const acts = [
      `<a href="/admin/event-sheet/${esc(ev.id)}" target="_blank" rel="noopener">Event sheet</a>`,
      `<button type="button" data-act="copy" data-url="${esc(editUrl)}">Copy client link</button>`,
      ev.status === 'new' ? '<button type="button" class="go" data-act="confirm">Confirm</button>' : '',
      ev.status === 'confirmed' ? '<button type="button" data-act="update">Money &amp; notes</button>' : '',
      ev.status !== 'cancelled' && !past ? '<button type="button" data-act="cancel">Cancel</button>' : '',
      ev.status === 'cancelled' && !ev.confirmedAt ? '<button type="button" data-act="delete">Delete</button>' : '',
    ].join('');
    const dep = ev.status === 'confirmed' ? `Deposit ${fmtMoney(ev.depAmount)} received${ev.depOn ? ' ' + fmtDateShort(ev.depOn) : ''}` : ev.status === 'new' ? `Deposit due: about ${fmtMoney(t.deposit)}` : '';
    return `<tr data-id="${esc(ev.id)}" data-status="${esc(ev.status)}" data-past="${past ? 1 : 0}" data-text="${esc(text)}" data-dep="${esc(ev.depAmount || t.deposit || '')}" data-on="${esc(ev.depOn || '')}" data-method="${esc(ev.depMethod || '')}" data-min="${esc(ev.min || '')}" data-note="${esc(ev.note || '')}">
      <td><strong>${esc(fmtDateShort(ev.date))}</strong><br><span class="small">${esc(fmtTime(ev.start))} to ${esc(fmtTime(ev.end))}</span></td>
      <td><strong>${esc(ev.celebrate)}: ${esc(ev.name)}</strong>${ev.company ? ' (' + esc(ev.company) + ')' : ''}<br><span class="small">${esc(ev.phone)} &middot; ${esc(ev.email)}</span></td>
      <td>${esc(ev.space)}</td>
      <td>${esc(ev.count)}<br><span class="small">${ev.countFinal ? 'final' : 'estimate'}</span></td>
      <td><span class="pill ${esc(ev.status)}">${esc(SHEET_STATUS[ev.status] || ev.status)}</span><br><span class="small">${esc(dep)}</span>${ev.a.allergy === 'yes' ? '<br><span class="small" style="color:#8C2F1B;font-weight:600">Allergy on file</span>' : ''}</td>
      <td><div class="acts">${acts}</div></td>
    </tr>`;
  }).join('');
  const body = `
    <div class="adm">
      <span class="eyebrow">Private events</span>
      <h1>Events</h1>
      <p class="lede">Every worksheet a client has sent. Confirm a date once the 20% deposit is paid. That puts it on the events calendar and tells the client.</p>
      <p><button type="button" class="btn ghost" id="copyBlank" data-url="${esc(blankUrl)}">Copy the link to send a new client</button></p>
      <div class="chips"><button type="button" data-f="upcoming" class="on">Upcoming</button><button type="button" data-f="pending">Needs deposit</button><button type="button" data-f="confirmed">Confirmed</button><button type="button" data-f="past">Past or cancelled</button><button type="button" data-f="all">All</button>
        <input type="search" id="q" placeholder="Search name, date, space" aria-label="Search events" style="margin-left:auto;min-width:220px"></div>
      <div class="tablewrap"><table class="list"><thead><tr><th>Date</th><th>Event</th><th>Space</th><th>Guests</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      <p id="none" class="fine" hidden>Nothing matches. Try another filter.</p>
      ${evs.length ? '' : '<p class="fine">No worksheets yet. When a client sends one it will show up here and in an email to events@.</p>'}
    </div>`;
  return shell({ title: 'Events | ' + VENUE.name, body, script: ADMIN_SCRIPT, label: 'Events' });
}

// ---------------------------------------------------------------- the emails

const rowsToText = (rows) => rows
  .filter((r) => r && r[1] != null && String(r[1]).trim() !== '')
  .map(([k, v]) => `${k}: ${v}`)
  .join('\n');

const clientSignoff = `Questions? Call ${VENUE.phone} or reply to this email.\n\n${VENUE.name}\n${VENUE.address}`;

function summaryRows(ev) {
  return [
    ['Event', ev.celebrate + (ev.honoree ? ` (${ev.honoree})` : '')],
    ['Date', fmtDate(ev.date)],
    ['Time', `${fmtTime(ev.start)} to ${fmtTime(ev.end)}`],
    ['Space', ev.space],
    ['Guests', `${ev.count}${ev.countFinal ? ' (final)' : ' (estimate)'}`],
    ['Tables and chairs', setupLine(ev)],
    ['Drinks', barLine(ev)],
    ['Food', foodLines(ev).join('\n')],
    ['Allergies', allergyLine(ev)],
    ['Dietary needs', ev.a.diet.join(', ')],
    ['Decorations', ev.a.deco],
    ['Outside cake or food', ev.a.cake],
    ['Vendors', ev.a.vendors],
    ['TVs and music', ev.a.av],
    ['Anything else', ev.a.notes],
  ];
}

function clientRows(ev) {
  return [
    ['Client', ev.name + (ev.company ? ` (${ev.company})` : '')],
    ['Phone', ev.phone, 'tel'],
    ['Email', ev.email, 'mailto'],
    ['Day-of contact', ev.dayName ? `${ev.dayName}${ev.dayPhone ? `, ${ev.dayPhone}` : ''}` : ev.dayPhone],
  ];
}

// Rows whose text differs between two versions of the same event.
function changedLabels(before, after) {
  const a = summaryRows(before); const b = summaryRows(after);
  return b.filter((row, i) => String(row[1] || '') !== String(a[i] ? a[i][1] || '' : '')).map((row) => row[0]);
}

const EMAILS = {
  // To the client, right after they send (or change) the worksheet.
  clientCopy(ev, editUrl, isUpdate) {
    const rows = [...summaryRows(ev), ['Reference', ev.ref]];
    const next = ev.status === 'confirmed'
      ? 'Your date is confirmed. You can change your details with the link above until the day before your event.'
      : 'Next, we will email you a secure invoice for the 20% deposit. Your date is confirmed once we receive it. Credit card payments carry a 3% surcharge.';
    return {
      subject: `${isUpdate ? 'Your event details were updated' : 'We have your event details'} | The Ivy Bar and Kitchen`,
      text: `Hi ${ev.name},\n\n${isUpdate ? 'We updated your event details.' : 'Thank you for sending your event details.'} Here is what we have. Change anything, any time until the day before your event, at your private link:\n${editUrl}\n\n${rowsToText(rows)}\n\n${next}\n\n${clientSignoff}`,
      html: E.emailTemplate({
        heading: isUpdate ? 'Your details were updated' : 'We have your event details',
        bodyHtml: E.emailPara(`Hi ${ev.name},`)
          + E.emailPara(isUpdate ? 'We updated your event details. Here is what we have now.' : 'Thank you for sending your event details. Here is what we have.')
          + E.emailDetails(rows, 150)
          + E.emailButton('View or change your details', editUrl)
          + E.emailCallout('What happens next', next)
          + E.emailFine('This link is private to you. You can change anything with it until the day before your event.')
          + E.emailContact(),
      }),
    };
  },

  // To events@: the permanent record of what the client sent.
  venueRecord(ev, sheetUrl, isUpdate, changes) {
    const rows = [...clientRows(ev), ...summaryRows(ev), ['Status', SHEET_STATUS[ev.status]], ['Reference', ev.ref]];
    const lead = isUpdate
      ? `${ev.name} changed their event details${changes && changes.length ? ` (${changes.join(', ')})` : ''}.`
      : `${ev.name} sent a new event worksheet. The date is not confirmed until the deposit is received.`;
    return {
      subject: `${isUpdate ? 'Updated' : 'New'} event worksheet: ${ev.celebrate}, ${ev.name}, ${fmtDateShort(ev.date)}`,
      text: `${lead}\n\n${rowsToText(rows)}\n\nEvent sheet: ${sheetUrl}\nAll events: ${VENUE.origin}/admin/events`,
      html: E.emailTemplate({
        heading: isUpdate ? 'Event details changed' : 'New event worksheet',
        bodyHtml: E.emailPara(lead)
          + (ev.a.allergy === 'yes' ? E.emailCallout('Allergies', `${allergyLine(ev)}. Tell the kitchen and the bar.`, 'action') : '')
          + E.emailDetails(rows, 150)
          + E.emailButton('Open the event sheet', sheetUrl)
          + E.emailLink('All events', `${VENUE.origin}/admin/events`),
      }),
    };
  },

  // To the client when staff confirm the date.
  clientConfirmed(ev, editUrl) {
    const deadline = addDays(ev.date, -FINAL_COUNT_DAYS);
    const rows = [['Event', ev.celebrate], ['Date', fmtDate(ev.date)], ['Time', `${fmtTime(ev.start)} to ${fmtTime(ev.end)}`], ['Space', ev.space], ['Reference', ev.ref]];
    return {
      subject: 'Your date is confirmed | The Ivy Bar and Kitchen',
      text: `Hi ${ev.name},\n\nWe received your deposit, and your date is confirmed.\n\n${rowsToText(rows)}\n\nPlease send your final guest count, menu choices and allergies by ${fmtDate(deadline)}. You can change anything at your private link until the day before your event:\n${editUrl}\n\n${clientSignoff}`,
      html: E.emailTemplate({
        heading: 'Your date is confirmed',
        bodyHtml: E.emailPara(`Hi ${ev.name},`)
          + E.emailPara('We received your deposit, and your date is confirmed. We are looking forward to hosting you.')
          + E.emailDetails(rows, 150)
          + E.emailCallout('Next: your final details', `Please send your final guest count, menu choices and allergies by ${fmtDate(deadline)}. You can change anything until the day before your event.`)
          + E.emailButton('View or change your details', editUrl)
          + E.emailContact(),
      }),
    };
  },

  // To the client, ahead of the final-details deadline.
  detailsReminder(ev, editUrl, dueYmd, daysToDue) {
    const when = daysToDue <= 0 ? 'today' : daysToDue === 1 ? 'tomorrow' : `in ${daysToDue} days`;
    return {
      subject: `Your final event details are due ${when} | The Ivy Bar and Kitchen`,
      text: `Hi ${ev.name},\n\nYour ${ev.celebrate.toLowerCase()} on ${fmtDate(ev.date)} is coming up. Please confirm your final guest count, menu choices and allergies by ${fmtDate(dueYmd)} (${when}). If everything is right as it is, tick "This is my final guest count" and send it.\n\n${editUrl}\n\n${clientSignoff}`,
      html: E.emailTemplate({
        heading: 'Your final details are due soon',
        bodyHtml: E.emailPara(`Hi ${ev.name},`)
          + E.emailPara(`Your ${ev.celebrate.toLowerCase()} on ${fmtDate(ev.date)} is coming up. Please confirm your final guest count, menu choices and allergies by ${fmtDate(dueYmd)} (${when}).`)
          + E.emailButton('Review your details', editUrl)
          + E.emailFine('If everything is right as it is, tick "This is my final guest count" and send it.')
          + E.emailContact(),
      }),
    };
  },

  // To events@: the final-count deadline is near.
  finalCountStaff(ev, sheetUrl, days) {
    // days = days until the final-count deadline (zero or negative once it has passed)
    const rows = [...summaryRows(ev).slice(0, 5), ['Client', ev.name], ['Final count marked by client', ev.countFinal ? 'Yes' : 'No']];
    const when = days > 1 ? `due in ${days} days` : days === 1 ? 'due tomorrow' : days === 0 ? 'due today' : `was due ${-days === 1 ? 'yesterday' : `${-days} days ago`}`;
    return {
      subject: `Final count ${when}: ${ev.celebrate}, ${ev.name}, ${fmtDateShort(ev.date)}`,
      text: `The final guest count for ${ev.name}'s event on ${fmtDate(ev.date)} ${when} (deadline ${fmtDate(addDays(ev.date, -FINAL_COUNT_DAYS))}).\n\n${rowsToText(rows)}\n\nEvent sheet: ${sheetUrl}`,
      html: E.emailTemplate({
        heading: 'Final count deadline',
        bodyHtml: E.emailPara(`The final guest count for ${ev.name}'s event on ${fmtDate(ev.date)} ${when} (deadline ${fmtDate(addDays(ev.date, -FINAL_COUNT_DAYS))}).`)
          + (ev.countFinal ? '' : E.emailCallout('Not marked final', 'The client has not marked the count as final. Reach out if you do not see an update.', 'action'))
          + E.emailDetails(rows, 170) + E.emailButton('Open the event sheet', sheetUrl),
      }),
    };
  },

  // To events@: tomorrow's event, or today's.
  eventBriefStaff(ev, sheetUrl, days) {
    const day = days <= 0 ? 'Today' : 'Tomorrow';
    const rows = [...clientRows(ev), ...summaryRows(ev)];
    return {
      subject: `${day}: ${ev.celebrate}, ${ev.name}, ${fmtTime(ev.start)} | ${ev.space}`,
      text: `${day}: ${ev.celebrate} for ${ev.name} on ${fmtDate(ev.date)}. Setup begins 30 minutes before the start time.\n\n${rowsToText(rows)}\n\nPrint the event sheet for the kitchen and floor: ${sheetUrl}`,
      html: E.emailTemplate({
        heading: `${day}: ${esc(ev.celebrate)}`,
        bodyHtml: E.emailPara(`${ev.name}, ${fmtDate(ev.date)}. Setup begins 30 minutes before the start time.`)
          + (ev.a.allergy === 'yes' ? E.emailCallout('Allergies', `${allergyLine(ev)}. Tell the kitchen and the bar.`, 'action') : '')
          + E.emailDetails(rows, 150) + E.emailButton('Open the event sheet', sheetUrl),
      }),
    };
  },

  // To events@: a worksheet has waited a few days for a deposit.
  unconfirmedStaff(ev, sheetUrl, daysWaiting) {
    return {
      subject: `Still waiting on a deposit: ${ev.celebrate}, ${ev.name}, ${fmtDateShort(ev.date)}`,
      text: `${ev.name} sent an event worksheet ${daysWaiting} days ago for ${fmtDate(ev.date)} and the date is not confirmed yet. Send the deposit invoice, or confirm it on the Events page if it has been paid.\n\nEvent sheet: ${sheetUrl}\nAll events: ${VENUE.origin}/admin/events`,
      html: E.emailTemplate({
        heading: 'Waiting on a deposit',
        bodyHtml: E.emailPara(`${ev.name} sent an event worksheet ${daysWaiting} days ago for ${fmtDate(ev.date)} and the date is not confirmed yet.`)
          + E.emailPara('Send the deposit invoice, or confirm it on the Events page if it has been paid.')
          + E.emailButton('Open the event sheet', sheetUrl) + E.emailLink('All events', `${VENUE.origin}/admin/events`),
      }),
    };
  },

  // To events@: staff confirmed or cancelled an event.
  confirmedRecord(ev) {
    const rows = [['Client', ev.name], ['Date', fmtDate(ev.date)], ['Space', ev.space], ['Deposit', `${fmtMoney(ev.depAmount)}${ev.depOn ? ` received ${fmtDateShort(ev.depOn)}` : ''}${ev.depMethod ? ` (${ev.depMethod})` : ''}`], ['Reference', ev.ref]];
    return {
      subject: `Confirmed: ${ev.celebrate}, ${ev.name}, ${fmtDateShort(ev.date)}`,
      text: `The date is confirmed.\n\n${rowsToText(rows)}`,
      html: E.emailTemplate({ heading: 'Date confirmed', bodyHtml: E.emailDetails(rows, 150) }),
    };
  },
  cancelledRecord(ev) {
    const rows = [['Client', ev.name], ['Date', fmtDate(ev.date)], ['Space', ev.space], ['Reason', ev.cancelNote], ['Reference', ev.ref]];
    return {
      subject: `Cancelled: ${ev.celebrate}, ${ev.name}, ${fmtDateShort(ev.date)}`,
      text: `This event was cancelled.\n\n${rowsToText(rows)}`,
      html: E.emailTemplate({ heading: 'Event cancelled', bodyHtml: E.emailDetails(rows, 150) }),
    };
  },
  calendarAlert(ev, sheetUrl, err) {
    return {
      subject: `Add to calendar by hand: ${ev.celebrate}, ${ev.name}, ${fmtDateShort(ev.date)}`,
      text: `The confirmed event could not be added to the events calendar (${err}). Please add it by hand.\n\n${rowsToText(summaryRows(ev).slice(0, 5))}\n\nEvent sheet: ${sheetUrl}`,
      html: E.emailTemplate({
        heading: 'Add to the calendar by hand',
        bodyHtml: E.emailCallout('The calendar did not accept it', `${err}. Please add this event by hand.`, 'action')
          + E.emailDetails(summaryRows(ev).slice(0, 5), 150) + E.emailButton('Open the event sheet', sheetUrl),
      }),
    };
  },
};

function sampleEvent() {
  const a = blankAnswers();
  a.setup = 'custom'; a.setupNotes = 'Two extra 4-tops and a long table by the window for cake and gifts.';
  a.bar = { pkg: 'signature3', wrist: 40, start: '', after: 'tab', tabLimit: 500 };
  a.food = { kind: 'buffet', pizza: ['Cheese', 'Pepperoni', 'Sausage'], sauce: 'Buffalo', salad: 'Caesar', timing: 'split', tApps: '18:30', tMains: '19:15', tAll: '', trays: {} };
  a.allergy = 'yes'; a.allergyCount = 2; a.allergyText = 'Shellfish (1 guest). Tree nuts (1 guest, severe, please keep separate).';
  a.diet = ['Vegetarian', 'Gluten-free'];
  a.deco = 'Balloons and a banner. Our helper arrives at 5:30 PM.'; a.cake = 'A birthday cake from a bakery, arriving around 5:45 PM.'; a.av = 'A short photo slideshow on the TV.';
  const date = addDays(chicagoToday(), 30);
  return {
    id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90', ref: 'EVT-A1B2C3', status: 'new', name: 'Alex Sample', company: '', phone: '(312) 555-0100', email: 'alex@example.org',
    dayName: 'Sam Sample', dayPhone: '(312) 555-0111', date, start: '18:00', end: '21:00', space: 'The Ivy Room', celebrate: 'Birthday', honoree: 'Dana turns 40',
    count: 40, countFinal: false, a, min: 3000, depAmount: 0, depOn: '', depMethod: '', note: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), confirmedAt: '', cancelledAt: '', cancelNote: '',
  };
}

function previewEmails() {
  const ev = sampleEvent();
  const confirmed = Object.assign({}, ev, { status: 'confirmed', depAmount: 880, depOn: chicagoToday(), depMethod: 'Toast invoice (card)' });
  const edit = `${VENUE.origin}/event-details/${ev.id}`;
  const sheet = `${VENUE.origin}/admin/event-sheet/${ev.id}`;
  const to = 'alex@example.org';
  return [
    { group: 'Clients', title: 'Event worksheet received (with their private link)', from: VENUE.from, to, mail: EMAILS.clientCopy(ev, edit, false) },
    { group: 'Clients', title: 'Event worksheet updated', from: VENUE.from, to, mail: EMAILS.clientCopy(confirmed, edit, true) },
    { group: 'Clients', title: 'Your date is confirmed', from: VENUE.from, to, mail: EMAILS.clientConfirmed(confirmed, edit) },
    { group: 'Clients', title: 'Reminder: final details due', from: VENUE.from, to, mail: EMAILS.detailsReminder(confirmed, edit, addDays(ev.date, -FINAL_COUNT_DAYS), 5) },
    { group: 'Our team', title: 'New event worksheet', from: VENUE.from, to: VENUE.eventsEmail, mail: EMAILS.venueRecord(ev, sheet, false, []) },
    { group: 'Our team', title: 'Event worksheet changed', from: VENUE.from, to: VENUE.eventsEmail, mail: EMAILS.venueRecord(confirmed, sheet, true, ['Guests', 'Food']) },
    { group: 'Our team', title: 'Date confirmed (record)', from: VENUE.from, to: VENUE.eventsEmail, mail: EMAILS.confirmedRecord(confirmed) },
    { group: 'Our team', title: 'Event cancelled (record)', from: VENUE.from, to: VENUE.eventsEmail, mail: EMAILS.cancelledRecord(Object.assign({}, ev, { cancelNote: 'Client changed plans' })) },
    { group: 'Our team', title: 'Still waiting on a deposit', from: VENUE.from, to: VENUE.eventsEmail, mail: EMAILS.unconfirmedStaff(ev, sheet, 4) },
    { group: 'Our team', title: 'Final count deadline', from: VENUE.from, to: VENUE.eventsEmail, mail: EMAILS.finalCountStaff(confirmed, sheet, 1) },
    { group: 'Our team', title: 'Event brief (the day before)', from: VENUE.from, to: VENUE.eventsEmail, mail: EMAILS.eventBriefStaff(confirmed, sheet, 1) },
    { group: 'Our team', title: 'Add to calendar by hand', from: VENUE.from, to: VENUE.eventsEmail, mail: EMAILS.calendarAlert(confirmed, sheet, 'The calendar service is not responding') },
  ];
}

// ----------------------------------------------------------------- reminders
//
// Which automatic reminders are due today. Pure, so it can be tested with made
// up rows. `today` is the Chicago date. Each reminder is sent once per event
// (the sending code records it).
//
//   client_details_early  14 to 9 days before: final details are due in a week
//   client_details_final  8 to 7 days before: final details are due tomorrow or today
//   staff_final_count     8 to 5 days before: the final count deadline is tomorrow, today or just passed (team)
//   staff_tomorrow        1 day before, or the day of: the event brief (team)
//   staff_unconfirmed     3 or more days after a worksheet arrived with no deposit (team)
function planReminders(rows, today) {
  const out = [];
  for (const r of rows) {
    if (!validYmd(r.event_date)) continue;
    const toEvent = daysUntilYmd(r.event_date, today);
    if (toEvent < 0) continue;
    if (r.status === 'confirmed') {
      const confirmedOn = r.confirmed_at ? new Date(r.confirmed_at).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }) : '';
      // The "date confirmed" email already carries the deadline, so nothing goes
      // to the client on the day of confirmation, or when the date was confirmed
      // this close to the deadline.
      const confirmedToEvent = confirmedOn ? daysUntilYmd(r.event_date, confirmedOn) : 99;
      const lateConfirm = confirmedToEvent <= 8;
      const freshToday = confirmedOn === today;
      if (!r.count_final && !lateConfirm && !freshToday && toEvent <= 14 && toEvent >= 9) out.push({ row: r, kind: 'client_details_early', toEvent });
      if (!r.count_final && !lateConfirm && !freshToday && toEvent <= 8 && toEvent >= 7) out.push({ row: r, kind: 'client_details_final', toEvent });
      if (toEvent <= 8 && toEvent >= 5) out.push({ row: r, kind: 'staff_final_count', toEvent });
      if (toEvent <= 1) out.push({ row: r, kind: 'staff_tomorrow', toEvent });
    } else if (r.status === 'new' && r.created_at) {
      const created = new Date(r.created_at).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
      const waiting = daysUntilYmd(today, created);
      if (waiting >= 3) out.push({ row: r, kind: 'staff_unconfirmed', toEvent, waiting });
    }
  }
  return out;
}

// ------------------------------------------------------------------ handlers

function createEventHandlers(deps) {
  const { resendSendEmail, checkBasicAuth, readJsonBody, getClientIp, refuseUnlessHuman, rejectJson, isDisposableEmail, guestEmailAllowed, createCalendarEvent, updateCalendarEvent, db, hasResend } = deps;
  const sendEmail = (opts) => resendSendEmail({ from: VENUE.from, ...opts });
  const ID_RE = /^[a-f0-9]{32}$/;

  // Every worksheet is one row. The database lives on the Railway volume, so it
  // survives deploys, and events@ also gets an email with every submission.
  if (db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS event_worksheets (
        id TEXT PRIMARY KEY,
        ref TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'new',
        created_at TEXT, updated_at TEXT, submit_count INTEGER DEFAULT 1,
        name TEXT, company TEXT, phone TEXT, email TEXT, day_name TEXT, day_phone TEXT,
        event_date TEXT, start_time TEXT, end_time TEXT, space TEXT, celebrate TEXT, honoree TEXT,
        guests INTEGER, count_final INTEGER DEFAULT 0, answers TEXT,
        fb_min REAL, dep_amount REAL, dep_on TEXT, dep_method TEXT, staff_note TEXT,
        confirmed_at TEXT, cancelled_at TEXT, cancel_note TEXT, client_ip TEXT
      );
      CREATE INDEX IF NOT EXISTS event_worksheets_date ON event_worksheets (event_date);
      CREATE TABLE IF NOT EXISTS event_reminders (event_id TEXT NOT NULL, kind TEXT NOT NULL, sent_at TEXT NOT NULL, PRIMARY KEY (event_id, kind));
    `);
  }

  function sendHtml(res, status, html) {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    res.end(html);
  }
  function sendJson(res, status, obj) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  }
  function denyAdmin(res) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Reservations"', 'Content-Type': 'text/plain' });
    res.end('Unauthorized');
  }

  function evFromRow(r) {
    const base = blankAnswers();
    let p = {};
    try { p = JSON.parse(r.answers || '{}') || {}; } catch { p = {}; }
    const a = Object.assign(base, p);
    a.bar = Object.assign(blankAnswers().bar, p.bar || {});
    a.food = Object.assign(blankAnswers().food, p.food || {});
    a.food.trays = (p.food && p.food.trays) || {};
    a.food.pizza = (p.food && p.food.pizza) || [];
    a.diet = Array.isArray(p.diet) ? p.diet : [];
    return {
      id: r.id, ref: r.ref, status: r.status, name: r.name || '', company: r.company || '', phone: r.phone || '', email: r.email || '',
      dayName: r.day_name || '', dayPhone: r.day_phone || '', date: r.event_date, start: r.start_time, end: r.end_time, space: r.space || '',
      celebrate: r.celebrate || 'Other', honoree: r.honoree || '', count: r.guests || 0, countFinal: !!r.count_final, a,
      min: r.fb_min || 0, depAmount: r.dep_amount || 0, depOn: r.dep_on || '', depMethod: r.dep_method || '', note: r.staff_note || '',
      createdAt: r.created_at || '', updatedAt: r.updated_at || '', confirmedAt: r.confirmed_at || '', cancelledAt: r.cancelled_at || '', cancelNote: r.cancel_note || '',
    };
  }

  function getRow(id) {
    if (!db || typeof id !== 'string' || !ID_RE.test(id)) return null;
    try { return db.prepare('SELECT * FROM event_worksheets WHERE id = ?').get(id) || null; } catch (err) { console.error('Event lookup error:', err.message); return null; }
  }

  function listEvents() {
    if (!db) return [];
    try { return db.prepare('SELECT * FROM event_worksheets ORDER BY event_date, start_time').all().map(evFromRow); } catch (err) { console.error('Event list error:', err.message); return []; }
  }

  function insertRow(obj) {
    const cols = Object.keys(obj);
    db.prepare(`INSERT INTO event_worksheets (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((k) => (obj[k] == null ? null : obj[k])));
  }
  function updateRow(id, obj) {
    const cols = Object.keys(obj);
    db.prepare(`UPDATE event_worksheets SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((k) => (obj[k] == null ? null : obj[k])), id);
  }

  const clientUrl = (id) => `${VENUE.origin}/event-details/${id}`;
  const sheetUrl = (id) => `${VENUE.origin}/admin/event-sheet/${id}`;

  // ---- calendar (only for confirmed and cancelled events)

  function buildCalendarEvent(ev) {
    const cancelled = ev.status === 'cancelled';
    const t = computeTotals(ev);
    const endDay = ev.end <= ev.start ? addDays(ev.date, 1) : ev.date;
    const statusLine = cancelled
      ? `CANCELLED${ev.cancelledAt ? ' ' + fmtDateShort(ev.cancelledAt.slice(0, 10)) : ''}.${ev.cancelNote ? ' Note: ' + ev.cancelNote : ''}`
      : `CONFIRMED: deposit ${fmtMoney(ev.depAmount)} received${ev.depOn ? ' ' + fmtDateShort(ev.depOn) : ''}${ev.depMethod ? ' (' + ev.depMethod + ')' : ''}.`;
    const description = [
      statusLine, '',
      'EVENT', ev.celebrate + (ev.honoree ? ` (${ev.honoree})` : ''), fmtDate(ev.date),
      `Setup: ${fmtMin(t2m(ev.start) - 30)}  |  Start: ${fmtTime(ev.start)}  |  End: ${fmtTime(ev.end)}`,
      `Space: ${ev.space}`,
      `Guests: ${ev.count} (${ev.countFinal ? 'client says final' : 'estimate'}; final count due ${fmtDateShort(addDays(ev.date, -FINAL_COUNT_DAYS))})`,
      '',
      'CLIENT', ev.name + (ev.company ? ` (${ev.company})` : ''), `Phone: ${ev.phone}`, `Email: ${ev.email}`,
      ev.dayName || ev.dayPhone ? `Day-of contact: ${ev.dayName}${ev.dayPhone ? ', ' + ev.dayPhone : ''}` : null,
      '',
      'PLAN', `Tables: ${setupLine(ev)}`, `Drinks: ${barLine(ev)}`, `Food: ${foodLines(ev).join('; ')}`,
      `Allergies: ${allergyLine(ev)}`,
      ev.a.diet.length ? `Dietary: ${ev.a.diet.join(', ')}` : null,
      '',
      `Estimated food & beverage: ${fmtMoney(t.est)}${t.min > 0 ? ` (minimum ${fmtMoney(t.min)})` : ''}`,
      `Event sheet: ${sheetUrl(ev.id)}`,
    ].filter((l) => l !== null).join('\n');
    return {
      summary: `Private Event: ${ev.name} (${ev.count} guests) [${cancelled ? 'CANCELLED' : 'CONFIRMED'}]`,
      description,
      location: `${VENUE.name}, ${VENUE.address} (${ev.space})`,
      colorId: cancelled ? '8' : '10',
      start: { dateTime: `${ev.date}T${ev.start}:00`, timeZone: 'America/Chicago' },
      end: { dateTime: `${endDay}T${ev.end}:00`, timeZone: 'America/Chicago' },
      extendedProperties: { private: { eventRef: ev.ref, eventId: ev.id, status: cancelled ? 'cancelled' : 'confirmed' } },
    };
  }

  // Puts a confirmed event on the events calendar (the id comes from the event
  // id, so doing it twice never duplicates), or updates it. A calendar failure
  // never blocks anything; it emails the team to add the party by hand.
  async function syncCalendar(ev, create) {
    if (!createCalendarEvent) return;
    const id = 'evt' + ev.id;
    try {
      const body = buildCalendarEvent(ev);
      if (create) { await createCalendarEvent({ id, ...body }); return; }
      const r = updateCalendarEvent ? await updateCalendarEvent(id, body) : null;
      if (r && r.missing && ev.status !== 'cancelled') await createCalendarEvent({ id, ...body });
    } catch (err) {
      console.error('Event calendar error:', err.message);
      try {
        const m = EMAILS.calendarAlert(ev, sheetUrl(ev.id), err.message);
        await sendEmail({ to: VENUE.notifyTo, subject: m.subject, text: m.text, html: m.html });
      } catch (mailErr) {
        console.error('Event calendar alert email error:', mailErr.message);
      }
    }
  }

  // ---- client-facing

  function handleView(req, res, id) {
    if (!id) return sendHtml(res, 200, worksheetHtml(null));
    const row = getRow(id);
    if (!row) {
      return sendHtml(res, 404, statusPage("This link isn't valid", `The link may have been copied incorrectly. Please use the link in the email we sent you, or call us at ${esc(VENUE.phone)}.`));
    }
    const ev = evFromRow(row);
    if (ev.status === 'cancelled') return sendHtml(res, 200, worksheetHtml(ev, { readOnly: true }));
    if (chicagoToday() >= ev.date) {
      return sendHtml(res, 410, statusPage('Changes are closed', `Your event is today or has passed, so this page is closed. If something needs to change, call us at ${esc(VENUE.phone)} or email ${esc(VENUE.eventsEmail)}.`));
    }
    sendHtml(res, 200, worksheetHtml(ev));
  }

  async function handleSubmit(req, res) {
    if (!db) return sendJson(res, 503, { ok: false, error: 'This is not available right now. Please call us at ' + VENUE.phone + '.' });
    let body;
    try { body = await readJsonBody(req, 40000); } catch { return sendJson(res, 400, { ok: false, error: 'Invalid request.' }); }
    if (refuseUnlessHuman(req, res, body)) return;

    const today = chicagoToday();
    let row = null;
    if (body.id != null && body.id !== '') {
      row = getRow(String(body.id));
      if (!row) return sendJson(res, 404, { ok: false, error: 'This link is not valid. Please use the link in your email, or call us.' });
      if (row.status === 'cancelled') return sendJson(res, 409, { ok: false, error: 'This event was cancelled. Please call us at ' + VENUE.phone + '.' });
      if (today >= row.event_date) return sendJson(res, 410, { ok: false, error: 'Changes are closed because your event is today or has passed. Please call us.' });
    }

    const parsed = parseSubmission(body, row, today);
    if (parsed.error) return sendJson(res, 400, { ok: false, error: parsed.error });
    const { core, a } = parsed;

    const now = new Date().toISOString();
    if (!row) {
      if (isDisposableEmail(core.email)) return sendJson(res, 400, { ok: false, error: 'Please use a permanent email address so we can reach you.' });
      try {
        const dayAgo = new Date(Date.now() - 86400000).toISOString();
        const hourAgo = new Date(Date.now() - 3600000).toISOString();
        if (db.prepare('SELECT COUNT(*) AS n FROM event_worksheets WHERE lower(email) = lower(?) AND created_at > ?').get(core.email, dayAgo).n >= 3) {
          return sendJson(res, 429, { ok: false, error: 'We already have your details. Please use the private link in your email to change them, or call us at ' + VENUE.phone + '.' });
        }
        if (db.prepare('SELECT COUNT(*) AS n FROM event_worksheets WHERE created_at > ?').get(hourAgo).n >= 12) {
          return sendJson(res, 429, { ok: false, error: 'We are getting a lot of requests right now. Please call us at ' + VENUE.phone + '.' });
        }
      } catch (err) {
        console.error('Event limit check error:', err.message);
      }
    }

    const before = row ? evFromRow(row) : null;
    const id = row ? row.id : crypto.randomBytes(16).toString('hex');
    if (before) {
      const late = before.status === 'confirmed' && today > addDays(before.date, -FINAL_COUNT_DAYS);
      a.lateChangeAt = late ? now : before.a.lateChangeAt || '';
    }
    const fields = {
      updated_at: now, name: core.name, company: core.company, phone: core.phone, email: core.email, day_name: core.dayName, day_phone: core.dayPhone,
      event_date: core.date, start_time: core.start, end_time: core.end, space: core.space, celebrate: core.celebrate, honoree: core.honoree,
      guests: core.count, count_final: core.countFinal ? 1 : 0, answers: JSON.stringify(a),
    };
    try {
      if (row) {
        db.prepare('UPDATE event_worksheets SET submit_count = COALESCE(submit_count, 1) + 1 WHERE id = ?').run(id);
        updateRow(id, fields);
      } else {
        insertRow({ id, ref: refOf(id), status: 'new', created_at: now, submit_count: 1, client_ip: String(getClientIp(req)).slice(0, 64), ...fields });
      }
    } catch (err) {
      console.error('Event save error:', err.message);
      return sendJson(res, 500, { ok: false, error: 'We could not save that just now. Please try again in a minute, or call us at ' + VENUE.phone + '.' });
    }

    const ev = evFromRow(getRow(id));
    const changes = before ? changedLabels(before, ev) : [];
    sendJson(res, 200, { ok: true, id, editUrl: clientUrl(id) });

    if (hasResend()) {
      const venue = EMAILS.venueRecord(ev, sheetUrl(id), !!before, changes);
      sendEmail({ to: VENUE.notifyTo, subject: venue.subject, text: venue.text, html: venue.html, replyTo: ev.email })
        .then((r) => { if (r.status < 200 || r.status >= 300) throw new Error(`Resend status ${r.status}`); })
        .catch((err) => console.error('Event record email error:', err.message));
      if (guestEmailAllowed('event worksheet')) {
        const client = EMAILS.clientCopy(ev, clientUrl(id), !!before);
        sendEmail({ to: ev.email, subject: client.subject, text: client.text, html: client.html, replyTo: VENUE.eventsEmail })
          .catch((err) => console.error('Event client copy email error:', err.message));
      }
    }
    if (before && ev.status === 'confirmed') syncCalendar(ev, false);
  }

  // ---- admin

  function handleAdminList(req, res) {
    if (!checkBasicAuth(req)) return denyAdmin(res);
    sendHtml(res, 200, eventsListHtml(listEvents()));
  }

  function handleAdminEventSheet(req, res, id) {
    if (!checkBasicAuth(req)) return denyAdmin(res);
    const row = getRow(id);
    if (!row) return sendHtml(res, 404, statusPage('Event sheet not found', 'Open the event sheet from the Events page.'));
    sendHtml(res, 200, eventSheetHtml(evFromRow(row), { client: clientUrl(id) }));
  }

  async function handleAdminAction(req, res) {
    if (!checkBasicAuth(req)) return denyAdmin(res);
    if (!db) return sendJson(res, 503, { ok: false, error: 'The database is not available.' });
    let b;
    try { b = await readJsonBody(req, 10000); } catch { return sendJson(res, 400, { ok: false, error: 'Invalid request.' }); }
    const row = getRow(String(b.id || ''));
    if (!row) return sendJson(res, 404, { ok: false, error: 'That event was not found.' });
    const action = b.action;
    const now = new Date().toISOString();
    const note = cleanText(b.note, 1000);

    // Removes a worksheet for good. Only for a cancelled event that was never confirmed (a test
    // or an abandoned inquiry): a confirmed booking keeps its record, and nothing was ever put
    // on the calendar for this one. The client's private link stops working.
    if (action === 'delete') {
      if (row.status !== 'cancelled' || row.confirmed_at) return sendJson(res, 409, { ok: false, error: 'Only a cancelled event that was never confirmed can be deleted.' });
      try {
        db.prepare('DELETE FROM event_reminders WHERE event_id = ?').run(row.id);
        db.prepare('DELETE FROM event_worksheets WHERE id = ?').run(row.id);
      } catch (err) {
        console.error('Event delete error:', err.message);
        return sendJson(res, 500, { ok: false, error: 'Could not delete that.' });
      }
      return sendJson(res, 200, { ok: true, message: 'Deleted.' });
    }

    if (action === 'cancel') {
      if (row.status === 'cancelled') return sendJson(res, 409, { ok: false, error: 'This event is already cancelled.' });
      updateRow(row.id, { status: 'cancelled', cancelled_at: now, cancel_note: note, updated_at: now });
      const ev = evFromRow(getRow(row.id));
      sendJson(res, 200, { ok: true, message: 'Cancelled.' });
      if (hasResend()) {
        const m = EMAILS.cancelledRecord(ev);
        sendEmail({ to: VENUE.notifyTo, subject: m.subject, text: m.text, html: m.html }).catch((err) => console.error('Event cancel record email error:', err.message));
      }
      if (row.confirmed_at) syncCalendar(ev, false);
      return;
    }

    if (action !== 'confirm' && action !== 'update') return sendJson(res, 400, { ok: false, error: 'Unknown action.' });
    if (row.status === 'cancelled') return sendJson(res, 409, { ok: false, error: 'This event is cancelled.' });
    if (action === 'confirm' && row.status !== 'new') return sendJson(res, 409, { ok: false, error: 'This date is already confirmed.' });
    if (action === 'update' && row.status !== 'confirmed') return sendJson(res, 409, { ok: false, error: 'Confirm the date first.' });
    const amount = r2(b.amount);
    if (!(amount >= 0 && amount <= 1000000)) return sendJson(res, 400, { ok: false, error: 'Enter the deposit amount received.' });
    if (action === 'confirm' && !(amount > 0)) return sendJson(res, 400, { ok: false, error: 'Enter the deposit amount received.' });
    const on = validYmd(cleanLine(b.on, 10)) ? cleanLine(b.on, 10) : chicagoToday();
    const method = cleanLine(b.method, 40);
    const minRaw = b.min === '' || b.min == null ? 0 : r2(b.min);
    if (!(minRaw >= 0 && minRaw <= 1000000)) return sendJson(res, 400, { ok: false, error: 'Check the food and beverage minimum.' });
    const patch = { dep_amount: amount, dep_on: on, dep_method: method, fb_min: minRaw, staff_note: note, updated_at: now };
    if (action === 'confirm') { patch.status = 'confirmed'; patch.confirmed_at = now; }
    updateRow(row.id, patch);
    const ev = evFromRow(getRow(row.id));

    if (action === 'confirm') {
      sendJson(res, 200, { ok: true, message: 'Confirmed. It is going on the events calendar.' });
      syncCalendar(ev, true);
      if (hasResend()) {
        const rec = EMAILS.confirmedRecord(ev);
        sendEmail({ to: VENUE.notifyTo, subject: rec.subject, text: rec.text, html: rec.html }).catch((err) => console.error('Event confirm record email error:', err.message));
        if (b.email !== false) {
          const m = EMAILS.clientConfirmed(ev, clientUrl(ev.id));
          sendEmail({ to: ev.email, subject: m.subject, text: m.text, html: m.html, replyTo: VENUE.eventsEmail }).catch((err) => console.error('Event confirmed client email error:', err.message));
        }
      }
    } else {
      sendJson(res, 200, { ok: true, message: 'Saved.' });
      syncCalendar(ev, false);
    }
  }

  // ---- reminders
  //
  // runReminders() is called hourly from server.cjs and never sends before 9 AM
  // Central. Each reminder goes once per event (recorded in event_reminders), so
  // a redeploy never resends.

  function dueReminders(today) {
    if (!db) return [];
    const rows = db.prepare("SELECT id, ref, status, event_date, confirmed_at, created_at, count_final FROM event_worksheets WHERE status IN ('new', 'confirmed') AND event_date >= ?").all(today);
    const sent = new Set(db.prepare('SELECT event_id, kind FROM event_reminders').all().map((r) => `${r.event_id}:${r.kind}`));
    return planReminders(rows, today).filter((p) => !sent.has(`${p.row.id}:${p.kind}`));
  }

  function reminderMail(p) {
    const row = getRow(p.row.id);
    if (!row) return null;
    const ev = evFromRow(row);
    if (p.kind === 'client_details_early' || p.kind === 'client_details_final') {
      const dueYmd = addDays(ev.date, -FINAL_COUNT_DAYS);
      const m = EMAILS.detailsReminder(ev, clientUrl(ev.id), dueYmd, p.toEvent - FINAL_COUNT_DAYS);
      return { to: ev.email, subject: m.subject, text: m.text, html: m.html, replyTo: VENUE.eventsEmail };
    }
    let m;
    if (p.kind === 'staff_final_count') m = EMAILS.finalCountStaff(ev, sheetUrl(ev.id), p.toEvent - FINAL_COUNT_DAYS);
    else if (p.kind === 'staff_tomorrow') m = EMAILS.eventBriefStaff(ev, sheetUrl(ev.id), p.toEvent);
    else m = EMAILS.unconfirmedStaff(ev, sheetUrl(ev.id), p.waiting);
    return { to: VENUE.notifyTo, subject: m.subject, text: m.text, html: m.html };
  }

  // Sends what is due. { dry: true } only reports it. Unless { force: true },
  // nothing goes out before 9 AM Central.
  async function runReminders({ dry = false, force = false } = {}) {
    if (!db || !hasResend()) return [];
    if (!dry && !force && chicagoHour() < 9) return [];
    const results = [];
    for (const p of dueReminders(chicagoToday())) {
      const entry = { ref: p.row.ref, kind: p.kind, toEvent: p.toEvent, sent: false };
      if (dry) { results.push(entry); continue; }
      try {
        const mail = reminderMail(p);
        if (!mail) {
          entry.error = 'could not open the event';
        } else {
          const result = await sendEmail(mail);
          if (result.status < 200 || result.status >= 300) throw new Error(`Resend status ${result.status}`);
          db.prepare('INSERT OR IGNORE INTO event_reminders (event_id, kind, sent_at) VALUES (?, ?, ?)').run(p.row.id, p.kind, new Date().toISOString());
          entry.sent = true;
        }
      } catch (err) {
        entry.error = err.message;
        console.error(`Reminder ${p.kind} for ${p.row.ref} failed:`, err.message);
      }
      results.push(entry);
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
    return results;
  }

  // Staff can see what is due, or send it now: POST /admin/reminders/run?send=1
  async function handleAdminReminders(req, res, send) {
    if (!checkBasicAuth(req)) return denyAdmin(res);
    if (!db) return sendJson(res, 503, { ok: false, error: 'The database is not available.' });
    const results = await runReminders({ dry: !send, force: true });
    sendJson(res, 200, { ok: true, sending: !!send, today: chicagoToday(), results });
  }

  return { handleView, handleSubmit, handleAdminList, handleAdminAction, handleAdminEventSheet, handleAdminReminders, runReminders, previewEmails };
}

module.exports = {
  createEventHandlers,
  // Exposed so the pages, validation and reminders can be exercised without a server.
  _test: { parseSubmission, worksheetHtml, eventSheetHtml, eventsListHtml, planReminders, runOfShow, flagsFor, computeTotals, blankAnswers, sampleEvent, previewEmails, EMAILS, barWindow, changedLabels, estimateLines },
};
