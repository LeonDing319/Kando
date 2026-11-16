import type * as THREE from "three";

export type MediaItem = {
  url: string;
  width: number;
  height: number;
  id?: number | string;
  title?: string;
  body?: string;
  theme_id?: string;
};

export type InfiniteCanvasProps = {
  media: MediaItem[];
  onTextureProgress?: (progress: number) => void;
  showFps?: boolean;
  showControls?: boolean;
  cameraFov?: number;
  cameraNear?: number;
  cameraFar?: number;
  // 暂停：不在 Mindspace 页时整个三维画面停画，不占算力；回到 Mindspace 接着画
  paused?: boolean;
};

export type ChunkData = {
  key: string;
  cx: number;
  cy: number;
  cz: number;
};

export type PlaneData = {
  id: string;
  position: THREE.Vector3;
  scale: THREE.Vector3;
  slot: number;
};
