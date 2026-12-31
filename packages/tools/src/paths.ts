import { isAbsolute, relative, resolve } from 'node:path'

export function resolveToolPath(cwd: string, inputPath: string): string {
  return isAbsolute(inputPath) ? inputPath : resolve(cwd, inputPath)
}

export function displayPath(cwd: string, absolutePath: string): string {
  const rel = relative(cwd, absolutePath)
  return rel === '' ? '.' : rel
}
