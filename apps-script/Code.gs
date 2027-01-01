/**
 * Дані для сайту збору на ДБЖ (пр. Берестейський, 125).
 *
 * Скрипт читає аркуш «Відомість» і віддає JSON для сайту.
 * Телефони маскуються ТУТ, на боці Google: повні номери в браузер не потрапляють.
 * Імена тих, хто ще не вніс і не запланував внесок, на сайт не передаються.
 * Якщо в «Примітках» є слово «відмова», квартира позначається як «відмовились»
 * (лише номер, без імені й тексту примітки).
 *
 * Таблиця витрат (шапка «Стаття витрат | Сума | Дата») теж іде на сайт:
 * назва, сплачена сума і дата кожного рядка, до рядка «Залишок…» або порожнього.
 *
 * onEdit автоматично ставить поточний час у клітинку праворуч від «Дані станом на».
 */

const SHEET_NAME = 'Відомість';
const STAMP_LABEL = 'Дані станом на';
const CACHE_KEY = 'site-data';
const CACHE_SECONDS = 60;

// Підписи шапки таблиці (рядок з «№ кв.»)
const COLS = {
  apt: '№ кв.',
  name: 'ПІБ платника',
  phone: 'Контактний телефон',
  amount: 'Сума внеску, грн',
  date: 'Дата внесення',
  note: 'Примітки',
  plan: 'Планові оплати',
  // Рішення щодо частки залишку: спершу «Остаточне рішення», якщо його немає — перша анкета
  choice: ['Остаточне рішення', 'Перше рішення по анкетам', 'Анкета: куди'],
  ballot: 'Сума за анкетою, грн',
  // Для підсумків опитування «до / після зборів»
  first: ['Перше рішення по анкетам', 'Анкета: куди'],
  share: 'Макс. ⅓ внеску, грн',
  // Фактична сума повернення (частка + доля нерозподіленого залишку)
  refundSum: 'Сума повернення, грн',
};

// Опитування: до зборів (перше рішення за анкетами) і після (повторне опитування).
// На сайт ідуть лише підсумки за варіантами — кількість квартир і сума часток.
const SURVEY_FIRST = ['ДБЖ для води', 'Шлагбаум', "Ліфти свого під'їзду", 'Резерв', 'Повернення', 'Без анкети'];
const SURVEY_FINAL = ['ДБЖ для води', 'Повернення', 'Чекаємо відповідь', 'Шлагбаум', "Ліфти свого під'їзду", 'Резерв'];

// Анкети на розподіл залишку: варіанти зі стовпця «Анкета: куди» (порядок = порядок на сайті).
// На сайт ідуть лише підсумки, без того, хто що обрав.
const BALLOT_OPTIONS = ['Резерв', 'ДБЖ для води', 'Шлагбаум', "Ліфти свого під'їзду"];
const BALLOT_REFUND = 'Повернено';
const BALLOT_LIFTS = "Ліфти свого під'їзду";
// Дата обіцяної оплати — стовпець із шапкою «Дата обіцянки» (зараз N). Беремо ЛИШЕ дату:
// довільний текст із цього стовпця (коментарі про мешканців) на сайт не йде.
const PLAN_DATE_HEADER = 'Дата обіцянки';
const PLAN_DATE_COL = 14; // N (запасний варіант, якщо немає шапки «Дата обіцянки»)
const ENTRANCES = [[1, 1, 23], [2, 24, 56], [3, 57, 102], [4, 103, 185]];

// Таблиця витрат: підписи шапки; читаємо рядки під нею до «Залишок…» або порожнього
const EXP = { name: 'Стаття витрат', amount: 'Сума', date: 'Дата', project: 'Проект', stop: 'залишок' };

// Підписи в шапці аркуша, значення стоїть праворуч
const INFO = {
  address: 'Адреса будинку',
  goal: 'Ціль збору',
  responsible: 'Відповідальна особа',
  refund: 'Умова повернення',
  totalApts: 'ВСЬОГО квартир в будинку',
};

