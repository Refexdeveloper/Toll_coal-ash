import { Router } from 'express'
import multer from 'multer'
import { fail, okItem, okList } from '../utils/response.js'
import { countActivity, listActivity, logAction } from '../services/actionLog.js'
import { closeTripIssues, exportTripChecks, tripAudit } from '../services/audit.js'
import { can, hasPermission, requireAdmin } from '../middleware/auth.js'
import {
  createBatch,
  extractSheetRows,
  getBatch,
  exportBatchExcel,
  exportReadsByIds,
  rejectedRowsWorkbook,
  notCompletedTripsWorkbook,
  validateSheetUpload,
  getBatchDetail,
  getCombinedDetail,
  exportBatchesExcel,
  uploadedSheetFile,
  uploadedSheetsWorkbook,
  parseBatchIds,
  isBatchRunning,
  listBatches,
  normalizePlate,
  searchStoredReads,
  listEnteredVehicles,
  queueBatch,
  queueRetryFailed,
  runBatch,
  readFetchWindow,
} from '../services/fastag.js'

const router = Router()
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
})

function actorOf(req: { user?: { id: number, email: string | null } }) {
  return { id: req.user!.id, email: req.user!.email ?? null }
}

router.post('/reads/export', async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : []
  const file = await exportReadsByIds(ids, hasPermission(req.user?.permissions, 'admin'))
  if (!file) return fail(res, 'Select at least one toll record')
  await logAction({
    userId: req.user?.id,
    email: req.user?.email,
    actionType: 'export',
    itemType: 'fastag_reads',
    itemId: 'selected',
    note: `Exported ${file.count} selected toll records to ${file.filename}`,
  })
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`)
  return res.send(file.buffer)
})

router.get('/audit/export', async (req, res) => {
  try {
    const vehicle = String(req.query.vehicle || '')
    const focus = String(req.query.focus || '')
    const file = await exportTripChecks(vehicle, focus)
    await logAction({
      userId: req.user?.id,
      email: req.user?.email,
      actionType: 'export',
      itemType: 'trip_checks',
      itemId: vehicle || 'all',
      note: `Exported ${file.count} trip check rows to ${file.filename}`,
    })
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`)
    return res.send(file.buffer)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Trip check export failed'
    return fail(res, message, 500)
  }
})

router.post('/audit/export', async (req, res) => {
  try {
    const vehicle = String(req.body?.vehicle || '')
    const focus = String(req.body?.focus || '')
    const keys = Array.isArray(req.body?.keys) ? req.body.keys.map((key: unknown) => String(key)) : []
    const file = await exportTripChecks(vehicle, focus, keys)
    await logAction({
      userId: req.user?.id,
      email: req.user?.email,
      actionType: 'export',
      itemType: 'trip_checks',
      itemId: vehicle || 'all',
      note: `Exported ${file.count} selected trip check rows to ${file.filename}`,
    })
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`)
    return res.send(file.buffer)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Trip check export failed'
    return fail(res, message, 500)
  }
})

router.post('/audit/close', async (req, res) => {
  try {
    const keys = Array.isArray(req.body?.keys) ? req.body.keys.map((key: unknown) => String(key)) : []
    const count = await closeTripIssues(keys, req.user?.id ?? null)
    await logAction({
      userId: req.user?.id,
      email: req.user?.email,
      actionType: 'update',
      itemType: 'trip_checks',
      itemId: 'close',
      note: `Closed ${count} trip check issue${count === 1 ? '' : 's'}`,
    })
    return okItem(res, { closed: count })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not close the issue'
    return fail(res, message)
  }
})

router.get('/audit', async (req, res) => {
  try {
    const result = await tripAudit(String(req.query.vehicle || ''))
    return okItem(res, result)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Trip check failed'
    return fail(res, message, 500)
  }
})

router.get('/activity', can('activity'), async (req, res) => {
  const limit = Number(req.query.limit || 8)
  const offset = Number(req.query.offset || 0)
  const [rows, total] = await Promise.all([listActivity(limit, offset), countActivity()])
  return okList(res, rows, total)
})

router.post('/preview', upload.single('file'), async (req, res) => {
  const file = req.file
  if (!file) return fail(res, 'Choose an Excel or CSV file')
  const name = file.originalname || 'vehicles.xlsx'
  if (!/\.(xlsx|xls|csv)$/i.test(name)) return fail(res, 'Upload an .xlsx, .xls, or .csv file')
  try {
    const extracted = extractSheetRows(file.buffer)
    const fresh = await validateSheetUpload(name, extracted.rows)
    const duplicates = [...extracted.duplicates, ...fresh.duplicates]
    return okItem(res, {
      filename: name,
      total_rows: extracted.totalRows,
      valid_rows: fresh.rows.length,
      invalid_rows: extracted.errors.length,
      duplicate_rows: duplicates.length,
      rows: fresh.rows.slice(0, 25),
      errors: extracted.errors,
      duplicates,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not read the sheet'
    return fail(res, message)
  }
})

router.post('/rejected-export', async (req, res) => {
  const errors = Array.isArray(req.body?.errors) ? req.body.errors : []
  const duplicates = Array.isArray(req.body?.duplicates) ? req.body.duplicates : []
  const file = rejectedRowsWorkbook([...errors, ...duplicates])
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`)
  return res.send(file.buffer)
})

