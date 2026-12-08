import {
	buildMySchedule,
	daysInRange,
	entryOccursOn,
	type MeEntry,
	type MeSubstitution,
	type MeViewer,
	movedTarget,
	studentSeesEntry,
	teacherShortName
} from './schedule-me'

/**
 * GET /schedule/me — розгортання тижневого шаблону в конкретні дати:
 * парність, суботи, підгрупи, заміни.
 *
 * Календар: 2026-2027, осінь. 1 вересня 2026 — вівторок, тож типовий перший
 * тиждень (ODD) починається 7 вересня; 7 грудня — 14-й тиждень (EVEN),
 * 14 грудня — 15-й (ODD).
 */

const d = (value: string): Date => new Date(`${value}T00:00:00Z`)

const T1 = { id: 't1', shortName: 'Ткачук М. І.' }
const T2 = { id: 't2', shortName: 'Петренко О. В.' }
const ROOM_214 = { id: 'c1', number: '214', name: 'Програмування' }
const ROOM_305 = { id: 'c2', number: '305', name: 'Лабораторія' }

function entry(o: Partial<MeEntry> = {}): MeEntry {
	return {
		id: 'e1',
		dayOfWeek: 1,
		slotNumber: 2,
		weekParity: 'EVERY',
		subgroupNumber: null,
		dateFrom: null,
		dateTo: null,
		lessonType: 'LECTURE',
		curriculumComponentTermId: 'ct1',
		subjectName: 'Програмування',
		componentCode: 'ОК1',
		teacher: T1,
		classroom: ROOM_214,
		onlineUrl: null,
		...o,
		schedule: {
			academicYear: '2026-2027',
			semesterNumber: 3,
			validFrom: null,
			validTo: null,
			groupId: 'g1',
			groupName: 'КН-22',
			shift: 1,
			...o.schedule
		}
	}
}

function sub(o: Partial<MeSubstitution>): MeSubstitution {
	return {
		entryId: 'e1',
		date: '2026-12-07',
		type: 'CANCELLED',
		newDayOfWeek: null,
		newSlotNumber: null,
		replacementTeacher: null,
		replacementClassroom: null,
		reason: null,
		...o
	}
}

const STUDENT: MeViewer = { kind: 'student', subgroupByTerm: new Map() }

function lessonsOn(
	date: string,
	entries: MeEntry[],
	subs: MeSubstitution[] = [],
	viewer: MeViewer = STUDENT
) {
	const days = buildMySchedule({
		days: [d(date)],
		entries,
		substitutions: subs,
		viewer
	})
	return days[0].lessons
}

describe('schedule-me — парність тижня', () => {
	it('без збереженого періоду парність рахується від 1 вересня (як у журналі)', () => {
		const odd = entry({ weekParity: 'ODD' })
		const even = entry({ id: 'e2', weekParity: 'EVEN' })
		expect(entryOccursOn(odd, d('2026-12-07'))).toBe(false)
		expect(entryOccursOn(even, d('2026-12-07'))).toBe(true)
		expect(entryOccursOn(odd, d('2026-12-14'))).toBe(true)
		expect(entryOccursOn(even, d('2026-12-14'))).toBe(false)
	})

	it('збережений validFrom задає перший (непарний) тиждень', () => {
		const odd = entry({
			weekParity: 'ODD',
			schedule: { validFrom: d('2026-09-01') } as MeEntry['schedule']
		})
		// Тиждень 31.08 — перший; 7 грудня — 15-й → ODD.
		expect(entryOccursOn(odd, d('2026-12-07'))).toBe(true)
		expect(entryOccursOn(odd, d('2026-12-14'))).toBe(false)
	})

	it('поза збереженим періодом занять немає', () => {
		const e = entry({
			schedule: {
				validFrom: d('2026-09-01'),
				validTo: d('2026-12-04')
			} as MeEntry['schedule']
		})
		expect(entryOccursOn(e, d('2026-11-30'))).toBe(true)
		expect(entryOccursOn(e, d('2026-12-07'))).toBe(false)
	})

	it('інший день тижня або семестр не того півріччя — не показується', () => {
		expect(entryOccursOn(entry(), d('2026-12-08'))).toBe(false)
		const spring = entry({
			schedule: { semesterNumber: 4 } as MeEntry['schedule']
		})
		expect(entryOccursOn(spring, d('2026-12-07'))).toBe(false)
	})

	it('субота діє лише у свої дати (разова пара)', () => {
		const sat = entry({
			dayOfWeek: 6,
			dateFrom: d('2026-12-12'),
			dateTo: d('2026-12-12')
		})
		expect(entryOccursOn(sat, d('2026-12-12'))).toBe(true)
		expect(entryOccursOn(sat, d('2026-12-19'))).toBe(false)
	})
})

describe('schedule-me — підгрупи', () => {
	it('заняття всієї групи бачать усі', () => {
		expect(studentSeesEntry(entry(), new Map([['ct1', 2]]))).toBe(true)
	})

	it('підгрупове заняття — лише своя підгрупа', () => {
		const sg1 = entry({ subgroupNumber: 1 })
		expect(studentSeesEntry(sg1, new Map([['ct1', 1]]))).toBe(true)
		expect(studentSeesEntry(sg1, new Map([['ct1', 2]]))).toBe(false)
	})

	it('без поділу на підгрупи студент бачить усі підгрупи', () => {
		expect(studentSeesEntry(entry({ subgroupNumber: 2 }), new Map())).toBe(
			true
		)
	})

	it('buildMySchedule відсіює чужу підгрупу', () => {
		const viewer: MeViewer = {
			kind: 'student',
			subgroupByTerm: new Map([['ct1', 1]])
		}
		const lessons = lessonsOn(
			'2026-12-07',
			[
				entry({ id: 'a', subgroupNumber: 1 }),
				entry({ id: 'b', subgroupNumber: 2 })
			],
			[],
			viewer
		)
		expect(lessons.map(l => l.entryId)).toEqual(['a'])
	})
})

