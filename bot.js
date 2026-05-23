/**
 * Dreinn VPN — Support Bot
 * ------------------------------------------------------------------
 * Single-file Node.js application:
 *   • Telegram support bot (categories, tickets, editable inline menu)
 *   • SQLite storage (better-sqlite3)
 *   • Admin Web App (Telegram Mini App) — minimalist dark/white panel
 *   • Live chat between admins and clients (panel auto-refreshes via polling)
 *   • Statuses, priorities, ratings, statistics, history, auto-cleanup
 *
 * The Web App is restricted to admin IDs listed in .env (ADMIN_IDS),
 * verified through Telegram WebApp initData (HMAC-SHA256 / WebAppData).
 *
 * Run:  npm install && npm start
 * ------------------------------------------------------------------
 */

'use strict';

require('dotenv').config();

const crypto = require('crypto');
const path = require('path');
const http = require('http');
const express = require('express');
const TelegramBot = require('node-telegram-bot-api');
const Database = require('better-sqlite3');

/* ============================================================== *
 *  CONFIG
 * ============================================================== */

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_IDS = String(process.env.ADMIN_IDS || '')
  .split(/[\s,]+/)
  .map((x) => x.trim())
  .filter(Boolean)
  .map(Number);
const WEBAPP_URL = (process.env.WEBAPP_URL || '').replace(/\/$/, '');
const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'support.db');
const AUTO_CLEAN_DAYS = Number(process.env.AUTO_CLEAN_DAYS || 30);
const INITDATA_TTL = Number(process.env.INITDATA_TTL || 86400); // seconds
// Premium / custom emoji require the bot owner to have Telegram Premium.
// Set USE_PREMIUM_EMOJI=false to fall back to plain unicode everywhere.
const PREMIUM = process.env.USE_PREMIUM_EMOJI !== 'false';

if (!BOT_TOKEN) {
  console.error('✖  BOT_TOKEN is missing in .env');
  process.exit(1);
}
if (ADMIN_IDS.length === 0) {
  console.error('✖  ADMIN_IDS is empty in .env — nobody could access the panel');
  process.exit(1);
}

const isAdmin = (id) => ADMIN_IDS.includes(Number(id));

/* ============================================================== *
 *  PREMIUM EMOJI
 *  pe(name)  -> inline HTML <tg-emoji> for message text
 *  ico(name) -> { icon_custom_emoji_id } spread for keyboard buttons
 * ============================================================== */

const EMOJI = {
  settings:   { id: '5870982283724328568', e: '⚙️' },
  profile:    { id: '5870994129244131212', e: '👤' },
  people:     { id: '5870772616305839506', e: '👥' },
  userOk:     { id: '5891207662678317861', e: '👤' },
  userNo:     { id: '5893192487324880883', e: '👤' },
  file:       { id: '5870528606328852614', e: '📁' },
  smile:      { id: '5870764288364252592', e: '🙂' },
  growth:     { id: '5870930636742595124', e: '📈' },
  stats:      { id: '5870921681735781843', e: '📊' },
  house:      { id: '5873147866364514353', e: '🏘' },
  lockClosed: { id: '6037249452824072506', e: '🔒' },
  lockOpen:   { id: '6037496202990194718', e: '🔓' },
  megaphone:  { id: '6039422865189638057', e: '📣' },
  check:      { id: '5870633910337015697', e: '✅' },
  cross:      { id: '5870657884844462243', e: '❌' },
  pencil:     { id: '5870676941614354370', e: '🖋' },
  trash:      { id: '5870875489362513438', e: '🗑' },
  down:       { id: '5893057118545646106', e: '📰' },
  clip:       { id: '6039451237743595514', e: '📎' },
  link:       { id: '5769289093221454192', e: '🔗' },
  info:       { id: '6028435952299413210', e: 'ℹ️' },
  bot:        { id: '6030400221232501136', e: '🤖' },
  eye:        { id: '6037397706505195857', e: '👁' },
  hidden:     { id: '6037243349675544634', e: '👁' },
  send:       { id: '5963103826075456248', e: '⬆️' },
  download:   { id: '6039802767931871481', e: '⬇️' },
  bell:       { id: '6039486778597970865', e: '🔔' },
  gift:       { id: '6032644646587338669', e: '🎁' },
  clock:      { id: '5983150113483134607', e: '⏰' },
  party:      { id: '6041731551845159060', e: '🎉' },
  write:      { id: '5870753782874246579', e: '✍️' },
  media:      { id: '6035128606563241721', e: '🖼' },
  geo:        { id: '6042011682497106307', e: '📍' },
  wallet:     { id: '5769126056262898415', e: '👛' },
  box:        { id: '5884479287171485878', e: '📦' },
  calendar:   { id: '5890937706803894250', e: '📅' },
  tag:        { id: '5886285355279193209', e: '🏷' },
  timePassed: { id: '5775896410780079073', e: '🕓' },
  apps:       { id: '5778672437122045013', e: '📦' },
  brush:      { id: '6050679691004612757', e: '🖌' },
  money:      { id: '5904462880941545555', e: '🪙' },
  code:       { id: '5940433880585605708', e: '🔨' },
  loading:    { id: '5345906554510012647', e: '🔄' },
};

function pe(name) {
  const x = EMOJI[name];
  if (!x) return '';
  return PREMIUM ? `<tg-emoji emoji-id="${x.id}">${x.e}</tg-emoji>` : x.e;
}
function ico(name) {
  const x = EMOJI[name];
  if (!x || !PREMIUM) return {};
  return { icon_custom_emoji_id: x.id };
}
// Strip <tg-emoji> tags as a safety net if a send is rejected.
function stripPremium(text) {
  return String(text).replace(/<tg-emoji[^>]*>(.*?)<\/tg-emoji>/g, '$1');
}
function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/* ============================================================== *
 *  DOMAIN MAPS
 * ============================================================== */

const CATEGORIES = {
  connection: { emoji: 'box',    title: 'Подключение и установка' },
  payment:    { emoji: 'wallet', title: 'Оплата и подписка' },
  technical:  { emoji: 'code',   title: 'Технические проблемы' },
  speed:      { emoji: 'growth', title: 'Скорость и стабильность' },
  other:      { emoji: 'info',   title: 'Другой вопрос' },
};

const STATUS = {
  open:        { label: 'Открыт',     emoji: 'megaphone' },
  in_progress: { label: 'В работе',   emoji: 'loading' },
  waiting:     { label: 'Ждёт ответа', emoji: 'clock' },
  closed:      { label: 'Закрыт',     emoji: 'lockClosed' },
};
const OPEN_STATES = ['open', 'in_progress', 'waiting'];

const PRIORITY = {
  low:    { label: 'Низкий' },
  medium: { label: 'Средний' },
  high:   { label: 'Высокий' },
  urgent: { label: 'Срочный' },
};

const now = () => Math.floor(Date.now() / 1000);

