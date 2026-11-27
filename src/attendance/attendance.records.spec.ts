import { AttendanceStatus } from '@prisma/client'

import { isAbsence, resolveMadeUpAt } from './attendance.records'

describe('attendance.records', () => {
	const now = new Date('2026-11-27T10:00:00Z')
	const earlier = new Date('2026-11-20T10:00:00Z')

	it('відсутністю вважаються ABSENT і EXCUSED', () => {
		expect(isAbsence(AttendanceStatus.ABSENT)).toBe(true)
		expect(isAbsence(AttendanceStatus.EXCUSED)).toBe(true)
		expect(isAbsence(AttendanceStatus.PRESENT)).toBe(false)
		expect(isAbsence(AttendanceStatus.LATE)).toBe(false)
	})

	it('присутність скидає відпрацювання', () => {
		expect(
			resolveMadeUpAt(AttendanceStatus.PRESENT, true, earlier, now)
		).toBeNull()
		expect(
			resolveMadeUpAt(AttendanceStatus.LATE, undefined, earlier, now)
		).toBeNull()
	})

	it('не передане madeUp зберігає попереднє значення', () => {
		expect(
			resolveMadeUpAt(AttendanceStatus.ABSENT, undefined, earlier, now)
		).toBe(earlier)
		expect(
			resolveMadeUpAt(AttendanceStatus.ABSENT, undefined, null, now)
		).toBeNull()
	})

	it('true ставить поточну дату лише вперше, false скидає', () => {
		expect(resolveMadeUpAt(AttendanceStatus.EXCUSED, true, null, now)).toBe(
			now
		)
		expect(
			resolveMadeUpAt(AttendanceStatus.ABSENT, true, earlier, now)
		).toBe(earlier)
		expect(
			resolveMadeUpAt(AttendanceStatus.ABSENT, false, earlier, now)
		).toBeNull()
	})
})
