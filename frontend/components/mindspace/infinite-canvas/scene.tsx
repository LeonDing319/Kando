'use client'

import { KeyboardControls, Stats, useKeyboardControls, useProgress } from "@react-three/drei";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import * as React from "react";
import * as THREE from "three";
import { useIsTouchDevice } from "./use-is-touch-device";
import { clamp, lerp } from "./shared";
import {
  CHUNK_FADE_MARGIN,
  CHUNK_OFFSETS,
  CHUNK_SIZE,
  DEPTH_FADE_END,
  DEPTH_FADE_START,
  HAND_SCALE,
  IDLE_ZOOM_SPEED,
  INITIAL_CAMERA_Z,
  INVIS_THRESHOLD,
  KEYBOARD_SPEED,
  MAX_VELOCITY,
  RENDER_DISTANCE,
  VELOCITY_DECAY,
  VELOCITY_LERP,
} from "./constants";
import styles from "./style.module.css";
import { getLoadedTexture, getTexture } from "./texture-manager";
import type { ChunkData, InfiniteCanvasProps, MediaItem, PlaneData } from "./types";
import { generateChunkPlanesCached, getChunkUpdateThrottleMs, pickMediaIndex, shouldThrottleUpdate } from "./utils";
import { getPhaseTwoStart, isOnboardingActive } from "./onboarding-flag";
import { EdgeLens } from "./edge-lens";
import { pluck } from "@/components/gesture/harp";

// 握拳静止时碰卡片拨弦，两声之间至少隔多久（毫秒），扫过一排卡片时不会响成一片
const CARD_PLUCK_GAP_MS = 120;

const ONBOARDING_ENTRANCE_WINDOW_MS = 1000;

const PLANE_GEOMETRY = new THREE.PlaneGeometry(1, 1);

// 悬浮感参数：图片尺寸约 12 到 20，起伏只占尺寸的百分之二左右
const FLOAT_SPEED_MIN = 1.6; // 节奏，约 3 到 4 秒一个来回
const FLOAT_SPEED_MAX = 2.2;
const FLOAT_AMP_Y = 0; // 上下起伏，试验中关闭，原值 0.4
const FLOAT_AMP_X = 0; // 左右漂移，试验中关闭，原值 0.2
const FLOAT_TILT = (4.5 * Math.PI) / 180; // 前后微倾，最多 4.5 度
const FLOAT_ROLL = (1 * Math.PI) / 180; // 平面内微转，最多 1 度
const HOVER_SWAY_BOOST = 2.76; // 鼠标或手碰到图片时，晃动幅度放大的倍数
const FROZEN_TOUCH_SWAY_BOOST = HOVER_SWAY_BOOST * 1.3 * 1.3; // 握拳冻结后被碰到的图，在平时触碰基础上两次各加三成
const SWAY_ATTACK_SECONDS = 0.2; // 碰到时幅度变大的快慢
const SWAY_RELEASE_SECONDS = 0.3; // 离开后余波衰减的快慢，约 1.5 秒基本收住

// 握拳冻结画布时，图片的晃动也一起停在当前姿态
const swayState = { frozen: false };

// 圆角：参考 Apple 的连续曲率圆角（超椭圆），半径占图片短边的比例
const CORNER_RADIUS = 0.14;
const CORNER_SMOOTHNESS = 4.0; // 超椭圆指数，越大越接近普通圆角

const ROUND_VERTEX_HEAD = "#include <common>\nvarying vec2 vRoundUv;";
const ROUND_VERTEX_BODY = "#include <begin_vertex>\nvRoundUv = uv;";
const ROUND_FRAGMENT_HEAD = `#include <common>
varying vec2 vRoundUv;
uniform float uAspect;
uniform float uRadius;
uniform float uSmoothness;`;
const ROUND_FRAGMENT_BODY = `#include <dithering_fragment>
{
  vec2 size = vec2(uAspect, 1.0);
  vec2 p = abs((vRoundUv - 0.5) * size);
  float r = uRadius * min(uAspect, 1.0);
  vec2 q = (p - (size * 0.5 - vec2(r))) / r;
  if (q.x > 0.0 && q.y > 0.0) {
    float d = pow(pow(q.x, uSmoothness) + pow(q.y, uSmoothness), 1.0 / uSmoothness);
    float aa = fwidth(d);
    gl_FragColor.a *= 1.0 - smoothstep(1.0 - aa, 1.0 + aa, d);
    if (gl_FragColor.a < 0.001) discard;
  }
}`;