describe('schedule-me — заміни', () => {
	it('звичайне заняття з часом дзвінка', () => {
		const [l] = lessonsOn('2026-12-07', [entry()])
		expect(l).toMatchObject({
			date: '2026-12-07',
			slotNumber: 2,
			startsAt: '10:00',
			endsAt: '11:20',
			status: 'SCHEDULED',
			change: null
		})
	})

	it('скасоване заняття лишається в списку зі status CANCELLED', () => {
		const [l] = lessonsOn(
			'2026-12-07',
			[entry()],
			[sub({ type: 'CANCELLED', reason: 'Хвороба викладача' })]
		)
		expect(l.status).toBe('CANCELLED')
		expect(l.change).toMatchObject({
			type: 'CANCELLED',
			after: null,
			reason: 'Хвороба викладача'
		})
	})

	it('заміна аудиторії: before/after і нова аудиторія в занятті', () => {
		const [l] = lessonsOn(
			'2026-12-07',
			[entry()],
			[sub({ type: 'ROOM_CHANGE', replacementClassroom: ROOM_305 })]
		)
		expect(l.status).toBe('SCHEDULED')
		expect(l.classroom).toEqual(ROOM_305)
		expect(l.change?.before.classroom).toEqual(ROOM_214)
		expect(l.change?.after?.classroom).toEqual(ROOM_305)
	})

	it('заміна діє лише на свою дату', () => {
		const [l] = lessonsOn(
			'2026-12-14',
			[entry()],
			[sub({ type: 'CANCELLED', date: '2026-12-07' })]
		)
		expect(l.status).toBe('SCHEDULED')
	})

	it('викладач: передану пару не бачить, заміняючий — бачить з isSubstitute', () => {
		const teacherChange = sub({
			type: 'TEACHER_CHANGE',
			replacementTeacher: T2
		})
		const original = lessonsOn('2026-12-07', [entry()], [teacherChange], {
			kind: 'teacher',
			teacherId: 't1'
		})
		expect(original).toHaveLength(0)

		const [replacement] = lessonsOn(
			'2026-12-07',
			[entry()],
			[teacherChange],
			{ kind: 'teacher', teacherId: 't2' }
		)
		expect(replacement.isSubstitute).toBe(true)
		expect(replacement.teacher).toEqual(T2)
		expect(replacement.change?.before.teacher).toEqual(T1)
	})

	it('викладач не бачить чужих занять без заміни', () => {
		expect(
			lessonsOn('2026-12-07', [entry()], [], {
				kind: 'teacher',
				teacherId: 't2'
			})
		).toHaveLength(0)
	})

	it('перенесення на інший день: MOVED на старій даті, заняття — на новій', () => {
		const moved = sub({ type: 'MOVED', newDayOfWeek: 3, newSlotNumber: 4 })
		const days = buildMySchedule({
			days: daysInRange(d('2026-12-07'), d('2026-12-09')),
			entries: [entry()],
			substitutions: [moved],
			viewer: STUDENT
		})
		const [mon, , wed] = days
		expect(mon.lessons[0].status).toBe('MOVED')
		expect(mon.lessons[0].change?.after).toMatchObject({
			date: '2026-12-09',
			slotNumber: 4
		})
		expect(wed.lessons[0]).toMatchObject({
			date: '2026-12-09',
			slotNumber: 4,
			startsAt: '13:20',
			status: 'SCHEDULED'
		})
	})

	it('перенесене заняття видно, навіть якщо вихідна дата поза діапазоном', () => {
		const moved = sub({ type: 'MOVED', newDayOfWeek: 3, newSlotNumber: 1 })
		const [wed] = buildMySchedule({
			days: [d('2026-12-09')],
			entries: [entry()],
			substitutions: [moved],
			viewer: STUDENT
		})
		expect(wed.lessons).toHaveLength(1)
		expect(wed.lessons[0].change?.before.date).toBe('2026-12-07')
	})

	it('практика групи забирає заняття', () => {
		const days = buildMySchedule({
			days: [d('2026-12-07')],
			entries: [entry()],
			substitutions: [],
			viewer: STUDENT,
			practices: new Map([
				[
					'g1',
					[
						{
							dateFrom: d('2026-12-07'),
							dateTo: d('2026-12-11'),
							mode: 'FULL_TIME' as const,
							daysOfWeek: [],
							slotFrom: null,
							slotTo: null
						}
					]
				]
			])
		})
		expect(days[0].lessons).toHaveLength(0)
	})
})

describe('schedule-me — допоміжне', () => {
	it('movedTarget без нового дня лишає дату, без нової пари — пару', () => {
		expect(
			movedTarget(
				{ date: '2026-12-07', newDayOfWeek: null, newSlotNumber: 3 },
				2
			)
		).toEqual({ date: '2026-12-07', slotNumber: 3 })
		expect(
			movedTarget(
				{ date: '2026-12-10', newDayOfWeek: 1, newSlotNumber: null },
				2
			)
		).toEqual({ date: '2026-12-07', slotNumber: 2 })
	})

	it('teacherShortName: прізвище й ініціали', () => {
		expect(
			teacherShortName({
				lastName: 'Ткачук',
				firstName: 'Марія',
				middleName: 'Іванівна'
			})
		).toBe('Ткачук М. І.')
		expect(
			teacherShortName({
				lastName: 'Smith',
				firstName: 'John',
				middleName: null
			})
		).toBe('Smith J.')
	})
})
