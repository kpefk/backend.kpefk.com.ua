import {
	BadRequestException,
	Injectable,
	Logger,
	NotFoundException
} from '@nestjs/common'
import {
	type ClassroomType,
	EducationForm,
	type LessonType,
	type WeekParity
} from '@prisma/client'

import { PrismaService } from '@/prisma/prisma.service'

import type {
	EligibleGroupDto,
	GenerateAllResultDto,
	GenerateAllSchedulesDto,
	GenerateScheduleDto,
	GenerateScheduleResultDto
} from './dto/schedule.dto'
import {
	countPracticeHits,
	type PracticeWindow,
	weeklyBlockedCells
} from './schedule-practice'
import { SATURDAY } from './schedule-saturday'
import { ScheduleSettingsService } from './schedule-settings.service'
import { toSnapshotEntries } from './schedule-snapshot'
import { buildLessonDemand, type WorkloadTerm } from './schedule-workload'
import {
	LESSON_CLASSROOM_TYPES,
	LESSON_TYPE_LABELS,
	MAX_SLOTS_PER_DAY,
	toShift,
	WORKING_DAYS
} from './schedule.constants'
import {
	concurrentSemesterNumbers,
	countCyclePairs,
	expandParity,
	lessonBudgetKey,
	resolveSemesterForTerm,
	resolveTeacher,
	selectGroupsForGeneration,
	SUBJECT_TEACHER_INCLUDE,
	type SubjectTeacherRow
} from './schedule.helpers'
import { ScheduleService } from './schedule.service'

/** Одне під-заняття всередині юніта (для підгруп — окреме на підгрупу). */
/** Аудиторія для підбору генератором: тип визначає, які заняття в ній можна ставити. */
interface GeneratorClassroom {
	id: string
	type: ClassroomType | null
}

interface SubLesson {
	subgroupNumber: number | null
	teacherId: string | null
	teacherMissing: boolean
}

/** Юніт = одне розташування заняття в 2-тижневому циклі (може бути паралельні підгрупи). */
interface PlacementUnit {
	componentTermId: string
	subjectName: string
	lessonType: LessonType
	/** true = одна пара на 2 тижні (ставиться як ODD або EVEN — чисельник/знаменник). */
	isHalf: boolean
	subLessons: SubLesson[]
}

interface PlannedEntry {
	dayOfWeek: number
	slotNumber: number
	weekParity: WeekParity
	lessonType: LessonType
	subgroupNumber: number | null
	curriculumComponentTermId: string
	teacherId: string | null
	classroomId: string | null
}

@Injectable()
export class ScheduleGeneratorService {
	private readonly logger = new Logger(ScheduleGeneratorService.name)

	public constructor(
		private readonly prisma: PrismaService,
		private readonly scheduleService: ScheduleService,
		private readonly settingsService: ScheduleSettingsService
	) {}