const KEYBOARD_MAP = [
  { name: "forward", keys: ["w", "W", "ArrowUp"] },
  { name: "backward", keys: ["s", "S", "ArrowDown"] },
  { name: "left", keys: ["a", "A", "ArrowLeft"] },
  { name: "right", keys: ["d", "D", "ArrowRight"] },
  { name: "up", keys: ["e", "E"] },
  { name: "down", keys: ["q", "Q"] },
];

type KeyboardKeys = {
  forward: boolean;
  backward: boolean;
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
};

const getTouchDistance = (touches: Touch[]) => {
  if (touches.length < 2) {
    return 0;
  }

  const [t1, t2] = touches;
  const dx = t1.clientX - t2.clientX;
  const dy = t1.clientY - t2.clientY;
  return Math.sqrt(dx * dx + dy * dy);
};

type CameraGridState = {
  cx: number;
  cy: number;
  cz: number;
  camZ: number;
};

function MediaPlane({
  position,
  scale,
  media,
  chunkCx,
  chunkCy,
  chunkCz,
  cameraGridRef,
}: {
  position: THREE.Vector3;
  scale: THREE.Vector3;
  media: MediaItem;
  chunkCx: number;
  chunkCy: number;
  chunkCz: number;
  cameraGridRef: React.RefObject<CameraGridState>;
}) {
  const meshRef = React.useRef<THREE.Mesh>(null);
  const materialRef = React.useRef<THREE.MeshBasicMaterial>(null);
  const localState = React.useRef({ opacity: 0, frame: 0 });
  const { gl } = useThree();

  const handleClick = React.useCallback((e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    window.dispatchEvent(new CustomEvent('kando:material-open', { detail: media }));
  }, [media]);

  const swayBoostRef = React.useRef(1);

  const handlePointerOver = React.useCallback((e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    e.object.userData.mouseHover = true;
    gl.domElement.style.cursor = 'pointer';
  }, [gl]);

  const handlePointerOut = React.useCallback((e: ThreeEvent<PointerEvent>) => {
    e.object.userData.mouseHover = false;
    gl.domElement.style.cursor = 'grab';
  }, [gl]);

  const entranceOffsetRef = React.useRef<number | undefined>(undefined);
  if (entranceOffsetRef.current === undefined) {
    entranceOffsetRef.current = isOnboardingActive()
      ? Math.random() * ONBOARDING_ENTRANCE_WINDOW_MS
      : -1;
  }

  // 悬浮感：每张图各自的起伏节奏，叠加在原有飘动之上
  const floatRef = React.useRef<{ phase: number; speed: number; time: number; wokenInFreeze: boolean } | null>(null);

  // 贴图已在缓存里加载完就当场可用，否则等加载回调把它存进来
  const [loaded, setLoaded] = React.useState<{ url: string; texture: THREE.Texture } | null>(null);
  const texture = getLoadedTexture(media.url) ?? (loaded?.url === media.url ? loaded.texture : null);

  useFrame((_, delta) => {
    const material = materialRef.current;
    const mesh = meshRef.current;
    const state = localState.current;

    if (!material || !mesh) {
      return;
    }

    const entranceOffset = entranceOffsetRef.current ?? -1;
    if (entranceOffset >= 0) {
      const phaseTwoStart = getPhaseTwoStart();
      if (phaseTwoStart === 0 || performance.now() < phaseTwoStart + entranceOffset) {
        state.opacity = 0;
        material.opacity = 0;
        material.depthWrite = false;
        mesh.visible = false;
        return;
      }
    }

    state.frame = (state.frame + 1) & 1;

    if (state.opacity < INVIS_THRESHOLD && !mesh.visible && state.frame === 0) {
      return;
    }

    const cam = cameraGridRef.current;
    const dist = Math.max(Math.abs(chunkCx - cam.cx), Math.abs(chunkCy - cam.cy), Math.abs(chunkCz - cam.cz));
    const absDepth = Math.abs(position.z - cam.camZ);

    if (absDepth > DEPTH_FADE_END + 50) {
      state.opacity = 0;
      material.opacity = 0;
      material.depthWrite = false;
      mesh.visible = false;
      return;
    }

    const gridFade =
      dist <= RENDER_DISTANCE ? 1 : Math.max(0, 1 - (dist - RENDER_DISTANCE) / Math.max(CHUNK_FADE_MARGIN, 0.0001));

    const depthFade =
      absDepth <= DEPTH_FADE_START
        ? 1
        : Math.max(0, 1 - (absDepth - DEPTH_FADE_START) / Math.max(DEPTH_FADE_END - DEPTH_FADE_START, 0.0001));

    const target = Math.min(gridFade, depthFade);

    state.opacity = target < INVIS_THRESHOLD && state.opacity < INVIS_THRESHOLD ? 0 : lerp(state.opacity, target, 0.08);

    const isFullyOpaque = state.opacity > 0.99;
    material.opacity = isFullyOpaque ? 1 : state.opacity;
    material.depthWrite = isFullyOpaque;
    mesh.visible = state.opacity > INVIS_THRESHOLD;

    if (floatRef.current === null) {
      floatRef.current = {
        phase: Math.random() * Math.PI * 2,
        speed: FLOAT_SPEED_MIN + Math.random() * (FLOAT_SPEED_MAX - FLOAT_SPEED_MIN),
        time: 0,
        wokenInFreeze: false,
      };
    }
    // 冻结时：没被碰过的图停在原姿态；只认手掌碰到的图，它照样晃，离开后慢慢收回到静止
    // 冻结时不认鼠标，因为用手操作时鼠标常停在某张图上，会让那张图一直被当成碰着
    const frozen = swayState.frozen;
    const touched = mesh.userData.handHover === true || (!frozen && mesh.userData.mouseHover === true);
    if (frozen && touched) floatRef.current.wokenInFreeze = true;
    if (!frozen) floatRef.current.wokenInFreeze = false;
    if (frozen && !floatRef.current.wokenInFreeze) return;

    const swayTarget = touched ? (frozen ? FROZEN_TOUCH_SWAY_BOOST : HOVER_SWAY_BOOST) : frozen ? 0 : 1;
    const swayTau = swayTarget > swayBoostRef.current ? SWAY_ATTACK_SECONDS : SWAY_RELEASE_SECONDS;
    swayBoostRef.current += (swayTarget - swayBoostRef.current) * (1 - Math.exp(-delta / swayTau));
    if (frozen && !touched && swayBoostRef.current < 0.03) {
      swayBoostRef.current = 0;
      floatRef.current.wokenInFreeze = false;
    }
    floatRef.current.time += delta;
    const { phase, speed, time } = floatRef.current;
    const t = time * speed + phase;
    mesh.position.set(
      position.x + Math.sin(t * 0.7) * FLOAT_AMP_X,
      position.y + Math.sin(t) * FLOAT_AMP_Y + Math.sin(t * 2.3) * FLOAT_AMP_Y * 0.25,
      position.z,
    );
    const boost = swayBoostRef.current;
    mesh.rotation.set(
      Math.sin(t * 0.8 + 1.3) * FLOAT_TILT * boost,
      Math.sin(t * 0.6 + 2.1) * FLOAT_TILT * boost,
      Math.sin(t * 0.9) * FLOAT_ROLL * boost,
    );
  });

  // Calculate display scale from media dimensions (from manifest)
  const displayScale = React.useMemo(() => {
    if (media.width && media.height) {
      const aspect = media.width / media.height;
      return new THREE.Vector3(scale.y * aspect, scale.y, 1);
    }

    return scale;
  }, [media.width, media.height, scale]);

  const cornerUniforms = React.useMemo(
    () => ({
      uAspect: { value: media.width && media.height ? media.width / media.height : 1 },
      uRadius: { value: CORNER_RADIUS },
      uSmoothness: { value: CORNER_SMOOTHNESS },
    }),
    [media.width, media.height],
  );

  const handleBeforeCompile = React.useCallback(
    (shader: THREE.WebGLProgramParametersWithUniforms) => {
      Object.assign(shader.uniforms, cornerUniforms);
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", ROUND_VERTEX_HEAD)
        .replace("#include <begin_vertex>", ROUND_VERTEX_BODY);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", ROUND_FRAGMENT_HEAD)
        .replace("#include <dithering_fragment>", ROUND_FRAGMENT_BODY);
    },
    [cornerUniforms],
  );

  // 换图时先藏起来重新淡入；贴图还没加载完就登记回调，加载完再显示
  React.useEffect(() => {
    localState.current.opacity = 0;

    const material = materialRef.current;
    if (material) {
      material.opacity = 0;
      material.depthWrite = false;
      material.map = null;
    }

    if (getLoadedTexture(media.url)) {
      return;
    }

    let alive = true;
    getTexture(media, (tex) => {
      if (alive) setLoaded({ url: media.url, texture: tex });
    });
    return () => {
      alive = false;
    };
  }, [media]);

  // 贴图可用后挂到材质上
  React.useEffect(() => {
    const material = materialRef.current;
    const mesh = meshRef.current;
    const state = localState.current;

    if (!material || !mesh || !texture) {
      return;
    }

    material.map = texture;
    material.opacity = state.opacity;
    material.depthWrite = state.opacity >= 1;
    mesh.scale.copy(displayScale);
  }, [displayScale, texture]);

  if (!texture) {
    return null;
  }

  return (
    <mesh
      ref={meshRef}
      position={position}
      scale={displayScale}
      visible={false}
      geometry={PLANE_GEOMETRY}
      userData={{ media }}
      onClick={handleClick}
      onPointerOver={handlePointerOver}
      onPointerOut={handlePointerOut}
    >
      <meshBasicMaterial
        ref={materialRef}
        transparent
        opacity={0}
        side={THREE.DoubleSide}
        onBeforeCompile={handleBeforeCompile}
      />
    </mesh>
  );
}

