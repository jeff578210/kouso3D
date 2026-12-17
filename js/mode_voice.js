// js/mode_voice.js
import { currentVrm, currentTrainingMode, isGameRunning, isTutorialLocked, gameStats, poseQueue, triggerResult ,currentDifficulty ,renderBelt,getVolumeLevel, DIFFICULTY_CONFIG, world} from './app.js';
import { readVoiceLevels, markPlayerVoice, updateMeter, playSuccessSound } from './audio.js';
import { createShoutDetector } from './voice_meter.js';
import { onFaceFrame } from './face_tracker.js';
import { debugShow } from './debug_panel.js';

let isDetecting = false; //檢查遊戲有沒有再進行
let isFrameHandlerRegistered = false; //只向共用臉部偵測註冊一次,避免每局疊加一條迴圈
let hitCooldown = false; //防止連擊
const shout = createShoutDetector(); //從音量找出「喊了一聲」
//鏡頭畫面比聲音慢約 0.1 秒,而且嘴巴常常一喊完就閉上:張嘴和聲音差在這個時間內都算同一聲
const MATCH_WINDOW_MS = 300;
let shoutAt = -Infinity; //最近一次還沒敲下去的喊聲
let mouthOpenAt = -Infinity; //最近一次看到張嘴
let jawOpen = 0;
const JAW_OPEN = 0.1; //張嘴超過這個程度才算在喊
let listenFrame = 0; //聲音判定迴圈的編號,停止時取消
let meterLevel = 0; //音量條顯示的高度:馬上升、慢慢降,眼睛才看得到剛剛喊多大聲
let lastTime = performance.now();
const MAX_DT = 250; //兩張畫面的最大間隔(ms):切換分頁回來時避免計時器一次跳好幾秒
let recognition = null;  //語音偵測物件
let recognizer; //擴充庫物件
let isTfjsRunning = false; //Teachable Machine是否執行中
export let isVoskRunning = false;
export const voiceConfig = {
    id: 'mouth',
    voiceTutorialTopic: ["PA", "TA", "KA", "LA", "PA", "TA", "KA", "LA"], //教學模式題庫
    lockThreshold:4, //設定教學模式前面多少題要聽完語音才能動作
    MAX_HEALTH : 5,//預設石頭最大血量
    remainingHits : 1, //預設石頭當前血量
    STONE_TIME_LIMIT : 10000, //每顆石頭的限時(ms),時間到沒敲碎就算失敗(教學模式不限時)
    stoneTimeLeft : 10000, //目前這顆石頭剩下的時間
    stoneAnimState : "normal"// 記錄石頭動畫狀態 "normal", "hit", "explode"
};

// 語音辨識庫
const SYLLABLE_MAP = {
    "PA": ["pa", "趴", "怕", "啪", "叭", "吧", "巴", "把", "爸", "發", "爬", "帕", "哈", "八", "拔", "潘", "判", "旁", "胖", "派", "拍", "阿", "啊"],
    "TA": ["ta", "他", "她", "它", "踏", "塔", "大", "打", "答", "達", "太", "探", "塌", "沓", "特", "搭", "代"],
    "KA": ["ka", "卡", "喀", "咖", "咔", "嘎", "尬", "ga", "擦", "哈", "看", "ㄎ", "可", "克", "客", "渴", "考", "靠"],
    "LA": ["la", "拉", "啦", "喇", "辣", "拿", "哪", "納", "藍", "落", "來", "哩", "了", "老", "na", "那", "男"]
};