	public async generate(
		dto: GenerateScheduleDto,
		userId: string
	): Promise<GenerateScheduleResultDto> {
		const { groupId, academicYear, semesterNumber } = dto
		const warnings: string[] = []

		const workingCurriculumId =
			await this.scheduleService.resolveWorkingCurriculumId(
				groupId,
				academicYear
			)
		if (!workingCurriculumId) {
			throw new NotFoundException(
				'Для цієї групи немає робочого навчального плану на обраний рік.'
			)
		}

		const wc = await this.prisma.workingCurriculum.findUnique({
			where: { id: workingCurriculumId },
			select: {
				id: true,
				versionId: true,
				version: {
					select: { curriculum: { select: { educationForm: true } } }
				}
			}
		})
		if (!wc)
			throw new NotFoundException('Робочий навчальний план не знайдено.')

		// Заочна форма навчається сесіями, а не щотижня весь семестр: розклад
		// складається на період сесії, і всі аудиторні години семестру
		// розподіляються саме на її тижні. Без періоду генератор розтягнув би
		// їх на типовий семестр денної форми.
		if (wc.version.curriculum.educationForm === EducationForm.PART_TIME) {
			const stored = await this.prisma.schedule.findUnique({
				where: {
					groupId_academicYear_semesterNumber: {
						groupId,
						academicYear,
						semesterNumber
					}
				},
				select: { validFrom: true, validTo: true }
			})
			if (!stored?.validFrom || !stored.validTo) {
				throw new BadRequestException(
					'Заочна форма: розклад складається на період сесії. Спершу задайте період дії розкладу (дати сесії), потім генеруйте.'
				)
			}
		}

		// Ліміт пар на день за формою навчання (ТЗ §3.4). null = без обмеження,
		// тобто обмежено лише кількістю визначених дзвінків — а не дефолтом
		// денної форми, як було раніше.
		const formLimit = await this.settingsService.maxPairsForForm(
			wc.version.curriculum.educationForm
		)
		const maxPairs = formLimit ?? MAX_SLOTS_PER_DAY

		// ── Джерела даних ──────────────────────────────────────────────────────
		const workingTerms = await this.scheduleService.loadWorkloadTerms(
			workingCurriculumId,
			semesterNumber
		)
		if (workingTerms.length === 0) {
			warnings.push(
				`У РНП немає дисциплін для семестру ${semesterNumber}. Розклад порожній.`
			)
		}

		const subjects: SubjectTeacherRow[] =
			await this.prisma.teacherLoadSubjectAssignment.findMany({
				where: { workingCurriculumId },
				include: SUBJECT_TEACHER_INCLUDE
			})

		// Тижні навчання без суцільної практики групи — норма пар рахується
		// лише на тижні, коли аудиторні заняття справді йдуть.
		const teachingWeeks = await this.scheduleService.resolveLessonWeeks(
			groupId,
			academicYear,
			semesterNumber,
			wc.versionId
		)
		const practices = await this.scheduleService.loadPracticeWindows(
			groupId,
			academicYear
		)

		const classrooms = await this.prisma.classroom.findMany({
			select: { id: true, type: true },
			orderBy: { number: 'asc' }
		})
		if (classrooms.length === 0) {
			warnings.push(
				'У системі немає аудиторій — заняття створено без аудиторій.'
			)
		}

		// ── Перегенерація: чистимо власні записи групи, чужі лишаємо ─────────────
		const schedule = await this.prisma.schedule.upsert({
			where: {
				groupId_academicYear_semesterNumber: {
					groupId,
					academicYear,
					semesterNumber
				}
			},
			create: {
				groupId,
				workingCurriculumId,
				academicYear,
				semesterNumber
			},
			update: {},
			select: { id: true }
		})
		// Знімок ДО будь-яких змін — для «Скасувати генерацію» (Фаза 2).
		// Поза транзакцією свідомо: якщо генерація впаде далі, знімок уже є
		// і диспетчер зможе відкотитись.
		await this.saveSnapshot(schedule.id, userId)

		// Закріплені заняття групи перегенерація не чіпає (Фаза 1). Суботні
		// пари — ручні й прив'язані до дат, генератор їх не ставить і не видаляє.
		await this.prisma.scheduleEntry.deleteMany({
			where: {
				scheduleId: schedule.id,
				isLocked: false,
				dayOfWeek: { not: SATURDAY }
			}
		})

		// Зайнятість викладачів/аудиторій з ІНШИХ груп цього періоду.
		const otherEntries = await this.prisma.scheduleEntry.findMany({
			where: {
				schedule: {
					academicYear,
					semesterNumber: {
						in: concurrentSemesterNumbers(semesterNumber)
					}
				},
				scheduleId: { not: schedule.id },
				// Генератор розставляє лише Пн–Пт, суботня зайнятість йому не потрібна.
				dayOfWeek: { not: SATURDAY }
			},
			select: {
				dayOfWeek: true,
				slotNumber: true,
				weekParity: true,
				teacherId: true,
				classroomId: true,
				schedule: { select: { group: { select: { shift: true } } } }
			}
		})

		const group = await this.prisma.group.findUnique({
			where: { id: groupId },
			select: { shift: true }
		})

		// Уцілілі закріплені заняття ЦІЄЇ групи: вони займають свої слоти
		// і зменшують залишок годин, який ще треба розставити.
		const lockedEntries = await this.prisma.scheduleEntry.findMany({
			where: {
				scheduleId: schedule.id,
				isLocked: true,
				dayOfWeek: { not: SATURDAY }
			},
			select: {
				dayOfWeek: true,
				slotNumber: true,
				weekParity: true,
				teacherId: true,
				classroomId: true,
				curriculumComponentTermId: true,
				lessonType: true
			}
		})

		const groupBusy = new Set<string>()
		const teacherBusy = new Map<string, Set<string>>()
		const classroomBusy = new Map<string, Set<string>>()
		const dayLoad = new Map<number, number>(WORKING_DAYS.map(d => [d, 0]))

		// Зміна групи, для якої генеруємо. Ключі зайнятості викладача й
		// аудиторії містять зміну: пари різних змін не перетинаються в часі,
		// тож не конкурують за ресурс (Фаза 6).
		const ownShift = toShift(group?.shift)

		for (const e of otherEntries) {
			const keys = this.weekKeys(
				e.dayOfWeek,
				e.slotNumber,
				e.weekParity,
				toShift(e.schedule.group.shift)
			)
			if (e.teacherId) this.addKeys(teacherBusy, e.teacherId, keys)
			if (e.classroomId) this.addKeys(classroomBusy, e.classroomId, keys)
		}

		// Закріплені заняття власної групи додатково блокують клітинку сітки
		// (groupBusy) і враховуються в рівномірності розподілу по днях.
		const lockedCells = new Set<string>()
		for (const e of lockedEntries) {
			const keys = this.weekKeys(
				e.dayOfWeek,
				e.slotNumber,
				e.weekParity,
				ownShift
			)
			this.addToSet(groupBusy, keys)
			if (e.teacherId) this.addKeys(teacherBusy, e.teacherId, keys)
			if (e.classroomId) this.addKeys(classroomBusy, e.classroomId, keys)

			// Паралельні підгрупи ділять одну клітинку — рахуємо день один раз.
			const cell = `${e.dayOfWeek}:${e.slotNumber}:${e.weekParity}`
			if (!lockedCells.has(cell)) {
				lockedCells.add(cell)
				dayLoad.set(e.dayOfWeek, (dayLoad.get(e.dayOfWeek) ?? 0) + 1)
			}
		}

		// Паралельна практика (обрані дні / частина дня), що триває весь період
		// розкладу, забирає клітинки сітки: пара там не відбулася б жодного разу.
		const period = await this.scheduleService.periodBoundsOf(schedule.id)
		for (const cell of weeklyBlockedCells(
			practices,
			period.validFrom,
			period.validTo,
			maxPairs
		)) {
			this.addToSet(
				groupBusy,
				this.weekKeys(
					cell.dayOfWeek,
					cell.slotNumber,
					'EVERY',
					ownShift
				)
			)
		}

		// ── Будуємо юніти ──────────────────────────────────────────────────────
		const lockedBudget = countCyclePairs(lockedEntries)
		const units = this.buildUnits(
			workingTerms,
			subjects,
			groupId,
			teachingWeeks,
			lockedBudget,
			warnings
		)

		// Щотижневі юніти важче розставити (потрібні обидва тижні) — спочатку.
		units.sort((a, b) => {
			if (a.isHalf !== b.isHalf) return a.isHalf ? 1 : -1
			return b.subLessons.length - a.subLessons.length
		})

		// ── Жадібна розстановка ────────────────────────────────────────────────
		const planned: PlannedEntry[] = []

		for (const unit of units) {
			const placement = this.placeUnit(
				unit,
				dayLoad,
				groupBusy,
				teacherBusy,
				classroomBusy,
				classrooms,
				maxPairs,
				ownShift
			)
			if (!placement) {
				warnings.push(
					`Не вдалося розставити: ${unit.subjectName} (${LESSON_TYPE_LABELS[unit.lessonType]}).`
				)
				continue
			}

			const keys = this.weekKeys(
				placement.day,
				placement.slot,
				placement.parity,
				ownShift
			)
			this.addToSet(groupBusy, keys)
			dayLoad.set(placement.day, (dayLoad.get(placement.day) ?? 0) + 1)

			placement.assignments.forEach((a, i) => {
				const sub = unit.subLessons[i]
				if (sub.teacherId)
					this.addKeys(teacherBusy, sub.teacherId, keys)
				if (a.classroomId)
					this.addKeys(classroomBusy, a.classroomId, keys)
				if (sub.teacherMissing) {
					warnings.push(
						`Немає викладача в навантаженні: ${unit.subjectName} (${LESSON_TYPE_LABELS[unit.lessonType]}).`
					)
				}
				if (!a.classroomId && classrooms.length > 0) {
					warnings.push(
						`Немає вільної аудиторії: ${unit.subjectName} (${LESSON_TYPE_LABELS[unit.lessonType]}).`
					)
				}
				planned.push({
					dayOfWeek: placement.day,
					slotNumber: placement.slot,
					weekParity: placement.parity,
					lessonType: unit.lessonType,
					subgroupNumber: sub.subgroupNumber,
					curriculumComponentTermId: unit.componentTermId,
					teacherId: sub.teacherId,
					classroomId: a.classroomId
				})
			})
		}

		const practiceWarning = this.practiceOverlapWarning(
			planned,
			practices,
			period
		)
		if (practiceWarning) warnings.push(practiceWarning)

		if (planned.length > 0) {
			await this.prisma.scheduleEntry.createMany({
				data: planned.map(p => ({ ...p, scheduleId: schedule.id }))
			})
		}
		await this.prisma.schedule.update({
			where: { id: schedule.id },
			data: { generatedAt: new Date() }
		})

		this.logger.log(
			`Generated schedule for group=${groupId} year=${academicYear} sem=${semesterNumber}: ` +
				`${planned.length} entries, ${warnings.length} warnings`
		)

		return {
			schedule: await this.scheduleService.toScheduleDto(schedule.id),
			warnings: [...new Set(warnings)]
		}
	}