function Chunk({
  cx,
  cy,
  cz,
  media,
  cameraGridRef,
}: {
  cx: number;
  cy: number;
  cz: number;
  media: MediaItem[];
  cameraGridRef: React.RefObject<CameraGridState>;
}) {
  const [planes, setPlanes] = React.useState<PlaneData[] | null>(null);

  React.useEffect(() => {
    let canceled = false;
    const run = () => !canceled && setPlanes(generateChunkPlanesCached(cx, cy, cz));

    if (typeof requestIdleCallback !== "undefined") {
      const id = requestIdleCallback(run, { timeout: 100 });

      return () => {
        canceled = true;
        cancelIdleCallback(id);
      };
    }

    const id = setTimeout(run, 0);
    return () => {
      canceled = true;
      clearTimeout(id);
    };
  }, [cx, cy, cz]);

  if (!planes) {
    return null;
  }

  return (
    <group>
      {planes.map((plane) => {
        const mediaItem = media[pickMediaIndex(cx, cy, cz, plane.slot, media.length)];

        if (!mediaItem) {
          return null;
        }

        return (
          <MediaPlane
            key={plane.id}
            position={plane.position}
            scale={plane.scale}
            media={mediaItem}
            chunkCx={cx}
            chunkCy={cy}
            chunkCz={cz}
            cameraGridRef={cameraGridRef}
          />
        );
      })}
    </group>
  );
}

