"use client";

// Mindspace 的边缘镜头效果：整个画面先正常画到一张看不见的画布上，再统一过一道「最后的滤镜」。
// 滤镜只在屏幕四周一圈窄带里起作用，中间完全不动。窄带里做五件事：
// 1. 弯折消失：越往外内容被拉得越大，像滚过一个圆柱的边，没碰到屏幕边就弯过去不见了
// 2. 膨胀：靠左右边时变高，靠上下边时变宽
// 3. 彩色描边：越靠边红绿蓝分得越开
// 4. 油膜彩光：卡片靠边的部分叠一层慢慢流动的彩虹色，空白处不染
// 5. 彩虹边框：屏幕四周一圈淡彩光边，颜色绕着屏幕慢慢转，鼠标靠近时光边鼓向鼠标
// 画面动得越快，弯折和彩边越强，停下后慢慢恢复。

import * as React from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";

// ── 可调参数，改视觉先看这里 ──
// 带 export 的几项（彩虹边框相关）Agent 页的彩虹光边也在用，两边保持一致
const SIDE_BAND = 0.128; // 左右窄带占屏幕宽度的比例
const SIDE_BAND_MAX_PX = 202; // 左右窄带最宽多少像素
const TB_BAND = 0.183; // 上下窄带占屏幕高度的比例
const TB_BAND_MAX_PX = 164; // 上下窄带最宽多少像素
const BEND = 0.95; // 静止时的弯折强度（已接近上限 1，再大边上内容会翻折回来）
const BEND_MAX = 1.0; // 快速移动时弯折最多加到多少（再大内容会折回来，1 是上限）
const FLARE = 0.482; // 靠边膨胀
const SPLIT = 0.218; // 彩色描边
const IRIDESCENCE = 0.626; // 油膜彩光
export const RIM = 2.18; // 彩虹边框（深色背景上比原网站调强一些才看得见）
export const RIM_WHITE = 0.22; // 边框颜色掺白的比例，越大越淡
export const MOUSE_REACH_PX = 240; // 光标离边多近时边框开始鼓起来
export const BULGE_PX = 194; // 边框鼓包最多鼓进来多少（屏幕点，不是物理像素）
export const BULGE_SPREAD_PX = 90; // 鼓包横向有多宽（光标越远越宽越平）
export const BULGE_FAR = 0.3; // 光标离某条边很远时，那条边还保留多少起伏（0 就是完全不动）
const HAND_SETTLE_MS = 0; // 识别到手以后等多久才出现边缘效果（0 就是手一出现立刻出现）
export const HAND_GONE_MS = 1000; // 手离开镜头多久后边缘效果开始消失
const SPEED_FULL = 3; // 画面每帧移动多少（场景单位）算「最快」
const HAND_STALE_MS = 250; // 多久没收到手的位置，就改回跟鼠标
// 光标自己移动也能带动边缘：静止状态下画面不动，全靠这几项让边缘跟着手起波浪
export const CURSOR_SPEED_FULL_PX = 28; // 光标每帧移动多少屏幕点算「最快」
const CURSOR_ENERGY = 1.0; // 光标移动最多给弯折和彩边加多少力
export const CURSOR_BULGE_BOOST = 0.9; // 光标移动最快时鼓包再高多少（0.9 就是高 90%）
export const WAVE_PX = 32.2; // 鼓包两侧荡开的波纹最多多高（屏幕点）
export const WAVE_LENGTH_PX = 42; // 波纹一个起伏有多长

const vertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const fragment = /* glsl */ `
  uniform sampler2D uScene;
  uniform vec2 uRes;        // 画布像素尺寸
  uniform vec2 uBand;       // 左右、上下窄带占比
  uniform float uBend;
  uniform float uFlare;
  uniform float uSplit;
  uniform float uIri;
  uniform float uRim;
  uniform float uRimWhite;
  uniform float uEnergy;    // 0 到 1，画面移动速度
  uniform float uTime;
  uniform vec2 uMouse;      // 像素坐标
  uniform float uPull;      // 0 到 1，鼠标离边有多近
  uniform float uDpr;       // 一个屏幕点等于几个物理像素
  uniform float uBulge;
  uniform float uSpread;
  uniform float uReach;
  uniform float uFar;
  uniform float uAmount;    // 0 到 1，整体效果强度：只有打开手势才有，开关时渐变
  uniform float uWave;      // 0 到 1，光标移动多快，越快波纹越明显
  varying vec2 vUv;

  vec3 hue(float h) {
    return 0.5 + 0.5 * cos(6.28318 * (h + vec3(0.0, 0.33, 0.67)));
  }

  // 单个方向上的弯折：窄带以内原样，窄带里越往外取越靠里的内容，所以内容被拉大并在边上「翻过去」
  float bendAxis(float x, float band, float c, out float t) {
    float a = 0.5 - band;
    float ax = abs(x);
    t = clamp((ax - a) / (0.5 - a), 0.0, 1.0);
    if (ax < a) return x;
    return sign(x) * (a + (0.5 - a) * (t - 0.5 * c * t * t));
  }

  vec2 lensUv(vec2 uv, float c, out float tx, out float ty) {
    vec2 p = uv - 0.5;
    float sx = bendAxis(p.x, uBand.x, c, tx);
    float sy = bendAxis(p.y, uBand.y, c, ty);
    // 膨胀：左右边上内容变高，上下边上内容变宽
    sy *= 1.0 - uFlare * uAmount * tx * tx;
    sx *= 1.0 - uFlare * uAmount * ty * ty;
    return vec2(sx, sy) + 0.5;
  }

  void main() {
    float c = mix(uBend, ${BEND_MAX.toFixed(2)}, uEnergy) * uAmount;
    float tx, ty;
    lensUv(vUv, c, tx, ty);
    float T = max(tx, ty);
    vec4 col;

    if (T <= 0.0) {
      col = texture2D(uScene, vUv);
    } else {
      // 彩色描边加拖影：取 7 次，红色弯得多一点、蓝色弯得少一点，越靠边、动得越快分得越开
      float ca = uSplit * uAmount * T * (1.0 + 2.0 * uEnergy);
      float smear = T * T * (0.16 + 0.35 * uEnergy) * uAmount;
      vec4 acc = vec4(0.0);
      for (int i = 0; i < 7; i++) {
        float ci = c - float(i) / 6.0 * smear;
        float t1, t2;
        vec4 g = texture2D(uScene, lensUv(vUv, ci, t1, t2));
        float r = texture2D(uScene, lensUv(vUv, ci + ca, t1, t2)).r;
        float b = texture2D(uScene, lensUv(vUv, ci - ca, t1, t2)).b;
        acc += vec4(r, g.g, b, g.a);
      }
      col = acc / 7.0;
      // 红蓝取自别的位置，可能比这里的透明度还亮，压回去
      col.rgb = min(col.rgb, vec3(col.a));

      // 油膜彩光：只染有内容的地方（Mindspace 背景是透明的，用透明度判断有没有内容）
      float ink = smoothstep(0.03, 0.3, col.a);
      float h = fract(vUv.y * 0.9 + vUv.x * 0.35 + T * 0.45 + uTime * 0.03);
      col.rgb += (hue(h) - 0.5) * 0.9 * uIri * uAmount * T * T * ink * col.a;
      // 越靠边越往白里化开一点
      col.rgb = mix(col.rgb, vec3(col.a), 0.05 * T * uAmount);
      col.rgb = clamp(col.rgb, vec3(0.0), vec3(col.a));
    }

    // 彩虹边框：离最近的屏幕边多少像素，以及是哪条边
    vec2 px = vUv * uRes;
    float dl = px.x;
    float dr = uRes.x - px.x;
    float db = px.y;
    float dtp = uRes.y - px.y;
    float d = min(min(dl, dr), min(db, dtp));
    // 四条边都朝光标鼓：沿着这条边，离光标投影点越近鼓得越高；
    // 光标离这条边越近鼓得越明显，离得远也保留一点轻微的起伏
    float along;
    float mDist;
    if (d == dl) { along = abs(px.y - uMouse.y); mDist = uMouse.x; }
    else if (d == dr) { along = abs(px.y - uMouse.y); mDist = uRes.x - uMouse.x; }
    else if (d == db) { along = abs(px.x - uMouse.x); mDist = uMouse.y; }
    else { along = abs(px.x - uMouse.x); mDist = uRes.y - uMouse.y; }
    float nearEdge = 1.0 - smoothstep(0.0, uReach * uDpr, mDist);
    float amp = uPull * mix(uFar, 1.0, nearEdge);
    float sg = uSpread * uDpr * (1.0 + mDist / (600.0 * uDpr));
    float blob = amp * uBulge * uDpr * exp(-along * along / (2.0 * sg * sg));
    // 波纹：鼓包两侧沿着边荡开一圈圈起伏，往外走、越远越弱，光标停下就慢慢平
    float wsg = sg * 2.6;
    float ripple = sin(along / (${WAVE_LENGTH_PX.toFixed(1)} * uDpr) - uTime * 7.0) * exp(-along * along / (2.0 * wsg * wsg));
    blob += amp * uWave * ${WAVE_PX.toFixed(1)} * uDpr * ripple;
    float e = d - blob;
    float line = exp(-abs(e) / (4.5 * uDpr)) * 0.7;
    float halo = exp(-max(e, 0.0) / (34.0 * uDpr)) * 0.26;
    float fill = e < 0.0 ? 0.7 : 0.0;
    float rimAmt = clamp((line + halo + fill) * uRim, 0.0, 1.0) * 0.6 * uAmount;
    vec2 q = vUv - 0.5;
    float ang = atan(q.y, q.x) / 6.28318;
    vec3 rimCol = mix(hue(ang + uTime * 0.05), vec3(1.0), uRimWhite);

    // 先把画面颜色换成屏幕用的亮度（换算要在「没乘透明度」的颜色上做），再乘回透明度。
    // 输出的颜色必须始终不超过透明度，否则浏览器把画布叠到背景上时会分块出现方框
    float a = col.a;
    vec3 straight = a > 0.0001 ? col.rgb / a : vec3(0.0);
    vec3 outRgb = linearToOutputTexel(vec4(straight, 1.0)).rgb * a;
    // 边框直接用屏幕颜色，按「盖上一层」的方式叠：颜色和透明度一起加
    outRgb = outRgb * (1.0 - rimAmt) + rimCol * rimAmt;
    float outA = a + rimAmt * (1.0 - a);
    gl_FragColor = vec4(min(outRgb, vec3(outA)), outA);
  }
`;