// 在你的 startGame 函式中呼叫 startTfjsDetection()，
// 並在 stopAllEngines 或 gameOver 時呼叫 stopTfjsDetection()。
// 1. 初始化模型
export async function initTfjsVoice() {
    // 這裡指向你存放模型檔案的路徑
    const currentPath = window.location.href.substring(0, window.location.href.lastIndexOf('/'));

    // 語音模型
    const VOICE_URL = currentPath + "/tm_model/voice/";
    const checkpointURL = VOICE_URL + "model.json";
    const metadataURL = VOICE_URL + "metadata.json";

    try {
        recognizer = speechCommands.create(
            "BROWSER_FFT", // 使用瀏覽器內建的傅立葉轉換
            undefined, 
            checkpointURL, 
            metadataURL
        );

        // 確保模型載入完成
        await recognizer.ensureModelLoaded();
        console.log("✅ TF.js 模型載入成功！標籤：", recognizer.wordLabels());
    } catch (error) {
        console.error("❌ 模型載入失敗:", error);
    }
}

// 2. 啟動監聽
export async function startTfjsDetection() {
     window.addEventListener('keydown', (event) => {
        switch(event.code) {
            case 'Space': 
            console.log(`🎯 命中目標音`);
            triggerStoneHit();
            try { recognition.stop(); } catch(e){}
            break; 
        }
    });
    if (!recognizer || isTfjsRunning) return;

    isTfjsRunning = true;

    // listen() 會啟動麥克風並持續回傳結果
    await recognizer.listen(result => {
        const scores = result.scores; // 每個標籤的信心機率陣列
        const labels = recognizer.wordLabels(); // 你的標籤陣列
        
        // 找出最高分的索引
        let maxIndex = 0;
        let maxScore = 0;
        for (let i = 0; i < scores.length; i++) {
            if (scores[i] > maxScore) {
                maxScore = scores[i];
                maxIndex = i;
            }
        }

        const detectedWord = labels[maxIndex];

        // 🌟 判定門檻：信心度必須超過 0.85，且不是「背景雜音」
        if (maxScore > 0.85 && detectedWord !== "_background_noise_") {
            console.log(`🎯 偵測到音節: ${detectedWord} (信心度: ${(maxScore * 100).toFixed(1)}%)`);
            
            // 呼叫你的遊戲邏輯，例如：
            // handleHit(detectedWord); 
        }
    }, {
        includeSpectrogram: false, // 遊戲不需要視覺頻譜，關閉以節省效能
        probabilityThreshold: 0.75, // 核心過濾門檻
        overlapFactor: 0.5, // 偵測視窗重疊率，0.5 代表反應較快
        invokeCallbackOnNoiseAndUnknown: false
    });
}

// 3. 停止監聽
export function stopTfjsDetection() {
    if (recognizer && isTfjsRunning) {
        recognizer.stopListening();
        isTfjsRunning = false;
        console.log("🔇 已關閉語音監聽");
    }
}


export function startVoiceDetection() {
    if (isDetecting) return;
    isDetecting = true;
    shout.reset();
    shoutAt = mouthOpenAt = -Infinity;
    meterLevel = 0;
    lastListen = performance.now();
    listenFrame = requestAnimationFrame(listenLoop);

    // 張嘴與石頭倒數由共用的臉部偵測迴圈每張新畫面呼叫一次;停止時只關 isDetecting,不會殘留迴圈
    if (!isFrameHandlerRegistered) {
        isFrameHandlerRegistered = true;
        onFaceFrame(handleFaceFrame);
    }
}

export function stopVoiceDetection() {
    isDetecting = false;
    cancelAnimationFrame(listenFrame);
    if (recognition) { try { recognition.stop(); } catch(e){} }
}