type ControllerState = {
  velocity: { x: number; y: number; z: number };
  targetVel: { x: number; y: number; z: number };
  basePos: { x: number; y: number; z: number };
  drift: { x: number; y: number };
  mouse: { x: number; y: number };
  lastMouse: { x: number; y: number };
  scrollAccum: number;
  isDragging: boolean;
  lastTouches: Touch[];
  lastTouchDist: number;
  lastChunkKey: string;
  lastChunkUpdate: number;
  pendingChunk: { cx: number; cy: number; cz: number } | null;
};

const createInitialState = (camZ: number): ControllerState => ({
  velocity: { x: 0, y: 0, z: 0 },
  targetVel: { x: 0, y: 0, z: 0 },
  basePos: { x: 0, y: 0, z: camZ },
  drift: { x: 0, y: 0 },
  mouse: { x: 0, y: 0 },
  lastMouse: { x: 0, y: 0 },
  scrollAccum: 0,
  isDragging: false,
  lastTouches: [],
  lastTouchDist: 0,
  lastChunkKey: "",
  lastChunkUpdate: 0,
  pendingChunk: null,
});

function SceneController({ media, onTextureProgress }: { media: MediaItem[]; onTextureProgress?: (progress: number) => void }) {
  const { camera, gl, scene } = useThree();
  const isTouchDevice = useIsTouchDevice();
  const [, getKeys] = useKeyboardControls<keyof KeyboardKeys>();

  const state = React.useRef<ControllerState>(createInitialState(INITIAL_CAMERA_Z));
  const cameraGridRef = React.useRef<CameraGridState>({ cx: 0, cy: 0, cz: 0, camZ: camera.position.z });
  const idleZoomPausedRef = React.useRef(false);
  const frozenRef = React.useRef(false);
  const handCmdRef = React.useRef({ panX: 0, panY: 0, zoom: 0 });

  React.useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ paused: boolean }>).detail;
      idleZoomPausedRef.current = !!detail?.paused;
    };
    window.addEventListener("kando-idle-zoom", handler);
    return () => window.removeEventListener("kando-idle-zoom", handler);
  }, []);

  React.useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ frozen: boolean }>).detail;
      frozenRef.current = !!detail?.frozen;
      swayState.frozen = frozenRef.current;
    };
    window.addEventListener("kando-canvas-freeze", handler);
    return () => window.removeEventListener("kando-canvas-freeze", handler);
  }, []);

  // Fluid mode: a pinch gesture acts as a click. Raycast from the cursor (NDC)
  // and open the first visible card hit, reusing the normal open path.
  React.useEffect(() => {
    const raycaster = new THREE.Raycaster();
    const handler = (e: Event) => {
      const d = (e as CustomEvent<{ x: number; y: number }>).detail;
      if (!d) return;
      raycaster.setFromCamera(new THREE.Vector2(d.x, d.y), camera);
      const hits = raycaster.intersectObjects(scene.children, true);
      for (const h of hits) {
        const m = (h.object.userData as { media?: MediaItem }).media;
        if (h.object.visible && m) {
          window.dispatchEvent(new CustomEvent("kando:material-open", { detail: m }));
          break;
        }
      }
    };
    window.addEventListener("kando-hand-click", handler);
    return () => window.removeEventListener("kando-hand-click", handler);
  }, [camera, scene]);

  // 手碰到图片：按手掌位置做射线检测，给碰到的那张图打上标记，图片自己读标记放大晃动
  React.useEffect(() => {
    const raycaster = new THREE.Raycaster();
    let touched: THREE.Object3D | null = null;
    let lastPluck = 0;
    let palmY = 0.5;
    let palmX = 0.5;
    const setTouched = (obj: THREE.Object3D | null) => {
      if (touched === obj) return;
      if (touched) touched.userData.handHover = false;
      if (obj) obj.userData.handHover = true;
      // 握拳静止时，手势光标碰到一张新卡片就拨一声竖琴：越靠上音越高，左右跟着声道走
      const now = performance.now();
      if (obj && swayState.frozen && now - lastPluck > CARD_PLUCK_GAP_MS) {
        pluck(1 - palmY, (1 - palmX) * 2 - 1);
        lastPluck = now;
      }
      touched = obj;
    };
    const handler = (e: Event) => {
      const result = (e as CustomEvent<{ landmarks?: { x: number; y: number }[][] }>).detail;
      const palm = result?.landmarks?.[0]?.[9];
      // 不在 Mindspace 页时（比如在 Agent 页用手势），后台的图片不跟着手亮、也不拨竖琴
      if (!palm || window.location.pathname !== "/") {
        setTouched(null);
        return;
      }
      palmX = palm.x;
      palmY = palm.y;
      raycaster.setFromCamera(new THREE.Vector2(1 + palm.x * -2, 1 + palm.y * -2), camera);
      const hit = raycaster
        .intersectObjects(scene.children, true)
        .find((h) => h.object.visible && (h.object.userData as { media?: MediaItem }).media);
      setTouched(hit ? hit.object : null);
    };
    window.addEventListener("kando-hand", handler);
    return () => {
      window.removeEventListener("kando-hand", handler);
      setTouched(null);
    };
  }, [camera, scene]);

  React.useEffect(() => {
    const handler = (e: Event) => {
      const d = (e as CustomEvent<{ panX: number; panY: number; zoom: number }>).detail;
      if (d) handCmdRef.current = d;
    };
    window.addEventListener("kando-hand-command", handler);
    return () => window.removeEventListener("kando-hand-command", handler);
  }, []);

  const [chunks, setChunks] = React.useState<ChunkData[]>([]);

  const { progress } = useProgress();
  const maxProgress = React.useRef(0);

  React.useEffect(() => {
    const rounded = Math.round(progress);

    if (rounded > maxProgress.current) {
      maxProgress.current = rounded;
      onTextureProgress?.(rounded);
    }
  }, [progress, onTextureProgress]);

  React.useEffect(() => {
    const canvas = gl.domElement;
    const s = state.current;
    canvas.style.cursor = "grab";

    const setCursor = (cursor: string) => {
      canvas.style.cursor = cursor;
    };

    const onMouseDown = (e: MouseEvent) => {
      // Just start dragging - keep drift frozen at current value
      s.isDragging = true;
      s.lastMouse = { x: e.clientX, y: e.clientY };
      setCursor("grabbing");
    };

    const onMouseUp = () => {
      s.isDragging = false;
      setCursor("grab");
    };

    const onMouseLeave = () => {
      s.mouse = { x: 0, y: 0 };
      s.isDragging = false;
      setCursor("grab");
    };

    const onMouseMove = (e: MouseEvent) => {
      s.mouse = {
        x: (e.clientX / window.innerWidth) * 2 - 1,
        y: -(e.clientY / window.innerHeight) * 2 + 1,
      };

      if (s.isDragging) {
        s.targetVel.x -= (e.clientX - s.lastMouse.x) * 0.025;
        s.targetVel.y += (e.clientY - s.lastMouse.y) * 0.025;
        s.lastMouse = { x: e.clientX, y: e.clientY };
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      s.scrollAccum += e.deltaY * 0.006;
    };

    const onTouchStart = (e: TouchEvent) => {
      e.preventDefault();
      s.lastTouches = Array.from(e.touches) as Touch[];
      s.lastTouchDist = getTouchDistance(s.lastTouches);
      setCursor("grabbing");
    };

    const onTouchMove = (e: TouchEvent) => {
      e.preventDefault();
      const touches = Array.from(e.touches) as Touch[];

      if (touches.length === 1 && s.lastTouches.length >= 1) {
        const [touch] = touches;
        const [last] = s.lastTouches;

        if (touch && last) {
          s.targetVel.x -= (touch.clientX - last.clientX) * 0.02;
          s.targetVel.y += (touch.clientY - last.clientY) * 0.02;
        }
      } else if (touches.length === 2 && s.lastTouchDist > 0) {
        const dist = getTouchDistance(touches);
        s.scrollAccum += (s.lastTouchDist - dist) * 0.006;
        s.lastTouchDist = dist;
      }

      s.lastTouches = touches;
    };

    const onTouchEnd = (e: TouchEvent) => {
      s.lastTouches = Array.from(e.touches) as Touch[];
      s.lastTouchDist = getTouchDistance(s.lastTouches);
      setCursor("grab");
    };

    canvas.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("mousemove", onMouseMove);
    canvas.addEventListener("mouseleave", onMouseLeave);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("touchstart", onTouchStart, { passive: false });
    canvas.addEventListener("touchmove", onTouchMove, { passive: false });
    canvas.addEventListener("touchend", onTouchEnd, { passive: false });

    return () => {
      canvas.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("mousemove", onMouseMove);
      canvas.removeEventListener("mouseleave", onMouseLeave);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("touchstart", onTouchStart);
      canvas.removeEventListener("touchmove", onTouchMove);
      canvas.removeEventListener("touchend", onTouchEnd);
    };
  }, [gl]);

  useFrame(() => {
    const s = state.current;
    const now = performance.now();

    // Fluid mode: canvas fully frozen — no pan/zoom, no flight drift.
    if (frozenRef.current) {
      s.targetVel.x = 0;
      s.targetVel.y = 0;
      s.targetVel.z = 0;
      s.velocity.x = 0;
      s.velocity.y = 0;
      s.velocity.z = 0;
      s.scrollAccum = 0;
      camera.position.set(s.basePos.x + s.drift.x, s.basePos.y + s.drift.y, s.basePos.z);
      return;
    }

    const { forward, backward, left, right, up, down } = getKeys();
    if (forward) s.targetVel.z -= KEYBOARD_SPEED;
    if (backward) s.targetVel.z += KEYBOARD_SPEED;
    if (left) s.targetVel.x -= KEYBOARD_SPEED;
    if (right) s.targetVel.x += KEYBOARD_SPEED;
    if (down) s.targetVel.y -= KEYBOARD_SPEED;
    if (up) s.targetVel.y += KEYBOARD_SPEED;

    const hand = handCmdRef.current;
    const handActive = hand.panX !== 0 || hand.panY !== 0 || hand.zoom !== 0;
    if (handActive) {
      s.targetVel.x = hand.panX * HAND_SCALE;
      s.targetVel.y = hand.panY * HAND_SCALE;
      s.targetVel.z = hand.zoom * HAND_SCALE * (-1);
    }

    const isZooming = Math.abs(s.velocity.z) > 0.05;
    const zoomFactor = clamp(s.basePos.z / 50, 0.3, 2.0);
    const driftAmount = 8.0 * zoomFactor;
    const driftLerp = isZooming ? 0.2 : 0.12;

    if (s.isDragging) {
      // Freeze drift during drag - keep it at current value
    } else if (isTouchDevice) {
      s.drift.x = lerp(s.drift.x, 0, driftLerp);
      s.drift.y = lerp(s.drift.y, 0, driftLerp);
    } else {
      s.drift.x = lerp(s.drift.x, s.mouse.x * driftAmount, driftLerp);
      s.drift.y = lerp(s.drift.y, s.mouse.y * driftAmount, driftLerp);
    }

    s.targetVel.z += s.scrollAccum;
    s.scrollAccum *= 0.8;

    s.targetVel.x = clamp(s.targetVel.x, -MAX_VELOCITY, MAX_VELOCITY);
    s.targetVel.y = clamp(s.targetVel.y, -MAX_VELOCITY, MAX_VELOCITY);
    s.targetVel.z = clamp(s.targetVel.z, -MAX_VELOCITY, MAX_VELOCITY);

    s.velocity.x = lerp(s.velocity.x, s.targetVel.x, VELOCITY_LERP);
    s.velocity.y = lerp(s.velocity.y, s.targetVel.y, VELOCITY_LERP);
    s.velocity.z = lerp(s.velocity.z, s.targetVel.z, VELOCITY_LERP);

    s.basePos.x += s.velocity.x;
    s.basePos.y += s.velocity.y;
    const idleZoom = idleZoomPausedRef.current ? 0 : IDLE_ZOOM_SPEED;
    s.basePos.z += s.velocity.z + idleZoom * (-1);

    camera.position.set(s.basePos.x + s.drift.x, s.basePos.y + s.drift.y, s.basePos.z);

    s.targetVel.x *= VELOCITY_DECAY;
    s.targetVel.y *= VELOCITY_DECAY;
    s.targetVel.z *= VELOCITY_DECAY;

    const cx = Math.floor(s.basePos.x / CHUNK_SIZE);
    const cy = Math.floor(s.basePos.y / CHUNK_SIZE);
    const cz = Math.floor(s.basePos.z / CHUNK_SIZE);

    cameraGridRef.current = { cx, cy, cz, camZ: s.basePos.z };

    const key = `${cx},${cy},${cz}`;
    if (key !== s.lastChunkKey) {
      s.pendingChunk = { cx, cy, cz };
      s.lastChunkKey = key;
    }

    const throttleMs = getChunkUpdateThrottleMs(isZooming, Math.abs(s.velocity.z));

    if (s.pendingChunk && shouldThrottleUpdate(s.lastChunkUpdate, throttleMs, now)) {
      const { cx: ucx, cy: ucy, cz: ucz } = s.pendingChunk;
      s.pendingChunk = null;
      s.lastChunkUpdate = now;

      setChunks(
        CHUNK_OFFSETS.map((o) => ({
          key: `${ucx + o.dx},${ucy + o.dy},${ucz + o.dz}`,
          cx: ucx + o.dx,
          cy: ucy + o.dy,
          cz: ucz + o.dz,
        }))
      );
    }
  });

  React.useEffect(() => {
    const s = state.current;
    s.basePos = { x: camera.position.x, y: camera.position.y, z: camera.position.z };

    setChunks(
      CHUNK_OFFSETS.map((o) => ({
        key: `${o.dx},${o.dy},${o.dz}`,
        cx: o.dx,
        cy: o.dy,
        cz: o.dz,
      }))
    );
  }, [camera]);

  return (
    <>
      {chunks.map((chunk) => (
        <Chunk key={chunk.key} cx={chunk.cx} cy={chunk.cy} cz={chunk.cz} media={media} cameraGridRef={cameraGridRef} />
      ))}
    </>
  );
}

