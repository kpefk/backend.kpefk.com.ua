import {
	parseSnapshotEntries,
	reconcileSnapshot,
	reconciliationWarnings,
	type SnapshotEntry,
	toSnapshotEntries
} from './schedule-snapshot'

/**
 * Фаза 2 — знімок розкладу перед генерацією:
 *  - серіалізація/розбір JSON-колонки;
 *  - звіряння протухлих посилань (видалена аудиторія, зникла дисципліна);
 *  - формування попереджень для диспетчера.
 */

function entry(o: Partial<SnapshotEntry> = {}): SnapshotEntry {
	return {
		dayOfWeek: 1,
		slotNumber: 1,
		weekParity: 'EVERY',
		lessonType: 'LECTURE',
		subgroupNumber: null,
		curriculumComponentTermId: 'ct-1',
		teacherId: 't-1',
		classroomId: 'c-1',
		onlineUrl: null,
		isLocked: false,
		dateFrom: null,
		dateTo: null,
		...o
	}
}

describe('toSnapshotEntries / parseSnapshotEntries', () => {
	it('round-trip через JSON зберігає всі поля', () => {
		const original = [entry(), entry({ isLocked: true, weekParity: 'ODD' })]
		const stored = JSON.parse(
			JSON.stringify(toSnapshotEntries(original))
		) as unknown

		const { entries, malformed } = parseSnapshotEntries(stored)
		expect(malformed).toBe(0)
		expect(entries).toEqual(original)
	})

	it('порожній масив — валідний знімок', () => {
		const { entries, malformed } = parseSnapshotEntries([])
		expect(entries).toEqual([])
		expect(malformed).toBe(0)
	})

	it('зберігає isLocked закріплених занять', () => {
		const stored = toSnapshotEntries([entry({ isLocked: true })])
		const { entries } = parseSnapshotEntries(stored)
		expect(entries[0].isLocked).toBe(true)
	})

	it('пошкоджений елемент відкидається поштучно, решта виживає', () => {
		const { entries, malformed } = parseSnapshotEntries([
			entry(),
			{ dayOfWeek: 'понеділок' },
			entry({ slotNumber: 2 })
		])
		expect(entries).toHaveLength(2)
		expect(malformed).toBe(1)
	})

	it('невалідний weekParity відкидається', () => {
		const { entries, malformed } = parseSnapshotEntries([
			entry({ weekParity: 'ЩОТИЖНЯ' as never })
		])
		expect(entries).toHaveLength(0)
		expect(malformed).toBe(1)
	})

	it('не-масив у колонці → порожній знімок без падіння', () => {
		expect(parseSnapshotEntries(null).entries).toEqual([])
		expect(parseSnapshotEntries({ foo: 'bar' }).entries).toEqual([])
	})
})

describe('reconcileSnapshot — протухлі посилання', () => {
	const all = {
		componentTermIds: new Set(['ct-1']),
		teacherIds: new Set(['t-1']),
		classroomIds: new Set(['c-1'])
	}

	it('усе на місці → нічого не змінюється', () => {
		const r = reconcileSnapshot([entry()], all)
		expect(r.entries).toHaveLength(1)
		expect(r.skippedMissingSubject).toBe(0)
		expect(r.clearedTeachers).toBe(0)
		expect(r.clearedClassrooms).toBe(0)
	})

	it('видалена аудиторія → classroomId обнуляється, заняття лишається', () => {
		const r = reconcileSnapshot([entry()], {
			...all,
			classroomIds: new Set<string>()
		})
		expect(r.entries).toHaveLength(1)
		expect(r.entries[0].classroomId).toBeNull()
		expect(r.clearedClassrooms).toBe(1)
	})

	it('видалений викладач → teacherId обнуляється', () => {
		const r = reconcileSnapshot([entry()], {
			...all,
			teacherIds: new Set<string>()
		})
		expect(r.entries[0].teacherId).toBeNull()
		expect(r.clearedTeachers).toBe(1)
	})

	it('зникла дисципліна → заняття пропускається (поле не nullable)', () => {
		const r = reconcileSnapshot([entry()], {
			...all,
			componentTermIds: new Set<string>()
		})
		expect(r.entries).toHaveLength(0)
		expect(r.skippedMissingSubject).toBe(1)
	})

	it('null-посилання не рахуються як протухлі', () => {
		const r = reconcileSnapshot(
			[entry({ teacherId: null, classroomId: null })],
			{ ...all, teacherIds: new Set(), classroomIds: new Set() }
		)
		expect(r.clearedTeachers).toBe(0)
		expect(r.clearedClassrooms).toBe(0)
		expect(r.entries).toHaveLength(1)
	})

	it('звіряння не мутує вхідний масив', () => {
		const input = [entry()]
		reconcileSnapshot(input, { ...all, classroomIds: new Set<string>() })
		expect(input[0].classroomId).toBe('c-1')
	})
})

describe('reconciliationWarnings', () => {
	const clean = {
		entries: [],
		skippedMissingSubject: 0,
		clearedTeachers: 0,
		clearedClassrooms: 0
	}

	it('чистий відкат → попереджень немає', () => {
		expect(reconciliationWarnings(clean, 0)).toEqual([])
	})

	it('кожен вид втрати дає окреме попередження', () => {
		const warnings = reconciliationWarnings(
			{
				...clean,
				skippedMissingSubject: 2,
				clearedTeachers: 1,
				clearedClassrooms: 3
			},
			4
		)
		expect(warnings).toHaveLength(4)
		expect(warnings.join(' ')).toContain('2')
		expect(warnings.join(' ')).toContain('3')
	})
})
