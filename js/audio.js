// js/audio.js
// 遊戲音訊集中管理:共用 AudioContext、按需開關的麥克風、背景噪音追蹤、過關音效與 3D 場景的效果音。
//
// 麥克風刻意「不」開回音消除 / 降噪 / 自動增益:這些通話處理會讓裝置切進通話模式,
// 系統會把背景音樂與音效壓小、聽起來斷斷續續(所有瀏覽器都會)。遊戲只需要量音量,
// 用不到通話品質;被麥克風收進來的背景音樂由 voice_meter.js 當成背景自動扣除。

import { createVoiceMeter } from './voice_meter.js';

let ctx = null;
let analyser = null;
let samples = null;

let micStream = null;
let micSource = null;
let micGeneration = 0;   // 每次 closeMic +1,讓「開到一半就被關掉」的請求作廢
let meter = null;        // 每次開麥克風重新認識背景音量
let lastReadAt = 0;      // 上次讀到哪裡(AudioContext 時間,秒)

export function getAudioContext() {
    if (!ctx) {
        ctx = new (window.AudioContext || window.webkitAudioContext)();
        analyser = ctx.createAnalyser();
        // 只拿它暫存最近約 0.17 秒的聲波:畫面卡一下也不會漏掉中間的聲音
        analyser.fftSize = 8192;
        samples = new Float32Array(analyser.fftSize);
    }
    return ctx;
}

// 必須在玩家點擊的當下呼叫(iOS / Chrome 的自動播放限制)
export function resumeAudio() {
    const c = getAudioContext();
    if (c.state === 'suspended') c.resume().catch(() => {});
}

export function isMicOpen() {
    return !!micStream;
}

// 開麥克風(已開就直接回傳 true);拒絕權限或沒有裝置時回傳 false
export async function openMic() {
    if (micStream) return true;
    const myGeneration = micGeneration;
    let stream;
    try {
        stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        });
    } catch (err) {
        console.warn('🎙️ 無法開啟麥克風:', err);
        return false;
    }
    // 等權限的期間遊戲已經結束,或另一個請求已經開好了:這次的串流直接關掉
    if (myGeneration !== micGeneration || micStream) {
        stream.getTracks().forEach(t => t.stop());
        return !!micStream;
    }
    micStream = stream;
    micSource = getAudioContext().createMediaStreamSource(stream);
    // 只留人聲的範圍(濾掉冷氣、桌子震動的低頻和電流聲),再接分析器;不接喇叭,不會回授
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 120;
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 5000;
    micSource.connect(highpass).connect(lowpass).connect(analyser);
    meter = createVoiceMeter(ctx.sampleRate);
    lastReadAt = ctx.currentTime;
    console.log('🎙️ 麥克風已開啟(音量模式)');
    return true;
}

export function closeMic() {
    micGeneration++;
    if (micSource) { micSource.disconnect(); micSource = null; }
    if (micStream) {
        micStream.getTracks().forEach(t => t.stop());
        micStream = null;
        console.log('🎙️ 麥克風已關閉');
    }
    meter = null;
}

// 背景音樂也會被麥克風收到。曲子結尾淡出、重頭播放的那幾秒特別安靜,
// 不能拿來當背景,否則音樂一恢復,重音就會被當成玩家在喊
let music = null;
const MUSIC_FADE_SEC = 8;
export function watchMusic(audioElement) {
    music = audioElement;
    // 音樂比麥克風晚開始(第一次播放要下載):重新認識背景
    let started = false; // 曲子重播時也可能觸發 playing,那時不用重新認識
    music.addEventListener('playing', () => {
        if (!started && meter) meter = createVoiceMeter(ctx.sampleRate);
        started = true;
    });
    music.addEventListener('pause', () => { started = false; });
}

function isMusicFading() {
    return !!music && !music.paused && (music.duration - music.currentTime < MUSIC_FADE_SEC || music.currentTime < 1);
}

// 剛剛的聲音確定是玩家在喊,不要算進背景
export function markPlayerVoice() {
    meter?.skipBackground();
}

