import { isAbsolute, resolve } from 'node:path'

/** 相对路径一律相对会话工作目录解析，绝对路径原样返回。 */
export function resolveToolPath(cwd: string, inputPath: string): string {
  return isAbsolute(inputPath) ? inputPath : resolve(cwd, inputPath)
}
