import {
	inReminderTick,
	semesterAttendance
} from './notification-reminders.service'

describe('нагадування', () => {
	it('час нагадування потрапляє рівно в один 15-хвилинний тік', () => {
		const at1800 = 18 * 60
		expect(inReminderTick(at1800, 18 * 60)).toBe(true)
		// Cron міг спрацювати із запізненням — тік той самий.
		expect(inReminderTick(at1800, 18 * 60 + 2)).toBe(true)
		expect(inReminderTick(at1800, 18 * 60 + 15)).toBe(false)
		expect(inReminderTick(18 * 60 + 7, 18 * 60 + 15)).toBe(true)
		expect(inReminderTick(18 * 60 + 7, 18 * 60)).toBe(false)
	})

	it('відвідуваність семестру: PRESENT + LATE від усіх занять', () => {
		expect(
			semesterAttendance([
				{ totalLessons: 10, attended: 6, late: 1 },
				{ totalLessons: 10, attended: 7, late: 0 }
			])
		).toEqual({ total: 20, percent: 70 })
		expect(semesterAttendance([])).toEqual({ total: 0, percent: 100 })
	})
})