// 讀上次之後的所有聲音,回傳每 10ms 的音量(比背景大幾分貝)。一個時間只能有一個模式在讀
export function readVoiceLevels() {
    if (!meter) return [];
    const now = ctx.currentTime;
    const count = Math.min(samples.length, Math.round((now - lastReadAt) * ctx.sampleRate));
    lastReadAt = now;
    if (count <= 0) return [];
    if (isMusicFading()) meter.skipBackground();
    analyser.getFloatTimeDomainData(samples);
    return meter.process(samples.subarray(samples.length - count));
}

// 音量條滿格 = 比背景大聲 30 分貝
const METER_FULL_DB = 30;

export function updateMeter(level, color) {
    const fill = document.getElementById("meter-fill");
    if (!fill) return;
    fill.style.width = `${Math.min(level / METER_FULL_DB, 1) * 100}%`;
    fill.style.backgroundColor = color;
}

// 音量條上的紅線:過關門檻
export function updateThresholdLine(threshold) {
    const line = document.getElementById("meter-threshold");
    if (line) line.style.left = `${Math.min(threshold / METER_FULL_DB, 1) * 100}%`;
}

// ── 3D 場景的效果音(泡泡破掉、敲石頭、石頭碎裂),一樣即時合成 ──
let sfxBus = null;
let noiseBuffer = null;

// 音訊環境還沒被玩家點擊啟動時回傳 null(不播)
function sfxContext() {
    const c = getAudioContext();
    if (c.state !== 'running') return null;
    if (!sfxBus) {
        sfxBus = c.createGain();
        sfxBus.gain.value = 0.8;
        sfxBus.connect(c.destination);
        noiseBuffer = c.createBuffer(1, c.sampleRate, c.sampleRate);
        const d = noiseBuffer.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    return c;
}

function envelope(gain, t, peak, attack, decay) {
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
}

// 音高從 f0 滑到 f1 的短音
function tone(c, type, f0, f1, t, dur, peak) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f1, t + dur);
    envelope(gain, t, peak, 0.006, dur);
    osc.connect(gain).connect(sfxBus);
    osc.start(t);
    osc.stop(t + dur + 0.05);
}

// 濾過的雜音(碎裂、撞擊的質感)
function noiseBurst(c, filterType, freq, q, t, dur, peak) {
    const src = c.createBufferSource();
    const filter = c.createBiquadFilter();
    const gain = c.createGain();
    src.buffer = noiseBuffer;
    filter.type = filterType;
    filter.frequency.value = freq;
    filter.Q.value = q;
    envelope(gain, t, peak, 0.004, dur);
    src.connect(filter).connect(gain).connect(sfxBus);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.05);
}

// 泡泡破掉:「啵」— 音高快速上揚的短音 + 一點清脆的雜音
export function playPop() {
    const c = sfxContext();
    if (!c) return;
    const t = c.currentTime;
    tone(c, 'sine', 380, 1150, t, 0.12, 0.5);
    noiseBurst(c, 'highpass', 3000, 0.7, t, 0.03, 0.15);
}

// 石頭被敲:低沉的悶響
export function playThud() {
    const c = sfxContext();
    if (!c) return;
    const t = c.currentTime;
    tone(c, 'sine', 120, 50, t, 0.18, 0.7);
    noiseBurst(c, 'lowpass', 500, 0.8, t, 0.12, 0.5);
}

// 石頭碎裂:碎石的劈啪聲 + 低頻的轟
export function playCrack() {
    const c = sfxContext();
    if (!c) return;
    const t = c.currentTime;
    noiseBurst(c, 'bandpass', 1800, 0.9, t, 0.35, 0.6);
    noiseBurst(c, 'lowpass', 300, 0.7, t, 0.45, 0.6);
    tone(c, 'sine', 75, 35, t, 0.45, 0.7);
}

// 過關音效:Web Audio 即時合成的上升三和弦(不需要額外音檔)
export function playSuccessSound() {
    const c = getAudioContext();
    if (c.state !== 'running') return;
    const start = c.currentTime;
    const master = c.createGain();
    master.gain.value = 0.9;
    master.connect(c.destination);
    [523.25, 659.25, 783.99].forEach((freq, i) => { // Do Mi Sol
        const t = start + i * 0.09;
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'triangle';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.35, t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
        osc.connect(gain).connect(master);
        osc.start(t);
        osc.stop(t + 0.5);
    });
}
