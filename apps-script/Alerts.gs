/**
 * Сповіщення про проблеми станції — Берестейський, 125
 * Другий файл у тому ж проєкті «Deye proxy» (Файли → + → Скрипт → назва Alerts).
 * Раз на 5 хв перевіряє станцію і пише в Telegram-групу та/або на email.
 *
 * Властивості скрипта (Налаштування проєкту → Властивості скрипта):
 *   ALERT_EMAILS — адреси через кому: oleh@gmail.com, alina@gmail.com
 *   TG_TOKEN     — токен бота від @BotFather (необов'язково)
 *   TG_CHAT      — ID групи/чату, кілька — через кому (заповнить tgFindChat)
 *
 * Запуск:
 *   1) tgFindChat — якщо потрібен Telegram (див. інструкцію);
 *   2) testAlerts — надсилає тестове повідомлення всім отримувачам;
 *   3) setupAlerts — вмикає перевірку раз на 5 хв (один раз).
 */
var SITE_URL = 'https://oleh-kliapko.github.io/dbzh-berestejskyi-125/#stantsii';
var A = {
  staleMin: 20,     // станція не на зв'язку довше, ніж стільки хвилин
  pumpsMinW: 300,   // при відключенні насоси мають брати більше (зазвичай ~2,5 кВт)
  socWarn: 30,      // %, попередження при відключенні
  socCrit: 15,      // %, критично (станція вимикається на ~10 %)
  coldC: 3,         // °C, батареї надто холодні
  apiFailMin: 30,   // Deye не віддає дані довше, ніж стільки хвилин
  remindMin: 180,   // нагадувати про невирішену критичну проблему раз на 3 год
};

function hm_(ms) { return Utilities.formatDate(new Date(ms), TZ, 'HH:mm'); }

