import { createHash } from 'node:crypto'

/** Рядок навантаження (TeacherLoadSubjectAssignment) у вигляді, потрібному для планування. */
export interface PlanAssignment {
	groupId: string
	groupName: string
	academicYear: string
	componentId: string
	componentCode: string | null
	componentName: string
	componentTermId: string
	semesterNumber: number
	primaryTeacherId: string | null
	lessons: ReadonlyArray<{
		subgroupNumber: number | null
		overrideTeacherId: string | null
	}>
}

/** Курс, який має існувати в Classroom за навантаженням. */
export interface PlannedCourse {
	key: string
	groupId: string
	groupName: string
	componentId: string
	componentCode: string | null
	componentName: string
	academicYear: string
	/** 0 — уся група. */
	subgroupNumber: number
	ownerTeacherId: string
	/** Усі викладачі курсу; власник — першим. */
	teacherIds: string[]
	semesterNumbers: number[]
	componentTermIds: string[]
}

export interface CourseKeyParts {
	groupId: string
	componentId: string
	academicYear: string
	subgroupNumber: number
}

export function courseKey(parts: CourseKeyParts): string {
	return `${parts.groupId}:${parts.componentId}:${parts.academicYear}:${parts.subgroupNumber}`
}

export function parseCourseKey(key: string): CourseKeyParts | null {
	const parts = key.split(':')
	if (parts.length !== 4) return null
	const [groupId, componentId, academicYear, subgroupRaw] = parts
	if (!groupId || !componentId || !academicYear || subgroupRaw === undefined)
		return null
	if (!/^\d+$/.test(subgroupRaw)) return null
	return {
		groupId,
		componentId,
		academicYear,
		subgroupNumber: Number(subgroupRaw)
	}
}

/**
 * Доменний псевдонім курсу в Classroom. Хеш, а не сирий ключ: псевдонім видно
 * в API, і двох UUID у ньому не треба. Стабільний для того самого ключа —
 * на цьому тримається ідемпотентність створення.
 */
export function courseAlias(key: string): string {
	return `mykpefk-${createHash('sha256').update(key).digest('hex').slice(0, 24)}`
}

/** «2026-2027» → «2026/27». */
export function formatAcademicYear(academicYear: string): string {
	const match = /^(\d{4})-(\d{4})$/.exec(academicYear)
	if (!match?.[1] || !match[2]) return academicYear
	return `${match[1]}/${match[2].slice(2)}`
}

/**
 * Назва курсу: «Дисципліна · Група · 2026/27». Семестру в назві немає свідомо —
 * курс охоплює всю дисципліну за навчальний рік.
 */
export function courseName(
	course: Pick<
		PlannedCourse,
		'componentName' | 'groupName' | 'academicYear' | 'subgroupNumber'
	>
): string {
	const base = `${course.componentName} · ${course.groupName} · ${formatAcademicYear(course.academicYear)}`
	return course.subgroupNumber > 0
		? `${base} · підгр. ${course.subgroupNumber}`
		: base
}

function bucketKey(a: PlanAssignment): string {
	return `${a.groupId}:${a.componentId}:${a.academicYear}`
}

/** Унікальні значення в порядку першої появи. */
function unique<T>(values: Iterable<T>): T[] {
	return [...new Set(values)]
}

/**
 * Перетворює навантаження на перелік курсів.
 *
 * Один курс — дисципліна групи за навчальний рік (усі її семестри разом).
 * Окремі курси підгруп — лише якщо підгрупи ведуть різні викладачі: тоді кожна
 * підгрупа отримує свій курс, а викладачі занять усієї групи (лекції) стають
 * співвикладачами кожного з них. Власник — викладач найранішого семестру.
 */
export function planCourses(
	assignments: readonly PlanAssignment[]
): PlannedCourse[] {
	const buckets = new Map<string, PlanAssignment[]>()
	for (const a of assignments) {
		const list = buckets.get(bucketKey(a)) ?? []
		list.push(a)
		buckets.set(bucketKey(a), list)
	}

	const result: PlannedCourse[] = []
	for (const bucket of buckets.values()) {
		const sorted = [...bucket].sort(
			(x, y) => x.semesterNumber - y.semesterNumber
		)
		result.push(...planBucket(sorted))
	}
	return result
}