router.get('/batches', async (_req, res) => {
  const rows = await listBatches()
  return okList(res, rows)
})

router.post('/batches/combined', async (req, res) => {
  try {
    const ids = parseBatchIds(req.body?.ids)
    const detail = await getCombinedDetail(ids)
    if (!detail) return fail(res, 'Sheet not found', 404)
    return okItem(res, detail)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not open the selected sheets'
    return fail(res, message)
  }
})

router.post('/batches/export', async (req, res) => {
  try {
    const ids = parseBatchIds(req.body?.ids)
    const file = await exportBatchesExcel(ids, {
      q: String(req.query.q || req.body?.q || ''),
      project: String(req.query.project || req.body?.project || ''),
      projectText: String(req.query.projectText || req.body?.projectText || ''),
      challan: String(req.query.challan || req.body?.challan || ''),
      plaza: String(req.query.plaza || ''),
      from: String(req.query.from || req.body?.from || ''),
      to: String(req.query.to || req.body?.to || ''),
      fromTime: String(req.query.fromTime || req.body?.fromTime || ''),
      toTime: String(req.query.toTime || req.body?.toTime || ''),
      vehicles: String(req.query.vehicles || ''),
      heading: String(req.query.heading || ''),
      allCaptured: hasPermission(req.user?.permissions, 'admin') && String(req.query.allCaptured || req.body?.allCaptured || '') === '1',
    }, hasPermission(req.user?.permissions, 'admin'))
    if (!file) return fail(res, 'Sheet not found', 404)
    await logAction({
      userId: req.user?.id,
      email: req.user?.email,
      actionType: 'export',
      itemType: 'fastag_batch',
      itemId: ids.join(','),
      note: `Exported ${file.count} rows from ${file.sheets} sheets to ${file.filename}`,
    })
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`)
    return res.send(file.buffer)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Export failed'
    return fail(res, message)
  }
})

router.post('/batches/not-completed', requireAdmin, async (req, res) => {
  try {
    const ids = parseBatchIds(req.body?.ids)
    const file = await notCompletedTripsWorkbook(ids)
    await logAction({
      userId: req.user?.id,
      email: req.user?.email,
      actionType: 'export',
      itemType: 'fastag_batch',
      itemId: ids.join(','),
      note: `Exported ${file.count} error log row${file.count === 1 ? '' : 's'} to ${file.filename}`,
    })
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`)
    return res.send(file.buffer)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not download error logs'
    return fail(res, message)
  }
})

router.get('/entered', async (req, res) => {
  try {
    const rows = await listEnteredVehicles({
      vehicle: String(req.query.vehicle || req.query.q || ''),
      challan: String(req.query.challan || ''),
      project: String(req.query.project || ''),
      date: String(req.query.date || ''),
    })
    return okList(res, rows)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not list vehicles'
    return fail(res, message)
  }
})

