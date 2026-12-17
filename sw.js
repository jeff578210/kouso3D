// Service Worker:只負責接收每日提醒的推播。
// 刻意不快取遊戲檔案:離線練習是之後的階段,現在快取只會讓玩家看到舊版。
// (一定要放在網站根目錄,否則管不到整個遊戲)

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let msg = {};
  try { msg = event.data?.json() ?? {}; } catch { /* 內容看不懂時用預設文字 */ }
  // 每次推播都必須顯示通知,否則 iOS / Chrome 會收回推播權限
  event.waitUntil(self.registration.showNotification(msg.title || '健口操時間到囉!', {
    body: msg.body || '今天的健口操大約 3 分鐘就完成!',
    icon: 'icons/icon-192.png',
    badge: 'icons/badge-96.png',
    lang: 'zh-TW',
    tag: 'daily-reminder', // 同一類通知只留最新一則
    renotify: true,
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window' });
    if (pages.length) return pages[0].focus(); // 遊戲已經開著:切過去就好,不打斷進行中的遊戲
    return self.clients.openWindow('./?from=reminder');
  })());
});