export function InfiniteCanvasScene({
  media,
  onTextureProgress,
  showFps = false,
  showControls = false,
  cameraFov = 60,
  cameraNear = 1,
  cameraFar = 500,
  paused = false,
}: InfiniteCanvasProps) {
  const isTouchDevice = useIsTouchDevice();
  const dpr = typeof window !== "undefined"
    ? Math.min(window.devicePixelRatio || 1, isTouchDevice ? 1.25 : 1.5)
    : 1;

  if (!media.length) {
    return null;
  }

  return (
    <KeyboardControls map={KEYBOARD_MAP}>
      <div className={styles.container}>
        <Canvas
          camera={{ position: [0, 0, INITIAL_CAMERA_Z], fov: cameraFov, near: cameraNear, far: cameraFar }}
          dpr={dpr}
          // 藏起来时不画：Mindspace 在别的页面看不见，还每帧画整个场景会和手势识别抢算力，造成卡顿
          frameloop={paused ? "never" : "always"}
          flat
          gl={{ antialias: false, powerPreference: "high-performance", alpha: true }}
          className={styles.canvas}
        >
          <SceneController media={media} onTextureProgress={onTextureProgress} />
          <EdgeLens />
          {showFps && <Stats className={styles.stats} />}
        </Canvas>

        {showControls && (
          <div className={styles.controlsPanel}>
            {isTouchDevice ? (
              <>
                <b>Drag</b> Pan · <b>Pinch</b> Zoom
              </>
            ) : (
              <>
                <b>WASD</b> Move · <b>QE</b> Up/Down · <b>Scroll/Space</b> Zoom
              </>
            )}
          </div>
        )}
      </div>
    </KeyboardControls>
  );
}