	/**
	 * Масова генерація розкладу для ВСІХ груп, що мають РНП на цей рік+семестр.
	 * `dto.semesterNumber` — позиція в навчальному році (1 = осінній, 2 = весняний).
	 * Для кожної групи реальний номер семестру визначається з її WorkingCurriculum.
	 * Групи генеруються послідовно — кожна наступна враховує вже зайняті
	 * викладача/аудиторії попередніх (бо generate() читає чужі заняття з БД).
	 */
	public async generateAll(
		dto: GenerateAllSchedulesDto,
		userId: string
	): Promise<GenerateAllResultDto> {
		// DTO звужує semesterNumber до 1..2 (@Min(1) @Max(2)) — це позиція семестру
		// в навчальному році, а не наскрізний номер.
		const semesterPosition = dto.semesterNumber as 1 | 2

		if (dto.groupIds?.length && dto.courses?.length) {
			throw new BadRequestException(
				'Оберіть або конкретні групи, або курси — але не одночасно.'
			)
		}

		const eligible = await this.scheduleService.getEligibleGroups(
			dto.academicYear
		)
		const { selected, missingGroupIds } = selectGroupsForGeneration(
			eligible,
			{ groupIds: dto.groupIds, courses: dto.courses }
		)

		const results: GenerateAllResultDto['results'] = []

		// Наскрізний семестр визначаємо за парністю, а не за позицією в масиві:
		// порядок semesterNumbers[] схема не гарантує.
		const targets: (EligibleGroupDto & { actualSemester: number })[] = []
		for (const g of selected) {
			if (!g.hasWorkingCurriculum) {
				results.push({
					groupId: g.groupId,
					groupName: g.groupName,
					planSemesterNumber: 0,
					entries: 0,
					warnings: [
						`Немає робочого навчального плану на ${dto.academicYear}.`
					]
				})
				continue
			}
			const actualSemester = resolveSemesterForTerm(
				g.planSemesterNumbers,
				semesterPosition
			)
			if (actualSemester === null) {
				results.push({
					groupId: g.groupId,
					groupName: g.groupName,
					planSemesterNumber: 0,
					entries: 0,
					warnings: [
						`У РНП немає ${semesterPosition === 1 ? 'осіннього' : 'весняного'} ` +
							`семестру на ${dto.academicYear}.`
					]
				})
				continue
			}
			targets.push({ ...g, actualSemester })
		}

		// Явно замовлені групи, яких немає серед доступних, мають бути видні
		// диспетчеру — інакше він обрав 5 груп, отримав 3 і не розуміє чому.
		results.push(...(await this.describeMissingGroups(missingGroupIds)))

		let totalEntries = 0

		for (const g of targets) {
			const actualSemester = g.actualSemester
			try {
				const r = await this.generate(
					{
						groupId: g.groupId,
						academicYear: dto.academicYear,
						semesterNumber: actualSemester
					},
					userId
				)
				totalEntries += r.schedule.entries.length
				results.push({
					groupId: g.groupId,
					groupName: g.groupName,
					planSemesterNumber: actualSemester,
					entries: r.schedule.entries.length,
					warnings: r.warnings
				})
			} catch (e) {
				const message = e instanceof Error ? e.message : String(e)
				this.logger.warn(
					`generateAll: група ${g.groupName} — ${message}`
				)
				results.push({
					groupId: g.groupId,
					groupName: g.groupName,
					planSemesterNumber: actualSemester,
					entries: 0,
					warnings: [message]
				})
			}
		}

		this.logger.log(
			`generateAll year=${dto.academicYear} sem=${semesterPosition} (position): ` +
				`${targets.length} груп, ${totalEntries} занять` +
				(missingGroupIds.length > 0
					? `, недоступних ${missingGroupIds.length}`
					: '')
		)

		return {
			academicYear: dto.academicYear,
			term: semesterPosition,
			groupsProcessed: targets.length,
			totalEntries,
			results
		}
	}

