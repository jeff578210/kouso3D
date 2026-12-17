// 執行:cd api && npm test
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createReminders, isAllowedEndpoint, parseTime, localNow } = require('../reminders');

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc';
const taipei = (text) => new Date(`${text}+08:00`);

function setup(startAt) {
  const env = { now: taipei(startAt), sent: [], failWith: null };
  env.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reminders-'));
  env.open = () => createReminders({
    dataDir: env.dataDir,
    clock: () => env.now,
    send: async (sub, payload) => {
      if (env.failWith) throw Object.assign(new Error('push'), { statusCode: env.failWith });
      env.sent.push(JSON.parse(payload));
    },
  });
  env.r = env.open();
  env.subscribe = (extra = {}) => env.r.upsert({
    subscription: { endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' } },
    time: '10:00', timeZone: 'Asia/Taipei', ...extra,
  });
  env.tickAt = (t) => { env.now = taipei(t); return env.r.tick(); };
  return env;
}

test('只接受官方推播主機', () => {
  assert.ok(isAllowedEndpoint(ENDPOINT));
  assert.ok(isAllowedEndpoint('https://web.push.apple.com/x'));
  assert.ok(isAllowedEndpoint('https://wns2-sg2p.notify.windows.com/w/?token=x'));
  for (const bad of ['http://fcm.googleapis.com/x', 'https://localhost/x', 'https://169.254.169.254/x',
    'https://evilpush.apple.com.example.com/x', 'https://notpush.apple.com.tw/x', 'https://fcm.googleapis.com:8080/x', 'x', null])
    assert.equal(isAllowedEndpoint(bad), false, String(bad));
});

test('時間格式與範圍', () => {
  assert.equal(parseTime('10:30'), 630);
  for (const bad of ['5:00', '05:59', '21:01', '24:00', '', null]) assert.equal(parseTime(bad), null);
});

test('時區換算(含午夜)', () => {
  assert.deepEqual(localNow(new Date('2026-12-17T16:00:00Z'), 'Asia/Taipei'), { date: '2026-12-18', minute: 0 });
});

test('時間到才提醒,一天只提醒一次,隔天再提醒', async () => {
  const e = setup('2026-12-17T08:00:00');
  assert.equal(e.subscribe(), 'ok');
  assert.equal(await e.tickAt('2026-12-17T09:59:00'), 0);
  assert.equal(await e.tickAt('2026-12-17T10:00:00'), 1);
  assert.equal(await e.tickAt('2026-12-17T10:01:00'), 0);
  assert.equal(await e.tickAt('2026-12-18T10:20:00'), 1); // 排程晚 20 分鐘仍會補發
  assert.equal(await e.tickAt('2026-12-19T13:00:00'), 0); // 晚太久就不打擾
});

test('今天練過就不提醒;多人共用的裝置照樣提醒', async () => {
  const e = setup('2026-12-17T08:00:00');
  e.subscribe({ practicedDate: '2026-12-17' });
  assert.equal(await e.tickAt('2026-12-17T10:00:00'), 0);
  assert.equal(await e.tickAt('2026-12-18T10:00:00'), 1);

  const shared = setup('2026-12-17T08:00:00');
  shared.subscribe({ practicedDate: '2026-12-17', always: true });
  assert.equal(await shared.tickAt('2026-12-17T10:00:00'), 1);
});

test('設定已經過去的時間,從明天開始;改成稍晚的時間,今天還會提醒', async () => {
  const e = setup('2026-12-17T10:30:00');
  e.subscribe();
  assert.equal(await e.tickAt('2026-12-17T10:31:00'), 0);
  e.subscribe({ time: '15:00' });
  assert.equal(await e.tickAt('2026-12-17T15:00:00'), 1);
  e.subscribe({ time: '15:00' }); // 單純同步不會重送
  assert.equal(await e.tickAt('2026-12-17T15:01:00'), 0);
});

test('暫時失敗會重試,失效的訂閱會刪除', async () => {
  const e = setup('2026-12-17T08:00:00');
  e.subscribe();
  e.failWith = 503;
  assert.equal(await e.tickAt('2026-12-17T10:00:00'), 0);
  e.failWith = null;
  assert.equal(await e.tickAt('2026-12-17T10:01:00'), 1);
  e.failWith = 410;
  await e.tickAt('2026-12-18T10:00:00');
  assert.deepEqual(e.r.load().subs, {});
});

test('重新啟動後訂閱還在;資料檔損壞時能重新開始', async () => {
  const e = setup('2026-12-17T08:00:00');
  e.subscribe();
  e.r = e.open();
  assert.equal(await e.tickAt('2026-12-17T10:00:00'), 1);
  fs.writeFileSync(path.join(e.dataDir, 'push-reminders.json'), '{壞掉');
  assert.equal(e.subscribe(), 'ok');
});

test('格式錯誤的訂閱不收', () => {
  const e = setup('2026-12-17T08:00:00');
  assert.equal(e.subscribe({ time: '03:00' }), 'invalid');
  assert.equal(e.subscribe({ timeZone: 'Mars/Base' }), 'invalid');
  assert.equal(e.subscribe({ subscription: { endpoint: 'https://example.com', keys: { p256dh: 'p', auth: 'a' } } }), 'invalid');
  assert.equal(e.subscribe({ subscription: null }), 'invalid');
});
