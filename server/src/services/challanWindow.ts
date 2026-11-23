export type ChallanTrip = {
  id: number
  loaded_at: string | null
  planned_tolls?: PlannedToll[] | null
}

export const MAX_PLANNED_TOLLS = 10

export type PlannedToll = {
  name: string
  geocode: string | null
  at: string | null
}

export function listedTolls(planned: PlannedToll[] | null | undefined) {
  return (planned || [])
    .filter((toll) => toll.name.trim() || toll.geocode || toll.at)
    .slice(0, MAX_PLANNED_TOLLS)
}

export function parseLoadedAt(dateRaw: unknown, timeRaw: unknown) {
  const fromCell = splitDateTime(dateRaw)
  const date = fromCell?.date || parseSheetDate(dateRaw)
  if (!date) return null
  const time = parseSheetTime(timeRaw) || fromCell?.time || '00:00:00'
  return `${date} ${time}`
}

export function assignChallan<T extends ChallanTrip>(vehicles: T[], readTime: string | null) {
  if (!vehicles.length) return null
  const dated = vehicles
    .map((vehicle) => ({ vehicle, start: stamp(vehicle.loaded_at) }))
    .filter((item): item is { vehicle: T, start: number } => item.start != null)
    .sort((a, b) => a.start - b.start || a.vehicle.id - b.vehicle.id)
  if (!dated.length) return vehicles.length === 1 ? vehicles[0] : null
  const at = stamp(readTime)
  if (at == null) return null
  let picked: T | null = null
  for (const item of dated) {
    if (item.start <= at) picked = item.vehicle
    else break
  }
  return picked
}

export function parsePlannedTollTime(dateRaw: unknown, timeRaw: unknown, loadedAt: string | null) {
  const date = parseSheetDate(dateRaw)
  const time = parseSheetTime(timeRaw)
  if (!date || !time) return null
  let at = `${date} ${time}`
  const loaded = stamp(loadedAt)
  const planned = stamp(at)
  if (loaded != null && planned != null && planned < loaded) at = `${nextIsoDay(date)} ${time}`
  return at
}

export function assignTripReads<T extends ChallanTrip, R>(
  vehicles: T[],
  reads: { time: string | null, name: string | null, geocode?: string | null, record: R }[],
): Map<number, R[]> {
  const result = new Map<number, R[]>()
  for (const vehicle of vehicles) result.set(vehicle.id, [])
  const ordered = [...reads].sort((a, b) => (stamp(a.time) ?? Number.POSITIVE_INFINITY) - (stamp(b.time) ?? Number.POSITIVE_INFINITY))
  const dated = vehicles
    .map((vehicle) => ({ vehicle, start: stamp(vehicle.loaded_at) }))
    .filter((item): item is { vehicle: T, start: number } => item.start != null)
    .sort((a, b) => a.start - b.start || a.vehicle.id - b.vehicle.id)
  if (!dated.length) {
    if (vehicles.length === 1) result.set(vehicles[0].id, ordered.map((read) => read.record))
    return result
  }
  const used = new Set<number>()
  dated.forEach((item, index) => {
    const end = dated[index + 1]?.start ?? Number.POSITIVE_INFINITY
    const planned = listedTolls(item.vehicle.planned_tolls)
    const windowReads = ordered.filter((read, readIndex) => {
      if (used.has(readIndex)) return false
      const at = stamp(read.time)
      return at != null && at >= item.start && at < end
    })
    if (planned.length >= 2 && tollPassIsReverse(planned, windowReads)) {
      ordered.forEach((read, readIndex) => {
        if (used.has(readIndex)) return
        const at = stamp(read.time)
        if (at == null || at < item.start || at >= end) return
        used.add(readIndex)
      })
      result.set(item.vehicle.id, [])
      return
    }
    const mine: R[] = []
    if (!planned.length) {
      ordered.forEach((read, readIndex) => {
        if (used.has(readIndex)) return
        const at = stamp(read.time)
        if (at == null || at < item.start || at >= end) return
        used.add(readIndex)
        mine.push(read.record)
      })
    } else {
      let step = 0
      for (let readIndex = 0; readIndex < ordered.length && step < planned.length; readIndex += 1) {
        if (used.has(readIndex)) continue
        const read = ordered[readIndex]
        const at = stamp(read.time)
        if (at == null || at < item.start || at >= end) continue
        if (!tollSlotMatches(planned[step], read.name, read.geocode)) continue
        used.add(readIndex)
        mine.push(read.record)
        step += 1
      }
      if (step >= planned.length) {
        ordered.forEach((read, readIndex) => {
          if (used.has(readIndex)) return
          const at = stamp(read.time)
          if (at == null || at < item.start || at >= end) return
          used.add(readIndex)
        })
      }
    }
    result.set(item.vehicle.id, mine)
  })
  return result
}

