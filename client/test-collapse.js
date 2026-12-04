'use strict';

/* CDP harness: verifies the collapse/expand IPC path against the live renderer. */

const http = require('http');
const WebSocket = require('ws');

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (err) { reject(err); }
      });
    }).on('error', reject);
  });
}

function evaluate(ws, expression) {
  return new Promise((resolve, reject) => {
    const id = Math.floor(Math.random() * 1e9);
    const onMessage = (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.id !== id) return;
      ws.off('message', onMessage);
      if (msg.error) return reject(new Error(JSON.stringify(msg.error)));
      resolve(msg.result && msg.result.result ? msg.result.result.value : undefined);
    };
    ws.on('message', onMessage);
    ws.send(JSON.stringify({
      id,
      method: 'Runtime.evaluate',
      params: { expression, returnByValue: true, awaitPromise: true }
    }));
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const pages = await getJson('http://localhost:9223/json');
  const page = pages.find((entry) => entry.type === 'page');
  if (!page) throw new Error('renderer page not found');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });

  const snapshot = `
    JSON.stringify({
          outerWidth: window.outerWidth,
          outerHeight: window.outerHeight,
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
      collapsed: document.getElementById('overlay').classList.contains('collapsed'),
      collapseIcon: document.getElementById('btnCollapseIcon').getAttribute('d'),
      headerButtons: document.querySelectorAll('.holo-actions button').length
    })
  `;

  console.log('BEFORE', await evaluate(ws, snapshot));
  await evaluate(ws, 'window.chatAPI.toggleCollapse()');
  await sleep(500);
  console.log('COLLAPSED', await evaluate(ws, snapshot));
  await evaluate(ws, 'window.chatAPI.toggleCollapse()');
  await sleep(500);
  console.log('EXPANDED', await evaluate(ws, snapshot));

  ws.close();
}

main().catch((err) => {
  console.error('FAILED', err);
  process.exitCode = 1;
});
