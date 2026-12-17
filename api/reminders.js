// 每日練習提醒(Web Push)
//
// 訂閱資料存在 App Service 的永久磁碟(一個 JSON 檔),刻意不放 Azure SQL:
// 每分鐘都要檢查「現在該提醒誰」,放 SQL 會讓資料庫一直醒著、無法自動暫停,白白耗用額度。
// 只存推播位址與提醒時間,不存玩家名字或訓練內容。
'use strict';

const fs = require('fs');
const path = require('path');
const webpush = require('web-push');

const MAX_SUBSCRIPTIONS = 5000;
const LATE_LIMIT_MIN = 120;       // 後端睡著、排程延遲時,最多晚這麼久還會補發;再晚就當天不提醒了
const EARLIEST_MIN = 6 * 60;      // 可設定的提醒時間 06:00–21:00(reminder-wakeup.yml 只在這段時間喚醒後端)
const LATEST_MIN = 21 * 60;

// 只允許各瀏覽器官方的推播主機,避免有人塞任意網址讓伺服器代為連線(SSRF)
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,                    // Chrome / Edge(Android)/ Samsung
  /^([a-z0-9-]+\.)*push\.apple\.com$/,         // Safari / iOS
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^([a-z0-9-]+\.)*notify\.windows\.com$/,     // Edge(Windows)
];

function defaultDataDir() {
  if (process.env.PUSH_DATA_DIR) return process.env.PUSH_DATA_DIR;
  // Azure App Service:home 底下的資料在重新啟動、重新部署後都會保留
  if (process.env.WEBSITE_INSTANCE_ID)
    return process.platform === 'win32' ? path.join(process.env.HOME || 'D:\\home', 'data') : '/home/data';
  return path.join(__dirname, 'data');
}

// ── 純函式(test/reminders.test.js 會測) ──

function isAllowedEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 1024) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.port && !u.username && PUSH_HOSTS.some(re => re.test(u.hostname));
  } catch { return false; }
}

// "10:30" → 630;格式錯誤或超出可設定範圍回傳 null
function parseTime(text) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text || '');
  if (!m) return null;
  const minute = Number(m[1]) * 60 + Number(m[2]);
  return minute >= EARLIEST_MIN && minute <= LATEST_MIN ? minute : null;
}

function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

