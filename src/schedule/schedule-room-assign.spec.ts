import {
	planRoomReassignments,
	type RoomAssignClassroom,
	type RoomAssignEntry
} from './schedule-room-assign'

function entry(o: Partial<RoomAssignEntry> & { id: string }): RoomAssignEntry {
	return {
		scheduleId: 'draft',
		dayOfWeek: 1,
		slotNumber: 1,
		weekParity: 'EVERY',
		teacherId: null,
		classroomId: null,
		...o
	}
}

const ROOMS: RoomAssignClassroom[] = [
	{ id: 'r101', teacherId: null },
	{ id: 'r102', teacherId: 'head-other' },
	{ id: 'r103', teacherId: 'head-own' },
	{ id: 'r104', teacherId: null }
]
const TARGET = new Set(['draft'])
const NO_SHIFTS = new Map<string, number>()

describe('planRoomReassignments — автопідбір аудиторії', () => {
	it('завідувачу дає його кабінет', () => {
		const entries = [
			entry({ id: 'a', teacherId: 'head-own', classroomId: 'r101' }),
			entry({ id: 'b', scheduleId: 'other', classroomId: 'r101' })
		]
		const plan = planRoomReassignments(entries, NO_SHIFTS, TARGET, ROOMS)
		expect(plan).toEqual([
			{
				entryId: 'a',
				fromClassroomId: 'r101',
				toClassroomId: 'r103',
				ownRoom: true
			}
		])
	})

	it('без власного кабінету — спершу кабінет без завідувача', () => {
		const entries = [
			entry({ id: 'a', teacherId: 't1', classroomId: 'r101' }),
			entry({ id: 'b', scheduleId: 'other', classroomId: 'r101' })
		]
		const [move] = planRoomReassignments(entries, NO_SHIFTS, TARGET, ROOMS)
		// r102/r103 мають завідувачів — їх не займаємо, поки є r104.
		expect(move.toClassroomId).toBe('r104')
		expect(move.ownRoom).toBe(false)
	})

	it('завідувача у власному кабінеті не рухає — рухає іншу сторону', () => {
		const entries = [
			entry({ id: 'head', teacherId: 'head-own', classroomId: 'r103' }),
			entry({ id: 'guest', teacherId: 't1', classroomId: 'r103' })
		]
		const plan = planRoomReassignments(entries, NO_SHIFTS, TARGET, ROOMS)
		expect(plan).toHaveLength(1)
		expect(plan[0].entryId).toBe('guest')
	})

	it('враховує вже зроблені заміни: дві пари не отримують одну аудиторію', () => {
		const entries = [
			entry({ id: 'a', classroomId: 'r101' }),
			entry({ id: 'b', classroomId: 'r101' }),
			entry({ id: 'c', classroomId: 'r101' }),
			entry({ id: 'x', scheduleId: 'other', classroomId: 'r104' })
		]
		const plan = planRoomReassignments(entries, NO_SHIFTS, TARGET, ROOMS)
		const targets = plan.map(p => p.toClassroomId)
		expect(new Set(targets).size).toBe(targets.length)
		expect(targets).not.toContain('r104')
	})

	it('пари різних змін не займають аудиторію одна одній', () => {
		const entries = [
			entry({ id: 'a', classroomId: 'r101' }),
			entry({ id: 'b', scheduleId: 'evening', classroomId: 'r101' })
		]
		const shifts = new Map([['evening', 2]])
		expect(planRoomReassignments(entries, shifts, TARGET, ROOMS)).toEqual(
			[]
		)
	})

	it('непарний і парний тижні в одному слоті не конфліктують', () => {
		const entries = [
			entry({ id: 'a', weekParity: 'ODD', classroomId: 'r101' }),
			entry({
				id: 'b',
				scheduleId: 'other',
				weekParity: 'EVEN',
				classroomId: 'r101'
			})
		]
		expect(
			planRoomReassignments(entries, NO_SHIFTS, TARGET, ROOMS)
		).toEqual([])
	})

	it('немає вільної аудиторії → toClassroomId = null, заняття не змінюється', () => {
		const rooms: RoomAssignClassroom[] = [{ id: 'r101', teacherId: null }]
		const entries = [
			entry({ id: 'a', classroomId: 'r101' }),
			entry({ id: 'b', scheduleId: 'other', classroomId: 'r101' })
		]
		const plan = planRoomReassignments(entries, NO_SHIFTS, TARGET, rooms)
		expect(plan).toEqual([
			{
				entryId: 'a',
				fromClassroomId: 'r101',
				toClassroomId: null,
				ownRoom: false
			}
		])
		expect(entries[0].classroomId).toBe('r101')
	})
})
