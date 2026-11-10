import * as THREE from "three";
import { hashString, seededRandom } from "./shared";
import { CHUNK_SIZE } from "./constants";
import type { PlaneData } from "./types";

const MAX_PLANE_CACHE = 256;
const planeCache = new Map<string, PlaneData[]>();

const touchPlaneCache = (key: string) => {
  const v = planeCache.get(key);
  if (!v) {
    return;
  }

  planeCache.delete(key);
  planeCache.set(key, v);
};

const evictPlaneCache = () => {
  while (planeCache.size > MAX_PLANE_CACHE) {
    const firstKey = planeCache.keys().next().value as string | undefined;
    if (!firstKey) break;
    planeCache.delete(firstKey);
  }
};

export const getChunkUpdateThrottleMs = (isZooming: boolean, zoomSpeed: number): number => {
  if (zoomSpeed > 1.0) {
    return 500;
  }

  if (isZooming) {
    return 400;
  }

  return 100;
};

export const getMediaDimensions = (media: HTMLImageElement | undefined) => {
  const width = media instanceof HTMLImageElement ? media.naturalWidth || media.width : undefined;
  const height = media instanceof HTMLImageElement ? media.naturalHeight || media.height : undefined;
  return { width, height };
};

export const generateChunkPlanes = (cx: number, cy: number, cz: number): PlaneData[] => {
  const planes: PlaneData[] = [];
  const seed = hashString(`${cx},${cy},${cz}`);

  for (let i = 0; i < SLOTS_PER_CHUNK; i++) {
    const s = seed + i * 1000;
    const r = (n: number) => seededRandom(s + n);
    const size = 12 + r(4) * 8;

    planes.push({
      id: `${cx}-${cy}-${cz}-${i}`,
      position: new THREE.Vector3(
        cx * CHUNK_SIZE + r(0) * CHUNK_SIZE,
        cy * CHUNK_SIZE + r(1) * CHUNK_SIZE,
        cz * CHUNK_SIZE + r(2) * CHUNK_SIZE
      ),
      scale: new THREE.Vector3(size, size, 1),
      slot: i,
    });
  }

  return planes;
};

export const generateChunkPlanesCached = (cx: number, cy: number, cz: number): PlaneData[] => {
  const key = `${cx},${cy},${cz}`;
  const cached = planeCache.get(key);
  if (cached) {
    touchPlaneCache(key);
    return cached;
  }

  const planes = generateChunkPlanes(cx, cy, cz);
  planeCache.set(key, planes);
  evictPlaneCache();
  return planes;
};

export const shouldThrottleUpdate = (lastUpdateTime: number, throttleMs: number, currentTime: number): boolean => {
  return currentTime - lastUpdateTime >= throttleMs;
};

// 图片分配规则：不再随机抽图，而是按固定的空间排布分配
// 1. 同一张图的分身，在空间里隔得尽量远
// 2. 列表里相邻的图（同一部电影、同一类）在空间里也尽量不挨着
// 3. 同一个方块里的几张图，取自列表里相隔较远的位置
const SLOTS_PER_CHUNK = 5;
const LAYOUT_SEARCH_RADIUS = 3;
const SIMILAR_RANGE = 2;

type MediaLayout = { a: number; b: number; c: number; stride: number };
const layoutCache = new Map<number, MediaLayout>();

const gcd = (x: number, y: number): number => (y === 0 ? x : gcd(y, x % y));
const mod = (x: number, n: number) => ((x % n) + n) % n;

const LAYOUT_NEIGHBORS = (() => {
  const out: { dx: number; dy: number; dz: number; d2: number }[] = [];
  const r = LAYOUT_SEARCH_RADIUS;
  for (let dx = -r; dx <= r; dx++)
    for (let dy = -r; dy <= r; dy++)
      for (let dz = -r; dz <= r; dz++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        out.push({ dx, dy, dz, d2: dx * dx + dy * dy + dz * dz });
      }
  return out.sort((p, q) => p.d2 - q.d2);
})();

const findLayout = (n: number): MediaLayout => {
  let stride = Math.max(1, Math.round(n / SLOTS_PER_CHUNK));
  while (gcd(stride, n) !== 1) stride++;

  // 两个方块的起点差落在这些值上，就会出现同一张图或相似的图
  const sameShift = new Set<number>();
  const similarShift = new Set<number>();
  for (let k = -(SLOTS_PER_CHUNK - 1); k <= SLOTS_PER_CHUNK - 1; k++) {
    sameShift.add(mod(k * stride, n));
    for (let e = -SIMILAR_RANGE; e <= SIMILAR_RANGE; e++) {
      if (e !== 0) similarShift.add(mod(k * stride + e, n));
    }
  }

  let best: MediaLayout = { a: 1, b: 1, c: 1, stride };
  let bestScore = -1;
  let bestSame = -1;
  let bestSimilar = -1;
  for (let a = 1; a < n; a++)
    for (let b = 1; b < n; b++)
      for (let c = 1; c < n; c++) {
        let same = Infinity;
        let similar = Infinity;
        for (const nb of LAYOUT_NEIGHBORS) {
          if (nb.d2 >= same && nb.d2 >= similar) break;
          const shift = mod(a * nb.dx + b * nb.dy + c * nb.dz, n);
          if (similar === Infinity && similarShift.has(shift)) similar = nb.d2;
          if (same === Infinity && sameShift.has(shift)) same = nb.d2;
        }
        // 两者兼顾：相似图的间隔按两倍计入，取较短的一项作为得分
        const score = Math.min(same, similar * 2);
        if (
          score > bestScore ||
          (score === bestScore && (same > bestSame || (same === bestSame && similar > bestSimilar)))
        ) {
          best = { a, b, c, stride };
          bestScore = score;
          bestSame = same;
          bestSimilar = similar;
        }
      }
  return best;
};

export const pickMediaIndex = (cx: number, cy: number, cz: number, slot: number, n: number): number => {
  if (n <= 0) return 0;
  let layout = layoutCache.get(n);
  if (!layout) {
    layout = findLayout(n);
    layoutCache.set(n, layout);
  }
  return mod(layout.a * cx + layout.b * cy + layout.c * cz + slot * layout.stride, n);
};
