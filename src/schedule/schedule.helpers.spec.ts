import { ClassroomType } from '@prisma/client'

import {
	buildConflictIndex,
	type EntryRow,
	mapEntry,
	resolveSemesterForTerm
} from './schedule.helpers'

/**
 * Юніт-тести колізій `mapEntry` під критерії приймання ТЗ §8:
 *  - §3.7 місткість аудиторії vs розмір групи;
 *  - §3.7 тип аудиторії vs вид заняття;
 *  - §3.4 ліміт пар на день (5-та пара денної форми → конфлікт).
 *
 * Плюс еквівалентність двох джерел конфліктів (сирий масив vs PeriodConflictIndex)
 * і резолв наскрізного семестру за позицією в навчальному році.
 */

type Overrides = Partial<{
	id: string
	scheduleId: string
	dayOfWeek: number
	slotNumber: number
	weekParity: EntryRow['weekParity']
	lessonType: EntryRow['lessonType']
	subgroupNumber: number | null
	classroom: EntryRow['classroom']
	teacherId: string | null
	classroomId: string | null
}>

function entry(o: Overrides = {}): EntryRow & { scheduleId: string } {
	return {
		id: o.id ?? 'e1',
		scheduleId: o.scheduleId ?? 's1',
		dayOfWeek: o.dayOfWeek ?? 1,
		slotNumber: o.slotNumber ?? 1,
		weekParity: o.weekParity ?? 'EVERY',
		lessonType: o.lessonType ?? 'LECTURE',
		subgroupNumber: o.subgroupNumber ?? null,
		curriculumComponentTermId: 'ct1',
		teacherId: o.teacherId ?? null,
		classroomId: o.classroomId ?? null,
		onlineUrl: null,
		teacher: null,
		classroom: o.classroom ?? null,
		curriculumComponentTerm: {
			component: { code: 'ОК1', name: 'Математика' }
		},
		substitutions: [],
		createdAt: new Date('2026-01-01T00:00:00Z'),
		updatedAt: new Date('2026-01-01T00:00:00Z')
	} as unknown as EntryRow & { scheduleId: string }
}

function classroom(
	capacity: number | null,
	type: ClassroomType | null
): EntryRow['classroom'] {
	return {
		id: 'c1',
		number: '101',
		name: 'Ауд',
		capacity,
		type
	}
}