function doGet() {
  const cache = CacheService.getScriptCache();
  let json = cache.get(CACHE_KEY);
  if (!json) {
    json = JSON.stringify(buildData_());
    cache.put(CACHE_KEY, json, CACHE_SECONDS);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

function onEdit(e) {
  const sheet = e.range.getSheet();
  if (sheet.getName() !== SHEET_NAME) return;
  const stamp = stampCell_(sheet);
  if (stamp && !(e.range.getRow() === stamp.getRow() && e.range.getColumn() === stamp.getColumn())) {
    stamp.setValue(new Date());
  }
  CacheService.getScriptCache().remove(CACHE_KEY);
}

function buildData_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME);
  const tz = ss.getSpreadsheetTimeZone();
  const range = sheet.getDataRange();
  const raw = range.getValues();
  const text = range.getDisplayValues();

  const headerRow = text.findIndex(row => row.some(c => c.trim() === COLS.apt));
  if (headerRow < 0) throw new Error('Не знайдено шапку таблиці зі стовпцем «' + COLS.apt + '»');
  const head = text[headerRow].map(c => c.trim());
  const col = {};
  Object.keys(COLS).forEach(k => {
    const names = [].concat(COLS[k]);
    col[k] = -1;
    for (let n = 0; n < names.length && col[k] < 0; n++) col[k] = head.indexOf(names[n]);
  });

  let planDateCol = head.indexOf(PLAN_DATE_HEADER);
  if (planDateCol < 0) planDateCol = PLAN_DATE_COL - 1 - range.getColumn() + 1;
  const planDate = i => {
    if (planDateCol < 0) return '';
    const v = raw[i][planDateCol];
    if (v instanceof Date) return Utilities.formatDate(v, tz, 'dd.MM');
    const m = String(v || '').trim().match(/^(\d{1,2})\.(\d{1,2})(?:\.\d{2,4})?$/);
    return m ? ('0' + m[1]).slice(-2) + '.' + ('0' + m[2]).slice(-2) : '';
  };

  const apartments = [];
  const ballots = {
    options: BALLOT_OPTIONS.map(name => ({ name: name, count: 0, amount: 0 })),
    lifts: ENTRANCES.map(e => ({ entrance: e[0], count: 0, amount: 0 })),
    refunded: { count: 0, amount: 0 },
    submitted: 0,
  };
  let collected = 0, paidCount = 0, forecast = 0, plannedCount = 0, refusedCount = 0, latestPayment = null;
  const mk = names => names.map(n => ({ name: n, count: 0, amount: 0 }));
  const survey = { first: mk(SURVEY_FIRST), final: mk(SURVEY_FINAL), refunded: 0 };
  const bump = (list, name, sum) => {
    const o = list.filter(x => norm_(x.name) === norm_(name))[0];
    if (o) { o.count++; o.amount += sum; }
  };
  const surveyName = (v, isFinal) => {
    const c = norm_(v);
    if (c === norm_(BALLOT_REFUND) || c === 'повернути') return 'Повернення';
    if (!c || c === 'без анкети' || c === 'немає відповіді') return isFinal ? 'Чекаємо відповідь' : 'Без анкети';
    const opt = BALLOT_OPTIONS.filter(o => norm_(o) === c)[0];
    return opt || (isFinal ? 'Чекаємо відповідь' : 'Без анкети');
  };

  for (let i = headerRow + 1; i < raw.length; i++) {
    const apt = text[i][col.apt].trim();
    if (!apt) continue;
    const amount = num_(raw[i][col.amount]);
    const plan = col.plan >= 0 ? num_(raw[i][col.plan]) : null;
    let svFirst = '', svFinal = '', svShare = 0, svBack = null;
    if (amount !== null && amount > 0 && col.first >= 0) {
      const share = (col.ballot >= 0 ? num_(raw[i][col.ballot]) : null) || (col.share >= 0 ? num_(raw[i][col.share]) : null) || 0;
      const fin = col.choice >= 0 && col.choice !== col.first ? text[i][col.choice] : '';
      const back = col.refundSum >= 0 ? num_(raw[i][col.refundSum]) : null;
      bump(survey.first, surveyName(text[i][col.first], false), share);
      const finName = surveyName(fin, true);
      bump(survey.final, finName, finName === 'Повернення' && back !== null ? back : share);
      if (norm_(fin) === norm_(BALLOT_REFUND)) survey.refunded++;
      // Для картки квартири: перше й остаточне рішення
      const f1 = norm_(text[i][col.first]);
      svFirst = !f1 || f1 === 'без анкети' ? '' : f1 === norm_(BALLOT_REFUND) ? 'Повернути кошти'
        : (BALLOT_OPTIONS.filter(o => norm_(o) === f1)[0] || String(text[i][col.first]).trim());
      const f2 = norm_(fin);
      svFinal = !f2 || f2 === 'немає відповіді' ? '' : f2 === 'повернути' ? 'Повернути'
        : f2 === norm_(BALLOT_REFUND) ? BALLOT_REFUND
        : (BALLOT_OPTIONS.filter(o => norm_(o) === f2)[0] || String(fin).trim());
      // Картка квартири: повернення показуємо як ⅓ внеску (стовпець «Макс. ⅓ внеску»).
      // Хто повернув кошти ще в першому опитуванні — фактично виплачену тоді суму («Сума за анкетою»).
      // Загальна сума повернень у «Русі коштів» і далі рахується зі «Суми повернення».
      const third = col.share >= 0 ? num_(raw[i][col.share]) : null;
      const isRefund = svFinal === 'Повернути' || svFinal === BALLOT_REFUND;
      svShare = share;
      svBack = isRefund ? (f1 === norm_(BALLOT_REFUND) || third === null ? share : third) : null;
    }
    const note = col.note >= 0 ? raw[i][col.note] : '';
    const noteText = col.note >= 0 ? text[i][col.note] : '';

    let myChoice = '', mySum = 0;
    if (amount !== null && amount > 0 && col.choice >= 0) {
      const choice = norm_(text[i][col.choice]);
      const sum = col.ballot >= 0 ? num_(raw[i][col.ballot]) || 0 : 0;
      if (choice === norm_(BALLOT_REFUND)) {
        const back = col.refundSum >= 0 ? num_(raw[i][col.refundSum]) : null;
        const sum = back !== null ? back : (col.ballot >= 0 ? num_(raw[i][col.ballot]) || 0 : 0);
        myChoice = BALLOT_REFUND; mySum = sum;
        ballots.refunded.count++;
        ballots.refunded.amount += sum;
      } else if (choice) {
        const opt = ballots.options.filter(o => norm_(o.name) === choice)[0];
        if (opt) {
          myChoice = opt.name; mySum = sum;
          opt.count++;
          opt.amount += sum;
          ballots.submitted++;
          if (choice === norm_(BALLOT_LIFTS)) {
            const n = parseInt(apt, 10);
            const e = ENTRANCES.filter(x => n >= x[1] && n <= x[2])[0];
            const l = e && ballots.lifts.filter(x => x.entrance === e[0])[0];
            if (l) { l.count++; l.amount += sum; }
          }
        }
      }
    }

    if (amount !== null && amount > 0) { // 0 = «Відсутнє рішення», це не внесок
      const date = raw[i][col.date];
      if (date instanceof Date && (!latestPayment || date > latestPayment)) latestPayment = date;
      const item = {
        apt: apt,
        status: 'paid',
        name: text[i][col.name].trim(),
        phone: maskPhone_(text[i][col.phone]),
        amount: amount,
        date: date instanceof Date ? Utilities.formatDate(date, tz, 'dd.MM.yyyy') : String(text[i][col.date]).trim(),
        method: paymentMethod_(note),
      };
      if (myChoice) { item.choice = myChoice; item.ballot = mySum; }
      if (col.first >= 0) { item.first = svFirst; item.final = svFinal; item.share = svShare; if (svBack !== null) item.back = svBack; }
      // Частково оплатили і ще доплатять: сума з «Планових оплат» іде в прогноз,
      // але квартира рахується один раз — серед тих, хто вніс
      if (plan !== null) {
        item.plan = plan;
        item.planDate = planDate(i);
        forecast += plan;
      }
      apartments.push(item);
      collected += amount;
      paidCount++;
    } else if (plan !== null) {
      apartments.push({
        apt: apt,
        status: 'planned',
        plan: plan,
        planDate: planDate(i) || (note instanceof Date ? Utilities.formatDate(note, tz, 'dd.MM') : ''),
      });
      forecast += plan;
      plannedCount++; // квартири, які ще нічого не внесли
    } else if (isRefusal_(noteText)) {
      apartments.push({ apt: apt, status: 'refused' });
      refusedCount++;
    } else {
      apartments.push({ apt: apt, status: 'none' });
    }
  }

  const stamp = stampCell_(sheet);
  const stampValue = stamp ? stamp.getValue() : null;
  const asOf = stampValue instanceof Date ? stampValue : latestPayment;
  const totalApts = num_(infoValue_(text, raw, INFO.totalApts, true)) || apartments.length;

  return {
    asOf: asOf ? Utilities.formatDate(asOf, tz, "dd.MM.yyyy HH:mm") : '',
    generatedAt: Utilities.formatDate(new Date(), tz, "dd.MM.yyyy HH:mm"),
    info: {
      address: infoValue_(text, raw, INFO.address),
      goal: infoValue_(text, raw, INFO.goal),
      responsible: infoValue_(text, raw, INFO.responsible),
      refund: infoValue_(text, raw, INFO.refund),
    },
    totals: {
      collected: collected,
      paidCount: paidCount,
      forecast: forecast,
      plannedCount: plannedCount,
      refusedCount: refusedCount,
      totalApts: totalApts,
    },
    apartments: apartments,
    expenses: expenses_(text, raw, tz),
    ballots: col.choice >= 0 ? ballots : null,
    survey: col.first >= 0 ? survey : null,
  };
}

