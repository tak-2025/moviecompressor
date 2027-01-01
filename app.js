import {
  ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output,
  WebMOutputFormat, canEncodeAudio, canEncodeVideo,
} from 'mediabunny';
import { createCropper } from './crop.js';
import { MB, audioBitrate, makePlan, nextTry } from './plan.js';

const $ = (id) => document.getElementById(id);
const MAX_PASSES = 5;

let source = null;     // 読み込んだ動画の情報
let loadId = 0;        // 連続で選ばれたとき、古い読み込みを捨てるため
let job = null;        // 変換中の状態
let urls = { preview: null, output: null };
let resultFile = null;

const formatSize = (bytes) => bytes >= MB
  ? `${(bytes / MB).toFixed(bytes >= 100 * MB ? 0 : 1)}MB`
  : `${Math.max(1, Math.round(bytes / 1000))}KB`;
const formatTime = (s) => {
  const t = Math.round(s);
  return t < 60 ? `${s.toFixed(1)}秒` : `${Math.floor(t / 60)}分${t % 60}秒`;
};

function showMessage(text) {
  $('message').textContent = text ?? '';
  $('message').hidden = !text;
}

function setUrl(kind, blob) {
  if (urls[kind]) URL.revokeObjectURL(urls[kind]);
  urls[kind] = blob ? URL.createObjectURL(blob) : null;
  return urls[kind];
}

function clearResult() {
  $('result').hidden = true;
  $('output').removeAttribute('src');
  $('output').load();
  setUrl('output', null);
  resultFile = null;
}

const cropper = createCropper({
  stage: $('stage'), layer: $('cropLayer'), box: $('cropBox'), label: $('cropSize'),
  onChange: () => updatePlan(),
});

function setCropMode(mode) {
  const on = mode !== 'none';
  // 枠が標準の再生ボタンに重なるので、切り抜き中は動画の下に操作を出す
  $('preview').controls = !on;
  $('transport').hidden = !on;
  $('cropHelp').hidden = !on;
  $('stage').classList.toggle('cropping', on);
  cropper.setMode(mode);
}

// ---- 読み込み ----

// 平均から求めた59.97のような値を、よくあるフレームレートに寄せる
function snapFps(fps) {
  const common = [24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60, 90, 120];
  const near = common.reduce((a, b) => (Math.abs(b - fps) < Math.abs(a - fps) ? b : a));
  return Math.abs(near - fps) / fps < 0.01 ? near : fps;
}

async function inspect(file) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new UserError('映像が入っていないファイルです。動画ファイルを選んでください。');
    if (!(await video.canDecode())) {
      const codec = await video.getCodec();
      throw new UserError(
        `このブラウザーでは、この動画の形式${codec ? `（${codec.toUpperCase()}）` : ''}を読み込めません。`
        + '最新のChrome、Edge、Safariで試してください。');
    }
    const audio = await input.getPrimaryAudioTrack();
    const [duration, width, height, stats, audioStats] = await Promise.all([
      input.computeDuration(),
      video.getDisplayWidth(),
      video.getDisplayHeight(),
      video.computePacketStats(300),
      audio?.computePacketStats(300),
    ]);
    if (!(duration > 0)) throw new UserError('動画の長さを読み取れませんでした。');
    return {
      file, duration, width, height,
      fps: snapFps(stats.averagePacketRate || 30),
      videoBitrate: stats.averageBitrate,
      audio: audio && {
        codec: await audio.getCodec(),
        bitrate: audioStats.averageBitrate,
      },
    };
  } finally {
    input.dispose();
  }
}

class UserError extends Error {}