type LensResources = {
  target: THREE.WebGLRenderTarget;
  material: THREE.ShaderMaterial;
  scene: THREE.Scene;
  cam: THREE.OrthographicCamera;
  buf: THREE.Vector2;
};

export function EdgeLens() {
  const { gl, size, camera } = useThree();

  // 看不见的画布和滤镜都只建一次，放在 ref 里，离开页面时释放
  const resRef = React.useRef<LensResources | null>(null);

  React.useEffect(() => {
    // 用 8 位、按屏幕亮度存的格式：比高精度格式省一半显存带宽，暗部也不会出现色带
    const target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: true });
    target.texture.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: fragment,
      uniforms: {
        uScene: { value: target.texture },
        uRes: { value: new THREE.Vector2(1, 1) },
        uBand: { value: new THREE.Vector2(SIDE_BAND, TB_BAND) },
        uBend: { value: BEND },
        uFlare: { value: FLARE },
        uSplit: { value: SPLIT },
        uIri: { value: IRIDESCENCE },
        uRim: { value: RIM },
        uRimWhite: { value: RIM_WHITE },
        uEnergy: { value: 0 },
        uTime: { value: 0 },
        uMouse: { value: new THREE.Vector2(-9999, -9999) },
        uPull: { value: 0 },
        uAmount: { value: 0 },
        uDpr: { value: 1 },
        uBulge: { value: BULGE_PX },
        uSpread: { value: BULGE_SPREAD_PX },
        uReach: { value: MOUSE_REACH_PX },
        uFar: { value: BULGE_FAR },
        uWave: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
      transparent: true,
      // 输出已经是「颜色乘过透明度」的格式，原样写到屏幕上
      blending: THREE.NoBlending,
    });
    const geometry = new THREE.PlaneGeometry(2, 2);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    const scene = new THREE.Scene();
    scene.add(mesh);
    resRef.current = {
      target,
      material,
      scene,
      cam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
      buf: new THREE.Vector2(),
    };
    return () => {
      resRef.current = null;
      target.dispose();
      material.dispose();
      geometry.dispose();
    };
  }, []);

  // 光标位置：鼠标和手势光标都算，手在镜头里时跟手，手不在时跟鼠标。边框鼓包会带一点弹性慢半拍追过去
  const mouseRaw = React.useRef(new THREE.Vector2(-9999, -9999));
  const handRaw = React.useRef({ pos: new THREE.Vector2(-9999, -9999), at: 0, since: 0 });
  React.useEffect(() => {
    const onMove = (e: PointerEvent) => mouseRaw.current.set(e.clientX, e.clientY);
    const onLeave = () => mouseRaw.current.set(-9999, -9999);
    // 手势光标跟手掌中心走，换算方式和画面里的手势光标一致（左右镜像）
    const onHand = (e: Event) => {
      const palm = (e as CustomEvent<{ landmarks?: { x: number; y: number }[][] }>).detail?.landmarks?.[0]?.[9];
      if (!palm) return;
      const now = performance.now();
      // 手离开过一阵再回来，重新开始计时
      if (now - handRaw.current.at > HAND_GONE_MS) handRaw.current.since = now;
      handRaw.current.pos.set((1 - palm.x) * window.innerWidth, palm.y * window.innerHeight);
      handRaw.current.at = now;
    };
    window.addEventListener("pointermove", onMove);
    document.addEventListener("pointerleave", onLeave);
    window.addEventListener("kando-hand", onHand);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("kando-hand", onHand);
    };
  }, []);


  // 只有打开手势（Hand on）才有边缘效果
  const handOn = React.useRef(false);
  React.useEffect(() => {
    const onToggle = (e: Event) => {
      handOn.current = !!(e as CustomEvent<{ enabled: boolean }>).detail?.enabled;
    };
    window.addEventListener("kando-hand-toggle", onToggle);
    return () => window.removeEventListener("kando-hand-toggle", onToggle);
  }, []);
  const amount = React.useRef(0);

  const lastCam = React.useRef(new THREE.Vector3());
  const smooth = React.useRef({ energy: 0, pull: 0, cursor: 0, mouse: new THREE.Vector2(-9999, -9999), lastM: new THREE.Vector2(-9999, -9999) });

  // 优先级 1：接管这一帧的绘制。先把场景画到看不见的画布，再过滤镜画到屏幕
  useFrame((state) => {
    const res = resRef.current;
    // 开关手势时效果在约半秒内渐显渐隐；完全关掉时直接画，不走滤镜，省性能
    // 打开手势、识别到手就出现；手离开 1 秒后慢慢消失
    const nowMs = performance.now();
    const hr = handRaw.current;
    const handSettled = handOn.current && nowMs - hr.at < HAND_GONE_MS && nowMs - hr.since >= HAND_SETTLE_MS;
    amount.current += ((handSettled ? 1 : 0) - amount.current) * 0.08;
    if (!handSettled && amount.current < 0.005) amount.current = 0;
    // 滤镜还没准备好，或者效果完全关着，照常直接画
    if (!res || amount.current === 0) {
      gl.render(state.scene, state.camera);
      return;
    }
    const { target, material, buf } = res;
    const u = material.uniforms;
    gl.getDrawingBufferSize(buf);
    if (target.width !== buf.x || target.height !== buf.y) target.setSize(buf.x, buf.y);
    const dpr = buf.x / Math.max(size.width, 1);

    // 画面移动速度：镜头这一帧挪了多远，快了就加强效果，涨得快、落得慢
    const moved = camera.position.distanceTo(lastCam.current);
    lastCam.current.copy(camera.position);
    const s = smooth.current;

    // 光标：手在镜头里就跟手，否则跟鼠标；光标在屏幕上时四条边都朝它起伏
    const handFresh = performance.now() - handRaw.current.at < HAND_STALE_MS;
    const m = handFresh ? handRaw.current.pos : mouseRaw.current;
    // 光标移动速度：涨得快、落得慢，停下后波纹约一秒内平复
    const cursorMoved = m.x < -999 || s.lastM.x < -999 ? 0 : m.distanceTo(s.lastM);
    s.lastM.copy(m);
    const cursorGoal = Math.min(1, cursorMoved / CURSOR_SPEED_FULL_PX);
    s.cursor += (cursorGoal - s.cursor) * (cursorGoal > s.cursor ? 0.3 : 0.05);

    // 画面动得快或光标动得快，都会加强弯折和彩边，取两者里更强的
    const goal = Math.max(Math.min(1, moved / SPEED_FULL), s.cursor * CURSOR_ENERGY);
    s.energy += (goal - s.energy) * (goal > s.energy ? 0.25 : 0.07);
    const pullGoal = m.x < -999 ? 0 : 1;
    s.pull += (pullGoal - s.pull) * 0.08;
    if (s.mouse.x < -999) s.mouse.copy(m);
    else s.mouse.lerp(m, 0.14);

    u.uRes.value.copy(buf);
    u.uBand.value.set(
      Math.min(SIDE_BAND * size.width, SIDE_BAND_MAX_PX) / size.width,
      Math.min(TB_BAND * size.height, TB_BAND_MAX_PX) / size.height,
    );
    u.uEnergy.value = s.energy;
    u.uPull.value = s.pull;
    u.uWave.value = s.cursor;
    u.uBulge.value = BULGE_PX * (1 + CURSOR_BULGE_BOOST * s.cursor);
    u.uAmount.value = amount.current;
    u.uDpr.value = dpr;
    u.uTime.value = state.clock.elapsedTime;
    // 屏幕坐标原点在左上，滤镜里原点在左下，所以要上下翻一下
    u.uMouse.value.set(s.mouse.x * dpr, (size.height - s.mouse.y) * dpr);

    gl.setRenderTarget(target);
    gl.setClearColor(0x000000, 0);
    gl.clear();
    gl.render(state.scene, state.camera);
    gl.setRenderTarget(null);
    gl.render(res.scene, res.cam);
  }, 1);

  return null;
}