router.get('/records', async (req, res) => {
  try {
    const result = await searchStoredReads(String(req.query.vehicle || ''))
    return okList(res, result.rows)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Search failed'
    return fail(res, message)
  }
})

function sendFile(res: import('express').Response, file: { filename: string, buffer: Buffer, type: string }) {
  res.setHeader('Content-Type', file.type)
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`)
  return res.send(file.buffer)
}

router.get('/batches/:id/file', async (req, res) => {
  const file = await uploadedSheetFile(Number(req.params.id))
  if (!file) return fail(res, 'Uploaded Excel not found', 404)
  await logAction({
    userId: req.user?.id,
    email: req.user?.email,
    actionType: 'export',
    itemType: 'fastag_batch',
    itemId: req.params.id,
    note: file.rebuilt ? `Downloaded saved rows for ${file.filename}` : `Downloaded uploaded file ${file.filename}`,
  })
  return sendFile(res, file)
})

router.post('/batches/files', async (req, res) => {
  try {
    const file = await uploadedSheetsWorkbook(Array.isArray(req.body?.ids) ? req.body.ids : [])
    if (!file) return fail(res, 'Select an uploaded Excel')
    await logAction({
      userId: req.user?.id,
      email: req.user?.email,
      actionType: 'export',
      itemType: 'fastag_batch',
      itemId: 'uploaded',
      note: `Downloaded ${'count' in file ? file.count : 1} uploaded sheet${'count' in file && file.count === 1 ? '' : 's'}`,
    })
    return sendFile(res, file)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not download the uploaded Excel'
    return fail(res, message)
  }
})

router.get('/batches/:id/export', async (req, res) => {
  const file = await exportBatchExcel(Number(req.params.id), {
    q: String(req.query.q || ''),
    project: String(req.query.project || ''),
    projectText: String(req.query.projectText || ''),
    challan: String(req.query.challan || ''),
    plaza: String(req.query.plaza || ''),
    from: String(req.query.from || ''),
    to: String(req.query.to || ''),
    fromTime: String(req.query.fromTime || ''),
    toTime: String(req.query.toTime || ''),
    vehicles: String(req.query.vehicles || ''),
    heading: String(req.query.heading || ''),
    allCaptured: hasPermission(req.user?.permissions, 'admin') && String(req.query.allCaptured || '') === '1',
  }, hasPermission(req.user?.permissions, 'admin'))
  if (!file) return fail(res, 'Sheet not found', 404)
  await logAction({
    userId: req.user?.id,
    email: req.user?.email,
    actionType: 'export',
    itemType: 'fastag_batch',
    itemId: req.params.id,
    note: file.filtered ? `Exported ${file.count} filtered rows to ${file.filename}` : `Exported ${file.filename}`,
  })
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`)
  return res.send(file.buffer)
})

router.get('/batches/:id', async (req, res) => {
  const detail = await getBatchDetail(Number(req.params.id))
  if (!detail) return fail(res, 'Sheet not found', 404)
  return okItem(res, detail)
})

router.post('/batches', upload.single('file'), async (req, res) => {
  const file = req.file
  if (!file) return fail(res, 'Choose an Excel or CSV file')
  const name = file.originalname || 'vehicles.xlsx'
  if (!/\.(xlsx|xls|csv)$/i.test(name)) {
    return fail(res, 'Upload an .xlsx, .xls, or .csv file')
  }
  try {
    const extracted = extractSheetRows(file.buffer)
    const fresh = await validateSheetUpload(name, extracted.rows)
    if (!fresh.rows.length) {
      if (fresh.duplicates.length) return fail(res, fresh.duplicates.map((item) => item.message))
      if (extracted.errors.length) return fail(res, extracted.errors.map((item) => item.message))
      return fail(res, 'No vehicle numbers found. Each row needs a vehicle number and a challan ID.')
    }
    const detail = await createBatch({
      filename: name,
      source: 'excel',
      uploadedBy: req.user?.id ?? null,
      rows: fresh.rows,
      file: file.buffer,
    })
    const canFetch = Boolean(String(process.env.FASTAG_ACCESS_TOKEN || '').trim())
    if (canFetch) await queueBatch(detail.batch.id, actorOf(req))
    const loaded = await getBatchDetail(detail.batch.id)
    await logAction({
      userId: req.user?.id,
      email: req.user?.email,
      actionType: 'upload',
      itemType: 'fastag_batch',
      itemId: detail.batch.id,
      note: `Uploaded ${name} with ${detail.batch.vehicle_count} vehicles. Skipped ${extracted.errors.length + fresh.duplicates.length} rows.`,
    })
    return okItem(res, { ...(loaded || detail), rejected: [...extracted.errors, ...fresh.duplicates] }, 201)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not read the sheet'
    return fail(res, message)
  }
})