async function load(file) {
  if (!file || job) return;
  const id = ++loadId;
  showMessage();
  clearResult();
  source = null;
  $('editor').hidden = true;
  $('gauge').hidden = true;
  $('drop').classList.add('loaded');
  $('dropTitle').textContent = file.name;
  $('dropSub').textContent = '読み込み中…';

  try {
    const info = await inspect(file);
    if (id !== loadId) return;
    source = info;
    $('preview').src = setUrl('preview', file);
    $('info').textContent = `${formatSize(file.size)}・${formatTime(info.duration)}・`
      + `${info.width}×${info.height}・${Math.round(info.fps)}fps`;
    const end = Math.floor(info.duration * 10) / 10 || info.duration;
    $('start').value = 0;
    $('end').value = end;
    $('start').max = $('end').max = end;
    info.shownEnd = end;
    $('preview').style.aspectRatio = `${info.width} / ${info.height}`;
    $('seek').max = info.duration;
    $('seek').value = 0;
    cropper.reset(info.width, info.height);
    document.querySelector('input[name=crop][value=none]').checked = true;
    setCropMode('none');
    $('editor').hidden = false;
    $('gauge').hidden = false;
    $('dropSub').textContent = '別の動画に変える';
    updatePlan();
  } catch (error) {
    if (id !== loadId) return;
    console.error(error);
    $('dropSub').textContent = '別の動画を選ぶ';
    showMessage(error instanceof UserError
      ? error.message
      : 'このファイルは読み込めませんでした。壊れているか、対応していない形式です。');
  }
}

// ---- 設定 ----

const FOCUS_HELP = {
  balance: '画面サイズと画質をほどよく両立します。',
  phone: '540pまで小さくして、スマホの画面でくっきり見えるようにします。',
  quality: '画面を小さくして、荒れを少なくします。',
  size: 'なるべく大きい画面のまま、画質を落とします。文字や細かい画面向け。',
  smooth: '60fpsをなるべく残し、そのぶん画面を小さくします。ゲーム向け。',
};
const QUALITY_TEXT = { good: '◎ きれい', fair: '○ ふつう', poor: '△ 荒れやすい' };

function readSettings() {
  const choice = document.querySelector('input[name=limit]:checked').value;
  const limitMB = choice === 'custom' ? $('custom').valueAsNumber : Number(choice);
  const start = $('start').valueAsNumber;
  let end = $('end').valueAsNumber;
  if (!(limitMB >= 1 && limitMB <= 1000)) throw new UserError('サイズは1〜1000MBで入力してください。');
  if (!(start >= 0 && end > start)) throw new UserError('終了は開始より後の時間にしてください。');
  // 表示は0.1秒単位に切り捨てているので、終端のままなら本来の長さを使う
  if (end >= source.shownEnd) end = source.duration;
  if (start >= end) throw new UserError('開始が動画の長さを超えています。');
  return {
    limitMB, limit: limitMB * MB, start, end, crop: cropper.value(),
    focus: document.querySelector('input[name=focus]:checked').value,
    res: $('res').value, fps: $('fps').value, mute: $('mute').checked,
  };
}

// 元のサイズを全幅として、上限（変換中は進み具合）までの幅を見せる
function drawGauge(limit, progress = 1) {
  const ratio = Math.min(1, limit / source.file.size);
  $('gaugeFrom').textContent = formatSize(source.file.size);
  $('gaugeTo').textContent = formatSize(limit);
  $('gaugeFill').style.width = `${Math.max(1, (1 - (1 - ratio) * progress) * 100)}%`;
}

function updatePlan() {
  if (!source || job) return;
  const focus = document.querySelector('input[name=focus]:checked').value;
  $('focusHelp').textContent = $('res').value === 'auto'
    ? FOCUS_HELP[focus]
    : '画面サイズを固定しているので、大きさはそのまま画質で調整します。';
  try {
    const settings = readSettings();
    const plan = makePlan(source, settings);
    drawGauge(settings.limit);
    $('plan').textContent = `約${plan.width}×${plan.height}・${Math.round(plan.fps)}fps・${formatTime(plan.duration)}`;
    $('quality').textContent = `画質の目安 ${QUALITY_TEXT[plan.quality]}`;
    const untouched = settings.start === 0 && settings.end === source.duration && !settings.crop;
    $('note').textContent = source.file.size <= settings.limit && untouched
      ? `元の動画は${formatSize(source.file.size)}なので、このままでも上限に収まっています。`
      : plan.small || plan.quality === 'poor'
        ? '使う時間を短くするか、映す範囲を狭めるときれいになります。'
        : '';
    $('go').disabled = false;
  } catch (error) {
    $('plan').textContent = $('quality').textContent = '';
    $('note').textContent = error.message;
    $('go').disabled = true;
  }
}

// ---- 変換 ----

