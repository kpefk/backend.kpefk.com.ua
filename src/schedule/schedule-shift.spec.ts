import {
	BELL_TIMES,
	BELL_TIMES_SHIFT_2,
	bellForSlot,
	bellsForShift,
	HOMEROOM_BELL,
	HOMEROOM_BELL_SHIFT_2,
	toShift
} from './schedule.constants'
import {
	buildConflictIndex,
	detectConflicts,
	type EntryRow
} from './schedule.helpers'

/**
 * Фаза 6 — дві зміни. Дзвінки 2-ї зміни починаються після завершення 1-ї,
 * тож пари різних змін не перетинаються в часі: та сама аудиторія й той самий
 * викладач «на 2-й парі» в різних змінах не конфліктують.
 */

function entry(
	o: Partial<{
		id: string
		scheduleId: string
		teacherId: string | null
		classroomId: string | null
		slotNumber: number
	}> = {}
): EntryRow & { scheduleId: string } {
	return {
		id: o.id ?? 'e1',
		scheduleId: o.scheduleId ?? 's1',
		dayOfWeek: 1,
		slotNumber: o.slotNumber ?? 1,
		weekParity: 'EVERY',
		lessonType: 'LECTURE',
		subgroupNumber: null,
		curriculumComponentTermId: 'ct1',
		teacherId: o.teacherId ?? null,
		classroomId: o.classroomId ?? null,
		onlineUrl: null,
		isLocked: false,
		teacher: null,
		classroom: null,
		curriculumComponentTerm: {
			component: { code: 'ОК1', name: 'Математика' }
		},
		substitutions: [],
		createdAt: new Date('2026-01-01T00:00:00Z'),
		updatedAt: new Date('2026-01-01T00:00:00Z')
	} as unknown as EntryRow & { scheduleId: string }
}

describe('дзвінки за змінами', () => {
	it('обидві зміни мають по 4 пари', () => {
		expect(bellsForShift(1)).toHaveLength(4)
		expect(bellsForShift(2)).toHaveLength(4)
	})

	it('2-га зміна починається після завершення 1-ї', () => {
		const lastOfFirst = BELL_TIMES[BELL_TIMES.length - 1].end
		expect(BELL_TIMES_SHIFT_2[0].start > lastOfFirst).toBe(true)
	})

	it('пари двох змін не перетинаються в часі', () => {
		for (const first of BELL_TIMES) {
			for (const second of BELL_TIMES_SHIFT_2) {
				// Інтервали не перекриваються: другий починається після першого.
				expect(second.start >= first.end).toBe(true)
			}
		}
	})

	it('bellsForShift(2) віддає дзвінки 2-ї зміни', () => {
		expect(bellsForShift(2)).toBe(BELL_TIMES_SHIFT_2)
		expect(bellsForShift(1)).toBe(BELL_TIMES)
	})

	it('невідома зміна трактується як 1-ша', () => {
		expect(toShift(null)).toBe(1)
		expect(toShift(undefined)).toBe(1)
		expect(toShift(0)).toBe(1)
		expect(toShift(7)).toBe(1)
		expect(toShift(2)).toBe(2)
	})

	it('bellForSlot повертає виховну годину для 5-го слота', () => {
		expect(bellForSlot(1, 5)).toEqual(HOMEROOM_BELL)
		expect(bellForSlot(2, 5)).toEqual(HOMEROOM_BELL_SHIFT_2)
	})

	it('bellForSlot повертає null для неіснуючого слота', () => {
		expect(bellForSlot(1, 9)).toBeNull()
	})

	it('той самий номер пари в різних змінах — різний час', () => {
		expect(bellForSlot(1, 2)?.start).not.toBe(bellForSlot(2, 2)?.start)
	})
})

describe('конфлікти між змінами (Фаза 6)', () => {
	const shifts = (own: number, other: number) =>
		new Map([
			['s1', own],
			['s2', other]
		])

	it('той самий викладач у різних змінах — НЕ конфлікт', () => {
		const a = entry({ id: 'a', scheduleId: 's1', teacherId: 't1' })
		const b = entry({ id: 'b', scheduleId: 's2', teacherId: 't1' })
		const index = buildConflictIndex([a, b], shifts(1, 2))

		expect(detectConflicts(a, 's1', index)).toEqual([])
	})

	it('той самий викладач в одній зміні — конфлікт', () => {
		const a = entry({ id: 'a', scheduleId: 's1', teacherId: 't1' })
		const b = entry({ id: 'b', scheduleId: 's2', teacherId: 't1' })
		const index = buildConflictIndex([a, b], shifts(1, 1))

		expect(detectConflicts(a, 's1', index).map(c => c.kind)).toEqual([
			'TEACHER_BUSY'
		])
	})

	it('та сама аудиторія в різних змінах — НЕ конфлікт', () => {
		const a = entry({ id: 'a', scheduleId: 's1', classroomId: 'c1' })
		const b = entry({ id: 'b', scheduleId: 's2', classroomId: 'c1' })
		const index = buildConflictIndex([a, b], shifts(1, 2))

		expect(detectConflicts(a, 's1', index)).toEqual([])
	})

	it('та сама аудиторія в одній зміні — конфлікт', () => {
		const a = entry({ id: 'a', scheduleId: 's1', classroomId: 'c1' })
		const b = entry({ id: 'b', scheduleId: 's2', classroomId: 'c1' })
		const index = buildConflictIndex([a, b], shifts(1, 1))

		expect(detectConflicts(a, 's1', index).map(c => c.kind)).toEqual([
			'CLASSROOM_BUSY'
		])
	})

	it('накладання в МЕЖАХ групи зміна не рятує (це той самий розклад)', () => {
		const a = entry({ id: 'a', scheduleId: 's1' })
		const b = entry({ id: 'b', scheduleId: 's1' })
		const index = buildConflictIndex([a, b], shifts(2, 2))

		expect(detectConflicts(a, 's1', index).map(c => c.kind)).toEqual([
			'GROUP_OVERLAP'
		])
	})

	it('без мапи змін усі розклади вважаються 1-ю зміною', () => {
		// Зворотна сумісність: індекс без змін поводиться як до Фази 6.
		const a = entry({ id: 'a', scheduleId: 's1', teacherId: 't1' })
		const b = entry({ id: 'b', scheduleId: 's2', teacherId: 't1' })
		const index = buildConflictIndex([a, b])

		expect(detectConflicts(a, 's1', index).map(c => c.kind)).toEqual([
			'TEACHER_BUSY'
		])
	})
})
