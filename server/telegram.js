'use strict';

const https = require('https');

/**
 * Creates a non-blocking Telegram notifier.
 * If token/chatId are empty, messages are only logged to the console.
 */
function createTelegramNotifier({ token, chatId }) {
  const enabled = Boolean(token && chatId);

  return function notify(text) {
    const safeText = String(text || '').slice(0, 3800);

    if (!enabled) {
      console.log(`[telegram:disabled] ${safeText.replace(/\n/g, ' | ')}`);
      return;
    }

    const body = JSON.stringify({
      chat_id: chatId,
      text: safeText,
      disable_web_page_preview: true
    });

    const req = https.request(
      {
        hostname: 'api.telegram.org',
        path: `/bot${token}/sendMessage`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body)
        }
      },
      (res) => {
        res.resume();
        if (res.statusCode >= 400) {
          console.error(`[telegram] HTTP ${res.statusCode} while sending notification`);
        }
      }
    );

    req.on('error', (err) => console.error('[telegram]', err.message));
    req.setTimeout(7000, () => req.destroy(new Error('telegram request timeout')));
    req.write(body);
    req.end();
  };
}

module.exports = { createTelegramNotifier };
