// 動画に重ねる切り抜き枠。位置は元の動画の画素数で持つ

const MIN = 64;
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

export function createCropper({ stage, layer, box, label, onChange }) {
  let frame = null;  // 元の動画の大きさ
  let rect = null;   // null なら切り抜かない
  let aspect = null; // 幅÷高さ。null なら自由

  const minSize = () => {
    const limit = Math.min(MIN, frame.width, frame.height);
    if (!aspect) return { w: limit, h: limit };
    // 固定した比率のまま、短い辺が下限を下回らない大きさ
    const h = aspect >= 1 ? limit : limit / aspect;
    const scale = Math.min(1, frame.width / (h * aspect), frame.height / h);
    return { w: h * aspect * scale, h: h * scale };
  };

  // 動画要素の余白（黒帯）を除いた、映像そのものの表示位置
  function shown() {
    const W = stage.clientWidth;
    const H = stage.clientHeight;
    const scale = Math.min(W / frame.width, H / frame.height);
    return { scale, left: (W - frame.width * scale) / 2, top: (H - frame.height * scale) / 2 };
  }

  function draw() {
    layer.hidden = !rect;
    if (!rect) return;
    const { scale, left, top } = shown();
    Object.assign(layer.style, {
      left: `${left}px`, top: `${top}px`,
      width: `${frame.width * scale}px`, height: `${frame.height * scale}px`,
    });
    Object.assign(box.style, {
      left: `${rect.x * scale}px`, top: `${rect.y * scale}px`,
      width: `${rect.w * scale}px`, height: `${rect.h * scale}px`,
    });
    for (const [name, px] of Object.entries({ l: rect.x, t: rect.y, r: rect.x + rect.w, b: rect.y + rect.h })) {
      layer.style.setProperty(`--${name}`, `${px * scale}px`);
    }
    const { width, height } = value();
    label.textContent = `${width}×${height}`;
  }

  function set(next) {
    rect = next;
    draw();
    onChange();
  }

  function move(from, dx, dy) {
    set({
      ...from,
      x: clamp(from.x + dx, 0, frame.width - from.w),
      y: clamp(from.y + dy, 0, frame.height - from.h),
    });
  }

  // edge は "nw" や "e" など、つかんだ場所。反対側の辺は動かさない
  function resize(from, edge, dx, dy) {
    const min = minSize();
    const west = edge.includes('w');
    const north = edge.includes('n');
    const maxW = west ? from.x + from.w : frame.width - from.x;
    const maxH = north ? from.y + from.h : frame.height - from.y;
    let w = from.w + (west ? -dx : edge.includes('e') ? dx : 0);
    let h = from.h + (north ? -dy : edge.includes('s') ? dy : 0);
    if (aspect) {
      w = clamp(Math.max(w, h * aspect), min.w, Math.min(maxW, maxH * aspect));
      h = w / aspect;
    } else {
      w = clamp(w, min.w, maxW);
      h = clamp(h, min.h, maxH);
    }
    set({
      x: west ? from.x + from.w - w : from.x,
      y: north ? from.y + from.h - h : from.y,
      w, h,
    });
  }

  box.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    box.focus({ preventScroll: true });
    box.setPointerCapture(e.pointerId);
    const from = rect;
    const { scale } = shown();
    const edge = e.target.dataset.edge;
    const drag = (m) => {
      if (m.pointerId !== e.pointerId || !rect) return;
      const dx = (m.clientX - e.clientX) / scale;
      const dy = (m.clientY - e.clientY) / scale;
      if (edge) resize(from, edge, dx, dy); else move(from, dx, dy);
    };
    const done = new AbortController();
    const { signal } = done;
    box.addEventListener('pointermove', drag, { signal });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      box.addEventListener(type, () => done.abort(), { signal });
    }
  });

  box.addEventListener('keydown', (e) => {
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!dir) return;
    e.preventDefault();
    const step = Math.max(2, Math.round(frame.width / 100));
    const [dx, dy] = dir.map((d) => d * step);
    if (!e.shiftKey) move(rect, dx, dy);
    else if (aspect) {
      // 比率固定では、どの向きでも幅を基準に伸び縮みさせる
      const w = dx || dy;
      resize(rect, 'se', w, w / aspect);
    } else resize(rect, 'se', dx, dy);
  });

  new ResizeObserver(draw).observe(stage);

  // 実際に切り抜く範囲。動画は偶数の大きさしか扱えないことが多い
  function value() {
    if (!rect) return null;
    const width = Math.max(2, Math.floor((rect.w + 0.01) / 2) * 2);
    const height = Math.max(2, Math.floor((rect.h + 0.01) / 2) * 2);
    return {
      left: clamp(Math.round(rect.x), 0, frame.width - width),
      top: clamp(Math.round(rect.y), 0, frame.height - height),
      width, height,
    };
  }

  return {
    value,
    reset(width, height) {
      frame = { width, height };
      aspect = null;
      rect = null;
      draw();
    },
    // mode: "none" | "free" | "16:9" など
    setMode(mode) {
      if (mode === 'none') return set(null);
      const [a, b] = mode.split(':').map(Number);
      aspect = b ? a / b : null;
      box.classList.toggle('locked', !!aspect);
      if (!aspect && rect) return set(rect);
      let w = frame.width * (aspect ? 1 : 0.8);
      let h = frame.height * (aspect ? 1 : 0.8);
      if (aspect) { w = Math.min(w, h * aspect); h = w / aspect; }
      set({ x: (frame.width - w) / 2, y: (frame.height - h) / 2, w, h });
    },
  };
}