	/**
	 * Рядки результату для явно замовлених груп, яких немає серед доступних:
	 * архівовані, без активної прив'язки до плану або з неіснуючим id.
	 */
	private async describeMissingGroups(
		groupIds: string[]
	): Promise<GenerateAllResultDto['results']> {
		if (groupIds.length === 0) return []

		const groups = await this.prisma.group.findMany({
			where: { id: { in: groupIds } },
			select: { id: true, name: true, archivedAt: true }
		})
		const byId = new Map(groups.map(g => [g.id, g]))

		return groupIds.map(id => {
			const group = byId.get(id)
			return {
				groupId: id,
				groupName: group?.name ?? id,
				planSemesterNumber: 0,
				entries: 0,
				warnings: [
					group === undefined
						? 'Групу не знайдено.'
						: group.archivedAt !== null
							? 'Групу заархівовано — розклад не складається.'
							: 'Група не має активної прив’язки до навчального плану.'
				]
			}
		})
	}

	// ── Snapshot (Фаза 2) ──────────────────────────────────────────────────────

	/**
	 * Зберігає стан розкладу ПЕРЕД генерацією — один знімок на розклад,
	 * кожна нова генерація перезаписує попередній.
	 */
	private async saveSnapshot(
		scheduleId: string,
		userId: string
	): Promise<void> {
		const [current, entries] = await Promise.all([
			this.prisma.schedule.findUnique({
				where: { id: scheduleId },
				select: { homeroomDayOfWeek: true, generatedAt: true }
			}),
			this.prisma.scheduleEntry.findMany({
				where: { scheduleId },
				select: {
					dayOfWeek: true,
					slotNumber: true,
					weekParity: true,
					lessonType: true,
					subgroupNumber: true,
					curriculumComponentTermId: true,
					teacherId: true,
					classroomId: true,
					onlineUrl: true,
					isLocked: true,
					dateFrom: true,
					dateTo: true
				}
			})
		])

		const data = {
			entries: toSnapshotEntries(entries),
			homeroomDayOfWeek: current?.homeroomDayOfWeek ?? null,
			previousGeneratedAt: current?.generatedAt ?? null,
			createdById: userId
		}

		await this.prisma.scheduleGenerationSnapshot.upsert({
			where: { scheduleId },
			create: { scheduleId, ...data },
			update: data
		})
	}