/** Головна перевірка — її запускає тригер кожні 5 хв. */
function checkAlerts() {
  var p = props_();
  var st = JSON.parse(p.getProperty('ALERT_STATE') || '{}');
  var now = Date.now();
  var found = {}; // ключ → { level, text }
  var hold = {};  // що зараз неможливо перевірити — не вважаємо вирішеним

  var res = null, err = null;
  try { res = latest_(); } catch (e) { err = String(e.message || e).slice(0, 150); }

  if (err || !res || !res.station || res.station.batterySOC == null) {
    var since = (st._apiFail && st._apiFail.since) || now;
    st._apiFail = { since: since };
    if (now - since >= A.apiFailMin * 60000)
      found.api = { level: 'warn', text: 'Не вдається отримати дані з Deye Cloud з ' + hm_(since) + '. ' +
        'Можливо, забрали доступ до станції або збій хмари. ' + (err ? 'Помилка: ' + err : '') };
    Object.keys(st).forEach(function (k) { hold[k] = 1; });
  } else {
    delete st._apiFail;
    var d = res.station, det = res.details || {}, al = res.alerts || {};
    var soc = Number(d.batterySOC), load = Number(d.consumptionPower) || 0;
    var dis = Number(d.dischargePower) || 0, bp = Number(d.batteryPower) || 0;
    if (!dis && bp > 0) dis = bp;

    // 1. Зв'язок
    var lu = Math.max(Number(d.lastUpdateTime) || 0, Number(det.invTime) || 0) * 1000;
    var stale = lu && now - lu > A.staleMin * 60000;
    if (stale) found.offline = { level: 'crit', text: 'Станція не на зв’язку з ' + hm_(lu) + '. ' +
      'Можливо, вимкнувся роутер в ІТП або інвертор. Насоси могли залишитися без живлення — перевірте на місці.' };

    if (stale) ['pumps', 'socCrit', 'socWarn', 'batt', 'cold'].forEach(function (k) { hold[k] = 1; });
    else {
      // 2. Чи є світло — як на сайті: напруга фаз, інакше потік з мережі
      var gv = det.phases && det.phases.grid, gridOn;
      if (gv && gv.some(function (v) { return v != null; })) gridOn = gv.some(function (v) { return v > 100; });
      else gridOn = d.wirePower != null ? Number(d.wirePower) > 50 : dis < load * 0.5;

      if (!gridOn) {
        // 3. Насоси не працюють під час відключення (випадок 17.12)
        if (load < A.pumpsMinW) {
          var n = ((st._lowLoad || {}).n || 0) + 1;
          st._lowLoad = { n: n };
          if (n >= 2) found.pumps = { level: 'crit', text: 'Світла немає, а станція віддає лише ' + Math.round(load) + ' Вт — ' +
            'схоже, насоси опалення/ГВП не працюють. Перевірте інвертор (налаштування струму, помилки на екрані).' };
        } else delete st._lowLoad;
        // 4. Заряд
        var left = dis > 0 ? ' Вистачить приблизно на ' + String(Math.max(0, Math.round((soc - 10) / 100 * 64000 / dis * 10) / 10)).replace('.', ',') + ' год.' : '';
        if (soc <= A.socCrit) found.socCrit = { level: 'crit', text: 'Світла немає, заряд батарей лише ' + soc + ' %.' + left + ' Скоро станція вимкнеться.' };
        else if (soc <= A.socWarn) found.socWarn = { level: 'warn', text: 'Світла немає, заряд батарей ' + soc + ' %.' + left };
      } else delete st._lowLoad;

      // 5. Батареї
      if (det.battAlarms > 0) found.batt = { level: 'warn', text: 'Батареї повідомляють про аварію (кодів: ' + det.battAlarms + '). Подивіться в застосунку Deye Cloud.' };
      if (det.battTemp && det.battTemp.min != null && det.battTemp.min <= A.coldC)
        found.cold = { level: 'warn', text: 'Батареї дуже холодні: ' + det.battTemp.min + ' °C. На морозі вони гірше віддають і не заряджаються.' };
    }

    // 6. Нові попередження самої станції (коди F.., W..)
    var seenRaw = p.getProperty('ALERT_SEEN'), seen = JSON.parse(seenRaw || '[]');
    var fresh = (al.items || []).filter(function (a) { return seen.indexOf(a.text + '|' + a.time) < 0; });
    if (fresh.length) {
      var lines = fresh.map(function (a) {
        var t = Number(a.time); if (t && t < 1e12) t *= 1000;
        return '• ' + a.text + (t ? ' (' + hm_(t) + ')' : '');
      });
      if (seenRaw != null) send_('warn', 'Станція повідомила про проблему:\n' + lines.join('\n'));
      seen = fresh.map(function (a) { return a.text + '|' + a.time; }).concat(seen).slice(0, 50);
    }
    if (fresh.length || seenRaw == null) p.setProperty('ALERT_SEEN', JSON.stringify(seen)); // перший запуск лише запам'ятовує старі
  }

  // Надсилаємо лише зміни: нова проблема, нагадування, «все гаразд»
  Object.keys(found).forEach(function (k) {
    var f = found[k], s = st[k];
    if (!s) { send_(f.level, f.text); st[k] = { since: now, last: now }; }
    else if (f.level === 'crit' && now - s.last >= A.remindMin * 60000) {
      send_(f.level, 'Досі не вирішено (з ' + hm_(s.since) + '): ' + f.text); s.last = now;
    }
  });
  Object.keys(st).forEach(function (k) {
    if (k.charAt(0) === '_' || found[k] || hold[k]) return;
    if (!(k === 'socWarn' && found.socCrit)) send_('ok', okText_(k, st[k].since));
    delete st[k];
  });
  p.setProperty('ALERT_STATE', JSON.stringify(st));
}

function okText_(k, since) {
  var t = {
    offline: 'Станція знову на зв’язку.', pumps: 'Насоси знову працюють або світло повернулося.',
    socCrit: 'Заряд батарей більше не критичний.', socWarn: 'Заряд батарей у нормі.',
    batt: 'Аварія батарей зникла.', cold: 'Температура батарей у нормі.', api: 'Дані з Deye Cloud знову надходять.',
  }[k] || 'Проблема зникла.';
  return t + ' (проблема була з ' + hm_(since) + ')';
}

