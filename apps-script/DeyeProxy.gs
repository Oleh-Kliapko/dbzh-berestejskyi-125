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
 *   DEYE_STATION_ID   — (необов'язково) ID станції; якщо порожньо — береться перша станція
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

function stationId_() {
  var id = props_().getProperty('DEYE_STATION_ID');
  if (id) return Number(id);
  var list = firstArray_(api_('/station/list', { page: 1, size: 20 })) || [];
  if (!list.length) throw new Error('У акаунті не знайдено жодної станції');
  props_().setProperty('DEYE_STATION_ID', String(list[0].id));
  return Number(list[0].id);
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

function latest_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('latest');
  if (hit) return JSON.parse(hit);
  var data = sanitize_(api_('/station/latest', { stationId: stationId_() }));
  data.fetchedAt = new Date().toISOString();
  cache.put('latest', JSON.stringify(data), CACHE_SEC);
  return data;
}

function doGet() {
  var res;
  try { res = { ok: true, station: latest_() }; }
  catch (e) { res = { ok: false, error: String(e.message || e) }; }
  return ContentService.createTextOutput(JSON.stringify(res)).setMimeType(ContentService.MimeType.JSON);
}

/** Запустіть вручну (▶ Run) для перевірки. Журнал не містить ключів і токена. */
function test() {
  var list = firstArray_(api_('/station/list', { page: 1, size: 20 })) || [];
  Logger.log('Станції в акаунті:');
  list.forEach(function (s) { Logger.log('  id=' + s.id + '  ' + s.name); });
  Logger.log('Станція для сайту: ' + stationId_());
  Logger.log('Сирі дані station/latest:');
  Logger.log(JSON.stringify(api_('/station/latest', { stationId: stationId_() }), null, 2));
  Logger.log('Що побачить сайт:');
  Logger.log(JSON.stringify(sanitize_(api_('/station/latest', { stationId: stationId_() })), null, 2));
}

/** Розвідка: які пристрої є на станції і які показники віддає інвертор. Запустіть вручну. */
function test2() {
  var st = api_('/station/device', { stationIds: [stationId_()], page: 1, size: 20 });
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