	// ── Units ──────────────────────────────────────────────────────────────────

	private buildUnits(
		workingTerms: readonly WorkloadTerm[],
		subjects: SubjectTeacherRow[],
		groupId: string,
		teachingWeeks: number,
		/** Пари циклу, вже зайняті закріпленими заняттями (Фаза 1). */
		lockedBudget: ReadonlyMap<string, number>,
		warnings: string[]
	): PlacementUnit[] {
		const units: PlacementUnit[] = []

		// Норму рахує спільне ядро — те саме, з якого будується пул
		// нерозставлених пар у конструкторі (Фаза 5).
		for (const demand of buildLessonDemand(workingTerms, teachingWeeks)) {
			const { componentTermId, lessonType, subjectName, subgroupCount } =
				demand

			// Закріплені заняття вже покрили частину норми РНП (Фаза 1).
			const locked =
				lockedBudget.get(
					lessonBudgetKey(componentTermId, lessonType)
				) ?? 0
			if (locked > demand.requiredPairs) {
				warnings.push(
					`Закріплених занять більше за норму РНП: ${subjectName} ` +
						`(${LESSON_TYPE_LABELS[lessonType]}) — ${locked} з ${demand.requiredPairs} пар циклу.`
				)
			}
			const remainingPairs = Math.max(0, demand.requiredPairs - locked)

			const fullCount = Math.floor(remainingPairs / 2)
			const halfCount = remainingPairs % 2
			if (fullCount === 0 && halfCount === 0) continue

			const buildSubLessons = (): SubLesson[] => {
				const subLessons: SubLesson[] = []
				for (let i = 0; i < subgroupCount; i++) {
					const subgroupNumber = subgroupCount > 1 ? i + 1 : null
					const teacher = resolveTeacher(
						subjects,
						componentTermId,
						groupId,
						lessonType,
						subgroupNumber
					)
					subLessons.push({
						subgroupNumber,
						teacherId: teacher?.id ?? null,
						teacherMissing: !teacher
					})
				}
				return subLessons
			}

			for (let i = 0; i < fullCount; i++) {
				units.push({
					componentTermId,
					subjectName,
					lessonType,
					isHalf: false,
					subLessons: buildSubLessons()
				})
			}
			if (halfCount) {
				units.push({
					componentTermId,
					subjectName,
					lessonType,
					isHalf: true,
					subLessons: buildSubLessons()
				})
			}
		}

		return units
	}

