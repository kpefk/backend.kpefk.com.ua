import type { WeekParity } from '@prisma/client'

import { dateRangesIntersect } from './schedule-saturday'
import { expandParity } from './schedule.helpers'

/** Заняття періоду — мінімум полів, потрібний для підбору аудиторії. */
export interface RoomAssignEntry {
	id: string
	scheduleId: string
	dayOfWeek: number
	slotNumber: number
	weekParity: WeekParity
	teacherId: string | null
	classroomId: string | null
	/** Межі суботньої пари; для Пн–Пт відсутні. */
	dateFrom?: Date | null
	dateTo?: Date | null
}

export interface RoomAssignClassroom {
	id: string
	/** Завідувач кабінету (Teacher.id); null — кабінет без завідувача. */
	teacherId: string | null
}

export interface RoomReassignment {
	entryId: string
	fromClassroomId: string
	/** null — вільної аудиторії не знайшлося, заняття лишилось як було. */
	toClassroomId: string | null
	/** Заняття отримало кабінет, завідувач якого — викладач цієї пари. */
	ownRoom: boolean
}

/**
 * Автоматична заміна зайнятих аудиторій у розкладах `targetScheduleIds`.
 *
 * Пріоритет вибору нової аудиторії:
 *   1. кабінет, завідувач якого — викладач цієї пари;
 *   2. вільний кабінет без завідувача (чужі кабінети не займаємо без потреби);
 *   3. будь-яка інша вільна аудиторія.
 *
 * Якщо завідувач уже сидить у своєму кабінеті, пересуваємо іншу сторону
 * конфлікту: такі заняття обробляються останніми, і до їхньої черги конфлікт
 * зазвичай уже знято. Зайнятість рахується в межах зміни (Фаза 6), як і в
 * `detectConflicts` — інакше публікація відхилила б підібрану аудиторію.
 *
 * `entries` мутуються: нова аудиторія одразу враховується для наступних пар.
 */
export function planRoomReassignments(
	entries: RoomAssignEntry[],
	shiftBySchedule: ReadonlyMap<string, number>,
	targetScheduleIds: ReadonlySet<string>,
	classrooms: readonly RoomAssignClassroom[]
): RoomReassignment[] {
	const shiftOf = (scheduleId: string) => shiftBySchedule.get(scheduleId) ?? 1
	const headRooms = new Map<string, string[]>()
	for (const c of classrooms) {
		if (!c.teacherId) continue
		const list = headRooms.get(c.teacherId) ?? []
		list.push(c.id)
		headRooms.set(c.teacherId, list)
	}
	const isOwnRoom = (e: RoomAssignEntry, roomId: string | null) =>
		!!roomId &&
		!!e.teacherId &&
		(headRooms.get(e.teacherId) ?? []).includes(roomId)

	const overlaps = (a: RoomAssignEntry, b: RoomAssignEntry) => {
		if (a.dayOfWeek !== b.dayOfWeek || a.slotNumber !== b.slotNumber) {
			return false
		}
		if (shiftOf(a.scheduleId) !== shiftOf(b.scheduleId)) return false
		const weeks = expandParity(b.weekParity)
		return (
			expandParity(a.weekParity).some(w => weeks.includes(w)) &&
			dateRangesIntersect(
				{ dateFrom: a.dateFrom ?? null, dateTo: a.dateTo ?? null },
				{ dateFrom: b.dateFrom ?? null, dateTo: b.dateTo ?? null }
			)
		)
	}
	const roomFreeFor = (entry: RoomAssignEntry, roomId: string) =>
		!entries.some(
			o =>
				o.id !== entry.id &&
				o.classroomId === roomId &&
				overlaps(entry, o)
		)

	const conflicted = entries
		.filter(
			e =>
				targetScheduleIds.has(e.scheduleId) &&
				e.classroomId !== null &&
				!roomFreeFor(e, e.classroomId)
		)
		// Завідувачі у власному кабінеті — в кінець черги (їх не рухаємо).
		.sort(
			(a, b) =>
				Number(isOwnRoom(a, a.classroomId)) -
					Number(isOwnRoom(b, b.classroomId)) ||
				a.dayOfWeek - b.dayOfWeek ||
				a.slotNumber - b.slotNumber
		)

	const result: RoomReassignment[] = []
	for (const entry of conflicted) {
		const from = entry.classroomId
		// Конфлікт міг зникнути, коли пересунули іншу його сторону.
		if (from === null || roomFreeFor(entry, from)) continue

		const own = entry.teacherId
			? (headRooms.get(entry.teacherId) ?? [])
			: []
		const candidates = [
			...own,
			...classrooms.filter(c => c.teacherId === null).map(c => c.id),
			...classrooms.map(c => c.id)
		]
		const to = candidates.find(id => id !== from && roomFreeFor(entry, id))

		result.push({
			entryId: entry.id,
			fromClassroomId: from,
			toClassroomId: to ?? null,
			ownRoom: !!to && own.includes(to)
		})
		if (to) entry.classroomId = to
	}
	return result
}