function send_(level, text) {
  var icon = { crit: '🚨', warn: '⚠️', ok: '✅', test: '🔔' }[level] || '';
  var title = 'ДБЖ опалення (Берестейський, 125)';
  var body = icon + ' ' + title + '\n' + text + '\n\nСтан наживо: ' + SITE_URL;
  var p = props_(), fails = [];

  var tok = (p.getProperty('TG_TOKEN') || '').trim();
  (p.getProperty('TG_CHAT') || '').split(',').map(function (s) { return s.trim(); }).filter(String).forEach(function (chat) {
    if (!tok) return;
    var r = UrlFetchApp.fetch('https://api.telegram.org/bot' + tok + '/sendMessage', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ chat_id: chat, text: body, disable_web_page_preview: true, disable_notification: level === 'ok' }),
    });
    if (r.getResponseCode() !== 200) fails.push('Telegram ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 100));
  });

  var emails = (p.getProperty('ALERT_EMAILS') || '').split(',').map(function (s) { return s.trim(); }).filter(String);
  if (emails.length) {
    try {
      MailApp.sendEmail({ to: emails.join(','), subject: icon + ' ' + title + ': ' + text.split(/[.\n]/)[0].slice(0, 80), body: body });
    } catch (e) { fails.push('Email: ' + (e.message || e)); }
  }
  if (fails.length) Logger.log('Не вдалося надіслати: ' + fails.join('; '));
  return fails;
}

/** Вмикає перевірку кожні 5 хв (запустити один раз; повторний запуск не створить дубль). */
function setupAlerts() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'checkAlerts') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('checkAlerts').timeBased().everyMinutes(5).create();
  checkAlerts();
  Logger.log('Готово: перевірка кожні 5 хв. Стан: ' + props_().getProperty('ALERT_STATE'));
}

/** Вимкнути сповіщення. */
function stopAlerts() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'checkAlerts') ScriptApp.deleteTrigger(t);
  });
  Logger.log('Сповіщення вимкнено.');
}

/** Тестове повідомлення всім отримувачам. */
function testAlerts() {
  var fails = send_('test', 'Тестове повідомлення. Якщо ви його бачите — сповіщення про аварії станції працюють.');
  Logger.log(fails.length ? 'Помилки: ' + fails.join('; ') : 'Надіслано. Перевірте Telegram і пошту (і папку «Спам»).');
}

/** Знаходить ID Telegram-групи: додайте бота в групу, напишіть у групі будь-що, потім запустіть. */
function tgFindChat() {
  var tok = (props_().getProperty('TG_TOKEN') || '').trim();
  if (!tok) throw new Error('Спершу заповніть властивість TG_TOKEN');
  var j = JSON.parse(UrlFetchApp.fetch('https://api.telegram.org/bot' + tok + '/getUpdates', { muteHttpExceptions: true }).getContentText());
  var chats = {};
  (j.result || []).forEach(function (u) {
    var m = u.message || u.my_chat_member || u.channel_post || {};
    if (m.chat) chats[m.chat.id] = (m.chat.title || m.chat.first_name || '') + ' (' + m.chat.type + ')';
  });
  var ids = Object.keys(chats);
  if (!ids.length) { Logger.log('Повідомлень не знайдено. Напишіть щось у групі, де є бот, і запустіть ще раз.'); return; }
  ids.forEach(function (id) { Logger.log(id + '  —  ' + chats[id]); });
  if (!props_().getProperty('TG_CHAT')) {
    var g = ids.filter(function (id) { return Number(id) < 0; })[0] || ids[0];
    props_().setProperty('TG_CHAT', g);
    Logger.log('Записав у TG_CHAT: ' + g + '. Якщо треба інший чат — виправте властивість вручну.');
  }
}
