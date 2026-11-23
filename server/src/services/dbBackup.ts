import type { Response } from 'express'
import { getPool } from '../db/index.js'

export type BackupMode = 'data' | 'full'

function stampParts() {
  const at = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const file = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`
  return file
}

function sqlString(value: unknown): string {
  if (value == null) return 'NULL'
  if (Buffer.isBuffer(value)) {
    if (!value.length) return "''"
    return `0x${value.toString('hex')}`
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'NULL'
    return String(value)
  }
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'boolean') return value ? '1' : '0'
  if (value instanceof Date) {
    const pad = (n: number) => String(n).padStart(2, '0')
    return `'${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())} ${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}'`
  }
  const text = String(value)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\x00/g, '\\0')
    .replace(/\x1a/g, '\\Z')
  return `'${text}'`
}

async function listTables() {
  const [rows] = await getPool().query(
    `SELECT TABLE_NAME AS name
     FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_TYPE = 'BASE TABLE'
     ORDER BY TABLE_NAME`,
  ) as [{ name: string }[], unknown]
  return rows.map((row) => String(row.name))
}

async function createStatement(table: string) {
  const [rows] = await getPool().query(`SHOW CREATE TABLE \`${table.replace(/`/g, '')}\``) as [Record<string, string>[], unknown]
  const row = rows[0] || {}
  return row['Create Table'] || row['Create View'] || ''
}

export function backupFilename(mode: BackupMode) {
  const kind = mode === 'full' ? 'full' : 'data'
  return `backup-${kind}-${stampParts()}.sql`
}

export async function writeDatabaseBackup(res: Response, mode: BackupMode) {
  const database = process.env.DB_NAME || 'toll'
  const tables = await listTables()
  const write = (chunk: string) => {
    res.write(chunk)
  }

  write(`-- Refex Toll backup\n`)
  write(`-- Generated at ${new Date().toISOString()}\n`)
  write(`-- Mode: ${mode === 'full' ? 'schema + data' : 'data only'}\n`)
  write(`-- Database: ${database}\n`)
  write(`-- Tables: ${tables.length}\n\n`)
  write(`SET NAMES utf8mb4;\n`)
  write(`SET FOREIGN_KEY_CHECKS = 0;\n`)
  write(`SET UNIQUE_CHECKS = 0;\n`)
  write(`SET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';\n\n`)

  if (mode === 'full') {
    write(`CREATE DATABASE IF NOT EXISTS \`${database.replace(/`/g, '')}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;\n`)
    write(`USE \`${database.replace(/`/g, '')}\`;\n\n`)
  }

  for (const table of tables) {
    const safe = table.replace(/`/g, '')
    write(`-- ----------------------------\n`)
    write(`-- Table \`${safe}\`\n`)
    write(`-- ----------------------------\n`)

    if (mode === 'full') {
      write(`DROP TABLE IF EXISTS \`${safe}\`;\n`)
      const create = await createStatement(safe)
      if (create) write(`${create};\n\n`)
    }

    const [columns] = await getPool().query(`SHOW COLUMNS FROM \`${safe}\``) as [{ Field: string }[], unknown]
    const fields = columns.map((column) => `\`${String(column.Field).replace(/`/g, '')}\``)
    if (!fields.length) {
      write(`\n`)
      continue
    }

    const batchSize = 200
    let offset = 0
    let wroteData = false
    for (;;) {
      const [rows] = await getPool().query(
        `SELECT * FROM \`${safe}\` LIMIT ${batchSize} OFFSET ${offset}`,
      ) as [Record<string, unknown>[], unknown]
      if (!rows.length) break
      wroteData = true
      const values = rows.map((row) => `(${fields.map((field) => {
        const key = field.slice(1, -1)
        return sqlString(row[key])
      }).join(', ')})`).join(',\n')
      write(`INSERT INTO \`${safe}\` (${fields.join(', ')}) VALUES\n${values};\n`)
      offset += rows.length
      if (rows.length < batchSize) break
    }
    if (!wroteData) write(`-- (no rows)\n`)
    write(`\n`)
  }

  write(`SET FOREIGN_KEY_CHECKS = 1;\n`)
  write(`SET UNIQUE_CHECKS = 1;\n`)
  write(`-- End of backup\n`)
  res.end()
  return { tables: tables.length, mode, database }
}