// Рядки таблиці витрат: [{ name, amount, date }]. Немає таблиці — null.
function expenses_(text, raw, tz) {
  for (let r = 0; r < text.length; r++) {
    const c = text[r].findIndex(x => x.trim() === EXP.name);
    if (c < 0) continue;
    const head = text[r].map(x => x.trim());
    const ca = head.indexOf(EXP.amount, c + 1);
    const cd = head.indexOf(EXP.date, c + 1);
    const cp = head.indexOf(EXP.project);
    const out = [];
    for (let i = r + 1; i < text.length; i++) {
      const name = text[i][c].trim();
      if (!name || name.toLowerCase().indexOf(EXP.stop) === 0) break;
      const d = cd >= 0 ? raw[i][cd] : '';
      out.push({
        project: cp >= 0 ? text[i][cp].trim() : '',
        name: name,
        amount: (ca >= 0 ? num_(raw[i][ca]) : null) || 0,
        date: d instanceof Date ? Utilities.formatDate(d, tz, 'dd.MM') : (cd >= 0 ? text[i][cd].trim() : ''),
        iso: d instanceof Date ? Utilities.formatDate(d, tz, 'yyyy-MM-dd') : '',
      });
    }
    return out;
  }
  return null;
}

// «067 123 45 67» → «067 123 •• ••» (видно лише перші 6 цифр)
function maskPhone_(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.indexOf('380') === 0) digits = digits.slice(2); // +380… → 0…
  if (digits.length < 6) return '';
  return digits.slice(0, 3) + ' ' + digits.slice(3, 6) + ' •• ••';
}