	// ── Placement ───────────────────────────────────────────────────────────────

	private placeUnit(
		unit: PlacementUnit,
		dayLoad: Map<number, number>,
		groupBusy: Set<string>,
		teacherBusy: Map<string, Set<string>>,
		classroomBusy: Map<string, Set<string>>,
		classrooms: GeneratorClassroom[],
		maxPairs: number,
		/** Зміна групи — входить у ключі зайнятості (Фаза 6). */
		shift: number
	): {
		day: number
		slot: number
		parity: WeekParity
		assignments: { classroomId: string | null }[]
	} | null {
		// Дні в порядку зростання навантаження (рівномірний розподіл).
		const days = [...WORKING_DAYS].sort(
			(a, b) => (dayLoad.get(a) ?? 0) - (dayLoad.get(b) ?? 0) || a - b
		)

		// Щотижневий юніт → лише EVERY. Половинний → ODD/EVEN.
		// Для половинних спершу «пакуємо» у клітинку, де протилежний тиждень уже зайнято
		// (чисельник+знаменник в одному слоті), потім — у будь-яку вільну.
		const parityOptions: WeekParity[] = unit.isHalf
			? ['ODD', 'EVEN']
			: ['EVERY']
		const passes: ('pack' | 'any')[] = unit.isHalf
			? ['pack', 'any']
			: ['any']

		for (const pass of passes) {
			for (const day of days) {
				for (let slot = 1; slot <= maxPairs; slot++) {
					for (const parity of parityOptions) {
						const keys = this.weekKeys(day, slot, parity, shift)
						if (!this.isFree(groupBusy, keys)) continue

						if (pass === 'pack') {
							const opposite = parity === 'ODD' ? 'EVEN' : 'ODD'
							if (
								!groupBusy.has(
									`${shift}:${day}:${slot}:${opposite}`
								)
							)
								continue
						}

						const teacherOk = unit.subLessons.every(s =>
							s.teacherId
								? this.isFree(
										teacherBusy.get(s.teacherId),
										keys
									)
								: true
						)
						if (!teacherOk) continue

						const assignments = this.assignClassrooms(
							unit.subLessons.length,
							unit.lessonType,
							keys,
							classroomBusy,
							classrooms
						)
						if (!assignments) continue

						return { day, slot, parity, assignments }
					}
				}
			}
		}
		return null
	}

