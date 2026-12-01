'use client'

import { useEffect } from 'react'
import { usePathname, useRouter } from 'next/navigation'

// 打开或刷新网页时，不管停在哪一页，都先回到 Mindspace。
// 只在网页刚打开的第一次检查：之后点侧边栏切页面不会再被拉回来
export default function StartAtMindspace() {
  const pathname = usePathname()
  const router = useRouter()

  useEffect(() => {
    // 例外：网址带 open 参数是导出图片用的直达链接，留在原页
    if (new URLSearchParams(window.location.search).has('open')) return
    if (pathname !== '/') router.replace('/')
    // 只在第一次挂上时跑一次，故意不跟着 pathname 变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return null
}