describe('mapEntry — колізії (ТЗ §3.7, §3.4)', () => {
	describe('§3.7 місткість аудиторії', () => {
		it('конфлікт, коли місткість < розмір групи (вся група)', () => {
			const e = entry({
				classroom: classroom(20, null),
				classroomId: 'c1'
			})
			const dto = mapEntry(e, 's1', [e], { groupSize: 30 })
			expect(dto.conflicts.some(c => c.includes('Місткість'))).toBe(true)
		})

		it('без конфлікту, коли місткість ≥ розмір групи', () => {
			const e = entry({
				classroom: classroom(30, null),
				classroomId: 'c1'
			})
			const dto = mapEntry(e, 's1', [e], { groupSize: 30 })
			expect(dto.conflicts.some(c => c.includes('Місткість'))).toBe(false)
		})

		it('не перевіряє місткість для підгрупового заняття', () => {
			const e = entry({
				classroom: classroom(20, null),
				classroomId: 'c1',
				subgroupNumber: 1
			})
			const dto = mapEntry(e, 's1', [e], { groupSize: 30 })
			expect(dto.conflicts.some(c => c.includes('Місткість'))).toBe(false)
		})
	})

	describe('§3.7 тип аудиторії vs вид заняття', () => {
		it('конфлікт: лабораторна у лекційній аудиторії', () => {
			const e = entry({
				lessonType: 'LAB',
				classroom: classroom(null, ClassroomType.LECTURE),
				classroomId: 'c1'
			})
			const dto = mapEntry(e, 's1', [e], {})
			expect(dto.conflicts.some(c => c.includes('Тип аудиторії'))).toBe(
				true
			)
		})

		it('без конфлікту: лабораторна у лабораторній аудиторії', () => {
			const e = entry({
				lessonType: 'LAB',
				classroom: classroom(null, ClassroomType.LAB),
				classroomId: 'c1'
			})
			const dto = mapEntry(e, 's1', [e], {})
			expect(dto.conflicts.some(c => c.includes('Тип аудиторії'))).toBe(
				false
			)
		})

		it('без обмежень типу для консультації (allowed=[])', () => {
			const e = entry({
				lessonType: 'CONSULTATION',
				classroom: classroom(null, ClassroomType.LAB),
				classroomId: 'c1'
			})
			const dto = mapEntry(e, 's1', [e], {})
			expect(dto.conflicts.some(c => c.includes('Тип аудиторії'))).toBe(
				false
			)
		})
	})

	describe('§3.4 ліміт пар на день (денна форма)', () => {
		// Група має 5 пар у понеділок (слоти 1..5), ліміт денної форми = 4.
		const day = [1, 2, 3, 4, 5].map(slot =>
			entry({ id: `e${slot}`, slotNumber: slot, dayOfWeek: 1 })
		)

		it('5-та пара денної форми → конфлікт перевищення ліміту', () => {
			const fifth = day[4]
			const dto = mapEntry(fifth, 's1', day, { maxPairsPerDay: 4 })
			expect(
				dto.conflicts.some(c => c.includes('ліміт пар на день'))
			).toBe(true)
		})

		it('перші 4 пари — без конфлікту ліміту', () => {
			for (const e of day.slice(0, 4)) {
				const dto = mapEntry(e, 's1', day, { maxPairsPerDay: 4 })
				expect(
					dto.conflicts.some(c => c.includes('ліміт пар на день'))
				).toBe(false)
			}
		})

		it('без ліміту (maxPairsPerDay undefined) — конфлікту немає навіть на 5-й парі', () => {
			const dto = mapEntry(day[4], 's1', day, {})
			expect(
				dto.conflicts.some(c => c.includes('ліміт пар на день'))
			).toBe(false)
		})
	})
})

