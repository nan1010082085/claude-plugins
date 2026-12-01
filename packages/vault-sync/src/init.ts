import * as p from '@clack/prompts'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { configPath, loadConfig, saveConfig, type Config } from './config.js'

/** 支持 ~ 前缀并归一为绝对路径 */
export function expandPath(input: string): string {
  const trimmed = input.trim()
  return resolve(trimmed.startsWith('~') ? join(homedir(), trimmed.slice(1)) : trimmed)
}

function exclusions(input: string): string[] {
  return input.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean)
}

export async function runInit(): Promise<number> {
  if (!process.stdin.isTTY) {
    process.stderr.write('init 需要交互式终端；非交互环境请手写 ' + configPath() + ' 或使用 --work-root/--vault-root\n')
    return 1
  }
  const existing = await loadConfig()
  p.intro('vault-sync init — 生成配置文件（' + configPath() + '）')
  const workRootAnswer = await p.text({
    message: '工作区根目录（绝对路径，支持 ~）',
    initialValue: existing.workRoot,
    validate: value => (value.trim() ? undefined : '不能为空'),
  })
  if (p.isCancel(workRootAnswer)) {
    p.cancel('已取消')
    return 1
  }
  const workRoot = expandPath(workRootAnswer)
  const vaultRootAnswer = await p.text({
    message: 'Vault 根目录（绝对路径，支持 ~）',
    initialValue: join(workRoot, 'vault'),
    validate: value => (value.trim() ? undefined : '不能为空'),
  })
  if (p.isCancel(vaultRootAnswer)) {
    p.cancel('已取消')
    return 1
  }
  const excludeAnswer = await p.text({
    message: '排除的一级目录名（逗号分隔，可留空）',
    initialValue: existing.exclude?.join(', ') ?? '',
  })
  if (p.isCancel(excludeAnswer)) {
    p.cancel('已取消')
    return 1
  }
  const config: Config = { workRoot, vaultRoot: expandPath(vaultRootAnswer), exclude: exclusions(String(excludeAnswer)) }
  const file = await saveConfig(config)
  p.outro('已写入 ' + file + '\n  workRoot: ' + config.workRoot + '\n  vaultRoot: ' + config.vaultRoot + '\n  exclude: ' + (config.exclude?.join(', ') || '（无）'))
  return 0
}