async function pickFormat(plan, hasAudio) {
  const size = { width: plan.width, height: plan.height, bitrate: plan.videoBitrate };
  if (await canEncodeVideo('avc', size)) {
    if (hasAudio && !(await canEncodeAudio('aac'))) {
      const { registerAacEncoder } = await import('./vendor/mediabunny-aac-encoder.min.js');
      registerAacEncoder();
    }
    return { ext: 'mp4', video: 'avc', audio: 'aac', create: () => new Mp4OutputFormat({ fastStart: 'in-memory' }) };
  }
  for (const video of ['vp9', 'vp8']) {
    if (await canEncodeVideo(video, size)) {
      return { ext: 'webm', video, audio: 'opus', create: () => new WebMOutputFormat() };
    }
  }
  throw new UserError('このブラウザーは動画の書き出しに対応していません。最新のChrome、Edge、Safariで試してください。');
}

async function encode(settings, plan, format, onProgress) {
  const input = new Input({ source: new BlobSource(source.file), formats: ALL_FORMATS });
  try {
    const target = new BufferTarget();
    const output = new Output({ format: format.create(), target });
    const audioTarget = audioBitrate(source, settings);
    // 元の音声が十分小さければ、再圧縮せずそのまま使う
    const keepAudio = source.audio?.codec === format.audio && source.audio.bitrate <= audioTarget * 1.1;
    const conversion = await Conversion.init({
      input, output,
      tracks: 'primary',
      trim: { start: settings.start, end: settings.end },
      video: {
        codec: format.video,
        ...(settings.crop && { crop: settings.crop }),
        width: plan.width, height: plan.height, fit: 'fill',
        // エンコーダーは指定がないと30fpsとみなし、60fpsの動画が倍の容量になる
        ...((plan.fps < source.fps - 0.5 || plan.fps > 31) && { frameRate: plan.fps }),
        bitrate: plan.videoBitrate,
        keyFrameInterval: 5,
        allowTransformationMetadata: false,
        forceTranscode: true,
      },
      audio: settings.mute || !source.audio ? { discard: true }
        : keepAudio ? { codec: format.audio }
          : { codec: format.audio, bitrate: audioTarget, numberOfChannels: 2 },
      tags: {}, // 撮影場所などの情報を残さない
      showWarnings: false,
    });
    const lost = conversion.discardedTracks.filter((d) => d.reason !== 'discarded_by_user');
    if (!conversion.isValid || lost.some((d) => d.track.isVideoTrack())) {
      throw new UserError('この動画は、このブラウザーでは変換できません。別のブラウザーで試してください。');
    }
    job.conversion = conversion;
    if (job.canceled) throw new Error('canceled');
    conversion.onProgress = onProgress;
    await conversion.execute();
    return { buffer: target.buffer, audioLost: lost.some((d) => d.track.isAudioTrack()) };
  } finally {
    input.dispose();
  }
}

async function run() {
  let settings;
  try { settings = readSettings(); } catch { return; }
  job = { canceled: false, conversion: null };
  showMessage();
  clearResult();
  setBusy(true);
  $('preview').pause();
  let wakeLock;
  try {
    // スマホで画面が消えると変換が止まるため
    wakeLock = await navigator.wakeLock?.request('screen').catch(() => null);
    let retry;
    let best = null;
    let plan;
    let format;
    for (let pass = 1; pass <= MAX_PASSES; pass++) {
      plan = makePlan(source, settings, retry);
      format = await pickFormat(plan, source.audio && !settings.mute);
      const label = pass === 1 ? '縮小中' : `上限を超えたので調整中（${pass}回目）`;
      const progress = (p) => {
        $('bar').value = p;
        drawGauge(settings.limit, p);
        $('status').textContent = `${label} ${Math.floor(p * 100)}%`;
      };
      progress(0);
      const encoded = await encode(settings, plan, format, progress);
      if (encoded.buffer.byteLength <= settings.limit) { best = encoded; break; }
      retry = nextTry(plan, settings, encoded.buffer.byteLength);
    }
    if (!best) {
      throw new UserError(`${settings.limitMB}MB以下にできませんでした。使う時間を短くするか、画面サイズを「おまかせ」か低い値にしてください。`);
    }
    showResult(best, plan, format, settings);
  } catch (error) {
    if (!job.canceled) {
      console.error(error);
      showMessage(error instanceof UserError
        ? error.message
        : '変換の途中で失敗しました。画面サイズを下げるか、別のブラウザーで試してください。');
      $('message').scrollIntoView({ block: 'center' });
    }
  } finally {
    wakeLock?.release().catch(() => {});
    job = null;
    setBusy(false);
    updatePlan();
  }
}