// На сайт іде лише спосіб оплати, а не довільний текст примітки
function paymentMethod_(note) {
  const s = String(note || '').toLowerCase();
  if (s.indexOf('безгот') >= 0 || s.indexOf('картк') >= 0) return 'безготівка';
  if (s.indexOf('розписк') >= 0) return 'розписка';
  return '';
}

// «відмова», «Відмова від власників», «відмовились» тощо
function isRefusal_(note) {
  return String(note || '').toLowerCase().indexOf('відмов') >= 0;
}

// Порівняння варіантів без різниці в регістрі, пробілах і видах апострофа
function norm_(v) {
  return String(v || '').trim().toLowerCase().replace(/[’ʼ`]/g, "'").replace(/\s+/g, ' ');
}

function num_(v) {
  if (typeof v === 'number' && !isNaN(v)) return v;
  const s = String(v || '').replace(/[\s ]/g, '').replace(',', '.');
  return s !== '' && !isNaN(Number(s)) ? Number(s) : null;
}

function infoValue_(text, raw, label, wantRaw) {
  for (let r = 0; r < text.length; r++) {
    const c = text[r].findIndex(x => x.trim() === label);
    if (c < 0) continue;
    for (let j = c + 1; j < text[r].length; j++) {
      if (text[r][j].trim()) return wantRaw ? raw[r][j] : text[r][j].trim();
    }
  }
  return wantRaw ? null : '';
}

function stampCell_(sheet) {
  const found = sheet.createTextFinder(STAMP_LABEL).matchEntireCell(true).findNext();
  if (!found) return null;
  const merged = found.getMergedRanges();
  const lastCol = merged.length ? merged[0].getLastColumn() : found.getColumn();
  return sheet.getRange(found.getRow(), lastCol + 1);
}
