/**
 * Deye proxy — Берестейський, 125
 * Окремий проєкт Apps Script (НЕ в таблиці зборів): тримає ключі Deye Cloud у
 * «Властивостях скрипта» й віддає сайту лише цифри станції.
 *
 * Властивості скрипта (Налаштування проєкту → Властивості скрипта):
 *   DEYE_APP_ID       — AppID з developer.deyecloud.com
 *   DEYE_APP_SECRET   — AppSecret
 *   DEYE_EMAIL        — email акаунта Deye Cloud
 *   DEYE_PASSWORD     — пароль акаунта Deye Cloud (скрипт сам перетворює його на SHA-256)
 *   DEYE_STATION_ID      — (необов'язково) ID станції опалення (ІТП); якщо порожньо — шукається сам
 *   DEYE_STATION_ID_VODA — (необов'язково) ID станції води (насосна); якщо порожньо — шукається за назвою «Насосна»
 *
 * Сайт питає: …/exec?st=opalennia (або без параметра) — станція опалення; …/exec?st=voda — станція води.
 * TOKEN / TOKEN_EXP скрипт записує сам.
 */
var BASE = 'https://eu1-developer.deyecloud.com/v1.0'; // дата-центр EMEA, APAC
var CACHE_SEC = 180; // як часто реально питаємо Deye (дані там оновлюються раз на 3–5 хв)

function props_() { return PropertiesService.getScriptProperties(); }

function sha256_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

function getToken_(force) {
  var p = props_();
  var tok = p.getProperty('TOKEN');
  var exp = Number(p.getProperty('TOKEN_EXP')) || 0;
  if (!force && tok && Date.now() < exp - 24 * 3600 * 1000) return tok;

  ['DEYE_APP_ID', 'DEYE_APP_SECRET', 'DEYE_EMAIL', 'DEYE_PASSWORD'].forEach(function (k) {
    if (!p.getProperty(k)) throw new Error('Не заповнена властивість скрипта ' + k);
  });
  var r = UrlFetchApp.fetch(BASE + '/account/token?appId=' + encodeURIComponent(p.getProperty('DEYE_APP_ID').trim()), {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({
      appSecret: p.getProperty('DEYE_APP_SECRET').trim(),
      email: p.getProperty('DEYE_EMAIL').trim(),
      password: sha256_(p.getProperty('DEYE_PASSWORD')),
    }),
  });
  var j = {};
  try { j = JSON.parse(r.getContentText()); } catch (e) {}
  if (!j.accessToken) throw new Error('Deye не видав токен: HTTP ' + r.getResponseCode() + ' ' + (j.msg || j.code || ''));
  p.setProperty('TOKEN', j.accessToken);
  p.setProperty('TOKEN_EXP', String(Date.now() + (Number(j.expiresIn) || 0) * 1000));
  return j.accessToken;
}

function api_(path, body, retried) {
  var r = UrlFetchApp.fetch(BASE + path, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'bearer ' + getToken_(!!retried) },
    payload: JSON.stringify(body || {}),
  });
  var code = r.getResponseCode();
  if ((code === 401 || code === 403) && !retried) return api_(path, body, true);
  var j = {};
  try { j = JSON.parse(r.getContentText()); } catch (e) {}
  if (code !== 200 || j.success === false) throw new Error('Deye ' + path + ': HTTP ' + code + ' ' + (j.msg || j.code || ''));
  return j;
}

function firstArray_(o) {
  if (Array.isArray(o)) return o;
  for (var k in o) if (o[k] && typeof o[k] === 'object') { var a = firstArray_(o[k]); if (a) return a; }
  return null;
}

// Станції: ключ сайту → властивість скрипта з ID і як знайти станцію за назвою, якщо ID ще не записаний
var STATIONS = {
  opalennia: { prop: 'DEYE_STATION_ID', match: null },
  voda: { prop: 'DEYE_STATION_ID_VODA', match: /насос|вод|pump|water/i },
};
var WATER_NAME = STATIONS.voda.match;
function stKey_(k) { return STATIONS[k] ? k : 'opalennia'; }

function stationId_(key) {
  key = stKey_(key);
  var cfg = STATIONS[key], p = props_();
  var id = p.getProperty(cfg.prop);
  if (id) return Number(id);
  var list = firstArray_(api_('/station/list', { page: 1, size: 20 })) || [];
  if (!list.length) throw new Error('У акаунті не знайдено жодної станції');
  var other = key === 'voda' ? p.getProperty(STATIONS.opalennia.prop) : p.getProperty(STATIONS.voda.prop);
  var pick = list.filter(function (x) {
    if (other && String(x.id) === String(other)) return false;
    var isWater = WATER_NAME.test(String(x.name || ''));
    return key === 'voda' ? isWater : !isWater;
  })[0];
  if (!pick) throw new Error(key === 'voda' ? 'Станцію води не знайдено в акаунті (у назві має бути «Насосна»)' : 'Станцію опалення не знайдено');
  p.setProperty(cfg.prop, String(pick.id));
  return Number(pick.id);
}

