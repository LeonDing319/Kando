// 把手势当鼠标用：手势光标在哪，就在屏幕那个位置「按下、移动、松开」，
// 网页收到的信号和真鼠标一样，所以按钮、卡片、水晶球图谱的点击和拖着旋转都直接能用。
//
// 捏一下松开 = 点一下；捏住不放挪动 = 按住鼠标拖；不捏时挪动 = 鼠标悬停移动。
// 信号里的指针编号用 1，和真鼠标一样：图谱拖拽时会「抓住」这个指针，编号不对浏览器会报错

const CLICK_MOVE_PX = 8 // 按下到松开挪动不超过这么多，才算点击；挪多了算拖动，不触发点击

let pressed = false
let startX = 0
let startY = 0
let downTarget: Element | null = null
let hoverTarget: Element | null = null

function fire(el: Element, type: string, x: number, y: number, buttons: number) {
  const init = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: x,
    clientY: y,
    screenX: x,
    screenY: y,
    button: 0,
    buttons,
    view: window,
  }
  const event = type.startsWith('pointer')
    ? new PointerEvent(type, { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true })
    : new MouseEvent(type, init)
  el.dispatchEvent(event)
}

// 进出元素时补上「进来、出去」的信号，图谱里的水晶球靠它显示悬停效果
function updateHover(el: Element | null, x: number, y: number) {
  if (el === hoverTarget) return
  if (hoverTarget) {
    fire(hoverTarget, 'pointerout', x, y, pressed ? 1 : 0)
    fire(hoverTarget, 'mouseout', x, y, pressed ? 1 : 0)
  }
  if (el) {
    fire(el, 'pointerover', x, y, pressed ? 1 : 0)
    fire(el, 'mouseover', x, y, pressed ? 1 : 0)
  }
  hoverTarget = el
}

export function pointerMove(x: number, y: number) {
  const el = document.elementFromPoint(x, y)
  updateHover(el, x, y)
  if (!el) return
  fire(el, 'pointermove', x, y, pressed ? 1 : 0)
  fire(el, 'mousemove', x, y, pressed ? 1 : 0)
}

export function pointerDown(x: number, y: number) {
  const el = document.elementFromPoint(x, y)
  if (!el) return
  pressed = true
  startX = x
  startY = y
  downTarget = el
  fire(el, 'pointerdown', x, y, 1)
  fire(el, 'mousedown', x, y, 1)
}

export function pointerUp(x: number, y: number) {
  if (!pressed) return
  pressed = false
  const el = document.elementFromPoint(x, y) ?? downTarget
  if (!el) return
  fire(el, 'pointerup', x, y, 0)
  fire(el, 'mouseup', x, y, 0)
  // 和真鼠标一样：按下和松开在同一个东西上、中间没怎么挪，才算点了一下
  const moved = Math.hypot(x - startX, y - startY)
  if (moved <= CLICK_MOVE_PX && downTarget && (downTarget === el || downTarget.contains(el) || el.contains(downTarget))) {
    fire(el, 'click', x, y, 0)
  }
  downTarget = null
}

// 手离开镜头或关掉手势时调用：没松开的先松开（不算点击），悬停也清掉
export function pointerReset() {
  if (pressed && downTarget) {
    fire(downTarget, 'pointerup', startX, startY, 0)
    fire(downTarget, 'mouseup', startX, startY, 0)
  }
  pressed = false
  downTarget = null
  updateHover(null, -1, -1)
}

export function isPressed() {
  return pressed
}
