// 把用户动作上报给后端，Proactive 用它给每个主题算热度。
// enter：进入主题；dwell：看某张图超过 5 秒；open_node：点开 Agent 带回的节点。
// 发出去就不管了，失败也不影响页面
const BACKEND_URL = 'http://127.0.0.1:8000'

export const DWELL_MS = 5000

// 同一个动作 1 秒内只报一次：开发模式下页面会把同一段逻辑连跑两遍，不拦的话会记成两次
let lastKey = ''
let lastAt = 0

export function track(themeId: number | string, kind: 'enter' | 'dwell' | 'open_node', materialId?: number | string) {
  const key = `${themeId}-${kind}-${materialId}`
  if (key === lastKey && Date.now() - lastAt < 1000) return
  lastKey = key
  lastAt = Date.now()
  fetch(`${BACKEND_URL}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ theme_id: Number(themeId), kind, material_id: materialId == null ? null : Number(materialId) }),
  }).catch(() => {})
}