describe('PeriodConflictIndex — еквівалентність сирому масиву', () => {
	/** Обидва джерела конфліктів мають давати ідентичний результат. */
	function bothSources(
		row: EntryRow & { scheduleId: string },
		period: (EntryRow & { scheduleId: string })[],
		ctx: Parameters<typeof mapEntry>[3] = {}
	): { fromArray: string[]; fromIndex: string[] } {
		return {
			fromArray: mapEntry(row, 's1', period, ctx).conflicts,
			fromIndex: mapEntry(row, 's1', buildConflictIndex(period), ctx)
				.conflicts
		}
	}

	it('конфлікт викладача', () => {
		const a = entry({ id: 'a', teacherId: 't1' })
		const b = entry({ id: 'b', scheduleId: 's2', teacherId: 't1' })
		const { fromArray, fromIndex } = bothSources(a, [a, b])
		expect(fromArray).toEqual(fromIndex)
		expect(fromIndex.some(c => c.includes('Викладач зайнятий'))).toBe(true)
	})

	it('конфлікт аудиторії', () => {
		const a = entry({ id: 'a', classroomId: 'c1' })
		const b = entry({ id: 'b', scheduleId: 's2', classroomId: 'c1' })
		const { fromArray, fromIndex } = bothSources(a, [a, b])
		expect(fromArray).toEqual(fromIndex)
		expect(fromIndex.some(c => c.includes('Аудиторія зайнята'))).toBe(true)
	})

	it('накладання в межах однієї групи', () => {
		const a = entry({ id: 'a' })
		const b = entry({ id: 'b' })
		const { fromArray, fromIndex } = bothSources(a, [a, b])
		expect(fromArray).toEqual(fromIndex)
		expect(fromIndex).toContain('Накладання занять у групі')
	})

	it('паралельні підгрупи — не конфлікт', () => {
		const a = entry({ id: 'a', subgroupNumber: 1 })
		const b = entry({ id: 'b', subgroupNumber: 2 })
		const { fromArray, fromIndex } = bothSources(a, [a, b])
		expect(fromArray).toEqual(fromIndex)
		expect(fromIndex).not.toContain('Накладання занять у групі')
	})

	it('EVERY перетинається з ODD', () => {
		const a = entry({ id: 'a', weekParity: 'EVERY', teacherId: 't1' })
		const b = entry({
			id: 'b',
			scheduleId: 's2',
			weekParity: 'ODD',
			teacherId: 't1'
		})
		const { fromArray, fromIndex } = bothSources(a, [a, b])
		expect(fromArray).toEqual(fromIndex)
		expect(fromIndex.some(c => c.includes('Викладач зайнятий'))).toBe(true)
	})

	it('ODD і EVEN не перетинаються', () => {
		const a = entry({ id: 'a', weekParity: 'ODD', teacherId: 't1' })
		const b = entry({
			id: 'b',
			scheduleId: 's2',
			weekParity: 'EVEN',
			teacherId: 't1'
		})
		const { fromArray, fromIndex } = bothSources(a, [a, b])
		expect(fromArray).toEqual(fromIndex)
		expect(fromIndex).toEqual([])
	})

	it('EVERY vs EVERY не подвоює конфлікт через два тижневі бакети', () => {
		const a = entry({ id: 'a', weekParity: 'EVERY', teacherId: 't1' })
		const b = entry({
			id: 'b',
			scheduleId: 's2',
			weekParity: 'EVERY',
			teacherId: 't1'
		})
		// mapEntry дедуплікує рядки конфліктів, тому перевіряємо сирий перебір:
		// індекс не має віддати `b` двічі (він лежить і в ODD-, і в EVEN-бакеті).
		const index = buildConflictIndex([a, b])
		expect(index.overlapping(a).map(e => e.id)).toEqual(['b'])
	})

	it('ліміт пар на день рахується однаково з обох джерел', () => {
		const day = [1, 2, 3, 4, 5].map(slot =>
			entry({ id: `e${slot}`, slotNumber: slot, dayOfWeek: 1 })
		)
		const { fromArray, fromIndex } = bothSources(day[4], day, {
			maxPairsPerDay: 4
		})
		expect(fromArray).toEqual(fromIndex)
		expect(fromIndex.some(c => c.includes('ліміт пар на день'))).toBe(true)
	})

	it('заняття іншого дня не потрапляє в ліміт пар', () => {
		const monday = entry({ id: 'a', dayOfWeek: 1, slotNumber: 1 })
		const tuesday = [2, 3, 4, 5].map(slot =>
			entry({ id: `t${slot}`, dayOfWeek: 2, slotNumber: slot })
		)
		const dto = mapEntry(
			monday,
			's1',
			buildConflictIndex([monday, ...tuesday]),
			{ maxPairsPerDay: 4 }
		)
		expect(dto.conflicts.some(c => c.includes('ліміт пар на день'))).toBe(
			false
		)
	})
})

describe('resolveSemesterForTerm — наскрізний семестр за позицією в році', () => {
	it('[1,2]: осінь → 1, весна → 2', () => {
		expect(resolveSemesterForTerm([1, 2], 1)).toBe(1)
		expect(resolveSemesterForTerm([1, 2], 2)).toBe(2)
	})

	it('[3,4]: осінь → 3, весна → 4', () => {
		expect(resolveSemesterForTerm([3, 4], 1)).toBe(3)
		expect(resolveSemesterForTerm([3, 4], 2)).toBe(4)
	})

	it('порядок у масиві не впливає на результат', () => {
		expect(resolveSemesterForTerm([4, 3], 1)).toBe(3)
		expect(resolveSemesterForTerm([4, 3], 2)).toBe(4)
	})

	it('лише непарний семестр → для весни null', () => {
		expect(resolveSemesterForTerm([5], 1)).toBe(5)
		expect(resolveSemesterForTerm([5], 2)).toBeNull()
	})

	it('порожній масив → null для обох позицій', () => {
		expect(resolveSemesterForTerm([], 1)).toBeNull()
		expect(resolveSemesterForTerm([], 2)).toBeNull()
	})

	it('кілька кандидатів однієї парності → найменший', () => {
		expect(resolveSemesterForTerm([5, 1, 3], 1)).toBe(1)
	})
})
