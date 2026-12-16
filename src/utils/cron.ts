type CronFieldKind = 'plain' | 'month' | 'dow'

const MONTH_ALIASES: Record<string, number> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
}

const DOW_ALIASES: Record<string, number> = {
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
}

const parseCronToken = (
  token: string,
  min: number,
  max: number,
  kind: CronFieldKind,
): number | null => {
  if (/^\d+$/.test(token)) {
    const value = Number(token)
    return value >= min && value <= max ? value : null
  }
  const upper = token.toUpperCase()
  if (kind === 'month' && upper in MONTH_ALIASES) {
    return MONTH_ALIASES[upper]
  }
  if (kind === 'dow' && upper in DOW_ALIASES) {
    return DOW_ALIASES[upper]
  }
  return null
}

const isValidCronField = (
  field: string,
  min: number,
  max: number,
  kind: CronFieldKind,
): boolean => {
  const parts = field.split(',')
  for (const part of parts) {
    if (!part) return false
    const slashParts = part.split('/')
    if (slashParts.length > 2) return false

    const [rangePart, stepPart] = slashParts
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart)) return false
      const step = Number(stepPart)
      if (step <= 0 || step > Math.max(max, 1)) return false
    }

    if (rangePart === '*') {
      continue
    }

    if (rangePart.includes('-')) {
      const bounds = rangePart.split('-')
      if (bounds.length !== 2) return false
      const start = parseCronToken(bounds[0], min, max, kind)
      const end = parseCronToken(bounds[1], min, max, kind)
      if (start === null || end === null || start > end) return false
    } else if (parseCronToken(rangePart, min, max, kind) === null) {
      return false
    }
  }
  return true
}

/**
 * Validates standard 5-field or 6-field (seconds-prefixed) Cron expressions
 * accepted by Sub-Store's Node `cron` scheduler. Empty strings are allowed
 * (disabling the scheduled task).
 */
export const isValidSubStoreCron = (expression: string): boolean => {
  const trimmed = expression.trim()
  if (!trimmed) return true

  const fields = trimmed.split(/\s+/)
  const specs: readonly [number, number, CronFieldKind][] =
    fields.length === 5
      ? [
          [0, 59, 'plain'],
          [0, 23, 'plain'],
          [1, 31, 'plain'],
          [1, 12, 'month'],
          [0, 7, 'dow'],
        ]
      : fields.length === 6
        ? [
            [0, 59, 'plain'],
            [0, 59, 'plain'],
            [0, 23, 'plain'],
            [1, 31, 'plain'],
            [1, 12, 'month'],
            [0, 7, 'dow'],
          ]
        : []

  if (specs.length === 0) return false
  return fields.every((field, index) => {
    const [min, max, kind] = specs[index]
    return isValidCronField(field, min, max, kind)
  })
}
