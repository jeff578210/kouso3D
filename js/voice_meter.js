// js/voice_meter.js
// 音量計算(不碰 DOM 與麥克風,只處理聲波資料)。
//
// 音量一律用「比背景大聲多少分貝」表示:0 = 跟背景一樣,每多 10 大約聽起來大聲一倍。
// 這樣不管麥克風靈敏度、手機遠近、有沒有背景音樂,同一個門檻都代表同樣的用力程度。

export const BLOCK_MS = 10;        // 每 10ms 算一次音量
const MIN_FLOOR_DB = -62;          // 背景最低只算到這裡,非常安靜的房間才不會連呼吸聲都過關
const FLOOR_RISE_DB_PER_SEC = 1;   // 背景估計往上調的速度:連續喊很久時門檻才不會跟著衝高

// 背景看的是「每秒最大聲的那一下」,不是平均:音樂的重音比平均大聲很多,
// 但每秒的最高點很穩定,用它當基準,重音才不會被當成玩家在喊。
// 再取最近 8 秒裡最小的一次:玩家換氣、等下一題的空檔就足以量到真正的背景。
const BIN_MS = 250;
const PEAK_BINS = 4;               // 1 秒
const HISTORY_BINS = 32;           // 8 秒

const toDb = power => 10 * Math.log10(power + 1e-10);

export function createVoiceMeter(sampleRate) {
    const blockSize = Math.round(sampleRate * BLOCK_MS / 1000);
    let floorDb = null;        // 背景音量;剛開麥克風的第 1 秒還不知道,這段時間不算玩家的聲音
    let elapsedMs = 0;
    let sum = 0, count = 0;    // 還沒湊滿一格的取樣
    let lastPower = 0;         // 前一格的能量
    let binPeak = -Infinity;
    const bins = [];           // 最近 8 秒,每 250ms 的最高音量(null = 不能拿來當背景)
    let skipMs = 0;            // 接下來這段時間不能拿來當背景

    function backgroundDb() {
        let quietest = Infinity;
        for (let i = PEAK_BINS; i <= bins.length; i++) {
            const second = bins.slice(i - PEAK_BINS, i);
            if (!second.includes(null)) quietest = Math.min(quietest, Math.max(...second));
        }
        return quietest;
    }

    function finishBlock() {
        // 兩格(20ms)平均,抹平聲帶一下一下的振動(男聲約每 10ms 一次)
        const power = sum / count;
        const db = toDb((power + lastPower) / 2);
        lastPower = power;
        sum = count = 0;
        elapsedMs += BLOCK_MS;

        binPeak = Math.max(binPeak, db);
        if (elapsedMs % BIN_MS === 0) {
            bins.push(skipMs > 0 ? null : binPeak);
            skipMs -= BIN_MS;
            if (bins.length > HISTORY_BINS) bins.shift();
            binPeak = -Infinity;
            const background = backgroundDb();
            if (background < Infinity) { // 這 8 秒都沒有能參考的,就維持原本的估計
                const target = Math.max(MIN_FLOOR_DB, background);
                floorDb = floorDb === null ? target : Math.min(target, floorDb + FLOOR_RISE_DB_PER_SEC * BIN_MS / 1000);
            }
        }
        return floorDb === null ? 0 : Math.max(0, db - floorDb);
    }

    return {
        // 剛剛到接下來半秒的聲音不是背景(例如確定是玩家在喊):一直喊不停,門檻也不會被自己的聲音墊高
        skipBackground() {
            for (let i = Math.max(0, bins.length - 2); i < bins.length; i++) bins[i] = null;
            skipMs = 2 * BIN_MS;
        },
        // 餵進新的聲波,回傳這段時間每 10ms 的音量(比背景大幾分貝)
        process(samples) {
            const levels = [];
            for (let i = 0; i < samples.length; i++) {
                sum += samples[i] * samples[i];
                if (++count === blockSize) levels.push(finishBlock());
            }
            return levels;
        },
    };
}

// 從連續的音量找出「喊了一聲」。每聲只算一次,但不必等到完全安靜:
// 音量從這一聲的最高點明顯掉下來、再重新變大,就算下一聲,連續喊「啪啪啪」才數得到。
const MIN_LOUD_MS = 50; // 至少大聲這麼久才算(拍手、碰撞的瞬間聲響比較短)
const DROP_DB = 9;      // 從最高點掉這麼多 = 這一聲結束
const RISE_DB = 6;      // 從最低點升這麼多 = 新的一聲開始

export function createShoutDetector() {
    let armed = true, loudMs = 0, peak = 0, valley = 0;
    return {
        // 回傳 true = 現在正有一聲還沒被算過的喊聲。確定採用後要呼叫 consume()
        update(level, threshold) {
            if (!armed) {
                peak = Math.max(peak, level);
                if (level < threshold * 0.5 || level < peak - DROP_DB) { armed = true; valley = level; loudMs = 0; }
                return false;
            }
            valley = Math.min(valley, level);
            loudMs = level > threshold && level > valley + RISE_DB ? loudMs + BLOCK_MS : 0;
            return loudMs >= MIN_LOUD_MS;
        },
        consume() { armed = false; peak = 0; },
        reset() { armed = true; loudMs = peak = valley = 0; },
    };
}
