// 上限サイズと長さから、ビットレート・解像度・フレームレートを決める

// Discordの上限は10MiB（約10.49MB）なので、10進のMBで数えれば必ず収まる
export const MB = 1_000_000;

const SHORT_SIDES = [2160, 1440, 1080, 720, 540, 480, 360, 240, 144];
const MIN_VIDEO_BITRATE = 30_000;
// 1画素あたりこれ以上のビットを割り当てられる解像度を選ぶ
const BITS_PER_PIXEL = 0.04;

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

// 容器のオーバーヘッドと誤差の分、少し小さめを狙う
const totalBitrate = (settings) => settings.limit * 8 * 0.95 / (settings.end - settings.start);

export function audioBitrate(source, settings) {
  if (!source.audio || settings.mute) return 0;
  const total = totalBitrate(settings);
  return total > 1_500_000 ? 128_000 : total > 500_000 ? 96_000 : total > 200_000 ? 64_000 : 32_000;
}

export function makePlan(source, settings, videoBudget) {
  const duration = settings.end - settings.start;
  const frame = settings.crop ?? source;
  let videoBitrate = videoBudget ?? totalBitrate(settings) - audioBitrate(source, settings);
  // 元より高いビットレートにしても、容量が増えるだけできれいにはならない
  if (source.videoBitrate > 0) videoBitrate = Math.min(videoBitrate, source.videoBitrate);
  videoBitrate = Math.round(Math.max(MIN_VIDEO_BITRATE, videoBitrate));

  let fps = source.fps;
  if (settings.fps === 'auto') {
    if (fps > 31 && videoBitrate < 4_000_000) fps = 30;
    if (videoBitrate < 150_000) fps = Math.min(fps, 15);
  } else if (settings.fps !== 'source') {
    fps = Math.min(fps, Number(settings.fps));
  }

  const short = Math.min(frame.width, frame.height);
  const aspect = Math.max(frame.width, frame.height) / short;
  let side = short;
  if (settings.res === 'auto') {
    const fits = (s) => videoBitrate / (s * s * aspect * fps) >= BITS_PER_PIXEL;
    // 元のビットレートで足りている動画は、そのままの解像度でよい
    if (videoBitrate < source.videoBitrate && !fits(short)) {
      side = SHORT_SIDES.find((s) => s < short && fits(s)) ?? Math.min(short, 144);
    }
  } else if (settings.res !== 'source') {
    side = Math.min(short, Number(settings.res));
  }
  const scale = side / short;
  const width = even(frame.width * scale);
  const height = even(frame.height * scale);
  return { width, height, fps, duration, videoBitrate, poor: side < short && side < 360 };
}

// 上限を超えたとき、超えた割合だけ映像のビットレートを下げる
export function nextBudget(plan, size, limit) {
  const excess = (size - limit * 0.96) * 8 / plan.duration;
  const byRatio = plan.videoBitrate * (limit / size) * 0.95;
  return Math.max(MIN_VIDEO_BITRATE, Math.min(byRatio, plan.videoBitrate - excess));
}