export function matchReadsToPlanned<T extends { time: string | null, name: string | null, geocode?: string | null }>(
  planned: PlannedToll[] | null | undefined,
  reads: T[],
): T[] {
  const slots = listedTolls(planned)
  if (!slots.length) return []
  const ordered = [...reads].sort((a, b) => (stamp(a.time) ?? Number.POSITIVE_INFINITY) - (stamp(b.time) ?? Number.POSITIVE_INFINITY))
  if (tollPassIsReverse(slots, ordered)) return []
  const matched: T[] = []
  let step = 0
  for (const read of ordered) {
    if (step >= slots.length) break
    if (!tollSlotMatches(slots[step], read.name, read.geocode)) continue
    matched.push(read)
    step += 1
  }
  return matched
}

export function tollPassIsReverse(planned: PlannedToll[], reads: { time: string | null, name: string | null, geocode?: string | null }[]) {
  const named = listedTolls(planned).filter((toll) => toll.name.trim() || toll.geocode)
  if (named.length < 2) return false
  const ordered = [...reads].sort((a, b) => (stamp(a.time) ?? Number.POSITIVE_INFINITY) - (stamp(b.time) ?? Number.POSITIVE_INFINITY))
  const first = named.map(() => null as number | null)
  for (const read of ordered) {
    const at = stamp(read.time)
    if (at == null) continue
    named.forEach((toll, index) => {
      if (first[index] != null) return
      if (tollSlotMatches(toll, read.name, read.geocode)) first[index] = at
    })
  }
  for (let earlier = 0; earlier < named.length; earlier += 1) {
    for (let later = earlier + 1; later < named.length; later += 1) {
      if (first[earlier] != null && first[later] != null && first[later]! < first[earlier]!) return true
    }
  }
  return false
}

function tollSlotMatches(planned: PlannedToll, name: string | null | undefined, geocode: string | null | undefined) {
  const named = planned.name.trim()
  if (!named && !planned.geocode) return true
  if (planned.geocode && geoNear(planned.geocode, geocode)) return true
  if (named && plazaNamesMatch(named, name || '')) return true
  return false
}

function geoNear(expected: string | null | undefined, actual: string | null | undefined) {
  const left = parseCoord(expected)
  const right = parseCoord(actual)
  if (!left || !right) return false
  return distanceKm(left, right) <= 1.5
}

function parseCoord(value: string | null | undefined) {
  if (!value) return null
  const match = String(value).match(/(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)/)
  if (!match) return null
  const lat = Number(match[1])
  const lng = Number(match[2])
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null
  return { lat, lng }
}

function distanceKm(a: { lat: number, lng: number }, b: { lat: number, lng: number }) {
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLng = (b.lng - a.lng) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)))
}

export function plazaNamesMatch(expected: string, actual: string) {
  const left = plazaKey(expected)
  const right = plazaKey(actual)
  if (!left || !right) return false
  if (left === right) return true
  const shorter = left.length <= right.length ? left : right
  const longer = left.length <= right.length ? right : left
  return shorter.length >= 4 && longer.includes(shorter)
}

function plazaKey(name: string) {
  return name.toLowerCase().replace(/toll\s*plaza/g, '').replace(/[^a-z0-9]/g, '')
}

function nextIsoDay(iso: string) {
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return iso
  const at = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  at.setUTCDate(at.getUTCDate() + 1)
  return at.toISOString().slice(0, 10)
}

function pad2(value: number) {
  return String(value).padStart(2, '0')
}

function isoDate(year: number, month: number, day: number) {
  if (day < 1 || day > 31 || month < 1 || month > 12 || year < 1970 || year > 2100) return null
  return `${year}-${pad2(month)}-${pad2(day)}`
}

function isoTime(hour: number, minute: number, second = 0) {
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null
  return `${pad2(hour)}:${pad2(minute)}:${pad2(second)}`
}

function fromExcelSerial(serial: number) {
  if (!Number.isFinite(serial) || serial < 20000 || serial >= 80000) return null
  const whole = Math.floor(serial)
  const fraction = serial - whole
  // Excel's day 0 is 1899-12-30; 25569 days later is the Unix epoch.
  const utc = new Date(Date.UTC(1970, 0, 1) + Math.round((whole - 25569) * 86400000))
  if (!Number.isFinite(utc.getTime())) return null
  const date = isoDate(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate())
  if (!date) return null
  const totalSeconds = Math.round(fraction * 86400)
  const hour = Math.floor(totalSeconds / 3600) % 24
  const minute = Math.floor((totalSeconds % 3600) / 60)
  const second = totalSeconds % 60
  return { date, time: isoTime(hour, minute, second) || '00:00:00' }
}

function fromDateObject(value: Date) {
  if (!Number.isFinite(value.getTime())) return null
  const date = isoDate(value.getFullYear(), value.getMonth() + 1, value.getDate())
  if (!date) return null
  return {
    date,
    time: isoTime(value.getHours(), value.getMinutes(), value.getSeconds()) || '00:00:00',
  }
}

