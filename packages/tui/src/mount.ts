import { createElement } from 'react'
import { render } from 'ink'
import { App } from './components/app.tsx'
import type { AppProps } from './types.ts'

export interface TuiMountHandle {
  update(props: AppProps): void
  unmount(): void
  waitUntilExit(): Promise<void>
}

/** 把 Ink render 封装在 @kern/tui 内：上层（cli）无需直接 import react / ink。 */
export function mountTuiApp(initialProps: AppProps): TuiMountHandle {
  // Ink 在检测到 CI 环境变量时会把交互模式默认关掉（即使 stdin/stdout 是 TTY）。
  // 由于上层已做 TTY 门槛，这里显式 interactive: true，保证 CI=true 的开发/沙箱终端里也能正常实时渲染。
  const app = render(createElement(App, initialProps), {
    exitOnCtrlC: false,
    interactive: true
  })
  return {
    update(nextProps: AppProps): void {
      app.rerender(createElement(App, nextProps))
    },
    unmount(): void {
      app.unmount()
    },
    async waitUntilExit(): Promise<void> {
      await app.waitUntilExit()
    }
  }
}
