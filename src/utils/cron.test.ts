import { describe, expect, it } from 'vitest'

import { isValidSubStoreCron } from './cron'

describe('isValidSubStoreCron', () => {
  it('accepts empty expressions and valid 5-field or 6-field crons', () => {
    expect(isValidSubStoreCron('')).toBe(true)
    expect(isValidSubStoreCron('   ')).toBe(true)
    expect(isValidSubStoreCron('0 */6 * * *')).toBe(true)
    expect(isValidSubStoreCron('30 3 * * 1-5')).toBe(true)
    expect(isValidSubStoreCron('0 0 */12 * * *')).toBe(true)
    expect(isValidSubStoreCron('0 15 10 * JAN-DEC MON,WED,FRI')).toBe(true)
  })

  it('rejects malformed or out-of-range cron expressions', () => {
    expect(isValidSubStoreCron('* * *')).toBe(false)
    expect(isValidSubStoreCron('60 * * * *')).toBe(false)
    expect(isValidSubStoreCron('0 24 * * *')).toBe(false)
    expect(isValidSubStoreCron('*/0 * * * *')).toBe(false)
    expect(isValidSubStoreCron('5-2 * * * *')).toBe(false)
    expect(isValidSubStoreCron('invalid cron expression here now')).toBe(false)
  })
})