// 聲音每次螢幕更新就判定一次,不等鏡頭畫面(鏡頭每秒只有 10~30 張,等它會慢半拍)
let lastListen = 0;
function listenLoop(now) {
    listenFrame = requestAnimationFrame(listenLoop);
    const dt = Math.min(now - lastListen, MAX_DT);
    lastListen = now;
    if (currentTrainingMode !== 'voice') return;

    const threshold = getVolumeLevel();
    const levels = readVoiceLevels();
    const mouthOpen = now - mouthOpenAt <= MATCH_WINDOW_MS;
    for (const level of levels) {
        if (!shout.update(level, threshold)) continue;
        if (mouthOpen) markPlayerVoice();
        if (!hitCooldown) shoutAt = now;
    }

    const loudest = Math.max(0, ...levels);
    meterLevel = Math.max(loudest, meterLevel - 60 * dt / 1000);
    updateMeter(meterLevel, "#e74c3c"); // 發聲模式專屬的紅色音量條

    debugShow('發聲', {
        音量: `${meterLevel.toFixed(0)} / 門檻 ${threshold}`,
        張嘴: `${jawOpen.toFixed(2)} / 門檻 ${JAW_OPEN}`,
    });

    // 教學模式的語音還沒念完(🚫):手機喇叭念的指令也會被麥克風收到,這段時間不算
    if (isTutorialLocked) { shoutAt = -Infinity; return; }

    // 張嘴 + 出聲才算(閉著嘴時的拍手、碰撞聲不會觸發)
    if (mouthOpen && now - shoutAt <= MATCH_WINDOW_MS) {
        shoutAt = -Infinity;
        shout.consume(); // 這一聲算過了,要等下一聲
        triggerStoneHit();
    }
}

function handleFaceFrame(results, now) {
    const dt = Math.min(now - lastTime, MAX_DT);
    lastTime = now;
    if (!isDetecting || currentTrainingMode !== 'voice') return;

    const shapes = results.faceBlendshapes?.[0]?.categories;
    jawOpen = shapes?.find(s => s.categoryName === "jawOpen")?.score || 0;
    if (jawOpen > JAW_OPEN) mouthOpenAt = now;

    updateStoneTimer(dt);
}

// ⏱️ 每顆石頭限時:時間到還沒敲碎就算失敗(教學模式不限時;石頭碎掉等動畫時也不計時)
function updateStoneTimer(dt) {
    const conf = DIFFICULTY_CONFIG[currentDifficulty];
    if (!isGameRunning || conf.isTutorial || voiceConfig.remainingHits <= 0) return;

    voiceConfig.stoneTimeLeft -= dt;
    // 石頭上方的倒數,剩 3 秒時變紅
    world.setStoneLabel(stoneLabel(), voiceConfig.stoneTimeLeft <= 3000);

    if (voiceConfig.stoneTimeLeft <= 0) {
        voiceConfig.remainingHits = 0; // 換下一顆石頭前,這顆不能再被敲到
        triggerResult(false);
    }
}

// 石頭上方顯示的文字:剩餘次數(有限時的難度再加上倒數秒數)
function stoneLabel() {
    if (DIFFICULTY_CONFIG[currentDifficulty].isTutorial) return `剩餘 ${voiceConfig.remainingHits} 次`;
    const secondsLeft = Math.max(0, Math.ceil(voiceConfig.stoneTimeLeft / 1000));
    return `剩餘 ${voiceConfig.remainingHits} 次 · ⏱️ ${secondsLeft} 秒`;
}

function triggerStoneHit() {
    if (hitCooldown || voiceConfig.remainingHits <= 0) return; // 石頭已碎或時間到,等下一顆
    hitCooldown = true;
    voiceConfig.remainingHits--; //將這顆石頭的剩餘需要打擊次數減 1。

    if (voiceConfig.remainingHits > 0) {//石頭扣血:震動 + 塵土 + 悶響
        world.stoneHit();
        world.setStoneLabel(stoneLabel(), voiceConfig.stoneTimeLeft <= 3000);
        setTimeout(() => { hitCooldown = false; }, 400);
    } else {
        world.stoneBreak(); //石頭碎裂:碎片 + 紙屑 + 鏡頭震動
        playSuccessSound();
        setTimeout(() => {
            hitCooldown = false; //解開連擊鎖
            triggerResult(true); //紀錄過關(統計在這裡加)
        }, 1000); // 給予1秒鐘的時間顯示碎裂動畫
    }
}