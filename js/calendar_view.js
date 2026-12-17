// js/calendar_view.js
// 首頁「今日練習」卡片上的本週打卡,以及打卡月曆視窗

import { readDays, isCheckedIn, getStreak, dateKey, mergeServerRows, CHECKIN_QUESTIONS } from './practice_log.js';
import { fetchHistory } from './history_view.js';

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const $ = (id) => document.getElementById(id);

let player = '';
let shownMonth = null; // 月曆目前顯示的月份(該月 1 日)

function stateOf(day) {
  if (day?.daily) return { cls: 'done', mark: '⭐', text: '完成今日練習' };
  if (isCheckedIn(day)) return { cls: 'done', mark: '✓', text: '已打卡' };
  if (day?.n > 0) return { cls: 'partial', mark: '', text: `練了 ${day.n} 題` };
  return { cls: '', mark: '', text: '沒有練習' };
}

/** 更新首頁卡片:本週七天 + 連續天數 + 今天完成了沒 */
export function renderHomeCard(name = player) {
  player = name;
  const days = readDays(player);
  const now = new Date();
  const todayKey = dateKey(now);

  const strip = $('week-strip');
  strip.innerHTML = '';
  for (let i = 0; i < 7; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay() + i);
    const key = dateKey(d);
    const s = stateOf(days[key]);
    const cell = document.createElement('div');
    cell.className = `week-day ${s.cls} ${key === todayKey ? 'today' : ''}`;
    cell.setAttribute('aria-label', `星期${WEEKDAYS[i]}:${key > todayKey ? '還沒到' : s.text}`);
    cell.innerHTML = `<span>${WEEKDAYS[i]}</span><b>${s.mark}</b>`;
    strip.append(cell);
  }

  const streak = getStreak(days, now);
  const done = isCheckedIn(days[todayKey]);
  $('streak-text').textContent = done
    ? `✅ 今天完成了!連續 ${streak} 天`
    : streak > 0 ? `🔥 已連續 ${streak} 天,今天也加油!` : '今天開始第一天吧!';
  $('btn-daily').textContent = done ? '▶ 再練習一次' : '▶ 開始今日練習';
}

function renderMonth() {
  const days = readDays(player);
  const now = new Date();
  const todayKey = dateKey(now);
  const y = shownMonth.getFullYear();
  const m = shownMonth.getMonth();
  $('cal-month').textContent = `${y} 年 ${m + 1} 月`;
  $('cal-next').disabled = y === now.getFullYear() && m === now.getMonth();

  const grid = $('cal-grid');
  grid.innerHTML = WEEKDAYS.map(w => `<div class="cal-head">${w}</div>`).join('');
  for (let i = 0; i < shownMonth.getDay(); i++) grid.append(document.createElement('div'));

  let checked = 0;
  const count = new Date(y, m + 1, 0).getDate();
  for (let n = 1; n <= count; n++) {
    const key = dateKey(new Date(y, m, n));
    const s = stateOf(days[key]);
    if (s.cls === 'done') checked++;
    const cell = document.createElement('div');
    cell.className = `cal-day ${s.cls} ${key === todayKey ? 'today' : ''} ${key > todayKey ? 'future' : ''}`;
    cell.setAttribute('aria-label', `${m + 1} 月 ${n} 日${key > todayKey ? '' : `:${s.text}`}`);
    cell.innerHTML = `<span>${n}</span><b>${s.mark}</b>`;
    grid.append(cell);
  }
  $('cal-streak').textContent = getStreak(days, now);
  $('cal-count').textContent = checked;
}

/** 從後端補齊其他裝置的紀錄;連不上時就只顯示本機的 */
export async function syncFromServer(name) {
  try {
    let rows;
    // 後端可能剛被喚醒(約需 30~60 秒),失敗時隔一段時間再試
    for (const wait of [8000, 15000, 25000, 0]) {
      try { rows = await fetchHistory(name, 100); break; } catch (e) {
        if (!wait) throw e;
        await new Promise(r => setTimeout(r, wait));
      }
    }
    mergeServerRows(name, rows);
    if (name !== player) return;
    renderHomeCard();
    if ($('calendar-overlay').classList.contains('open')) renderMonth();
  } catch (e) { console.warn('[calendar] 無法取得雲端紀錄,只顯示本機打卡:', e.message); }
}

export function openCalendar() {
  const now = new Date();
  shownMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  renderMonth();
  $('calendar-overlay').classList.add('open');
}

function moveMonth(step) {
  shownMonth = new Date(shownMonth.getFullYear(), shownMonth.getMonth() + step, 1);
  renderMonth();
}

$('cal-rule').textContent = `⭐ 完成今日練習  ✓ 自由練習滿 ${CHECKIN_QUESTIONS} 題`;
$('btn-calendar').addEventListener('click', openCalendar);
$('cal-prev').addEventListener('click', () => moveMonth(-1));
$('cal-next').addEventListener('click', () => moveMonth(1));
// 放著沒關跨過午夜、或從背景切回來時,更新「今天」
document.addEventListener('visibilitychange', () => { if (!document.hidden && player) renderHomeCard(); });