router.post('/batches/:id/fetch', async (req, res) => {
  const id = Number(req.params.id)
  const batch = await getBatch(id)
  if (!batch) return fail(res, 'Sheet not found', 404)
  if (batch.status === 'running' && isBatchRunning(id)) {
    return fail(res, 'This sheet is already being fetched', 409)
  }
  if (!String(process.env.FASTAG_ACCESS_TOKEN || '').trim()) {
    return fail(res, 'FASTAG_ACCESS_TOKEN is not set on the server', 500)
  }
  const started = await queueBatch(id, actorOf(req))
  if (!started) return fail(res, 'This sheet is already being fetched', 409)
  const fresh = await getBatch(id)
  return okItem(res, { started: true, batch: fresh }, 202)
})

router.post('/batches/:id/retry-failed', async (req, res) => {
  const id = Number(req.params.id)
  const batch = await getBatch(id)
  if (!batch) return fail(res, 'Sheet not found', 404)
  if (batch.status === 'running' && isBatchRunning(id)) {
    return fail(res, 'This sheet is already being fetched', 409)
  }
  if (!String(process.env.FASTAG_ACCESS_TOKEN || '').trim()) {
    return fail(res, 'FASTAG_ACCESS_TOKEN is not set on the server', 500)
  }
  const count = await queueRetryFailed(id, actorOf(req))
  if (!count) return fail(res, 'No failed vehicles to re-run')
  const fresh = await getBatch(id)
  return okItem(res, { started: true, count, batch: fresh }, 202)
})

router.post('/lookup', async (req, res) => {
  const plate = normalizePlate(req.body?.vehicleRegNo ?? req.body?.vehicle ?? '')
  if (!plate) return fail(res, 'Enter a vehicle number like CG13BF6032')
  const projectName = String(req.body?.projectName ?? req.body?.project_name ?? '').trim()
  const challanId = String(req.body?.challanId ?? req.body?.challan_id ?? '').trim()
  if (!projectName) return fail(res, 'Enter a project name')
  if (!challanId) return fail(res, 'Enter a challan ID')
  const tripId = String(req.body?.tripId ?? req.body?.trip_id ?? '').trim() || null
  if (!String(process.env.FASTAG_ACCESS_TOKEN || '').trim()) {
    return fail(res, 'FASTAG_ACCESS_TOKEN is not set on the server', 500)
  }
  let window
  try {
    window = readFetchWindow(req.body?.fromDate, req.body?.toDate)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Enter a valid date range'
    return fail(res, message)
  }
  try {
    const detail = await createBatch({
      filename: plate,
      source: 'manual',
      uploadedBy: req.user?.id ?? null,
      rows: [{
        vehicle_reg_no: plate,
        project_name: projectName,
        challan_id: challanId,
        trip_id: tripId,
        from_location: String(req.body?.fromLocation ?? req.body?.from_location ?? '').trim() || null,
        to_location: String(req.body?.toLocation ?? req.body?.to_location ?? '').trim() || null,
      }],
    })
    await runBatch(detail.batch.id, actorOf(req), window)
    const range = [window.from, window.to].filter(Boolean).join(' to ')
    await logAction({
      userId: req.user?.id,
      email: req.user?.email,
      actionType: 'lookup',
      itemType: 'vehicle',
      itemId: plate,
      note: range ? `Single lookup for ${plate} from ${range}` : `Single lookup for ${plate}`,
    })
    const done = await getBatchDetail(detail.batch.id)
    return okItem(res, done)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Lookup failed'
    return fail(res, message, 500)
  }
})

export default router