function planBucket(sorted: PlanAssignment[]): PlannedCourse[] {
	const first = sorted[0]
	if (!first) return []

	const wholeTeachers: string[] = []
	const subgroupTeachers = new Map<number, string[]>()

	for (const a of sorted) {
		if (a.primaryTeacherId !== null) wholeTeachers.push(a.primaryTeacherId)
		for (const lesson of a.lessons) {
			const teacher = lesson.overrideTeacherId ?? a.primaryTeacherId
			if (teacher === null) continue
			const n = lesson.subgroupNumber ?? 0
			if (n <= 0) {
				wholeTeachers.push(teacher)
				continue
			}
			const list = subgroupTeachers.get(n) ?? []
			list.push(teacher)
			subgroupTeachers.set(n, list)
		}
	}

	const base = {
		groupId: first.groupId,
		groupName: first.groupName,
		componentId: first.componentId,
		componentCode: first.componentCode,
		componentName: first.componentName,
		academicYear: first.academicYear,
		semesterNumbers: unique(sorted.map(a => a.semesterNumber)),
		componentTermIds: unique(sorted.map(a => a.componentTermId))
	}

	if (shouldSplit(subgroupTeachers)) {
		const numbers = [...subgroupTeachers.keys()].sort((x, y) => x - y)
		return numbers.flatMap(n => {
			const own = unique(subgroupTeachers.get(n) ?? [])
			const teacherIds = unique([...own, ...wholeTeachers])
			const owner = teacherIds[0]
			if (owner === undefined) return []
			return [
				{
					...base,
					key: courseKey({ ...base, subgroupNumber: n }),
					subgroupNumber: n,
					ownerTeacherId: owner,
					teacherIds
				}
			]
		})
	}

	const teacherIds = unique([
		...wholeTeachers,
		...[...subgroupTeachers.values()].flat()
	])
	const owner = teacherIds[0]
	if (owner === undefined) return []
	return [
		{
			...base,
			key: courseKey({ ...base, subgroupNumber: 0 }),
			subgroupNumber: 0,
			ownerTeacherId: owner,
			teacherIds
		}
	]
}

/** Ділити на курси підгруп, лише якщо хоча б дві підгрупи мають різний склад викладачів. */
function shouldSplit(subgroupTeachers: ReadonlyMap<number, string[]>): boolean {
	if (subgroupTeachers.size < 2) return false
	const signatures = new Set(
		[...subgroupTeachers.values()].map(list =>
			unique(list).sort().join(',')
		)
	)
	return signatures.size > 1
}

/**
 * Склад курсу підгрупи. Підгрупи задаються на семестр, а курс — на рік, тож
 * беремо найпізніший семестр, де підгрупи вже розподілено: це поточний склад.
 */
export function pickSubgroupMembers(
	records: ReadonlyArray<{
		semesterNumber: number
		subgroupNumber: number
		studentId: string
	}>,
	subgroupNumber: number
): Set<string> {
	if (records.length === 0) return new Set()
	const latest = Math.max(...records.map(r => r.semesterNumber))
	return new Set(
		records
			.filter(
				r =>
					r.semesterNumber === latest &&
					r.subgroupNumber === subgroupNumber
			)
			.map(r => r.studentId)
	)
}

/** Різниця складу (пошти порівнюються без урахування регістру). */
export function diffRoster(
	desired: Iterable<string>,
	current: Iterable<string>
): { toAdd: string[]; toRemove: string[] } {
	const want = new Set([...desired].map(e => e.toLowerCase()))
	const have = new Set([...current].map(e => e.toLowerCase()))
	return {
		toAdd: [...want].filter(e => !have.has(e)).sort(),
		toRemove: [...have].filter(e => !want.has(e)).sort()
	}
}