// 某個時區現在的日期與「今天第幾分鐘」
function localNow(now, timeZone) {
  const p = {};
  for (const { type, value } of new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(now)) p[type] = value;
  return { date: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}

function isDue(sub, now) {
  const { date, minute } = localNow(now, sub.timeZone);
  if (sub.lastSent === date) return false;
  if (!sub.always && sub.lastPracticed === date) return false; // 今天練過了
  return minute >= sub.minute && minute <= sub.minute + LATE_LIMIT_MIN;
}

// ── 主體 ──

function createReminders({ dataDir = defaultDataDir(), send = webpush.sendNotification.bind(webpush), clock = () => new Date() } = {}) {
  const file = path.join(dataDir, 'push-reminders.json');

  // 每次都重讀檔案:重新部署時新舊兩個程序會短暫並存,不能各自拿著舊資料互相覆蓋
  function load() {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') return { subs: {} };
      throw e;
    }
    try {
      const data = JSON.parse(raw);
      return { ...data, subs: data.subs || {} };
    } catch (e) {
      // 檔案壞掉:留一份備份後重新開始,玩家下次開啟遊戲時前端會自動重新訂閱
      console.error('❌ 提醒資料檔損壞,已備份並重新建立:', e.message);
      fs.copyFileSync(file, `${file}.bad`);
      return { subs: {} };
    }
  }

  function save(data) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file); // 先寫暫存檔再換上去,寫到一半當機也不會壞檔
  }

  function update(fn) {
    const data = load();
    const result = fn(data.subs);
    save(data);
    return result;
  }

  // 推播金鑰:有設環境變數就用環境變數,否則第一次使用時自動產生並存檔
  function vapidKeys() {
    if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY)
      return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
    const data = load();
    if (!data.vapid) {
      data.vapid = webpush.generateVAPIDKeys();
      save(data);
      console.log('🔑 已自動產生推播金鑰');
    }
    return data.vapid;
  }

  // 回傳 'ok' | 'gone'(訂閱已失效,順便刪掉)| 'retry'
  async function push(endpoint, keys, message) {
    try {
      await send({ endpoint, keys }, JSON.stringify(message), {
        vapidDetails: { subject: process.env.VAPID_SUBJECT || 'https://jeff578210.github.io/kouso3D/', ...vapidKeys() },
        TTL: LATE_LIMIT_MIN * 60, // 手機關機太久就不要隔天才跳出昨天的提醒
        urgency: 'high',
        timeout: 15000,
      });
      return 'ok';
    } catch (e) {
      const gone = e.statusCode === 404 || e.statusCode === 410;
      if (gone) update(subs => { delete subs[endpoint]; });
      else console.error('推播失敗:', e.statusCode || e.message);
      return gone ? 'gone' : 'retry';
    }
  }

  function upsert({ subscription, time, timeZone, always, practicedDate }) {
    const minute = parseTime(time);
    const { endpoint, keys } = subscription || {};
    if (!isAllowedEndpoint(endpoint) || typeof keys?.p256dh !== 'string' || typeof keys?.auth !== 'string'
        || keys.p256dh.length > 200 || keys.auth.length > 100 || minute === null || !isValidTimeZone(timeZone)) return 'invalid';

    return update(subs => {
      const old = subs[endpoint];
      if (!old && Object.keys(subs).length >= MAX_SUBSCRIPTIONS) return 'full';
      const now = localNow(clock(), timeZone);
      const sub = {
        keys: { p256dh: keys.p256dh, auth: keys.auth },
        minute, timeZone, always: !!always,
        lastSent: old?.lastSent || null,
        lastPracticed: old?.lastPracticed || null,
      };
      // 剛設定的時間今天已經過了:從明天開始提醒,不要一按儲存就跳通知;
      // 改成今天稍晚的時間,則今天仍會提醒
      if (!old || old.minute !== minute) sub.lastSent = minute <= now.minute ? now.date : null;
      if (practicedDate === now.date) sub.lastPracticed = now.date;
      subs[endpoint] = sub;
      return 'ok';
    });
  }

  let ticking = false;
  async function tick() {
    if (ticking) return 0;
    ticking = true;
    let sent = 0;
    try {
      const now = clock();
      const due = Object.entries(load().subs).filter(([, sub]) => isDue(sub, now));
      for (const [endpoint, sub] of due) {
        // 先記成「已提醒」再送,避免兩個程序同時送出兩則;暫時性失敗再還原,下一分鐘重試
        const { date } = localNow(now, sub.timeZone);
        const claimed = update(subs => {
          if (!subs[endpoint] || !isDue(subs[endpoint], now)) return false;
          subs[endpoint].lastSent = date;
          return true;
        });
        if (!claimed) continue;
        const result = await push(endpoint, sub.keys, {
          title: '健口操時間到囉!',
          body: sub.always ? '來做今天的健口操,大約 3 分鐘。' : '今天的健口操還沒做喔,大約 3 分鐘就完成!',
        });
        if (result === 'ok') sent++;
        if (result === 'retry') update(subs => { if (subs[endpoint]?.lastSent === date) subs[endpoint].lastSent = sub.lastSent; });
      }
    } finally { ticking = false; }
    return sent;
  }

  function mount(app, rateLimit) {
    const route = (handler) => async (req, res) => {
      try { await handler(req, res); } catch (e) {
        console.error('提醒功能錯誤:', e);
        res.status(500).json({ ok: false, error: '提醒功能暫時無法使用' });
      }
    };
    app.get('/api/push/key', rateLimit(30), route((req, res) => res.json({ ok: true, publicKey: vapidKeys().publicKey })));

    // 開啟提醒、改時間、回報今天已練習,都用這一支(以推播位址辨識裝置)
    app.post('/api/push/subscription', rateLimit(30), route((req, res) => {
      const result = upsert(req.body || {});
      if (result === 'invalid') return res.status(400).json({ ok: false, error: '訂閱資料格式錯誤' });
      if (result === 'full') return res.status(503).json({ ok: false, error: '提醒人數已達上限' });
      res.json({ ok: true });
    }));

    app.post('/api/push/unsubscribe', rateLimit(30), route((req, res) => {
      update(subs => { delete subs[String(req.body?.endpoint)]; });
      res.json({ ok: true });
    }));

    // 立刻送一則測試通知給自己這台裝置
    app.post('/api/push/test', rateLimit(5), route(async (req, res) => {
      const endpoint = String(req.body?.endpoint);
      const { subs } = load();
      const sub = Object.hasOwn(subs, endpoint) ? subs[endpoint] : null;
      if (!sub) return res.status(404).json({ ok: false, error: '這台裝置還沒開啟提醒' });
      const result = await push(endpoint, sub.keys, { title: '測試通知成功!', body: '之後每天會在這裡提醒你做健口操。' });
      res.status(result === 'ok' ? 200 : 502).json({ ok: result === 'ok' });
    }));

    // 給外部排程(GitHub Actions)喚醒睡著的後端用。只會送出「本來就該送」的提醒,重複呼叫沒有副作用
    app.get('/api/push/tick', rateLimit(20), route(async (req, res) => res.json({ ok: true, sent: await tick() })));
  }

  function start() {
    setInterval(() => tick().catch(e => console.error('提醒排程錯誤:', e)), 60000).unref();
  }

  return { mount, start, tick, upsert, load };
}

module.exports = { createReminders, isAllowedEndpoint, parseTime, isValidTimeZone, localNow, isDue };