// Лише безпечні поля: числа, true/false і час оновлення. Ніяких ID, адрес, токенів.
function sanitize_(j) {
  var out = {};
  Object.keys(j).forEach(function (k) {
    var v = j[k];
    if (/id$|sn$|token|name|address|lat|lon|email|phone|^success$|^code$|^msg$/i.test(k)) return;
    if (typeof v === 'number' || typeof v === 'boolean' || /time|status/i.test(k)) out[k] = v;
  });
  return out;
}

var TZ = 'Europe/Kiev';
var INVERTER_TYPES = /INVERTER/i;

function num_(v) { var n = parseFloat(v); return isNaN(n) ? null : n; }
function items_(dd) {
  var m = {};
  (dd.dataList || dd.itemList || []).forEach(function (it) { m[String(it.key).trim()] = it.value; });
  return m;
}
function kyivMidnight_(d) {
  var day = Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
  var off = Utilities.formatDate(d, TZ, 'Z'); // +0200
  return { day: day, ms: Date.parse(day + 'T00:00:00' + off.slice(0, 3) + ':' + off.slice(3)) };
}

// Пристрої станції: кешуємо на 6 год (склад не змінюється)
function devices_(key) {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('devices_' + key);
  if (hit) return JSON.parse(hit);
  var st = api_('/station/device', { stationIds: [stationId_(key)], page: 1, size: 20 });
  var list = (st.deviceListItems || firstArray_(st) || []).map(function (d) {
    return { sn: String(d.deviceSn), type: String(d.deviceType || '') };
  });
  cache.put('devices_' + key, JSON.stringify(list), 6 * 3600);
  return list;
}

// Живі детальні дані: фази, температура батарей, аварійні коди, зв'язок
function details_(key) {
  var devs = devices_(key);
  var inv = devs.filter(function (d) { return INVERTER_TYPES.test(d.type); })[0];
  var batts = devs.filter(function (d) { return /BATTERY/i.test(d.type) && /^[0-9A-F]{10,}$/i.test(d.sn) && !/BM\d+$/i.test(d.sn); });
  var sns = [inv && inv.sn].concat(batts.map(function (b) { return b.sn; })).filter(Boolean).slice(0, 10);
  var lt = api_('/device/latest', { deviceList: sns });
  var out = { battTemp: null, battAlarms: 0, phases: null };
  var tmin = null, tmax = null, socs = [], bTime = 0;
  (lt.deviceDataList || []).forEach(function (dd) {
    var m = items_(dd);
    if (inv && String(dd.deviceSn) === inv.sn) {
      out.phases = {
        grid: [num_(m.GridVoltageL1), num_(m.GridVoltageL2), num_(m.GridVoltageL3)],
        load: [num_(m.LoadVoltageL1), num_(m.LoadVoltageL2), num_(m.LoadVoltageL3)],
      };
      out.gridRelay = m.GridRelayStatus || null;
      out.dailyConsumption = num_(m.DailyConsumption);
      out.invTime = dd.collectionTime || null;
      var bt = num_(m['Temperature- Battery']);
      if (bt != null && tmin == null) { tmin = tmax = bt; }
    } else {
      // Заряд із самих батарей (BMS) — запасний варіант, коли хмара не має даних інвертора
      var bs = num_(m.SOC);
      if (bs == null) Object.keys(m).some(function (k) { if (/soc/i.test(k)) { bs = num_(m[k]); return bs != null; } return false; });
      if (bs != null && bs >= 0 && bs <= 100) socs.push(bs);
      var ct = Number(dd.collectionTime) || 0; if (ct > 1e12) ct = Math.round(ct / 1000);
      if (ct > bTime) bTime = ct;
      var lo = num_(m.TemperatureCellMin), hi = num_(m.TemperatureCellMax);
      if (lo != null) tmin = (tmin == null || lo < tmin) ? lo : tmin;
      if (hi != null) tmax = (tmax == null || hi > tmax) ? hi : tmax;
      ['AlarmCode1', 'AlarmCode2', 'AlarmCode3', 'AlarmCode4'].forEach(function (k) {
        if (m[k] && !/^0+$/.test(String(m[k]).trim())) out.battAlarms++;
      });
    }
  });
  if (tmin != null) out.battTemp = { min: tmin, max: tmax };
  if (socs.length) out.batt = { soc: Math.round(socs.reduce(function (a, b) { return a + b; }, 0) / socs.length), time: bTime || null };
  else if (bTime) out.batt = { soc: null, time: bTime };
  return out;
}

