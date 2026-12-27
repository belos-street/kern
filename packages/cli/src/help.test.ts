import { describe, expect, test } from 'bun:test'
import { HELP_TEXT, renderHelp, shouldUseColor } from './help.ts'

const ANSI_PATTERN = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g')

function stripAnsi(value: string): string {
  return value.replace(ANSI_PATTERN, '')
}

describe('renderHelp', () => {
  test('returns plain help when color is disabled', () => {
    expect(renderHelp(false)).toBe(HELP_TEXT)
  })

  test('colorizes help tokens without changing the visible text', () => {
    const colored = renderHelp(true)
    expect(stripAnsi(colored)).toBe(HELP_TEXT)
    expect(colored).toContain('\x1b[1;96mKern — a minimal PI-style coding agent\x1b[0m')
    expect(colored).toContain('\x1b[1;36mUsage:\x1b[0m')
    expect(colored).toContain('\x1b[1;36mOptions:\x1b[0m')
    expect(colored).toContain('\x1b[1;36mEnvironment:\x1b[0m')
    expect(colored).toContain('\x1b[1;36mExamples:\x1b[0m')
    expect(colored).toContain('\x1b[32m-h\x1b[0m')
    expect(colored).toContain('\x1b[32m--help\x1b[0m')
    expect(colored).toContain('\x1b[32m--choose\x1b[0m')
    expect(colored).toContain('\x1b[33m<level>\x1b[0m')
    expect(colored).toContain('\x1b[35m$KERN_MODEL\x1b[0m')
    expect(colored).toContain('\x1b[35mKERN_REASONING_EFFORT\x1b[0m')
    expect(colored).toContain('\x1b[2m# DeepSeek（用 .env 里的 DEFAULT_MODEL）\x1b[0m')
  })
})

describe('shouldUseColor', () => {
  test('follows TTY and NO_COLOR/FORCE_COLOR/TERM conventions', () => {
    expect(shouldUseColor({ isTTY: true }, {})).toBe(true)
    expect(shouldUseColor({ isTTY: false }, {})).toBe(false)
    expect(shouldUseColor({ isTTY: true }, { NO_COLOR: '1' })).toBe(false)
    expect(shouldUseColor({ isTTY: true }, { NO_COLOR: '' })).toBe(true)
    expect(shouldUseColor({ isTTY: false }, { FORCE_COLOR: '1' })).toBe(true)
    expect(shouldUseColor({ isTTY: true }, { FORCE_COLOR: '0' })).toBe(false)
    expect(shouldUseColor({ isTTY: true }, { TERM: 'dumb' })).toBe(false)
    expect(shouldUseColor({ isTTY: false }, { FORCE_COLOR: '1', NO_COLOR: '1' })).toBe(false)
  })
})
