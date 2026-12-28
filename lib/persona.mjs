import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const PLUGIN_ROOT = path.resolve(__dirname, '..')
export const DEFAULT_AGENTS_PATH = path.join(PLUGIN_ROOT, 'rules', 'AGENTS.md')
export const DEFAULT_EXAMPLE_PATH = path.join(PLUGIN_ROOT, 'rules', 'AGENTS.md.example')
export const DEFAULT_PERSONA_BACKUPS_DIR = path.join(PLUGIN_ROOT, '.persona-backups')

export const MAX_PERSONA_BYTES = 65536 // 64 KB
export const MAX_PERSONA_BACKUPS = 5

const BACKUP_FILE_RE = /^AGENTS\.\d{8}_\d{6}_\d{3}\.md$/

export function resolveAgentsPath(customPath) {
  return customPath || process.env.MOOD_PULSE_AGENTS_PATH || DEFAULT_AGENTS_PATH
}

export function resolvePersonaBackupsDir(customDir) {
  return customDir || process.env.MOOD_PULSE_PERSONA_BACKUPS_DIR || DEFAULT_PERSONA_BACKUPS_DIR
}

function listBackupFiles(backupsDir) {
  try {
    if (!backupsDir || !fs.existsSync(backupsDir)) return []
    return fs
      .readdirSync(backupsDir)
      .filter((name) => BACKUP_FILE_RE.test(name))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  } catch {
    return []
  }
}

function formatBackupName(tsMs) {
  const d = new Date(tsMs)
  const pad2 = (n) => String(n).padStart(2, '0')
  const pad3 = (n) => String(n).padStart(3, '0')
  const ymd = `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`
  const hms = `${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}`
  const ms = pad3(d.getUTCMilliseconds())
  return `AGENTS.${ymd}_${hms}_${ms}.md`
}

function atomicWriteText(targetPath, text) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true })
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Math.random().toString(16).slice(2, 8)}`
  fs.writeFileSync(tmpPath, text, 'utf8')
  fs.renameSync(tmpPath, targetPath)
}

export function getPersonaSummary(
  agentsPath = resolveAgentsPath(),
  backupsDir = resolvePersonaBackupsDir(),
) {
  const backupsCount = listBackupFiles(backupsDir).length
  try {
    if (!agentsPath || !fs.existsSync(agentsPath)) {
      return {
        exists: false,
        bytes: 0,
        chars: 0,
        lines: 0,
        updatedAt: null,
        backupsCount,
        firstLine: '',
      }
    }
    const stat = fs.statSync(agentsPath)
    const raw = fs.readFileSync(agentsPath, 'utf8')
    const normalized = raw.replace(/^\uFEFF/, '')
    const splitLines = normalized.length === 0 ? [] : normalized.split(/\r?\n/)
    const firstNonEmpty = splitLines.find((l) => l.trim().length > 0) || ''
    return {
      exists: true,
      bytes: Buffer.byteLength(raw, 'utf8'),
      chars: normalized.length,
      lines: splitLines.length,
      updatedAt: stat.mtime.toISOString(),
      backupsCount,
      firstLine: firstNonEmpty.trim().slice(0, 120),
    }
  } catch {
    return {
      exists: false,
      bytes: 0,
      chars: 0,
      lines: 0,
      updatedAt: null,
      backupsCount,
      firstLine: '',
    }
  }
}

export function readPersona(
  agentsPath = resolveAgentsPath(),
  backupsDir = resolvePersonaBackupsDir(),
) {
  const summary = getPersonaSummary(agentsPath, backupsDir)
  let content = ''
  if (summary.exists) {
    try {
      content = fs.readFileSync(agentsPath, 'utf8')
    } catch {
      content = ''
    }
  }
  return {
    ...summary,
    content,
  }
}

export function readPersonaExample(examplePath = DEFAULT_EXAMPLE_PATH) {
  try {
    if (!examplePath || !fs.existsSync(examplePath)) {
      return { exists: false, content: '', bytes: 0 }
    }
    const content = fs.readFileSync(examplePath, 'utf8')
    return {
      exists: true,
      content,
      bytes: Buffer.byteLength(content, 'utf8'),
    }
  } catch {
    return { exists: false, content: '', bytes: 0 }
  }
}

export function importPersona(
  { content, mode = 'replace' } = {},
  agentsPath = resolveAgentsPath(),
  backupsDir = resolvePersonaBackupsDir(),
  now = Date.now(),
) {
  if (mode !== 'replace' && mode !== 'append') {
    throw new Error(`Unsupported persona import mode: ${mode}`)
  }
  if (typeof content !== 'string') {
    throw new Error('Persona content must be a string')
  }

  const normalizedIncoming = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!normalizedIncoming.trim()) {
    throw new Error('Persona content must be non-empty')
  }

  const existingExists = Boolean(agentsPath && fs.existsSync(agentsPath))
  const existingDiskRaw = existingExists ? fs.readFileSync(agentsPath, 'utf8') : ''
  const existingNorm = existingDiskRaw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')

  let finalText
  if (mode === 'append' && existingNorm.trim().length > 0) {
    finalText = `${existingNorm.trimEnd()}\n\n${normalizedIncoming.replace(/^\n+/, '').trimEnd()}\n`
  } else {
    finalText = `${normalizedIncoming.replace(/^\n+/, '').trimEnd()}\n`
  }

  const finalBytes = Buffer.byteLength(finalText, 'utf8')
  if (finalBytes > MAX_PERSONA_BYTES) {
    throw new Error(`Persona content exceeds maximum ${MAX_PERSONA_BYTES} bytes (${finalBytes} bytes)`)
  }

  let backedUp = false
  let backupFile = null
  if (existingExists && existingDiskRaw.trim().length > 0 && backupsDir) {
    fs.mkdirSync(backupsDir, { recursive: true })
    let stampMs = Number.isFinite(now) ? now : Date.now()
    let candidate = formatBackupName(stampMs)
    while (fs.existsSync(path.join(backupsDir, candidate))) {
      stampMs += 1
      candidate = formatBackupName(stampMs)
    }
    atomicWriteText(path.join(backupsDir, candidate), existingDiskRaw)
    backedUp = true
    backupFile = candidate

    const allBackups = listBackupFiles(backupsDir)
    while (allBackups.length > MAX_PERSONA_BACKUPS) {
      const oldest = allBackups.shift()
      try {
        fs.unlinkSync(path.join(backupsDir, oldest))
      } catch {
        // ignore cleanup errors
      }
    }
  }

  atomicWriteText(agentsPath, finalText)

  return {
    ok: true,
    mode,
    backedUp,
    backupFile,
    ...getPersonaSummary(agentsPath, backupsDir),
  }
}

export function restoreLatestPersonaBackup(
  agentsPath = resolveAgentsPath(),
  backupsDir = resolvePersonaBackupsDir(),
  now = Date.now(),
) {
  void now
  const files = listBackupFiles(backupsDir)
  if (files.length === 0) {
    throw new Error('没有可恢复的历史人格备份')
  }
  const latestName = files[files.length - 1]
  const latestPath = path.join(backupsDir, latestName)
  const backupContent = fs.readFileSync(latestPath, 'utf8')
  atomicWriteText(agentsPath, backupContent)
  fs.unlinkSync(latestPath)

  return {
    ok: true,
    restoredFrom: latestName,
    ...getPersonaSummary(agentsPath, backupsDir),
  }
}