// Історія за 24 год: заряд + чи було світло. Кеш 15 хв.
function history_(key) {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('history_' + key);
  if (hit) return JSON.parse(hit);
  var inv = devices_(key).filter(function (d) { return INVERTER_TYPES.test(d.type); })[0];
  if (!inv) return null;
  var now = new Date();
  var today = kyivMidnight_(now);
  var yday = kyivMidnight_(new Date(today.ms - 12 * 3600 * 1000));
  var pts = [];
  [yday.day, today.day].forEach(function (day) {
    var h = api_('/device/history', {
      deviceSn: inv.sn, startAt: day, endAt: day, granularity: 1,
      measurePoints: ['SOC', 'GridVoltageL1', 'GridVoltageL2', 'GridVoltageL3'],
    });
    (h.dataList || firstArray_(h) || []).forEach(function (row) {
      var m = items_(row);
      var t = Number(row.time);
      if (t > 1e12) t = Math.round(t / 1000);
      var soc = num_(m.SOC);
      if (!t || soc == null) return;
      var g = [num_(m.GridVoltageL1), num_(m.GridVoltageL2), num_(m.GridVoltageL3)];
      var off = g.every(function (v) { return v == null || v < 100; }) ? 1 : 0;
      pts.push([t, soc, off]);
    });
  });
  pts.sort(function (a, b) { return a[0] - b[0]; });
  var since = Math.floor(now.getTime() / 1000) - 24 * 3600;
  var series = pts.filter(function (p) { return p[0] >= since; });
  // Скільки сьогодні без світла. Якщо між двома замірами «без світла» є дірка в даних (логер був офлайн),
  // вважаємо, що світла не було весь цей час; на межі «без світла → є світло» рахуємо не більше 10 хв.
  var t0 = Math.floor(today.ms / 1000), nowS = Math.floor(now.getTime() / 1000), offSec = 0, outages = 0, prevOff = 0, first = true;
  for (var i = 0; i < pts.length; i++) {
    var p = pts[i];
    if (p[0] < t0) { prevOff = p[2]; continue; }
    if (first) { first = false; if (prevOff && p[2]) offSec += p[0] - t0; }
    if (p[2] && !prevOff) outages++;
    if (p[2]) {
      var nx = pts[i + 1];
      var dt = Math.max((nx ? nx[0] : nowS) - p[0], 0);
      offSec += (nx && nx[2]) ? dt : Math.min(dt, 600);
    }
    prevOff = p[2];
  }
  var res = { series: series, offTodayMin: Math.round(offSec / 60), outagesToday: outages };
  cache.put('history_' + key, JSON.stringify(res), 15 * 60);
  return res;
}

// Попередження станції за 24 год. Кеш 15 хв.
function alerts_(key) {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('alerts_' + key);
  if (hit) return JSON.parse(hit);
  var end = Math.floor(Date.now() / 1000);
  var r = api_('/station/alertList', { stationId: stationId_(key), startTimestamp: end - 24 * 3600, endTimestamp: end, page: 1, size: 20 });
  var list = firstArray_(r) || [];
  var items = list.slice(0, 5).map(function (a) {
    var text = '', time = null;
    Object.keys(a).forEach(function (k) {
      if (!text && /name|desc|content|msg|title/i.test(k) && typeof a[k] === 'string' && a[k]) text = a[k];
      if (!time && /time/i.test(k) && a[k]) time = a[k];
    });
    return { text: text || 'Попередження', time: time };
  });
  var res = { count: Number(r.total) || list.length, items: items };
  cache.put('alerts_' + key, JSON.stringify(res), 15 * 60);
  return res;
}

function latest_(key) {
  key = stKey_(key);
  var cache = CacheService.getScriptCache();
  var hit = cache.get('latest3_' + key);
  if (hit) return JSON.parse(hit);
  var res = { ok: true, st: key, errors: [] };
  res.station = sanitize_(api_('/station/latest', { stationId: stationId_(key) }));
  [['details', details_], ['history', history_], ['alerts', alerts_]].forEach(function (x) {
    try { res[x[0]] = x[1](key); } catch (e) { res.errors.push(x[0] + ': ' + String(e.message || e).slice(0, 120)); }
  });
  res.fetchedAt = new Date().toISOString();
  cache.put('latest3_' + key, JSON.stringify(res), CACHE_SEC);
  return res;
}

function doGet(e) {
  var key = stKey_(e && e.parameter && e.parameter.st);
  var res;
  try { res = latest_(key); }
  catch (err) { res = { ok: false, st: key, error: String(err.message || err).slice(0, 200) }; }
  return ContentService.createTextOutput(JSON.stringify(res)).setMimeType(ContentService.MimeType.JSON);
}