	/**
	 * Підбирає окрему вільну аудиторію на кожне під-заняття — лише того типу,
	 * що допускає вид заняття (LESSON_CLASSROOM_TYPES, ті самі правила, що й
	 * конфлікт CLASSROOM_TYPE), у порядку переваги типів. Аудиторія без типу
	 * підходить будь-якому заняттю. null — у цьому слоті відповідних вільних не
	 * вистачило (шукаємо інший слот). Якщо аудиторій потрібного типу в коледжі
	 * немає взагалі — заняття без аудиторії (з попередженням), а не в невідповідній.
	 */
	private assignClassrooms(
		count: number,
		lessonType: LessonType,
		keys: string[],
		classroomBusy: Map<string, Set<string>>,
		classrooms: GeneratorClassroom[]
	): { classroomId: string | null }[] | null {
		const allowed = LESSON_CLASSROOM_TYPES[lessonType] ?? []
		const rank = (type: string | null): number =>
			type === null || allowed.length === 0
				? allowed.length
				: allowed.indexOf(type)
		const candidates = classrooms
			.filter(c => rank(c.type) >= 0)
			.sort((a, b) => rank(a.type) - rank(b.type))
		if (candidates.length === 0) {
			return Array.from({ length: count }, () => ({ classroomId: null }))
		}
		const chosen: string[] = []
		for (let i = 0; i < count; i++) {
			const free = candidates.find(
				c =>
					!chosen.includes(c.id) &&
					this.isFree(classroomBusy.get(c.id), keys)
			)
			if (!free) return null
			chosen.push(free.id)
		}
		return chosen.map(classroomId => ({ classroomId }))
	}

	/**
	 * Практика, що перекриває лише частину періоду, клітинок не блокує — у ці
	 * дні заняття просто не проводяться. Диспетчеру показуємо, скільки пар
	 * так випаде, щоб він за потреби переніс їх вручну.
	 */
	private practiceOverlapWarning(
		planned: readonly PlannedEntry[],
		practices: readonly PracticeWindow[],
		period: { validFrom: Date; validTo: Date }
	): string | null {
		if (practices.length === 0) return null
		const cells = new Map<string, PlannedEntry>()
		for (const p of planned) {
			cells.set(`${p.dayOfWeek}:${p.slotNumber}:${p.weekParity}`, p)
		}
		let missed = 0
		for (const cell of cells.values()) {
			missed += countPracticeHits(
				practices,
				cell,
				period.validFrom,
				period.validTo
			)
		}
		if (missed === 0) return null
		return (
			`На дні практики припадає ${missed} пар розкладу — у ці дні вони не проводяться. ` +
			'Норму вже зменшено на тижні суцільної практики; за потреби перенесіть пари вручну.'
		)
	}

	// ── Occupancy helpers ────────────────────────────────────────────────────────

	/**
	 * Ключі зайнятості. Зміна входить у ключ, бо пари 1-ї та 2-ї змін
	 * не перетинаються в часі (Фаза 6).
	 */
	private weekKeys(
		day: number,
		slot: number,
		parity: WeekParity,
		shift: number
	): string[] {
		return expandParity(parity).map(w => `${shift}:${day}:${slot}:${w}`)
	}

	private isFree(set: Set<string> | undefined, keys: string[]): boolean {
		if (!set) return true
		return keys.every(k => !set.has(k))
	}

	private addToSet(set: Set<string>, keys: string[]): void {
		for (const k of keys) set.add(k)
	}

	private addKeys(
		map: Map<string, Set<string>>,
		id: string,
		keys: string[]
	): void {
		let set = map.get(id)
		if (!set) {
			set = new Set<string>()
			map.set(id, set)
		}
		this.addToSet(set, keys)
	}

	// ── Teaching weeks ───────────────────────────────────────────────────────────
}