/* ============================================================== *
 *  DATABASE
 * ============================================================== */

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    user_id    INTEGER PRIMARY KEY,
    username   TEXT,
    first_name TEXT,
    last_name  TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tickets (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id           INTEGER NOT NULL,
    category          TEXT NOT NULL,
    subject           TEXT NOT NULL,
    status            TEXT NOT NULL DEFAULT 'open',
    priority          TEXT NOT NULL DEFAULT 'medium',
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL,
    first_response_at INTEGER,
    closed_at         INTEGER,
    closed_by         INTEGER,
    rating            INTEGER,
    rating_comment    TEXT,
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS messages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id   INTEGER NOT NULL,
    sender      TEXT NOT NULL,           -- 'user' | 'admin' | 'system'
    sender_id   INTEGER,
    sender_name TEXT,
    text        TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS quick_replies (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    text       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_tickets_status   ON tickets(status);
  CREATE INDEX IF NOT EXISTS idx_tickets_user     ON tickets(user_id);
  CREATE INDEX IF NOT EXISTS idx_tickets_updated  ON tickets(updated_at);
  CREATE INDEX IF NOT EXISTS idx_messages_ticket  ON messages(ticket_id);
`);

// Seed default quick replies once.
if (db.prepare('SELECT COUNT(*) c FROM quick_replies').get().c === 0) {
  const seed = db.prepare('INSERT INTO quick_replies (text, created_at) VALUES (?, ?)');
  [
    'Здравствуйте! Спасибо за обращение, уже разбираемся.',
    'Подскажите, пожалуйста, какое у вас устройство и приложение?',
    'Попробуйте переустановить конфигурацию и переподключиться.',
    'Проблема решена? Можем закрывать обращение?',
    'Спасибо за ожидание! Готово, всё должно работать.',
  ].forEach((t) => seed.run(t, now()));
}

/* ---- prepared queries ---- */
const Q = {
  upsertUser: db.prepare(`
    INSERT INTO users (user_id, username, first_name, last_name, created_at)
    VALUES (@user_id, @username, @first_name, @last_name, @created_at)
    ON CONFLICT(user_id) DO UPDATE SET
      username = excluded.username,
      first_name = excluded.first_name,
      last_name = excluded.last_name`),
  getUser: db.prepare('SELECT * FROM users WHERE user_id = ?'),

  insertTicket: db.prepare(`
    INSERT INTO tickets (user_id, category, subject, status, priority, created_at, updated_at)
    VALUES (@user_id, @category, @subject, 'open', @priority, @ts, @ts)`),
  getTicket: db.prepare('SELECT * FROM tickets WHERE id = ?'),
  touchTicket: db.prepare('UPDATE tickets SET updated_at = ? WHERE id = ?'),
  setStatus: db.prepare('UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?'),
  setPriority: db.prepare('UPDATE tickets SET priority = ?, updated_at = ? WHERE id = ?'),
  setFirstResponse: db.prepare(
    'UPDATE tickets SET first_response_at = ? WHERE id = ? AND first_response_at IS NULL'),
  closeTicket: db.prepare(
    `UPDATE tickets SET status = 'closed', closed_at = ?, closed_by = ?, updated_at = ? WHERE id = ?`),
  setRating: db.prepare('UPDATE tickets SET rating = ?, rating_comment = ? WHERE id = ?'),

  userOpenTicket: db.prepare(
    `SELECT * FROM tickets WHERE user_id = ? AND status IN ('open','in_progress','waiting')
     ORDER BY updated_at DESC LIMIT 1`),
  userTickets: db.prepare(
    'SELECT * FROM tickets WHERE user_id = ? ORDER BY updated_at DESC LIMIT 20'),

  insertMessage: db.prepare(`
    INSERT INTO messages (ticket_id, sender, sender_id, sender_name, text, created_at)
    VALUES (@ticket_id, @sender, @sender_id, @sender_name, @text, @ts)`),
  ticketMessages: db.prepare('SELECT * FROM messages WHERE ticket_id = ? ORDER BY id ASC'),

  quickReplies: db.prepare('SELECT * FROM quick_replies ORDER BY id ASC'),
  addQuick: db.prepare('INSERT INTO quick_replies (text, created_at) VALUES (?, ?)'),
  delQuick: db.prepare('DELETE FROM quick_replies WHERE id = ?'),
};

/* compose a ticket list row for the panel (with user + last message) */
const listTicketsStmt = (where) => db.prepare(`
  SELECT t.*, u.username, u.first_name, u.last_name,
         (SELECT text FROM messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_text,
         (SELECT COUNT(*) FROM messages m WHERE m.ticket_id = t.id) AS msg_count
  FROM tickets t JOIN users u ON u.user_id = t.user_id
  ${where}
  ORDER BY (t.status = 'closed') ASC,
           CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END ASC,
           t.updated_at DESC
  LIMIT 200`);

function userLabel(u) {
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
  if (name && u.username) return `${name} (@${u.username})`;
  if (name) return name;
  if (u.username) return `@${u.username}`;
  return `ID ${u.user_id}`;
}

/* ============================================================== *
 *  TELEGRAM BOT
 * ============================================================== */

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

// in-memory conversational state for the FSM-like flows
const state = new Map(); // userId -> { step, category?, ticketId? }

bot.setMyCommands([
  { command: 'start', description: 'Главное меню' },
  { command: 'help', description: 'Помощь и FAQ' },
]).catch(() => {});

/* --- resilient senders: retry without premium emoji on entity errors --- */
async function send(chatId, text, extra = {}) {
  const opts = { parse_mode: 'HTML', disable_web_page_preview: true, ...extra };
  try {
    return await bot.sendMessage(chatId, text, opts);
  } catch (e) {
    if (/EMOJI|entities|BUTTON_ICON/i.test(e.message || '')) {
      return bot.sendMessage(chatId, stripPremium(text), { ...opts, reply_markup: undefined });
    }
    throw e;
  }
}
async function edit(text, extra = {}) {
  const opts = { parse_mode: 'HTML', disable_web_page_preview: true, ...extra };
  try {
    return await bot.editMessageText(text, opts);
  } catch (e) {
    if (/not modified/i.test(e.message || '')) return;
    if (/EMOJI|entities|BUTTON_ICON/i.test(e.message || '')) {
      return bot.editMessageText(stripPremium(text), opts).catch(() => {});
    }
    // fall back to a fresh message if the original cannot be edited
    if (extra.chat_id) return send(extra.chat_id, text, { reply_markup: extra.reply_markup });
  }
}

/* --- keyboards --- */
function kbMain(uid) {
  const rows = [
    [{ text: 'Создать обращение', callback_data: 'new', ...ico('write') }],
    [{ text: 'Мои обращения', callback_data: 'my', ...ico('file') }],
    [
      { text: 'Помощь', callback_data: 'help', ...ico('info') },
      { text: 'О сервисе', callback_data: 'about', ...ico('bot') },
    ],
  ];
  if (isAdmin(uid) && WEBAPP_URL) {
    rows.push([{ text: 'Панель поддержки', web_app: { url: WEBAPP_URL }, ...ico('settings') }]);
  }
  return { inline_keyboard: rows };
}
function kbCategories() {
  const rows = Object.entries(CATEGORIES).map(([key, c]) => [
    { text: c.title, callback_data: `cat:${key}`, ...ico(c.emoji) },
  ]);
  rows.push([{ text: '◁ Назад', callback_data: 'home' }]);
  return { inline_keyboard: rows };
}
function kbBackHome() {
  return { inline_keyboard: [[{ text: '◁ В меню', callback_data: 'home' }]] };
}
function kbTicketList(rows) {
  const kb = rows.map((t) => {
    const st = STATUS[t.status];
    return [{ text: `#${t.id} · ${st.label} · ${t.subject.slice(0, 28)}`,
             callback_data: `t:${t.id}`, ...ico(st.emoji) }];
  });
  kb.push([{ text: '◁ В меню', callback_data: 'home' }]);
  return { inline_keyboard: kb };
}
function kbTicketView(t) {
  const rows = [];
  if (OPEN_STATES.includes(t.status)) {
    rows.push([{ text: 'Дополнить сообщение', callback_data: `add:${t.id}`, ...ico('write') }]);
  } else if (t.status === 'closed' && !t.rating) {
    rows.push([{ text: 'Оценить поддержку', callback_data: `rate:${t.id}`, ...ico('party') }]);
  }
  rows.push([{ text: '◁ К списку', callback_data: 'my' }]);
  return { inline_keyboard: rows };
}
function kbStars(ticketId) {
  return {
    inline_keyboard: [
      [1, 2, 3, 4, 5].map((n) => ({ text: '⭐'.repeat(n) || '⭐', callback_data: `star:${ticketId}:${n}` })),
      [{ text: 'Не сейчас', callback_data: 'home' }],
    ],
  };
}

/* --- main menu text --- */
function mainMenuText(first) {
  return (
    `${pe('bot')} <b>Поддержка Dreinn VPN</b>\n\n` +
    (first ? `Привет, ${esc(first)}! ` : '') +
    `Здесь можно задать вопрос, сообщить о проблеме и следить за статусом обращения.\n\n` +
    `${pe('write')} Выберите действие ниже.`
  );
}

/* --- /start --- */
bot.onText(/^\/start/, (msg) => {
  const u = msg.from;
  Q.upsertUser.run({
    user_id: u.id, username: u.username || null,
    first_name: u.first_name || null, last_name: u.last_name || null,
    created_at: now(),
  });
  state.delete(u.id);
  send(msg.chat.id, mainMenuText(u.first_name), { reply_markup: kbMain(u.id) });
});