function setBusy(busy) {
  document.body.classList.toggle('squeezing', busy);
  $('working').hidden = !busy;
  $('go').hidden = busy;
  $('drop').classList.toggle('busy', busy);
  for (const el of $('editor').querySelectorAll('input, select, #setStart, #setEnd, #play')) el.disabled = busy;
  $('file').disabled = busy;
  if (busy) {
    $('bar').value = 0;
    $('status').textContent = '準備中…';
  }
}

function showResult({ buffer, audioLost }, plan, format, settings) {
  const type = `video/${format.ext}`;
  const base = source.file.name.replace(/\.[^.]+$/, '') || 'video';
  const name = `${base}_${settings.limitMB}MB.${format.ext}`;
  resultFile = new File([buffer], name, { type });
  const url = setUrl('output', resultFile);

  $('resultTitle').textContent = `${formatSize(source.file.size)} → ${formatSize(buffer.byteLength)}`;
  const percent = Math.round((1 - buffer.byteLength / source.file.size) * 100);
  $('saved').textContent = `${percent}%ちぢみました`;
  $('saved').hidden = percent < 1;
  $('resultInfo').textContent = `${plan.width}×${plan.height}・${Math.round(plan.fps)}fps・${format.ext.toUpperCase()}`
    + (audioLost ? '・音声はこのブラウザーで変換できず、入っていません' : '');
  $('output').src = url;
  $('download').href = url;
  $('download').download = name;
  $('share').hidden = !navigator.canShare?.({ files: [resultFile] });
  $('result').hidden = false;
  $('result').focus({ preventScroll: true });
  $('result').scrollIntoView({ block: 'start' });
}

// ---- 操作 ----

$('file').addEventListener('change', (e) => {
  load(e.target.files[0]);
  e.target.value = ''; // 同じファイルをもう一度選べるように
});
addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
addEventListener('drop', (e) => {
  e.preventDefault();
  $('drop').classList.remove('over');
  load(e.dataTransfer.files[0]);
});

$('editor').addEventListener('input', () => {
  $('customRow').hidden = document.querySelector('input[name=limit]:checked').value !== 'custom';
  updatePlan();
});
for (const radio of document.querySelectorAll('input[name=crop]')) {
  radio.addEventListener('change', () => setCropMode(radio.value));
}
$('play').addEventListener('click', () => {
  if ($('preview').paused) $('preview').play().catch(() => {}); else $('preview').pause();
});
for (const type of ['play', 'pause']) {
  $('preview').addEventListener(type, () => { $('play').textContent = $('preview').paused ? '再生' : '一時停止'; });
}
$('preview').addEventListener('timeupdate', () => { $('seek').value = $('preview').currentTime; });
$('seek').addEventListener('input', () => { $('preview').currentTime = $('seek').valueAsNumber; });
const useCurrentTime = (id) => {
  $(id).value = Math.min(Math.round($('preview').currentTime * 10) / 10, source.shownEnd);
  updatePlan();
};
for (const radio of document.querySelectorAll('input[name=viewas]')) {
  radio.addEventListener('change', () => $('output').classList.toggle('phone', radio.value === 'phone'));
}
$('setStart').addEventListener('click', () => useCurrentTime('start'));
$('setEnd').addEventListener('click', () => useCurrentTime('end'));

$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (source && !job) run();
});
$('cancel').addEventListener('click', () => {
  if (!job) return;
  job.canceled = true;
  job.conversion?.cancel().catch(() => {});
});
$('share').addEventListener('click', () => {
  navigator.share({ files: [resultFile] }).catch(() => {}); // 閉じただけでもエラーになる
});
addEventListener('beforeunload', (e) => { if (job) e.preventDefault(); });

if (!('VideoEncoder' in window)) {
  showMessage('このブラウザーは動画の変換に対応していません。最新のChrome、Edge、Safariで開いてください。');
}
