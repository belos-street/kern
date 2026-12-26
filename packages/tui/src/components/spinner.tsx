import { Text, useAnimation } from 'ink'

export const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const DEFAULT_SPINNER_INTERVAL_MS = 80

export interface SpinnerProps {
  label?: string
  color?: string
  intervalMs?: number
  frames?: string[]
}

/** 零依赖的终端加载动画，完全由 Ink 自带能力实现。 */
export function Spinner(props: SpinnerProps) {
  const frames = props.frames ?? SPINNER_FRAMES
  const intervalMs = props.intervalMs ?? DEFAULT_SPINNER_INTERVAL_MS
  const { frame: frameIndex } = useAnimation({ interval: intervalMs })
  const frame = frames[frameIndex % frames.length] ?? ''
  const text = props.label ? `${frame} ${props.label}` : frame
  return <Text color={props.color ?? 'yellow'}>{text}</Text>
}