bot.onText(/^\/help/, (msg) => {
  send(msg.chat.id, helpText(), { reply_markup: kbBackHome() });
});

function helpText() {
  return (
    `${pe('info')} <b>Помощь</b>\n\n` +
    `${pe('box')} <b>Не подключается?</b> Проверьте, что подписка активна и выбран рабочий сервер.\n` +
    `${pe('wallet')} <b>Оплата.</b> После оплаты доступ продлевается автоматически в течение пары минут.\n` +
    `${pe('growth')} <b>Низкая скорость?</b> Попробуйте другой сервер из списка ближе к вам.\n\n` +
    `Не нашли ответ — нажмите «Создать обращение», и оператор поможет.`
  );
}
function aboutText() {
  return (
    `${pe('bot')} <b>Dreinn VPN</b>\n\n` +
    `Быстрый и приватный VPN. Эта поддержка работает через тикеты: ` +
    `вы пишете обращение, оператор отвечает прямо здесь, в чате.\n\n` +
    `${pe('clock')} Среднее время ответа — несколько минут в рабочее время.\n` +
    `${pe('lockClosed')} Мы не запрашиваем пароли и платёжные данные в переписке.`
  );
}

/* --- callbacks --- */
bot.on('callback_query', async (cq) => {
  const uid = cq.from.id;
  const chatId = cq.message.chat.id;
  const messageId = cq.message.message_id;
  const data = cq.data || '';
  const ack = (text, alert) => bot.answerCallbackQuery(cq.id, text ? { text, show_alert: !!alert } : {}).catch(() => {});
  const base = { chat_id: chatId, message_id: messageId };

  try {
    if (data === 'home') {
      state.delete(uid);
      await edit(mainMenuText(cq.from.first_name), { ...base, reply_markup: kbMain(uid) });
      return ack();
    }
    if (data === 'help') { await edit(helpText(), { ...base, reply_markup: kbBackHome() }); return ack(); }
    if (data === 'about') { await edit(aboutText(), { ...base, reply_markup: kbBackHome() }); return ack(); }

    if (data === 'new') {
      await edit(`${pe('write')} <b>Новое обращение</b>\n\nВыберите категорию вопроса:`,
        { ...base, reply_markup: kbCategories() });
      return ack();
    }

    if (data.startsWith('cat:')) {
      const key = data.slice(4);
      if (!CATEGORIES[key]) return ack();
      state.set(uid, { step: 'await_message', category: key, edit: base });
      await edit(
        `${pe(CATEGORIES[key].emoji)} <b>${esc(CATEGORIES[key].title)}</b>\n\n` +
        `${pe('pencil')} Опишите вопрос одним сообщением — что произошло и на каком устройстве. ` +
        `Можно приложить детали.`,
        { ...base, reply_markup: { inline_keyboard: [[{ text: '◁ Отмена', callback_data: 'new' }]] } });
      return ack();
    }

    if (data === 'my') {
      state.delete(uid);
      const rows = Q.userTickets.all(uid);
      if (rows.length === 0) {
        await edit(`${pe('file')} <b>Мои обращения</b>\n\nПока пусто. Нажмите «Создать обращение».`,
          { ...base, reply_markup: kbBackHome() });
      } else {
        await edit(`${pe('file')} <b>Мои обращения</b>\n\nВыберите обращение, чтобы открыть историю:`,
          { ...base, reply_markup: kbTicketList(rows) });
      }
      return ack();
    }

    if (data.startsWith('t:')) {
      const t = Q.getTicket.get(Number(data.slice(2)));
      if (!t || t.user_id !== uid) return ack('Не найдено', true);
      await edit(renderTicketForUser(t), { ...base, reply_markup: kbTicketView(t) });
      return ack();
    }

    if (data.startsWith('add:')) {
      const t = Q.getTicket.get(Number(data.slice(4)));
      if (!t || t.user_id !== uid) return ack('Не найдено', true);
      state.set(uid, { step: 'await_followup', ticketId: t.id, edit: base });
      await edit(`${pe('write')} Напишите дополнение к обращению <b>#${t.id}</b> одним сообщением.`,
        { ...base, reply_markup: { inline_keyboard: [[{ text: '◁ Назад', callback_data: `t:${t.id}` }]] } });
      return ack();
    }

    if (data.startsWith('rate:')) {
      const t = Q.getTicket.get(Number(data.slice(5)));
      if (!t || t.user_id !== uid) return ack('Не найдено', true);
      await edit(`${pe('party')} Оцените, насколько вам помогли с обращением <b>#${t.id}</b>:`,
        { ...base, reply_markup: kbStars(t.id) });
      return ack();
    }

    if (data.startsWith('star:')) {
      const [, idStr, nStr] = data.split(':');
      const t = Q.getTicket.get(Number(idStr));
      if (!t || t.user_id !== uid) return ack('Не найдено', true);
      Q.setRating.run(Number(nStr), null, t.id);
      state.set(uid, { step: 'await_rating_comment', ticketId: t.id, edit: base });
      await edit(
        `${pe('check')} Спасибо за оценку <b>${'⭐'.repeat(Number(nStr))}</b>!\n\n` +
        `Хотите добавить комментарий? Напишите его сообщением или нажмите «Пропустить».`,
        { ...base, reply_markup: { inline_keyboard: [[{ text: 'Пропустить', callback_data: 'home' }]] } });
      return ack('Оценка сохранена');
    }
  } catch (e) {
    console.error('callback error', e);
    return ack();
  }
  ack();
});

function renderTicketForUser(t) {
  const st = STATUS[t.status];
  const cat = CATEGORIES[t.category] || { emoji: 'info', title: t.category };
  const msgs = Q.ticketMessages.all(t.id);
  let body =
    `${pe(cat.emoji)} <b>Обращение #${t.id}</b>\n` +
    `${pe(st.emoji)} Статус: <b>${st.label}</b>\n` +
    `${pe('tag')} Категория: ${esc(cat.title)}\n` +
    `${pe('calendar')} Создано: ${fmtDate(t.created_at)}\n`;
  if (t.rating) body += `${pe('party')} Ваша оценка: <b>${'⭐'.repeat(t.rating)}</b>\n`;
  body += `\n<b>История переписки:</b>\n`;
  for (const m of msgs.slice(-12)) {
    const who = m.sender === 'admin' ? `${pe('settings')} <b>Поддержка</b>`
      : m.sender === 'system' ? `${pe('info')} <i>система</i>`
      : `${pe('profile')} <b>Вы</b>`;
    body += `\n${who} · <i>${fmtTime(m.created_at)}</i>\n${esc(m.text)}\n`;
  }
  return body;
}

