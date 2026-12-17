// js/reminder.js
// 每日提醒(推播)與「加入主畫面」。設定以「裝置」為單位,不需要帳號。

import { dateKey, lastCheckinDate } from './practice_log.js';

const SETTINGS_KEY = 'daily_reminder'; // { time:'10:00', always:false };沒有這筆 = 沒開提醒
const DEFAULT_TIME = '10:00';
const $ = (id) => document.getElementById(id);
const api = (path) => `${(window.GAME_API_BASE || '').replace(/\/$/, '')}${path}`;

const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform));
const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isInAppBrowser = /\bLine\/|FBAN|FBAV|Instagram/i.test(navigator.userAgent); // LINE / FB 內建瀏覽器收不到通知
const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

let installPrompt = null; // Android / 電腦 Chrome 提供的安裝視窗

function readSettings() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)); } catch { return null; }
}

function writeSettings(s) {
  try { s ? localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)) : localStorage.removeItem(SETTINGS_KEY); } catch { /* 無痕模式 */ }
}

// 後端閒置後會睡著,喚醒約需 30~60 秒,這段時間多試幾次
async function request(path, body, onWaking) {
  const delays = [4000, 8000, 15000, 20000];
  for (let i = 0; ; i++) {
    let status = 0;
    try {
      const res = await fetch(api(path), body && {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (res.ok) return await res.json();
      status = res.status;
    } catch { /* 網路中斷或冷啟動時的 503(沒有 CORS 標頭)都會走到這裡 */ }
    const retryable = status === 0 || status === 503 || status === 429;
    if (!retryable || i >= delays.length) throw new Error(status ? `伺服器回應 ${status}` : '連不上伺服器,請檢查網路後再試一次');
    onWaking?.();
    await new Promise(r => setTimeout(r, delays[i]));
  }
}

function decodeKey(base64url) {
  const s = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, c => c.charCodeAt(0));
}

// 取得這台裝置的推播訂閱;後端金鑰換過時重新訂閱
async function ensureSubscription(onWaking) {
  const { publicKey } = await request('/api/push/key', null, onWaking);
  const key = decodeKey(publicKey);
  const reg = await navigator.serviceWorker.ready;
  const old = await reg.pushManager.getSubscription();
  if (old) {
    const oldKey = new Uint8Array(old.options.applicationServerKey || []);
    if (oldKey.length === key.length && oldKey.every((v, i) => v === key[i])) return old;
    await old.unsubscribe();
  }
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

async function upload(settings, onWaking) {
  const subscription = await ensureSubscription(onWaking);
  await request('/api/push/subscription', {
    subscription: subscription.toJSON(),
    time: settings.time,
    always: settings.always,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    practicedDate: lastCheckinDate() === dateKey() ? dateKey() : null,
  }, onWaking);
  return subscription;
}

/** 開啟遊戲、打卡成功時呼叫:讓後端知道今天練過了;訂閱過期時也會順便補回來 */
export async function syncReminder() {
  const settings = readSettings();
  if (!settings || !canPush || Notification.permission !== 'granted') return;
  try { await upload(settings); } catch (e) { console.warn('[reminder] 同步失敗,下次開啟遊戲再試:', e.message); }
}

// ── 設定視窗 ──

function setStatus(text, type = '') {
  const el = $('reminder-status');
  el.textContent = text;
  el.className = `sheet-status ${type}`;
}

const waking = () => setStatus('伺服器喚醒中,約需 30 秒,請稍候…');

// 這台裝置目前不能開提醒的原因與解決方法;可以開則回傳 null
function blockedReason() {
  if (isInAppBrowser) return '目前是在 LINE 或 Facebook 裡面開啟,收不到提醒。請點選單裡的「用預設瀏覽器開啟」,再回來設定。';
  if (isIOS && !isInstalled()) return 'iPhone / iPad 要先把遊戲「加入主畫面」,再從主畫面的圖示打開,才能設定提醒(需要 iOS 16.4 以上)。';
  if (!canPush) return '這個瀏覽器不支援提醒通知,請改用 Chrome、Edge 或 Safari 的最新版本。';
  if (Notification.permission === 'denied') return '通知已被封鎖。請到瀏覽器或手機的「設定」,允許這個網站傳送通知,再重新打開遊戲。';
  return null;
}

function render() {
  const settings = readSettings();
  const blocked = blockedReason();
  const on = !!settings && !blocked;
  $('reminder-blocked').textContent = blocked || '';
  $('reminder-blocked').hidden = !blocked;
  $('reminder-form').hidden = !!blocked;
  $('reminder-save').textContent = on ? '儲存' : '開啟每日提醒';
  $('reminder-test').hidden = $('reminder-off').hidden = !on;
  $('btn-reminder').textContent = on ? `⏰ 每天 ${settings.time} 提醒` : '⏰ 設定每日提醒';

  $('install-section').hidden = isInstalled() || isInAppBrowser || !(installPrompt || isIOS);
  $('btn-install').hidden = !installPrompt;
  $('install-ios').hidden = !isIOS;
}

function openSheet() {
  const s = readSettings();
  $('reminder-time').value = s?.time || DEFAULT_TIME;
  $('reminder-always').checked = !!s?.always;
  setStatus('');
  render();
  $('reminder-overlay').classList.add('open');
}

// 執行期間鎖住按鈕,並把錯誤顯示在視窗裡
async function run(task) {
  const buttons = document.querySelectorAll('#reminder-form button');
  buttons.forEach(b => { b.disabled = true; });
  try { await task(); } catch (e) {
    console.warn('[reminder]', e);
    setStatus(`沒有成功:${e.message}`, 'error');
  } finally {
    buttons.forEach(b => { b.disabled = false; });
    render();
  }
}

async function save() {
  const input = $('reminder-time');
  if (!input.value || !input.checkValidity()) return setStatus('請選擇早上 6:00 到晚上 9:00 之間的時間', 'error');
  const settings = { time: input.value, always: $('reminder-always').checked };
  // 一定要在點擊當下就要求權限,前面不能有其他等待,否則 Safari 會拒絕
  if (await Notification.requestPermission() !== 'granted') return setStatus('需要允許通知,才能提醒你喔', 'error');
  setStatus('設定中…');
  await upload(settings, waking);
  writeSettings(settings);
  setStatus(`設定好了!每天 ${settings.time} 會提醒你`, 'success');
}

async function sendTest() {
  setStatus('傳送中…');
  const sub = await upload(readSettings(), waking); // 先確定後端有這台裝置的最新資料
  await request('/api/push/test', { endpoint: sub.endpoint }, waking);
  setStatus('已送出,幾秒內會跳出通知。沒看到的話,請檢查手機是否開了勿擾模式。', 'success');
}

async function turnOff() {
  setStatus('關閉中…');
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  writeSettings(null);
  if (sub) {
    await sub.unsubscribe(); // 取消後就不會再收到;後端那筆即使沒刪到,下次推播失敗時也會自動清掉
    request('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  }
  setStatus('已關閉每日提醒', 'success');
}

export function initReminder() {
  if ('serviceWorker' in navigator)
    navigator.serviceWorker.register('./sw.js').catch(e => console.warn('[reminder] Service Worker 註冊失敗:', e));

  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; render(); });
  window.addEventListener('appinstalled', () => { installPrompt = null; render(); });

  $('btn-reminder').addEventListener('click', openSheet);
  $('reminder-save').addEventListener('click', () => run(save));
  $('reminder-test').addEventListener('click', () => run(sendTest));
  $('reminder-off').addEventListener('click', () => run(turnOff));
  $('btn-install').addEventListener('click', async () => {
    const p = installPrompt;
    installPrompt = null; // 瀏覽器規定每個安裝視窗只能用一次
    await p?.prompt();
    render();
  });
  render();
}
