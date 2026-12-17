// js/practice_log.js
// 每日打卡紀錄:存在本機(依玩家名字分開),再用後端的訓練紀錄補齊,換裝置也看得到。

// 完成「今日練習」,或當天自由練習累積到這麼多題,就算打卡成功
export const CHECKIN_QUESTIONS = 10;
const LAST_CHECKIN_KEY = 'last_checkin_date';

const storageKey = (name) => `practice_days:${name}`;

// 本地時區的 YYYY-MM-DD(不能用 toISOString,那是 UTC,早上 8 點前會變成前一天)
export function dateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** @returns {Object<string,{n:number, daily?:boolean}>} 日期 → 練習題數、是否完成今日練習 */
export function readDays(name) {
  try { return JSON.parse(localStorage.getItem(storageKey(name))) || {}; } catch { return {}; }
}

function writeDays(name, days) {
  try { localStorage.setItem(storageKey(name), JSON.stringify(days)); } catch { /* 無痕模式等存不了就放棄 */ }
}

export function isCheckedIn(day) {
  return !!day && (!!day.daily || day.n >= CHECKIN_QUESTIONS);
}

function markDeviceCheckin() {
  try { localStorage.setItem(LAST_CHECKIN_KEY, dateKey()); } catch { /* 同上 */ }
}

/** 記錄今天的練習;回傳 true = 這次練習讓今天「剛剛」打卡成功 */
export function addPractice(name, { questions = 0, dailyDone = false }) {
  const days = readDays(name);
  const today = dateKey();
  const before = isCheckedIn(days[today]);
  const day = days[today] || { n: 0 };
  day.n += questions;
  if (dailyDone) day.daily = true;
  days[today] = day;
  writeDays(name, days);
  const after = isCheckedIn(day);
  if (after) markDeviceCheckin();
  return after && !before;
}

/** 這台裝置最近一次有人打卡的日期(給每日提醒判斷今天還要不要提醒) */
export function lastCheckinDate() {
  try { return localStorage.getItem(LAST_CHECKIN_KEY); } catch { return null; }
}

/** 用後端的訓練紀錄補齊本機沒有的日子(換手機、清除瀏覽資料、iOS 加入主畫面後資料是分開的) */
export function mergeServerRows(name, rows) {
  const perDay = {};
  for (const r of rows) {
    const d = new Date(r.PlayedAt || r.CreatedAt);
    if (isNaN(d)) continue;
    const key = dateKey(d);
    perDay[key] = (perDay[key] || 0) + (r.TotalSuccess || 0) + (r.TotalFail || 0);
  }
  const days = readDays(name);
  for (const key in perDay) {
    // 同一場練習本機和後端都有,取較大的一邊,不能相加
    days[key] = { ...days[key], n: Math.max(days[key]?.n || 0, perDay[key]) };
  }
  writeDays(name, days);
  if (isCheckedIn(days[dateKey()])) markDeviceCheckin(); // 今天已經在別的裝置練過,這台也不用再提醒
}

/** 連續打卡天數;今天還沒打卡時先算到昨天,不會一早就歸零 */
export function getStreak(days, today = new Date()) {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (!isCheckedIn(days[dateKey(d)])) d.setDate(d.getDate() - 1);
  let streak = 0;
  while (isCheckedIn(days[dateKey(d)])) { streak++; d.setDate(d.getDate() - 1); }
  return streak;
}
