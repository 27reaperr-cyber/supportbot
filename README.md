# Dreinn VPN — Support Bot

Single-file Node.js support bot with a ticket system and an admin Web App
(Telegram Mini App). Clients write to the bot; admins reply live from a
minimalist dark panel over Socket.io.

## Features

- **Categorised tickets** — clients pick a category, describe the issue, a ticket is created.
- **Editable inline menu** — the bot navigates by editing one message (no chat spam).
- **Admin notifications** — every new ticket pings all admins with a "open in panel" button.
- **Live two-way chat** — admins reply from the Web App; messages arrive in the client's Telegram chat, and client replies stream back into the panel in real time (Socket.io).
- **Statuses & priorities** — `open / in_progress / waiting / closed` and `low / medium / high / urgent`.
- **Quick replies** — saved canned responses, one tap to insert.
- **Ratings** — clients rate support 1–5 (with an optional comment) after a ticket is closed.
- **Statistics** — open count, today, total, average rating, average first-response time.
- **History** — clients see full ticket history in the bot; admins see it in the panel.
- **Auto-cleanup** — closed tickets older than `AUTO_CLEAN_DAYS` are purged (messages cascade).
- **Premium (custom) emoji** — `<tg-emoji>` in messages and `icon_custom_emoji_id` on buttons (Bot API 9.4). Falls back to plain emoji automatically if unavailable.

## Security

The Web App is restricted to the IDs in `ADMIN_IDS`. Every API call and the
Socket.io handshake validate Telegram `initData` via
`HMAC-SHA256(data, HMAC-SHA256(bot_token, "WebAppData"))`, check `auth_date`
freshness, and confirm the user is an admin. (Validation is verified against
Telegram's official example vector.)

## Setup

```bash
npm install
cp .env.example .env      # then edit it
npm start
```

Set the Web App URL so the panel button works inside Telegram:

1. Put a public **HTTPS** URL in `WEBAPP_URL` (use cloudflared/ngrok for local dev).
2. Optionally set it in @BotFather → *Bot Settings → Menu Button* as well.
3. Press **«Панель поддержки»** in the bot (visible only to admins) to open the panel.

> **Premium emoji** render only if the bot owner has Telegram Premium. If not,
> set `USE_PREMIUM_EMOJI=false` — everything degrades gracefully to plain emoji.

## Requirements

- Node.js 18+
- `better-sqlite3` compiles via prebuilt binaries on install (needs build tools as a fallback).
