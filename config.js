window.SITE_CONFIG = {
  // Посилання на веб-застосунок Google Apps Script (див. README).
  // Поки воно порожнє, сайт показує знімок даних з data.json.
  dataUrl: 'https://script.google.com/macros/s/AKfycbwzdTRp6cQCEb-S37KgKNVNj6O-XZafb_RjkgG6RQNUR21rQBngQ4cZlQwVSXbYgm4B/exec',

  // Під'їзди: діапазони квартир (включно). Блок «По під'їздах» рахується з них.
  entrances: [
    { name: '1 під\'їзд', from: 1, to: 23 },
    { name: '2 під\'їзд', from: 24, to: 56 },
    { name: '3 під\'їзд', from: 57, to: 102 },
    { name: '4 під\'їзд', from: 103, to: 185 },
  ],

  // Витрати: етапи оплати інсталятору. Блок «Витрати» рахується з них.
  // status: 'paid' — сплачено, 'planned' — заплановано. date — коротко, напр. '09.12'.
  // Коли оплатили етап: змініть status на 'paid' і за потреби date.
  expenses: {
    vendor: 'ТОВ «ВіВіДі-Енерджі»',
    items: [
      { name: 'Завдаток на закупівлю обладнання', amount: 160000, status: 'paid', date: '08.12' },
      { name: 'Отримання обладнання', amount: 268388, status: 'planned', date: '09.12', note: 'після звірки серійних номерів' },
      { name: 'Монтаж і здача системи', amount: 108388, status: 'planned', note: 'після монтажу й перевірки роботи' },
    ],
  },

  // Контакти відповідальних, показуються внизу сторінки
  contacts: [
    { name: 'Олег Кляпко', apt: '45', phone: '067 304 17 11' },
    { name: 'Аліна Рухменьова', apt: '147', phone: '093 189 63 08' },
  ],
};