/** Перевірка станції води: запустіть вручну (▶ Run). Покаже, яку станцію знайдено і що отримає сайт. */
function testVoda() {
  var list = firstArray_(api_('/station/list', { page: 1, size: 20 })) || [];
  Logger.log('Станції в акаунті:');
  list.forEach(function (x) { Logger.log('  id=' + x.id + '  ' + x.name); });
  Logger.log('Опалення: ' + stationId_('opalennia') + ' · Вода: ' + stationId_('voda'));
  CacheService.getScriptCache().removeAll(['latest3_voda', 'history_voda', 'alerts_voda', 'devices_voda']);
  var r = latest_('voda');
  var copy = JSON.parse(JSON.stringify(r));
  if (copy.history && copy.history.series) copy.history.series = '(' + r.history.series.length + ' точок)';
  Logger.log(JSON.stringify(copy, null, 2));
  // Сирі показники пристроїв станції води (без ключів і токенів) — щоб бачити, що реально приходить
  var devs = devices_('voda');
  Logger.log('Пристрої: ' + devs.map(function (d) { return d.type + ' ' + d.sn; }).join(', '));
  var lt = api_('/device/latest', { deviceList: devs.map(function (d) { return d.sn; }).slice(0, 10) });
  (lt.deviceDataList || []).forEach(function (dd) {
    var m = items_(dd);
    Logger.log('== ' + dd.deviceSn + ' час ' + dd.collectionTime + ': ' + Object.keys(m).filter(function (k) { return /soc|power|volt|curr|temp/i.test(k); }).map(function (k) { return k + '=' + m[k]; }).join('; ').slice(0, 900));
  });
}

/** Перевірка нової версії: що отримає сайт (без кешу). */
function test3() {
  CacheService.getScriptCache().removeAll(['latest3_opalennia', 'history_opalennia', 'alerts_opalennia', 'devices_opalennia']);
  var r = latest_('opalennia');
  var h = r.history;
  if (h && h.series) Logger.log('Історія: точок ' + h.series.length + ', перша ' + JSON.stringify(h.series[0]) + ', остання ' + JSON.stringify(h.series[h.series.length - 1]));
  var copy = JSON.parse(JSON.stringify(r));
  if (copy.history) copy.history.series = '(' + (h.series || []).length + ' точок)';
  Logger.log(JSON.stringify(copy, null, 2));
  var end = Math.floor(Date.now() / 1000);
  var raw = api_('/station/alertList', { stationId: stationId_('opalennia'), startTimestamp: end - 7 * 24 * 3600, endTimestamp: end, page: 1, size: 3 });
  Logger.log('Сирі попередження за 7 днів: ' + JSON.stringify(raw).slice(0, 1500));
}

/** Запустіть вручну (▶ Run) для перевірки. Журнал не містить ключів і токена. */
function test() {
  var list = firstArray_(api_('/station/list', { page: 1, size: 20 })) || [];
  Logger.log('Станції в акаунті:');
  list.forEach(function (s) { Logger.log('  id=' + s.id + '  ' + s.name); });
  Logger.log('Станція для сайту: ' + stationId_('opalennia'));
  Logger.log('Сирі дані station/latest:');
  Logger.log(JSON.stringify(api_('/station/latest', { stationId: stationId_('opalennia') }), null, 2));
  Logger.log('Що побачить сайт:');
  Logger.log(JSON.stringify(sanitize_(api_('/station/latest', { stationId: stationId_('opalennia') })), null, 2));
}

/** Розвідка: які пристрої є на станції і які показники віддає інвертор. Запустіть вручну. */
function test2() {
  var st = api_('/station/device', { stationIds: [stationId_('opalennia')], page: 1, size: 20 });
  var devs = st.deviceListItems || firstArray_(st) || [];
  Logger.log('Пристрої станції:');
  devs.forEach(function (d) {
    Logger.log('  ' + d.deviceType + '  SN=' + d.deviceSn + '  онлайн=' + d.connectStatus);
  });
  var sns = devs.map(function (d) { return String(d.deviceSn); }).slice(0, 10);
  if (!sns.length) return;
  var lt = api_('/device/latest', { deviceList: sns });
  (lt.deviceDataList || []).forEach(function (dd) {
    Logger.log('==== ' + dd.deviceSn + ' (' + (dd.deviceType || '') + '), показників: ' + (dd.dataList || dd.itemList || []).length);
    (dd.dataList || dd.itemList || []).forEach(function (it) {
      Logger.log(it.key + ' = ' + it.value + ' ' + (it.unit || ''));
    });
  });
}
