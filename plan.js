// 上限サイズと長さから、ビットレート・解像度・フレームレートを決める

// Discordの上限は10MiB（約10.49MB）なので、10進のMBで数えれば必ず収まる
export const MB = 1_000_000;

const SHORT_SIDES = [2160, 1440, 1080, 720, 540, 480, 360, 240, 144];
const MIN_VIDEO_BITRATE = 30_000;
const MIN_SIDE = 96;
// 何を優先して縮めるか。
// bpp: 1画素あたりこれ以上のビットを割り当てられる解像度を選ぶ（大きいほど画面は小さく、画質は良い）
// maxSide: 短い辺の上限　maxBpp: これ以上は見た目が変わらないので使わない
const FOCUS = {
  balance: { bpp: 0.04 },
  phone: { bpp: 0.06, maxSide: 540, maxBpp: 0.2 },
  quality: { bpp: 0.09 },
  size: { bpp: 0.015 },
  smooth: { bpp: 0.04, keepFps: true },
};

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

// 容器のオーバーヘッドと誤差の分、少し小さめを狙う
const totalBitrate = (settings) => settings.limit * 8 * 0.95 / (settings.end - settings.start);

export function audioBitrate(source, settings) {
  if (!source.audio || settings.mute) return 0;
  const total = totalBitrate(settings);
  return total > 1_500_000 ? 128_000 : total > 500_000 ? 96_000 : total > 200_000 ? 64_000 : 32_000;
}

// retry: 上限を超えたあとの再挑戦で、nextTry が返した条件
export function makePlan(source, settings, retry) {
  const duration = settings.end - settings.start;
  const frame = settings.crop ?? source;
  const focus = FOCUS[settings.focus];
  let videoBitrate = retry?.videoBitrate ?? totalBitrate(settings) - audioBitrate(source, settings);
  // 元より高いビットレートにしても、容量が増えるだけできれいにはならない
  if (source.videoBitrate > 0) videoBitrate = Math.min(videoBitrate, source.videoBitrate);
  videoBitrate = Math.round(Math.max(MIN_VIDEO_BITRATE, videoBitrate));

  let fps = source.fps;
  if (settings.fps === 'auto') {
    if (focus.keepFps) fps = Math.min(fps, 60);
    else if (fps > 31 && videoBitrate < 4_000_000) fps = 30;
    if (videoBitrate < 150_000) fps = Math.min(fps, 15);
  } else if (settings.fps !== 'source') {
    fps = Math.min(fps, Number(settings.fps));
  }

  const short = Math.min(frame.width, frame.height);
  const aspect = Math.max(frame.width, frame.height) / short;
  let side = short;
  if (settings.res === 'auto') {
    const top = Math.min(short, focus.maxSide ?? short, retry?.maxSide ?? short);
    side = top;
    const fits = (s) => videoBitrate / (s * s * aspect * fps) >= focus.bpp;
    // 元のビットレートで足りている動画は、そのままの解像度でよい
    if (videoBitrate < source.videoBitrate && !fits(top)) {
      side = SHORT_SIDES.find((s) => s < top && fits(s)) ?? Math.min(short, 144);
    }
  } else if (settings.res !== 'source') {
    side = Math.min(short, Number(settings.res));
  }
  const scale = side / short;
  const width = even(frame.width * scale);
  const height = even(frame.height * scale);
  const pixelRate = width * height * fps;
  if (settings.res === 'auto' && focus.maxBpp) {
    videoBitrate = Math.min(videoBitrate, Math.max(MIN_VIDEO_BITRATE, Math.round(pixelRate * focus.maxBpp)));
  }
  // 元と同じビットレートなら劣化は少ないので、少なくとも「ふつう」とみなす
  const bpp = videoBitrate / pixelRate;
  const quality = bpp >= 0.075 ? 'good' : bpp >= 0.035 || videoBitrate >= source.videoBitrate ? 'fair' : 'poor';
  return { width, height, side, maxSide: retry?.maxSide, retried: !!retry, audioBitrate: audioBitrate(source, settings), fps, duration, videoBitrate, quality, small: side < short && side < 360 };
}

// 上限を超えたときに、次に試す条件
export function nextTry(plan, settings, size) {
  const { limit } = settings;
  const wanted = limit * 0.94 * 8 / plan.duration - plan.audioBitrate;
  const actual = size * 8 / plan.duration - plan.audioBitrate;
  // 2倍を超えるほど大きいのは、この画面サイズではもう画質を下げられないとき。
  // ビットレートだけ下げても効かないので、超えた割合だけ面積を減らす
  // （2回目以降も超えるなら、ビットレートも一緒に下げる）
  if (settings.res === 'auto' && (plan.retried || actual > plan.videoBitrate * 2)) {
    const videoBitrate = plan.retried ? plan.videoBitrate * Math.max(0.5, limit / size) : plan.videoBitrate;
    return { videoBitrate, maxSide: Math.max(MIN_SIDE, plan.side * Math.sqrt(limit / size) * 0.95) };
  }
  // 指定の何倍で出てくるかは端末ごとにほぼ一定なので、その倍率で割り戻す
  return {
    videoBitrate: Math.max(MIN_VIDEO_BITRATE, plan.videoBitrate * Math.min(0.95, wanted / actual)),
    maxSide: plan.maxSide,
  };
}
