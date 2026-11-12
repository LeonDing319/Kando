// 竖琴音效：用开源竖琴采样（tonejs-instruments，CC BY 3.0，署名见 public/sounds/harp/CREDITS.md）。
// 声音做法：每次拨弦取离目标音最近的一个采样，变调到目标音；音阶固定在 C 大调五声音阶，怎么碰都和谐；
// 12 毫秒淡入、约 3 秒自然衰减，再过一个约 3 秒的混响，空灵、尾音长。
// 浏览器规定必须在用户点过页面之后才能出声，所以第一次点击（包括点 Hand on）时顺手把声音打开。

const SAMPLES: { note: string; midi: number }[] = [
  { note: "D4", midi: 62 },
  { note: "F4", midi: 65 },
  { note: "A4", midi: 69 },
  { note: "C5", midi: 72 },
  { note: "E5", midi: 76 },
  { note: "G5", midi: 79 },
];

// C 大调五声音阶，从 C4 到 C6
const SCALE: number[] = [60, 62, 64, 67, 69, 72, 74, 76, 79, 81, 84];

const MASTER_VOLUME = 0.3;
const REVERB_SECONDS = 3.2;
const REVERB_WET = 0.45;
const DECAY_SECONDS = 3.1;
const ATTACK_SECONDS = 0.012;

type Engine = {
  ctx: AudioContext;
  out: GainNode;
  dry: GainNode;
  reverb: ConvolverNode;
  buffers: Map<number, AudioBuffer>;
};

let engine: Engine | null = null;
let loading: Promise<void> | null = null;

// 混响用一段随机噪声按指数衰减生成，不需要额外的音频文件
function makeImpulse(ctx: AudioContext): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * REVERB_SECONDS);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    }
  }
  return buf;
}

function ensureEngine(): Promise<void> {
  if (loading) return loading;
  loading = (async () => {
    const ctx = new AudioContext();
    const out = ctx.createGain();
    out.gain.value = MASTER_VOLUME;
    out.connect(ctx.destination);
    const dry = ctx.createGain();
    dry.gain.value = 1 - REVERB_WET;
    dry.connect(out);
    const reverb = ctx.createConvolver();
    reverb.buffer = makeImpulse(ctx);
    const wet = ctx.createGain();
    wet.gain.value = REVERB_WET;
    reverb.connect(wet);
    wet.connect(out);
    const buffers = new Map<number, AudioBuffer>();
    await Promise.all(
      SAMPLES.map(async (s) => {
        const res = await fetch(`/sounds/harp/${s.note}.mp3`);
        const data = await res.arrayBuffer();
        buffers.set(s.midi, await ctx.decodeAudioData(data));
      }),
    );
    engine = { ctx, out, dry, reverb, buffers };
  })();
  return loading;
}

// 用户第一次点页面时打开声音（浏览器要求）
export function unlockHarp() {
  void ensureEngine().then(() => {
    if (engine && engine.ctx.state !== "running") void engine.ctx.resume();
  });
}

if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", unlockHarp, { passive: true });
  window.addEventListener("keydown", unlockHarp, { passive: true });
}

// 0 到 1 的位置换成音阶里的一个音：越大越高
function noteAt(pos: number): number {
  const i = Math.round(Math.min(1, Math.max(0, pos)) * (SCALE.length - 1));
  return SCALE[i];
}

function playMidi(midi: number, pan: number, volume: number, when = 0) {
  if (!engine || engine.ctx.state !== "running") return;
  const { ctx, dry, reverb, buffers } = engine;
  // 离目标音最近的采样
  let best = SAMPLES[0].midi;
  for (const s of SAMPLES) if (Math.abs(s.midi - midi) < Math.abs(best - midi)) best = s.midi;
  const buffer = buffers.get(best);
  if (!buffer) return;

  const t = ctx.currentTime + when;
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.playbackRate.value = Math.pow(2, (midi - best) / 12);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(volume, t + ATTACK_SECONDS);
  env.gain.exponentialRampToValueAtTime(0.0001, t + DECAY_SECONDS);

  const panner = ctx.createStereoPanner();
  panner.pan.value = Math.max(-1, Math.min(1, pan));

  src.connect(env);
  env.connect(panner);
  panner.connect(dry);
  panner.connect(reverb);
  src.start(t);
  src.stop(t + DECAY_SECONDS + 0.1);
}

// 拨一下：pitch 是 0 到 1 的高低，pan 是 -1（左）到 1（右）
export function pluck(pitch: number, pan = 0, volume = 0.9) {
  playMidi(noteAt(pitch), pan, volume);
}

// 三个音的上行小句：每个音间隔约 0.17 秒，一个比一个轻，形状随机挑一种
const PHRASES: number[][] = [
  [0, 1, 2],
  [0, 2, 3],
  [0, 1, 3],
  [0, 2, 4],
];
export function phrase(pitch: number, pan = 0) {
  const start = SCALE.indexOf(noteAt(Math.min(pitch, 0.6)));
  const shape = PHRASES[Math.floor(Math.random() * PHRASES.length)];
  shape.forEach((step, k) => {
    const midi = SCALE[Math.min(SCALE.length - 1, start + step)];
    playMidi(midi, pan, 0.9 * Math.pow(0.75, k), k * 0.17);
  });
}