function fmtDate(ts) {
  return new Date(ts * 1000).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function fmtTime(ts) {
  return new Date(ts * 1000).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/* --- free text from users --- */
bot.on('message', async (msg) => {
  if (!msg.text || msg.text.startsWith('/')) return;
  const uid = msg.from.id;
  const text = msg.text.trim();
  if (!text) return;

  Q.upsertUser.run({
    user_id: uid, username: msg.from.username || null,
    first_name: msg.from.first_name || null, last_name: msg.from.last_name || null,
    created_at: now(),
  });

  const st = state.get(uid);

  // 1) creating a new ticket
  if (st && st.step === 'await_message') {
    const cat = st.category;
    const subject = text.slice(0, 60);
    const info = Q.insertTicket.run({
      user_id: uid, category: cat, subject, priority: 'medium', ts: now(),
    });
    const ticketId = info.lastInsertRowid;
    Q.insertMessage.run({ ticket_id: ticketId, sender: 'user', sender_id: uid,
      sender_name: userLabel(Q.getUser.get(uid)), text, ts: now() });
    state.delete(uid);

    const t = Q.getTicket.get(ticketId);
    await send(uid,
      `${pe('check')} <b>Обращение #${ticketId} создано!</b>\n\n` +
      `${pe(CATEGORIES[cat].emoji)} ${esc(CATEGORIES[cat].title)}\n` +
      `${pe('clock')} Оператор скоро ответит прямо здесь, в чате. ` +
      `Можете дописывать сообщения — они добавятся к обращению.`,
      { reply_markup: { inline_keyboard: [[{ text: 'Мои обращения', callback_data: 'my', ...ico('file') }]] } });

    notifyAdminsNewTicket(t, text);
    return;
  }

  // 2) follow-up to a specific ticket
  if (st && st.step === 'await_followup') {
    appendUserMessage(st.ticketId, uid, text);
    state.delete(uid);
    await send(uid, `${pe('check')} Добавлено к обращению <b>#${st.ticketId}</b>.`,
      { reply_markup: { inline_keyboard: [[{ text: 'Открыть обращение', callback_data: `t:${st.ticketId}`, ...ico('file') }]] } });
    return;
  }

  // 3) optional rating comment
  if (st && st.step === 'await_rating_comment') {
    const t = Q.getTicket.get(st.ticketId);
    if (t) {
      Q.setRating.run(t.rating, text.slice(0, 500), t.id);
    }
    state.delete(uid);
    await send(uid, `${pe('party')} Спасибо за обратную связь!`, { reply_markup: kbBackHome() });
    return;
  }

  // 4) plain text -> route to the most recent open ticket, or guide to menu
  const open = Q.userOpenTicket.get(uid);
  if (open) {
    appendUserMessage(open.id, uid, text);
    return; // their message is already visible in their chat
  }
  await send(uid,
    `${pe('info')} У вас нет активных обращений. Создайте новое, чтобы написать оператору.`,
    { reply_markup: kbMain(uid) });
});

function appendUserMessage(ticketId, uid, text) {
  const t = Q.getTicket.get(ticketId);
  if (!t || t.user_id !== uid) return;
  Q.insertMessage.run({ ticket_id: ticketId, sender: 'user', sender_id: uid,
    sender_name: userLabel(Q.getUser.get(uid)), text, ts: now() });
  // a reply from the user re-opens a waiting/closed conversation into the queue
  if (t.status === 'waiting') Q.setStatus.run('open', now(), ticketId);
  else Q.touchTicket.run(now(), ticketId);
  const fresh = Q.getTicket.get(ticketId);
  const m = Q.ticketMessages.all(ticketId).slice(-1)[0];
}

async function notifyAdminsNewTicket(t, firstText) {
  const u = Q.getUser.get(t.user_id);
  const cat = CATEGORIES[t.category] || { emoji: 'info', title: t.category };
  const text =
    `${pe('bell')} <b>Новое обращение #${t.id}</b>\n\n` +
    `${pe('profile')} ${esc(userLabel(u))}\n` +
    `${pe(cat.emoji)} ${esc(cat.title)}\n\n` +
    `${esc(firstText.slice(0, 300))}`;
  const reply_markup = WEBAPP_URL
    ? { inline_keyboard: [[{ text: 'Открыть в панели', web_app: { url: `${WEBAPP_URL}#t${t.id}` }, ...ico('settings') }]] }
    : undefined;
  for (const adminId of ADMIN_IDS) {
    send(adminId, text, { reply_markup }).catch(() => {});
  }
}

/* deliver an admin reply to the client over Telegram */
async function deliverAdminReply(ticketId, text) {
  const t = Q.getTicket.get(ticketId);
  if (!t) return;
  await send(t.user_id,
    `${pe('settings')} <b>Поддержка Dreinn · обращение #${t.id}</b>\n\n${esc(text)}`,
    { reply_markup: { inline_keyboard: [[{ text: 'Ответить', callback_data: `add:${t.id}`, ...ico('write') }]] } });
}
async function notifyStatusChange(t) {
  const st = STATUS[t.status];
  if (t.status === 'closed') {
    await send(t.user_id,
      `${pe('lockClosed')} Обращение <b>#${t.id}</b> закрыто.\n\n${pe('party')} Пожалуйста, оцените поддержку:`,
      { reply_markup: kbStars(t.id) });
  } else if (t.status === 'waiting') {
    await send(t.user_id,
      `${pe('clock')} По обращению <b>#${t.id}</b> мы ждём вашего ответа. Напишите сообщением, чтобы продолжить.`,
      {}).catch(() => {});
  }
}

bot.on('polling_error', (e) => console.error('polling_error:', e.code || e.message));

/* ============================================================== *
 *  WEB APP — auth helpers
 * ============================================================== */

function validateInitData(initData) {
  if (!initData || typeof initData !== 'string') return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');

  const pairs = [];
  for (const [k, v] of params.entries()) pairs.push(`${k}=${v}`);
  pairs.sort();
  const dataCheckString = pairs.join('\n');

  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const computed = crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex');

  const a = Buffer.from(computed, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  const authDate = Number(params.get('auth_date') || 0);
  if (INITDATA_TTL && now() - authDate > INITDATA_TTL) return null;

  let user = null;
  try { user = JSON.parse(params.get('user') || 'null'); } catch { /* ignore */ }
  if (!user || !isAdmin(user.id)) return null;
  return { user, authDate };
}

/* ============================================================== *
 *  EXPRESS + SOCKET.IO
 * ============================================================== */

const app = express();
app.use(express.json({ limit: '256kb' }));
const server = http.createServer(app);

/* REST auth middleware */
function requireAdmin(req, res, next) {
  const initData = req.get('X-Telegram-Init-Data') || req.query.initData;
  const auth = validateInitData(initData);
  if (!auth) return res.status(401).json({ error: 'unauthorized' });
  req.admin = auth.user;
  next();
}

function publicTicket(t) {
  if (!t) return null;
  const u = Q.getUser.get(t.user_id) || { user_id: t.user_id };
  return {
    id: t.id,
    user: { id: t.user_id, label: userLabel(u), username: u.username || null },
    category: t.category,
    category_label: (CATEGORIES[t.category] || {}).title || t.category,
    subject: t.subject,
    status: t.status,
    priority: t.priority,
    created_at: t.created_at,
    updated_at: t.updated_at,
    closed_at: t.closed_at,
    first_response_at: t.first_response_at,
    rating: t.rating,
    rating_comment: t.rating_comment,
  };
}

/* ---- API ---- */
app.get('/api/me', requireAdmin, (req, res) => {
  res.json({ user: req.admin });
});

app.get('/api/stats', requireAdmin, (req, res) => {
  const byStatus = {};
  for (const row of db.prepare('SELECT status, COUNT(*) c FROM tickets GROUP BY status').all()) {
    byStatus[row.status] = row.c;
  }
  const total = db.prepare('SELECT COUNT(*) c FROM tickets').get().c;
  const today = db.prepare('SELECT COUNT(*) c FROM tickets WHERE created_at >= ?')
    .get(now() - 86400).c;
  const ratingRow = db.prepare('SELECT AVG(rating) a, COUNT(rating) c FROM tickets WHERE rating IS NOT NULL').get();
  const frt = db.prepare(
    'SELECT AVG(first_response_at - created_at) a FROM tickets WHERE first_response_at IS NOT NULL').get();
  res.json({
    total,
    today,
    open: (byStatus.open || 0) + (byStatus.in_progress || 0) + (byStatus.waiting || 0),
    by_status: byStatus,
    avg_rating: ratingRow.a ? Math.round(ratingRow.a * 10) / 10 : null,
    rated_count: ratingRow.c,
    avg_first_response: frt.a ? Math.round(frt.a) : null,
  });
});

app.get('/api/tickets', requireAdmin, (req, res) => {
  const { status, priority, q } = req.query;
  const cond = [];
  const args = [];
  if (status && STATUS[status]) { cond.push('t.status = ?'); args.push(status); }
  else if (status === 'active') { cond.push("t.status IN ('open','in_progress','waiting')"); }
  if (priority && PRIORITY[priority]) { cond.push('t.priority = ?'); args.push(priority); }
  if (q) {
    cond.push('(t.subject LIKE ? OR u.username LIKE ? OR u.first_name LIKE ? OR CAST(t.id AS TEXT) = ?)');
    args.push(`%${q}%`, `%${q}%`, `%${q}%`, String(q));
  }
  const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
  const rows = listTicketsStmt(where).all(...args);
  res.json(rows.map((t) => ({
    ...publicTicket(t),
    last_text: t.last_text || '',
    msg_count: t.msg_count,
  })));
});

app.get('/api/tickets/:id', requireAdmin, (req, res) => {
  const t = Q.getTicket.get(Number(req.params.id));
  if (!t) return res.status(404).json({ error: 'not found' });
  res.json({ ticket: publicTicket(t), messages: Q.ticketMessages.all(t.id) });
});

app.post('/api/tickets/:id/reply', requireAdmin, async (req, res) => {
  const t = Q.getTicket.get(Number(req.params.id));
  if (!t) return res.status(404).json({ error: 'not found' });
  const text = String((req.body && req.body.text) || '').trim();
  if (!text) return res.status(400).json({ error: 'empty' });

  Q.insertMessage.run({ ticket_id: t.id, sender: 'admin', sender_id: req.admin.id,
    sender_name: req.admin.first_name || 'Поддержка', text, ts: now() });
  Q.setFirstResponse.run(now(), t.id);
  if (t.status === 'open') Q.setStatus.run('in_progress', now(), t.id);
  else Q.touchTicket.run(now(), t.id);

  const fresh = Q.getTicket.get(t.id);
  const m = Q.ticketMessages.all(t.id).slice(-1)[0];
  await deliverAdminReply(t.id, text).catch((e) => console.error('deliver error', e.message));
  res.json({ ok: true, message: m, ticket: publicTicket(fresh) });
});

app.post('/api/tickets/:id/status', requireAdmin, async (req, res) => {
  const t = Q.getTicket.get(Number(req.params.id));
  if (!t) return res.status(404).json({ error: 'not found' });
  const status = String((req.body && req.body.status) || '');
  if (!STATUS[status]) return res.status(400).json({ error: 'bad status' });
  if (status === 'closed') Q.closeTicket.run(now(), req.admin.id, now(), t.id);
  else Q.setStatus.run(status, now(), t.id);
  const fresh = Q.getTicket.get(t.id);
  await notifyStatusChange(fresh).catch(() => {});
  res.json({ ok: true, ticket: publicTicket(fresh) });
});

app.post('/api/tickets/:id/priority', requireAdmin, (req, res) => {
  const t = Q.getTicket.get(Number(req.params.id));
  if (!t) return res.status(404).json({ error: 'not found' });
  const priority = String((req.body && req.body.priority) || '');
  if (!PRIORITY[priority]) return res.status(400).json({ error: 'bad priority' });
  Q.setPriority.run(priority, now(), t.id);
  const fresh = Q.getTicket.get(t.id);
  res.json({ ok: true, ticket: publicTicket(fresh) });
});

app.get('/api/quick-replies', requireAdmin, (req, res) => {
  res.json(Q.quickReplies.all());
});
app.post('/api/quick-replies', requireAdmin, (req, res) => {
  const text = String((req.body && req.body.text) || '').trim();
  if (!text) return res.status(400).json({ error: 'empty' });
  const info = Q.addQuick.run(text, now());
  res.json({ id: info.lastInsertRowid, text });
});
app.delete('/api/quick-replies/:id', requireAdmin, (req, res) => {
  Q.delQuick.run(Number(req.params.id));
  res.json({ ok: true });
});

app.get('/api/meta', requireAdmin, (req, res) => {
  res.json({ categories: CATEGORIES, statuses: STATUS, priorities: PRIORITY });
});

/* ---- health check (for the host's uptime probe) ---- */
app.get('/healthz', (req, res) => res.json({ ok: true }));

/* ---- the Web App page ---- */
app.get('/', (req, res) => {
  res.type('html').send(PAGE);
});

/* Any unknown /api/* path must still answer JSON, never an HTML error page,
   otherwise the panel's fetch().json() throws and shows a blank failure. */
app.use('/api', (req, res) => res.status(404).json({ error: 'not_found', path: req.path }));

/* Last-resort JSON error handler (keeps the panel diagnosable). */
app.use((err, req, res, next) => {
  console.error('[api error]', err && err.message);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'server_error', message: String(err && err.message || err) });
});

/* ============================================================== *
 *  AUTO-CLEANUP
 * ============================================================== */

function cleanup() {
  if (!AUTO_CLEAN_DAYS) return;
  const cutoff = now() - AUTO_CLEAN_DAYS * 86400;
  const ids = db.prepare(
    "SELECT id FROM tickets WHERE status = 'closed' AND COALESCE(closed_at, updated_at) < ?").all(cutoff);
  if (ids.length === 0) return;
  const del = db.transaction((rows) => {
    const dt = db.prepare('DELETE FROM tickets WHERE id = ?'); // messages cascade
    for (const r of rows) dt.run(r.id);
  });
  del(ids);
  console.log(`🧹 auto-cleanup removed ${ids.length} closed ticket(s) older than ${AUTO_CLEAN_DAYS}d`);
}
setInterval(cleanup, 6 * 3600 * 1000); // every 6h
setTimeout(cleanup, 10 * 1000);

/* ============================================================== *
 *  WEB APP HTML  (minimalist dark/white, served as one page)
 *  NOTE: client JS intentionally avoids backticks / ${} so the
 *  whole page can live safely inside a template literal.
 * ============================================================== */

const PAGE = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Dreinn · Support</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600&family=Onest:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
  :root{
    --bg:#0b0c0e; --bg2:#101216; --panel:#14171c; --panel2:#171b21;
    --line:#23272e; --line2:#2c313a;
    --fg:#f3f5f4; --muted:#9aa1ab; --faint:#646b76;
    --accent:#8ef0c0; --accent-dim:#3a6e58;
    --blue:#7ab8ff; --amber:#f3c969; --red:#ff7a7a; --grey:#7b828c;
    --radius:16px; --radius-sm:11px;
    --mono:'JetBrains Mono',monospace; --ui:'Onest',system-ui,sans-serif; --serif:'Fraunces',serif;
  }
  *{box-sizing:border-box}
  html,body{height:100%}
  body{
    margin:0;background:
      radial-gradient(1200px 600px at 80% -10%, rgba(142,240,192,.06), transparent 60%),
      radial-gradient(900px 500px at -10% 110%, rgba(122,184,255,.05), transparent 55%),
      var(--bg);
    color:var(--fg);font-family:var(--ui);font-size:15px;line-height:1.45;
    -webkit-font-smoothing:antialiased;letter-spacing:.1px;
  }
  .app{display:grid;grid-template-rows:auto 1fr;height:100dvh}
  /* top bar */
  .top{
    display:flex;align-items:center;gap:18px;padding:14px 20px;
    border-bottom:1px solid var(--line);background:linear-gradient(180deg,var(--bg2),transparent);
    backdrop-filter:blur(6px);position:sticky;top:0;z-index:5;
  }
  .brand{display:flex;align-items:baseline;gap:9px}
  .brand .logo{font-family:var(--serif);font-weight:600;font-size:23px;letter-spacing:.3px}
  .brand .logo b{color:var(--accent)}
  .brand .sub{font-size:11px;letter-spacing:.22em;text-transform:uppercase;color:var(--faint)}
  .chips{display:flex;gap:8px;flex-wrap:wrap;margin-left:auto}
  .chip{display:flex;align-items:center;gap:8px;background:var(--panel);border:1px solid var(--line);
    padding:7px 12px;border-radius:999px;font-size:12.5px;color:var(--muted)}
  .chip b{font-family:var(--serif);font-size:16px;color:var(--fg);font-weight:600}
  .chip .dot{width:7px;height:7px;border-radius:50%;background:var(--accent);box-shadow:0 0 10px var(--accent)}
  .me{display:flex;align-items:center;gap:9px;font-size:13px;color:var(--muted)}
  .me .av{width:30px;height:30px;border-radius:50%;background:linear-gradient(135deg,var(--accent-dim),#2a3340);
    display:grid;place-items:center;font-weight:600;color:var(--fg);font-size:13px}

  /* layout */
  .main{display:grid;grid-template-columns:340px 1fr;min-height:0}
  .list{border-right:1px solid var(--line);display:flex;flex-direction:column;min-height:0;background:var(--bg)}
  .filters{padding:12px 14px;border-bottom:1px solid var(--line);display:flex;flex-direction:column;gap:10px}
  .search{display:flex;align-items:center;gap:8px;background:var(--panel);border:1px solid var(--line);
    border-radius:var(--radius-sm);padding:9px 12px}
  .search input{all:unset;flex:1;color:var(--fg);font-size:14px}
  .search input::placeholder{color:var(--faint)}
  .tabs{display:flex;gap:6px;flex-wrap:wrap}
  .tab{font-size:12.5px;color:var(--muted);background:transparent;border:1px solid var(--line);
    padding:6px 11px;border-radius:999px;cursor:pointer;transition:.16s}
  .tab:hover{border-color:var(--line2);color:var(--fg)}
  .tab.active{background:var(--fg);color:#0c0d0f;border-color:var(--fg);font-weight:600}
  .tickets{overflow:auto;flex:1;min-height:0;padding:8px}
  .tickets::-webkit-scrollbar,.thread::-webkit-scrollbar{width:8px}
  .tickets::-webkit-scrollbar-thumb,.thread::-webkit-scrollbar-thumb{background:var(--line2);border-radius:8px}
  .tk{padding:12px 13px;border-radius:var(--radius-sm);cursor:pointer;border:1px solid transparent;
    transition:.15s;margin-bottom:5px;position:relative}
  .tk:hover{background:var(--panel)}
  .tk.sel{background:var(--panel2);border-color:var(--line2)}
  .tk .r1{display:flex;align-items:center;gap:8px;margin-bottom:3px}
  .tk .pri{width:8px;height:8px;border-radius:50%;flex:none}
  .tk .id{font-family:var(--mono);font-size:12px;color:var(--faint)}
  .tk .who{font-weight:600;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .tk .st{margin-left:auto;font-size:10.5px;letter-spacing:.04em;text-transform:uppercase;color:var(--muted);flex:none}
  .tk .prev{font-size:13px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .tk .meta{display:flex;gap:8px;align-items:center;margin-top:5px;font-size:11px;color:var(--faint)}
  .badge{font-size:10px;padding:2px 7px;border-radius:999px;border:1px solid var(--line2);color:var(--muted)}

  /* conversation */
  .conv{display:flex;flex-direction:column;min-height:0}
  .empty{flex:1;display:grid;place-items:center;text-align:center;color:var(--faint);padding:30px}
  .empty .big{font-family:var(--serif);font-size:30px;color:var(--muted);margin-bottom:8px}
  .chead{padding:14px 22px;border-bottom:1px solid var(--line);display:flex;align-items:center;gap:14px;flex-wrap:wrap}
  .chead .uinfo .nm{font-weight:600;font-size:16px;display:flex;align-items:center;gap:8px}
  .chead .uinfo .nm .tid{font-family:var(--mono);font-size:12px;color:var(--faint);font-weight:400}
  .chead .uinfo .sub{font-size:12px;color:var(--faint);margin-top:2px}
  .controls{margin-left:auto;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  select.sel{appearance:none;background:var(--panel);border:1px solid var(--line);color:var(--fg);
    padding:8px 30px 8px 12px;border-radius:var(--radius-sm);font-family:var(--ui);font-size:13px;cursor:pointer;
    background-image:url("data:image/svg+xml,%3Csvg width='10' height='6' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%239aa1ab' fill='none' stroke-width='1.4'/%3E%3C/svg%3E");
    background-repeat:no-repeat;background-position:right 11px center}
  .btn{background:var(--accent);color:#062417;border:none;padding:9px 16px;border-radius:var(--radius-sm);
    font-family:var(--ui);font-weight:600;font-size:13.5px;cursor:pointer;transition:.15s}
  .btn:hover{filter:brightness(1.06)}
  .btn.ghost{background:transparent;color:var(--muted);border:1px solid var(--line)}
  .btn.ghost:hover{color:var(--fg);border-color:var(--line2)}
  .btn.danger{background:transparent;color:var(--red);border:1px solid rgba(255,122,122,.3)}
  .btn.danger:hover{background:rgba(255,122,122,.08)}

  .thread{flex:1;overflow:auto;padding:24px 22px;display:flex;flex-direction:column;gap:14px}
  .msg{max-width:74%;display:flex;flex-direction:column;gap:4px}
  .msg .bubble{padding:11px 14px;border-radius:14px;font-size:14.5px;white-space:pre-wrap;word-break:break-word}
  .msg .tm{font-size:11px;color:var(--faint)}
  .msg.user{align-self:flex-start}
  .msg.user .bubble{background:var(--panel2);border:1px solid var(--line);border-bottom-left-radius:5px}
  .msg.admin{align-self:flex-end;align-items:flex-end}
  .msg.admin .bubble{background:var(--accent);color:#062417;border-bottom-right-radius:5px}
  .msg.system{align-self:center;max-width:90%}
  .msg.system .bubble{background:transparent;border:1px dashed var(--line2);color:var(--muted);font-size:12.5px}
  .rate-banner{align-self:center;background:var(--panel);border:1px solid var(--line);padding:8px 14px;
    border-radius:999px;font-size:13px;color:var(--amber)}

  .composer{border-top:1px solid var(--line);padding:12px 18px 16px;display:flex;flex-direction:column;gap:10px;background:var(--bg2)}
  .quicks{display:flex;gap:7px;overflow:auto;padding-bottom:2px}
  .q{flex:none;font-size:12.5px;color:var(--muted);background:var(--panel);border:1px solid var(--line);
    padding:7px 12px;border-radius:999px;cursor:pointer;transition:.15s;max-width:260px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .q:hover{border-color:var(--accent-dim);color:var(--fg)}
  .crow{display:flex;gap:10px;align-items:flex-end}
  textarea#inp{flex:1;resize:none;background:var(--panel);border:1px solid var(--line);color:var(--fg);
    border-radius:var(--radius-sm);padding:12px 14px;font-family:var(--ui);font-size:14.5px;max-height:160px;min-height:46px;outline:none}
  textarea#inp:focus{border-color:var(--accent-dim)}

  .toast{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:var(--panel2);
    border:1px solid var(--line2);color:var(--fg);padding:10px 18px;border-radius:999px;font-size:13.5px;
    opacity:0;pointer-events:none;transition:.25s;z-index:50}
  .toast.show{opacity:1}
  .gate{position:fixed;inset:0;display:grid;place-items:center;background:var(--bg);text-align:center;padding:30px;z-index:99}
  .gate .big{font-family:var(--serif);font-size:34px;margin-bottom:10px}
  .gate p{color:var(--muted);max-width:340px}

  .mobile-back{display:none}
  @media(max-width:760px){
    .main{grid-template-columns:1fr}
    .list{border-right:none}
    .conv{display:none}
    body.view-conv .list{display:none}
    body.view-conv .conv{display:flex}
    .mobile-back{display:inline-flex}
    .chips{display:none}
    .msg{max-width:86%}
  }
</style>
</head>
<body>
  <div class="gate" id="gate">
    <div>
      <div class="big">Dreinn<span style="color:var(--accent)">.</span></div>
      <p id="gateMsg">Проверяем доступ…</p>
      <p id="gateSub" style="margin-top:6px;font-size:12px;opacity:.5"></p>
      <button id="gateBtn" style="display:none;margin-top:18px;padding:10px 18px;border:1px solid var(--line);background:transparent;color:var(--fg);border-radius:10px;font:inherit;cursor:pointer">Проверить доступ</button>
    </div>
  </div>

  <div class="app" id="app" style="display:none">
    <div class="top">
      <div class="brand">
        <div class="logo">Dreinn<b>.</b></div>
        <div class="sub">Support</div>
      </div>
      <div class="chips" id="chips"></div>
      <div class="me"><div class="av" id="meAv">A</div><span id="meName">admin</span></div>
    </div>

    <div class="main">
      <aside class="list">
        <div class="filters">
          <div class="search">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none"><circle cx="11" cy="11" r="7" stroke="#646b76" stroke-width="2"/><path d="M20 20l-3.5-3.5" stroke="#646b76" stroke-width="2" stroke-linecap="round"/></svg>
            <input id="search" placeholder="Поиск по #, имени, теме…" autocomplete="off">
          </div>
          <div class="tabs" id="tabs"></div>
        </div>
        <div class="tickets" id="tickets"></div>
      </aside>

      <section class="conv" id="conv">
        <div class="empty" id="empty">
          <div>
            <div class="big">Выберите обращение</div>
            <div>Слева — очередь тикетов. Новые подсвечиваются автоматически.</div>
          </div>
        </div>
        <div id="chatWrap" style="display:none;flex-direction:column;min-height:0;flex:1">
          <div class="chead">
            <button class="btn ghost mobile-back" id="back">◁</button>
            <div class="uinfo">
              <div class="nm"><span id="cUser">—</span><span class="tid" id="cId"></span></div>
              <div class="sub" id="cSub"></div>
            </div>
            <div class="controls">
              <select class="sel" id="prioritySel"></select>
              <select class="sel" id="statusSel"></select>
              <button class="btn danger" id="closeBtn">Закрыть</button>
            </div>
          </div>
          <div class="thread" id="thread"></div>
          <div class="composer">
            <div class="quicks" id="quicks"></div>
            <div class="crow">
              <textarea id="inp" placeholder="Сообщение клиенту…" rows="1"></textarea>
              <button class="btn" id="send">Отправить</button>
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>

  <div class="toast" id="toast"></div>

<script>
(function(){
  var TG = window.Telegram && window.Telegram.WebApp;
  var initData = TG ? TG.initData : '';
  if (TG){ try{ TG.ready(); TG.expand(); TG.setHeaderColor('#0b0c0e'); TG.setBackgroundColor('#0b0c0e'); }catch(e){} }

  var STATUS = {}, PRIORITY = {}, CATS = {};
  var PRICOLOR = { low:'var(--grey)', medium:'var(--blue)', high:'var(--amber)', urgent:'var(--red)' };
  var STORDER = ['open','in_progress','waiting','closed'];

  var state = { filterStatus:'active', filterPriority:'', q:'', tickets:[], current:null, lastTotal:null, polling:false };
  var pollTimer = null;

  function api(method, url, body){
    var sep = url.indexOf('?')===-1 ? '?' : '&';
    var full = url + sep + 'initData=' + encodeURIComponent(initData);
    return fetch(full, {
      method: method,
      headers: { 'Content-Type':'application/json', 'X-Telegram-Init-Data': initData },
      body: body ? JSON.stringify(body) : undefined
    }).then(function(r){
      if(r.status===401){
        var myId = (TG && TG.initDataUnsafe && TG.initDataUnsafe.user && TG.initDataUnsafe.user.id) || '—';
        gate('Доступ запрещён',
             'Ваш Telegram ID: ' + myId + '. Панель открыта только для ID из ADMIN_IDS в .env. Добавьте этот ID и перезапустите бота.');
        throw new Error('401');
      }
      return r.text().then(function(txt){
        var data; try{ data = JSON.parse(txt); }catch(e){ data = null; }
        if(!r.ok || data===null){
          var detail = (data && (data.message||data.error)) || ('HTTP '+r.status);
          throw new Error(detail);
        }
        return data;
      });
    });
  }
  function gate(msg, sub, btn){
    document.getElementById('gateMsg').textContent = msg;
    document.getElementById('gateSub').textContent = sub || '';
    var b = document.getElementById('gateBtn');
    if(btn){ b.style.display='inline-block'; b.textContent = btn.label; b.onclick = btn.action; }
    else { b.style.display='none'; }
    document.getElementById('gate').style.display='grid';
    document.getElementById('app').style.display='none';
  }
  function toast(t){ var el=document.getElementById('toast'); el.textContent=t; el.classList.add('show'); setTimeout(function(){el.classList.remove('show');},1900); }
  function esc(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
  function initials(s){ s=(s||'A').trim(); return (s[0]||'A').toUpperCase(); }
  function tfmt(ts){ var d=new Date(ts*1000); return d.toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}); }
  function ago(ts){ var s=Math.floor(Date.now()/1000)-ts; if(s<60)return 'только что'; if(s<3600)return Math.floor(s/60)+' мин'; if(s<86400)return Math.floor(s/3600)+' ч'; return Math.floor(s/86400)+' дн'; }

  /* ---------- boot: проверка входа из Telegram ---------- */
  function boot(){
    gate('Проверяем доступ…', '');
    document.getElementById('gateBtn').style.display='none';

    // 1) Открыто ли вообще внутри Telegram?
    if(!TG){
      gate('Откройте панель внутри Telegram',
           'Это служебная страница. Зайдите через кнопку «Панель поддержки» в боте, а не по ссылке в браузере.');
      return;
    }
    // 2) Есть ли подписанные данные сессии?
    initData = TG.initData || '';
    if(!initData){
      gate('Telegram не передал данные входа',
           'Закройте панель и откройте её заново кнопкой «Панель поддержки» в боте. Прямая ссылка и старые вкладки не работают.',
           { label:'Повторить', action:boot });
      return;
    }
    // 3) Проверка на сервере (HMAC + список ADMIN_IDS)
    Promise.all([ api('GET','/api/me'), api('GET','/api/meta') ]).then(function(res){
      var me = res[0].user; var meta = res[1];
      STATUS = meta.statuses; PRIORITY = meta.priorities; CATS = meta.categories;
      document.getElementById('meName').textContent = me.first_name || ('id'+me.id);
      document.getElementById('meAv').textContent = initials(me.first_name);
      document.getElementById('gate').style.display='none';
      document.getElementById('app').style.display='grid';
      buildTabs(); buildSelects(); loadQuicks(); refreshStats(); loadTickets();
      startPolling();
      var h=location.hash.match(/t(\\d+)/); if(h){ openTicket(Number(h[1])); }
    }).catch(function(e){
      if(e.message==='401') return; // gate уже показан в api()
      gate('Не удалось загрузить панель',
           'Ошибка: ' + (e.message||'нет связи с сервером') + '. Проверьте, что бот запущен и домен указывает на него.',
           { label:'Повторить', action:boot });
    });
  }
  boot();

  /* ---------- tabs / selects ---------- */
  function buildTabs(){
    var box=document.getElementById('tabs'); box.innerHTML='';
    var defs=[['active','Активные'],['open','Новые'],['in_progress','В работе'],['waiting','Ждут'],['closed','Закрытые'],['','Все']];
    defs.forEach(function(d){
      var b=document.createElement('button'); b.className='tab'+(state.filterStatus===d[0]?' active':''); b.textContent=d[1];
      b.onclick=function(){ state.filterStatus=d[0]; buildTabs(); loadTickets(); };
      box.appendChild(b);
    });
  }
  function buildSelects(){
    var ps=document.getElementById('prioritySel'); ps.innerHTML='';
    Object.keys(PRIORITY).forEach(function(k){ var o=document.createElement('option'); o.value=k; o.textContent='Приоритет: '+PRIORITY[k].label; ps.appendChild(o); });
    ps.onchange=function(){ if(!state.current)return; api('POST','/api/tickets/'+state.current+'/priority',{priority:ps.value}).then(function(){ toast('Приоритет обновлён'); }); };
    var ss=document.getElementById('statusSel'); ss.innerHTML='';
    STORDER.forEach(function(k){ var o=document.createElement('option'); o.value=k; o.textContent='Статус: '+STATUS[k].label; ss.appendChild(o); });
    ss.onchange=function(){ if(!state.current)return; setStatus(ss.value); };
  }

  /* ---------- stats ---------- */
  function refreshStats(){
    api('GET','/api/stats').then(function(s){
      var c=document.getElementById('chips'); c.innerHTML='';
      function chip(html){ var d=document.createElement('div'); d.className='chip'; d.innerHTML=html; c.appendChild(d); }
      chip('<span class="dot"></span>Открыто <b>'+(s.open||0)+'</b>');
      chip('Сегодня <b>'+(s.today||0)+'</b>');
      chip('Всего <b>'+(s.total||0)+'</b>');
      chip('Оценка <b>'+(s.avg_rating!=null?s.avg_rating:'—')+'</b>');
      var frt = s.avg_first_response!=null ? humanDur(s.avg_first_response) : '—';
      chip('Ответ <b>'+frt+'</b>');
      if(state.lastTotal!=null && state.polling && s.total>state.lastTotal){
        toast('Новое обращение'); loadTickets();
      }
      state.lastTotal = s.total;
    });
  }
  function humanDur(sec){ if(sec<60)return sec+'с'; if(sec<3600)return Math.round(sec/60)+'м'; return Math.round(sec/3600)+'ч'; }

  /* ---------- list ---------- */
  function loadTickets(){
    var p=[]; if(state.filterStatus)p.push('status='+encodeURIComponent(state.filterStatus));
    if(state.filterPriority)p.push('priority='+encodeURIComponent(state.filterPriority));
    if(state.q)p.push('q='+encodeURIComponent(state.q));
    api('GET','/api/tickets'+(p.length?'?'+p.join('&'):'')).then(function(rows){ state.tickets=rows; renderList(); });
  }
  function renderList(){
    var box=document.getElementById('tickets'); box.innerHTML='';
    if(!state.tickets.length){ box.innerHTML='<div style="padding:40px 14px;text-align:center;color:var(--faint)">Нет обращений</div>'; return; }
    state.tickets.forEach(function(t){
      var el=document.createElement('div'); el.className='tk'+(state.current===t.id?' sel':'');
      el.onclick=function(){ openTicket(t.id); };
      var st=STATUS[t.status]||{label:t.status};
      el.innerHTML=
        '<div class="r1">'+
          '<span class="pri" style="background:'+(PRICOLOR[t.priority]||'var(--grey)')+'"></span>'+
          '<span class="id">#'+t.id+'</span>'+
          '<span class="who">'+esc(t.user.label)+'</span>'+
          '<span class="st">'+esc(st.label)+'</span>'+
        '</div>'+
        '<div class="prev">'+esc(t.last_text||t.subject)+'</div>'+
        '<div class="meta"><span class="badge">'+esc(t.category_label)+'</span>'+
          (t.rating?'<span class="badge">'+'★'+t.rating+'</span>':'')+
          '<span style="margin-left:auto">'+ago(t.updated_at)+'</span></div>';
      box.appendChild(el);
    });
  }

  /* ---------- conversation ---------- */
  function openTicket(id){
    state.current=id; renderList();
    document.getElementById('empty').style.display='none';
    document.getElementById('chatWrap').style.display='flex';
    document.body.classList.add('view-conv');
    api('GET','/api/tickets/'+id).then(function(d){
      var t=d.ticket;
      document.getElementById('cUser').textContent=t.user.label;
      document.getElementById('cId').textContent='#'+t.id;
      var sub=(CATS[t.category]?CATS[t.category].title:t.category)+' · создано '+tfmt(t.created_at);
      if(t.rating){ sub+=' · оценка ★'+t.rating; }
      document.getElementById('cSub').textContent=sub;
      document.getElementById('prioritySel').value=t.priority;
      document.getElementById('statusSel').value=t.status;
      renderThread(d.messages, t);
    });
  }
  function renderThread(msgs, t){
    var th=document.getElementById('thread'); th.innerHTML='';
    msgs.forEach(function(m){
      var div=document.createElement('div'); div.className='msg '+m.sender;
      div.innerHTML='<div class="bubble">'+esc(m.text)+'</div><div class="tm">'+tfmt(m.created_at)+'</div>';
      th.appendChild(div);
    });
    if(t && t.rating){
      var b=document.createElement('div'); b.className='rate-banner';
      b.textContent='Клиент оценил поддержку на '+t.rating+' из 5'+(t.rating_comment?' · «'+t.rating_comment+'»':'');
      th.appendChild(b);
    }
    th.scrollTop=th.scrollHeight;
  }
  function appendMsg(m){
    var th=document.getElementById('thread');
    var div=document.createElement('div'); div.className='msg '+m.sender;
    div.innerHTML='<div class="bubble">'+esc(m.text)+'</div><div class="tm">'+tfmt(m.created_at)+'</div>';
    th.appendChild(div); th.scrollTop=th.scrollHeight;
  }

  function sendReply(){
    var inp=document.getElementById('inp'); var text=inp.value.trim(); if(!text||!state.current)return;
    inp.value=''; inp.style.height='auto';
    api('POST','/api/tickets/'+state.current+'/reply',{text:text}).then(function(d){
      if(d.ok){ appendMsg(d.message); document.getElementById('statusSel').value=d.ticket.status; loadTickets(); refreshStats(); }
    });
  }
  function setStatus(s){
    api('POST','/api/tickets/'+state.current+'/status',{status:s}).then(function(d){
      if(d.ok){ toast('Статус: '+STATUS[s].label); loadTickets(); refreshStats(); }
    });
  }

  /* ---------- quick replies ---------- */
  function loadQuicks(){
    api('GET','/api/quick-replies').then(function(rows){
      var box=document.getElementById('quicks'); box.innerHTML='';
      rows.forEach(function(r){
        var b=document.createElement('div'); b.className='q'; b.textContent=r.text; b.title=r.text;
        b.onclick=function(){ var inp=document.getElementById('inp'); inp.value=(inp.value?inp.value+' ':'')+r.text; inp.focus(); autoGrow(); };
        box.appendChild(b);
      });
    });
  }

  /* ---------- polling (вместо Socket.io) ---------- */
  function startPolling(){
    state.polling = true;
    if(pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(pollTick, 5000);
  }
  function pollTick(){
    if(document.hidden) return;          // не дёргаем сервер, пока вкладка скрыта
    refreshStats();                      // тут же ловится «новое обращение»
    loadTickets();                       // обновляем список по текущему фильтру
    if(state.current) refreshOpen();     // и открытый диалог
  }
  function refreshOpen(){
    api('GET','/api/tickets/'+state.current).then(function(d){
      var th=document.getElementById('thread');
      if(!th) return;
      var have = th.querySelectorAll('.msg').length;
      if(d.messages.length !== have){ renderThread(d.messages, d.ticket); }
      document.getElementById('statusSel').value = d.ticket.status;
      document.getElementById('prioritySel').value = d.ticket.priority;
    }).catch(function(){});
  }

  /* ---------- input handlers ---------- */
  function autoGrow(){ var inp=document.getElementById('inp'); inp.style.height='auto'; inp.style.height=Math.min(inp.scrollHeight,160)+'px'; }
  document.getElementById('inp').addEventListener('input', autoGrow);
  document.getElementById('inp').addEventListener('keydown', function(e){ if(e.key==='Enter' && !e.shiftKey){ e.preventDefault(); sendReply(); } });
  document.getElementById('send').onclick=sendReply;
  document.getElementById('closeBtn').onclick=function(){ if(state.current) setStatus('closed'); };
  document.getElementById('back').onclick=function(){ document.body.classList.remove('view-conv'); state.current=null; renderList(); };
  var st; document.getElementById('search').addEventListener('input', function(e){ clearTimeout(st); state.q=e.target.value.trim(); st=setTimeout(loadTickets,250); });
})();
</script>
</body>
</html>`;

/* ============================================================== *
 *  LAUNCH
 * ============================================================== */

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error('────────────────────────────────────────────');
    console.error('  ⚠  Порт ' + PORT + ' уже занят (EADDRINUSE).');
    console.error('     Похоже, бот уже запущен другим процессом.');
    console.error('     На хостинге должна быть ОДНА команда запуска: `node bot.js`.');
    console.error('     Останавливаю этот дублирующий экземпляр.');
    console.error('────────────────────────────────────────────');
    try { bot.stopPolling().catch(() => {}); } catch (_) {}
    try { db.close(); } catch (_) {}
    process.exit(0);
  }
  console.error('[server error]', err && err.message);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('────────────────────────────────────────────');
  console.log('  Dreinn VPN — Support Bot');
  console.log('  Bot:        polling started');
  console.log('  Web App:    http://localhost:' + PORT + (WEBAPP_URL ? '   (public: ' + WEBAPP_URL + ')' : ''));
  console.log('  Admins:     ' + ADMIN_IDS.join(', '));
  console.log('  Premium UI: ' + (PREMIUM ? 'on' : 'off'));
  console.log('  Auto-clean: closed tickets older than ' + AUTO_CLEAN_DAYS + ' days');
  if (!WEBAPP_URL) console.log('  ⚠  WEBAPP_URL is empty — set it (HTTPS) to enable the panel button.');
  console.log('────────────────────────────────────────────');
});

process.on('SIGINT', () => { try { db.close(); } catch (_) {} process.exit(0); });
process.on('SIGTERM', () => { try { db.close(); } catch (_) {} process.exit(0); });