function splitDateTime(value: unknown): { date: string, time: string } | null {
  if (value instanceof Date) return fromDateObject(value)
  if (typeof value === 'number') return fromExcelSerial(value)
  const text = String(value ?? '').trim()
  if (!text) return null
  if (/^\d+(\.\d+)?$/.test(text)) return fromExcelSerial(Number(text))

  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/)
  if (iso) {
    const date = isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]))
    if (!date) return null
    if (iso[4] != null) {
      return { date, time: isoTime(Number(iso[4]), Number(iso[5]), Number(iso[6] || 0)) || '00:00:00' }
    }
    return { date, time: '00:00:00' }
  }

  const local = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?/)
  if (local) {
    let day = Number(local[1])
    let month = Number(local[2])
    let year = Number(local[3])
    if (year < 100) year += 2000
    if (month > 12 && day >= 1 && day <= 12) {
      const swapped = day
      day = month
      month = swapped
    }
    const date = isoDate(year, month, day)
    if (!date) return null
    if (local[4] != null) {
      let hour = Number(local[4])
      const minute = Number(local[5])
      const second = Number(local[6] || 0)
      const meridiem = local[7]?.toLowerCase()
      if (meridiem) {
        if (hour < 1 || hour > 12) return { date, time: '00:00:00' }
        if (meridiem === 'am') hour = hour === 12 ? 0 : hour
        if (meridiem === 'pm') hour = hour === 12 ? 12 : hour + 12
      }
      return { date, time: isoTime(hour, minute, second) || '00:00:00' }
    }
    return { date, time: '00:00:00' }
  }

  const named = text.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?/)
    || text.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?/)
  if (named) {
    const months: Record<string, number> = {
      jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
      may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
      sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
    }
    let day: number
    let monthName: string
    let year: number
    let hourRaw: string | undefined
    let minuteRaw: string | undefined
    let secondRaw: string | undefined
    let meridiemRaw: string | undefined
    if (/^\d/.test(named[1])) {
      day = Number(named[1])
      monthName = named[2]
      year = Number(named[3])
      hourRaw = named[4]
      minuteRaw = named[5]
      secondRaw = named[6]
      meridiemRaw = named[7]
    } else {
      monthName = named[1]
      day = Number(named[2])
      year = Number(named[3])
      hourRaw = named[4]
      minuteRaw = named[5]
      secondRaw = named[6]
      meridiemRaw = named[7]
    }
    if (year < 100) year += 2000
    const month = months[monthName.toLowerCase()]
    const date = month ? isoDate(year, month, day) : null
    if (!date) return null
    if (hourRaw != null) {
      let hour = Number(hourRaw)
      const minute = Number(minuteRaw)
      const second = Number(secondRaw || 0)
      const meridiem = meridiemRaw?.toLowerCase()
      if (meridiem) {
        if (hour < 1 || hour > 12) return { date, time: '00:00:00' }
        if (meridiem === 'am') hour = hour === 12 ? 0 : hour
        if (meridiem === 'pm') hour = hour === 12 ? 12 : hour + 12
      }
      return { date, time: isoTime(hour, minute, second) || '00:00:00' }
    }
    return { date, time: '00:00:00' }
  }

  return null
}

function parseSheetDate(value: unknown) {
  return splitDateTime(value)?.date || null
}

function parseSheetTime(value: unknown) {
  if (value instanceof Date) return fromDateObject(value)?.time || null
  if (typeof value === 'number') {
    if (value >= 0 && value < 1) return fromExcelSerial(25569 + value)?.time || null
    return fromExcelSerial(value)?.time || null
  }
  const text = String(value ?? '').trim()
  if (!text) return null
  if (/^\d+(\.\d+)?$/.test(text)) {
    const serial = Number(text)
    if (serial >= 0 && serial < 1) return fromExcelSerial(25569 + serial)?.time || null
    return fromExcelSerial(serial)?.time || null
  }
  const match = text.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$/)
  if (!match) return null
  let hour = Number(match[1])
  const minute = Number(match[2])
  const second = Number(match[3] || 0)
  const meridiem = match[4]?.toLowerCase()
  if (minute > 59 || second > 59) return null
  if (meridiem) {
    if (hour < 1 || hour > 12) return null
    if (meridiem === 'am') hour = hour === 12 ? 0 : hour
    if (meridiem === 'pm') hour = hour === 12 ? 12 : hour + 12
  } else if (hour > 23) {
    return null
  }
  return isoTime(hour, minute, second)
}

function stamp(value: string | null | undefined) {
  const text = String(value ?? '').trim()
  if (!text) return null
  const match = text.match(/(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)/)
  if (!match) return null
  const clock = match[2].length === 5 ? `${match[2]}:00` : match[2]
  const at = Date.parse(`${match[1]}T${clock}`)
  return Number.isFinite(at) ? at : null
}
