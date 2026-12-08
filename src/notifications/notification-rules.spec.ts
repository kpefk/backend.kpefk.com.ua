import { addDays, daysBetween, kyivNow, parseClock } from './kyiv-time'
import { DEFAULT_NOTIFICATION_PREFS } from './notification-categories'
import {
	isQuietHours,
	isRelevantEventDate,
	pushPriority,
	shouldSendPush
} from './notification-rules'

const prefs = DEFAULT_NOTIFICATION_PREFS
const TODAY = '2026-12-08'
const at = (hh: number, mm = 0) => ({
	date: TODAY,
	minutes: hh * 60 + mm
})

describe('kyiv-time', () => {
	it('kyivNow переводить UTC у київський час (зима, UTC+2)', () => {
		expect(kyivNow(new Date('2026-12-08T21:30:00Z'))).toEqual({
			date: '2026-12-08',
			minutes: 23 * 60 + 30
		})
		// 22:30 UTC — уже наступна доба в Києві.
		expect(kyivNow(new Date('2026-12-08T22:30:00Z')).date).toBe(
			'2026-12-09'
		)
	})

	it('parseClock / daysBetween / addDays', () => {
		expect(parseClock('07:05')).toBe(425)
		expect(parseClock('24:00')).toBeNull()
		expect(daysBetween('2026-12-31', '2027-01-02')).toBe(2)
		expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
	})
})

describe('notification-rules', () => {
	it('тихі години через північ 22:00–07:00', () => {
		expect(isQuietHours(prefs, 23 * 60)).toBe(true)
		expect(isQuietHours(prefs, 6 * 60 + 59)).toBe(true)
		expect(isQuietHours(prefs, 7 * 60)).toBe(false)
		expect(isQuietHours(prefs, 12 * 60)).toBe(false)
		expect(
			isQuietHours({ ...prefs, quietHoursEnabled: false }, 23 * 60)
		).toBe(false)
	})

	it('тихі години без переходу через північ', () => {
		const day = { ...prefs, quietFrom: '13:00', quietTo: '14:00' }
		expect(isQuietHours(day, 13 * 60 + 30)).toBe(true)
		expect(isQuietHours(day, 14 * 60)).toBe(false)
	})

	it('зміни в минулому не сповіщаються', () => {
		expect(isRelevantEventDate('2026-12-07', at(10))).toBe(false)
		expect(isRelevantEventDate(TODAY, at(10))).toBe(true)
	})

	it('push лише на 14 днів уперед', () => {
		const base = { type: 'SCHEDULE_CANCELLED' as const, prefs, now: at(12) }
		expect(shouldSendPush({ ...base, eventDate: addDays(TODAY, 14) })).toBe(
			true
		)
		expect(shouldSendPush({ ...base, eventDate: addDays(TODAY, 15) })).toBe(
			false
		)
	})

	it('тихі години: зміна на завтра — без push, на сьогодні — з push', () => {
		const base = {
			type: 'SCHEDULE_ROOM_CHANGE' as const,
			prefs,
			now: at(23)
		}
		expect(shouldSendPush({ ...base, eventDate: addDays(TODAY, 1) })).toBe(
			false
		)
		expect(shouldSendPush({ ...base, eventDate: TODAY })).toBe(true)
	})

	it('тихі години не стримують SUBSTITUTION_ASSIGNED і SECURITY', () => {
		expect(
			shouldSendPush({
				type: 'SUBSTITUTION_ASSIGNED',
				eventDate: addDays(TODAY, 1),
				prefs,
				now: at(23)
			})
		).toBe(true)
		expect(
			shouldSendPush({
				type: 'SECURITY',
				eventDate: null,
				prefs,
				now: at(2)
			})
		).toBe(true)
	})

	it('вимкнена категорія — без push; безпеку вимкнути не можна', () => {
		const off = { ...prefs, schedule: false }
		expect(
			shouldSendPush({
				type: 'SCHEDULE_CANCELLED',
				eventDate: TODAY,
				prefs: off,
				now: at(12)
			})
		).toBe(false)
		expect(
			shouldSendPush({
				type: 'SECURITY',
				eventDate: null,
				prefs: off,
				now: at(12)
			})
		).toBe(true)
	})

	it('пріоритет: сьогодні/завтра — high, далі — normal', () => {
		expect(pushPriority('SCHEDULE_MOVED', TODAY, at(9))).toBe('high')
		expect(pushPriority('SCHEDULE_MOVED', addDays(TODAY, 1), at(9))).toBe(
			'high'
		)
		expect(pushPriority('SCHEDULE_MOVED', addDays(TODAY, 2), at(9))).toBe(
			'normal'
		)
		expect(pushPriority('SCHEDULE_PUBLISHED', null, at(9))).toBe('normal')
		expect(pushPriority('SECURITY', null, at(9))).toBe('high')
	})
})
