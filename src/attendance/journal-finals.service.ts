import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Injectable,
	NotFoundException
} from '@nestjs/common'
import {
	CurriculumSectionType,
	GradeOrigin,
	type GradeScale,
	GradeSheetKind,
	GradeSheetOutcome,
	GradeSheetStatus,
	type NationalGrade,
	type Prisma,
	SemesterGradeStatus,
	type TermControlForm
} from '@prisma/client'

import {
	effectiveControlForm,
	WORKING_OVERRIDES_ARGS
} from '@/curriculum/working-curricula/working-overrides'
import { SECTION_TO_SCALE } from '@/grades/grades.constants'
import { activeStudentWhere } from '@/libs/common/active-student'
import { PrismaService } from '@/prisma/prisma.service'

import { parseDateOnly } from './attendance.calendar'
import { isSystemAdmin } from './attendance.constants'
import type { Actor } from './attendance.service'
import type {
	AnnualUpdateDto,
	CreateGradeSheetDto,
	FinalsUpdateDto,
	JournalGridAccess,
	JournalGridEntryDto,
	JournalGridFinalsDto,
	JournalGridSheetDto,
	JournalGridStudentFinalDto,
	UpdateGradeSheetDto
} from './dto/journal-grid.dto'
import {
	ATTEMPT_BY_KIND,
	type EntryState,
	finalRange,
	isDebt,
	nationalFor,
	NEXT_KIND,
	passMark,
	sheetMode,
	storedControlForm,
	suggestAdmission,
	suggestAnnual,
	suggestCurrent,
	suggestFinal,
	type ThematicResult,
	validateEntry
} from './grade-sheet.logic'
import { type GridKey, JournalAccessService } from './journal-access.service'

const KIND_ORDER: GradeSheetKind[] = [
	GradeSheetKind.REGULAR,
	GradeSheetKind.RETAKE,
	GradeSheetKind.COMMISSION
]

const KIND_LABEL: Record<GradeSheetKind, string> = {
	[GradeSheetKind.REGULAR]: 'основна відомість',
	[GradeSheetKind.RETAKE]: 'відомість перескладання',
	[GradeSheetKind.COMMISSION]: 'комісійна відомість'
}

interface TermInfo {
	componentId: string
	rawControlForm: TermControlForm | null
	scale: GradeScale
	isSecondary: boolean
	/** Є семестр цього ж компонента в попередньому семестрі (для річної). */
	previousTermId: string | null
}

type SheetRow = Prisma.GradeSheetGetPayload<{ include: { entries: true } }>

export interface FinalsAudit {
	action: string
	targetId: string
	targetType: string
	metadata: Prisma.InputJsonValue
}

/**
 * Підсумкові колонки журналу: семестрова за атестаціями, допуск, результат
 * контролю у відомостях (основна → перескладання → комісія) і річна (ЗСО).
 *
 * Поки відомість відкрита, рядки — чернетка журналу. Закриття фіксує оцінки в
 * SemesterGrade (рейтинг, залікова, DOCX-відомість) і блокує редагування;
 * знову відкриває завідувач відділення / керівництво з причиною. Адміністратор
 * може змінити рядок і закритої відомості — оцінка одразу оновлюється в
 * SemesterGrade з позначкою «скоригована» та аудитом.
 */
@Injectable()
export class JournalFinalsService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly access: JournalAccessService
	) {}

	// ── Таблиця журналу ─────────────────────────────────────────────────────────

	/**
	 * Підсумкові колонки для таблиці. thematic — оцінки атестацій студента
	 * (у порядку колонок), щоб запропонувати семестрову й допуск.
	 */
	public async buildForGrid(
		key: GridKey,
		actor: Actor,
		access: JournalGridAccess,
		studentIds: readonly string[],
		thematic: ReadonlyMap<string, ThematicResult[]>
	): Promise<{
		finals: JournalGridFinalsDto
		byStudent: Map<string, JournalGridStudentFinalDto>
	}> {
		const term = await this.loadTerm(key.componentTermId)
		const mode = sheetMode(term.rawControlForm)
		const canManage = this.access.canManage(access)
		const admin = isSystemAdmin(actor.role)

		const [sheets, activeGrades, annuals, prevGrades, canReopen] =
			await Promise.all([
				this.loadSheets(key),
				this.prisma.semesterGrade.findMany({
					where: {
						curriculumComponentTermId: key.componentTermId,
						academicYear: key.academicYear,
						status: SemesterGradeStatus.ACTIVE,
						studentId: { in: [...studentIds] }
					}
				}),
				this.prisma.annualGrade.findMany({
					where: {
						curriculumComponentId: term.componentId,
						academicYear: key.academicYear,
						studentId: { in: [...studentIds] }
					}
				}),
				term.previousTermId
					? this.prisma.semesterGrade.findMany({
							where: {
								curriculumComponentTermId: term.previousTermId,
								academicYear: key.academicYear,
								status: SemesterGradeStatus.ACTIVE,
								studentId: { in: [...studentIds] }
							},
							select: { studentId: true, finalGrade: true }
						})
					: Promise.resolve([]),
				this.access.canReopen(key, actor)
			])

		const regular = sheets.find(s => s.kind === GradeSheetKind.REGULAR)
		const shown: JournalGridSheetDto[] = [
			regular
				? this.sheetDto(
						regular,
						canManage,
						admin,
						canReopen && !hasLaterSheet(sheets, regular.kind)
					)
				: {
						id: null,
						kind: GradeSheetKind.REGULAR,
						status: GradeSheetStatus.OPEN,
						number: null,
						controlDate: null,
						closedAt: null,
						reopenReason: null,
						canEdit: canManage,
						canClose: false,
						canReopen: false
					},
			...sheets
				.filter(s => s.kind !== GradeSheetKind.REGULAR)
				.map(s =>
					this.sheetDto(
						s,
						canManage,
						admin,
						canReopen && !hasLaterSheet(sheets, s.kind)
					)
				)
		]

		const next = this.nextSheet(sheets, term.scale)
		const showAnnual =
			term.isSecondary &&
			key.semesterNumber % 2 === 0 &&
			term.previousTermId !== null

		const activeBy = new Map(activeGrades.map(g => [g.studentId, g]))
		const annualBy = new Map(annuals.map(a => [a.studentId, a.value]))
		const prevBy = new Map(prevGrades.map(g => [g.studentId, g.finalGrade]))
		const entryMaps = shown.map(sh => {
			const row = sh.id ? sheets.find(s => s.id === sh.id) : undefined
			return new Map((row?.entries ?? []).map(e => [e.studentId, e]))
		})
		const regularEntries = entryMaps[0] ?? new Map()

		const byStudent = new Map<string, JournalGridStudentFinalDto>()
		for (const studentId of studentIds) {
			const results = thematic.get(studentId) ?? []
			const currentSuggestion = suggestCurrent(results, term.scale)
			const regularEntry = regularEntries.get(studentId)
			const current = regularEntry?.currentGrade ?? null
			const active = activeBy.get(studentId)

			const entries = shown.map((sh, i): JournalGridEntryDto | null => {
				const e = entryMaps[i]?.get(studentId)
				if (sh.kind !== GradeSheetKind.REGULAR && !e) return null
				return {
					admitted: e?.admitted ?? true,
					outcome: e?.outcome ?? null,
					finalGrade: e?.finalGrade ?? null,
					nationalGrade: e?.nationalGrade ?? null
				}
			})

			const thisTermGrade = active?.finalGrade ?? null
			const annualSource = [
				prevBy.get(studentId) ?? null,
				thisTermGrade
			].filter((g): g is number => g !== null)

			byStudent.set(studentId, {
				currentGrade: current,
				currentSuggestion,
				admissionSuggestion: suggestAdmission(results, term.scale),
				finalSuggestion: suggestFinal(
					mode,
					current ?? currentSuggestion.value,
					term.scale
				),
				entries,
				result: active
					? {
							finalGrade: active.finalGrade,
							nationalGrade: active.nationalGrade,
							attempt: active.attempt,
							isAdjusted: active.isAdjusted,
							origin: active.origin,
							fromJournal: active.gradeSheetId !== null
						}
					: null,
				recognized: isRecognized(active),
				annual: showAnnual
					? {
							value: annualBy.get(studentId) ?? null,
							suggestion: suggestAnnual(annualSource)
						}
					: null
			})
		}

		const { min, max } = finalRange(term.scale)
		return {
			finals: {
				mode,
				controlForm: storedControlForm(term.rawControlForm),
				finalMin: min,
				finalMax: max,
				passMark: passMark(term.scale),
				sheets: shown,
				nextKind: canManage ? next.kind : null,
				nextDebtors: next.debtors,
				showAnnual,
				canEditAnnual: showAnnual && canManage
			},
			byStudent
		}
	}

	// ── Збереження рядків (у транзакції журналу) ──────────────────────────────

	/**
	 * Готує зміни рядків відомостей і річних. Основна відомість створюється
	 * з першим рядком. Повертає операції та аудит.
	 */
	public async prepare(
		key: GridKey | undefined,
		finals: FinalsUpdateDto[],
		annual: AnnualUpdateDto[],
		actor: Actor
	): Promise<{
		ops: Prisma.PrismaPromise<unknown>[]
		audits: FinalsAudit[]
	}> {
		if (finals.length === 0 && annual.length === 0) {
			return { ops: [], audits: [] }
		}
		if (!key) {
			throw new BadRequestException(
				'Для підсумкових оцінок потрібен ключ журналу (key).'
			)
		}
		await this.access.assertCanManage(key, actor)
		const term = await this.loadTerm(key.componentTermId)
		const studentIds = new Set(
			(
				await this.prisma.student.findMany({
					where: { groupId: key.groupId, ...activeStudentWhere() },
					select: { id: true }
				})
			).map(s => s.id)
		)
		for (const item of [...finals, ...annual]) {
			if (!studentIds.has(item.studentId)) {
				throw new BadRequestException(
					'Один зі студентів не належить до цієї групи.'
				)
			}
		}

		const ops: Prisma.PrismaPromise<unknown>[] = []
		const audits: FinalsAudit[] = []
		if (finals.length > 0) {
			await this.prepareFinals(key, term, finals, actor, ops, audits)
		}
		if (annual.length > 0) {
			await this.prepareAnnual(key, term, annual, actor, ops, audits)
		}
		return { ops, audits }
	}

	public async writeAudits(
		actor: Actor,
		audits: FinalsAudit[]
	): Promise<void> {
		for (const a of audits) {
			await this.audit(
				actor,
				a.action,
				a.targetId,
				a.targetType,
				a.metadata
			)
		}
	}

	// ── Дії з відомостями ──────────────────────────────────────────────────────

	/** Відомість перескладання / комісійна для боржників попередньої. */
	public async createNextSheet(
		dto: CreateGradeSheetDto,
		actor: Actor
	): Promise<{ id: string }> {
		const key: GridKey = {
			groupId: dto.groupId,
			componentTermId: dto.componentTermId,
			academicYear: dto.academicYear,
			semesterNumber: dto.semesterNumber
		}
		await this.access.assertCanManage(key, actor)
		const term = await this.loadTerm(key.componentTermId)
		const sheets = await this.loadSheets(key)
		const next = this.nextSheet(sheets, term.scale)
		if (next.kind !== dto.kind || !next.from) {
			throw new BadRequestException(
				dto.kind === GradeSheetKind.RETAKE
					? 'Відомість перескладання створюється після закриття основної, якщо є боржники.'
					: dto.kind === GradeSheetKind.COMMISSION
						? 'Комісійна відомість створюється після закриття відомості перескладання, якщо є боржники.'
						: 'Основна відомість створюється автоматично з першою оцінкою.'
			)
		}
		const debtors = next.from.entries.filter(e => isDebt(e, term.scale))

		const created = await this.prisma.gradeSheet.create({
			data: {
				groupId: key.groupId,
				curriculumComponentTermId: key.componentTermId,
				academicYear: key.academicYear,
				semesterNumber: key.semesterNumber,
				kind: dto.kind,
				controlForm: next.from.controlForm,
				gradeScale: next.from.gradeScale,
				createdById: actor.userId,
				entries: {
					create: debtors.map(d => ({
						studentId: d.studentId,
						updatedById: actor.userId
					}))
				}
			}
		})
		await this.audit(
			actor,
			'GRADE_SHEET_CREATE',
			created.id,
			'GradeSheet',
			{
				kind: dto.kind,
				students: debtors.length
			}
		)
		return { id: created.id }
	}

	public async updateSheet(
		id: string,
		dto: UpdateGradeSheetDto,
		actor: Actor
	): Promise<void> {
		const sheet = await this.loadSheet(id)
		await this.access.assertCanManage(keyOf(sheet), actor)
		if (
			sheet.status === GradeSheetStatus.CLOSED &&
			!isSystemAdmin(actor.role)
		) {
			throw new ConflictException(
				'Відомість закрита — змінити її реквізити не можна.'
			)
		}
		await this.prisma.gradeSheet.update({
			where: { id },
			data: {
				number:
					dto.number === undefined
						? undefined
						: dto.number?.trim() || null,
				controlDate:
					dto.controlDate === undefined
						? undefined
						: dto.controlDate === null
							? null
							: parseDateOnly(dto.controlDate)
			}
		})
	}

	/**
	 * Закрити відомість: усі студенти мають допуск/результат; оцінки фіксуються
	 * в SemesterGrade (спроба за видом відомості), редагування блокується.
	 */
	public async closeSheet(id: string, actor: Actor): Promise<void> {
		const sheet = await this.loadSheet(id)
		const key = keyOf(sheet)
		await this.access.assertCanManage(key, actor)
		if (sheet.status === GradeSheetStatus.CLOSED) {
			throw new ConflictException('Відомість уже закрита.')
		}

		const mode = sheetMode(sheet.controlForm)
		const required = await this.requiredStudents(sheet)
		const entryBy = new Map(sheet.entries.map(e => [e.studentId, e]))

		const missing: string[] = []
		const invalid: string[] = []
		for (const s of required) {
			const e = entryBy.get(s.id)
			if (!e || (e.admitted && e.outcome === null)) {
				missing.push(s.personFIO)
				continue
			}
			const error = validateEntry(e, mode, sheet.gradeScale)
			if (error) invalid.push(`${s.personFIO}: ${error}`)
		}
		if (missing.length > 0) {
			throw new BadRequestException(
				`Не виставлено результат для ${missing.length} студ.: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}`
			)
		}
		if (invalid.length > 0) {
			throw new BadRequestException(invalid.slice(0, 3).join('; '))
		}

		const requiredIds = new Set(required.map(s => s.id))
		const changes = await this.prisma.$transaction(async tx => {
			const log: Prisma.InputJsonValue[] = []
			for (const e of sheet.entries) {
				if (!requiredIds.has(e.studentId)) continue
				const graded =
					e.admitted && e.outcome === GradeSheetOutcome.GRADED
				if (graded) {
					const sg = await this.upsertSemesterGrade(
						tx,
						sheet,
						e,
						actor
					)
					log.push({ studentId: e.studentId, ...sg })
				} else if (e.semesterGradeId) {
					await this.dropSemesterGrade(tx, e.semesterGradeId, e.id)
					log.push({ studentId: e.studentId, removed: true })
				}
			}
			await tx.gradeSheet.update({
				where: { id },
				data: {
					status: GradeSheetStatus.CLOSED,
					closedAt: new Date(),
					closedById: actor.userId
				}
			})
			return log
		})

		await this.audit(actor, 'GRADE_SHEET_CLOSE', id, 'GradeSheet', {
			kind: sheet.kind,
			changes
		})
	}

	/** Повторно відкрити: завідувач відділення / керівництво, з причиною. */
	public async reopenSheet(
		id: string,
		reason: string,
		actor: Actor
	): Promise<void> {
		const sheet = await this.loadSheet(id)
		if (!(await this.access.canReopen(keyOf(sheet), actor))) {
			throw new ForbiddenException(
				'Відкрити закриту відомість може завідувач відділення або керівництво.'
			)
		}
		if (sheet.status !== GradeSheetStatus.CLOSED) {
			throw new ConflictException('Відомість не закрита.')
		}
		const later = await this.prisma.gradeSheet.findFirst({
			where: {
				groupId: sheet.groupId,
				curriculumComponentTermId: sheet.curriculumComponentTermId,
				academicYear: sheet.academicYear,
				kind: {
					in: KIND_ORDER.slice(KIND_ORDER.indexOf(sheet.kind) + 1)
				}
			},
			select: { id: true }
		})
		if (later) {
			throw new ConflictException(
				'Вже створено наступну відомість (перескладання / комісія) — відкрийте її.'
			)
		}
		await this.prisma.gradeSheet.update({
			where: { id },
			data: {
				status: GradeSheetStatus.OPEN,
				reopenedAt: new Date(),
				reopenedById: actor.userId,
				reopenReason: reason.trim()
			}
		})
		await this.audit(actor, 'GRADE_SHEET_REOPEN', id, 'GradeSheet', {
			kind: sheet.kind,
			reason: reason.trim()
		})
	}

	/** Чи ведеться відомість дисципліни групи в журналі (для /grades). */
	public async hasJournalSheet(
		groupId: string,
		componentTermId: string,
		academicYear: string
	): Promise<boolean> {
		const sheet = await this.prisma.gradeSheet.findFirst({
			where: {
				groupId,
				curriculumComponentTermId: componentTermId,
				academicYear
			},
			select: { id: true }
		})
		return sheet !== null
	}

	// ── Internal: finals / annual ──────────────────────────────────────────────

	private async prepareFinals(
		key: GridKey,
		term: TermInfo,
		items: FinalsUpdateDto[],
		actor: Actor,
		ops: Prisma.PrismaPromise<unknown>[],
		audits: FinalsAudit[]
	): Promise<void> {
		const admin = isSystemAdmin(actor.role)
		const mode = sheetMode(term.rawControlForm)
		const sheets = await this.loadSheets(key)
		const recognizedIds = new Set(
			(
				await this.prisma.semesterGrade.findMany({
					where: {
						curriculumComponentTermId: key.componentTermId,
						academicYear: key.academicYear,
						status: SemesterGradeStatus.ACTIVE,
						gradeSheetId: null,
						origin: { not: GradeOrigin.REGULAR }
					},
					select: { studentId: true }
				})
			).map(g => g.studentId)
		)

		const seen = new Set<string>()
		for (const item of items) {
			const k = `${item.kind}:${item.studentId}`
			if (seen.has(k)) {
				throw new BadRequestException(
					'Рядок студента у відомості передано двічі.'
				)
			}
			seen.add(k)
		}

		// Основна відомість з'являється з першою оцінкою.
		let regular = sheets.find(s => s.kind === GradeSheetKind.REGULAR)
		if (!regular && items.some(i => i.kind === GradeSheetKind.REGULAR)) {
			regular = await this.prisma.gradeSheet.create({
				data: {
					groupId: key.groupId,
					curriculumComponentTermId: key.componentTermId,
					academicYear: key.academicYear,
					semesterNumber: key.semesterNumber,
					kind: GradeSheetKind.REGULAR,
					controlForm: storedControlForm(term.rawControlForm),
					gradeScale: term.scale,
					createdById: actor.userId
				},
				include: { entries: true }
			})
			sheets.push(regular)
		}

		const changesBySheet = new Map<string, Prisma.InputJsonValue[]>()
		for (const item of items) {
			const sheet = sheets.find(s => s.kind === item.kind)
			if (!sheet) {
				throw new NotFoundException(
					`${capitalize(KIND_LABEL[item.kind])} не знайдено.`
				)
			}
			const closed = sheet.status === GradeSheetStatus.CLOSED
			if (closed && !admin) {
				throw new ConflictException(
					`${capitalize(KIND_LABEL[sheet.kind])} закрита — зміни вносить адміністратор або після повторного відкриття.`
				)
			}
			if (
				item.kind === GradeSheetKind.REGULAR &&
				recognizedIds.has(item.studentId)
			) {
				throw new ConflictException(
					'Оцінку цього студента перезараховано — у журналі вона не змінюється.'
				)
			}
			const existing = sheet.entries.find(
				e => e.studentId === item.studentId
			)
			if (item.kind !== GradeSheetKind.REGULAR && !existing) {
				throw new BadRequestException(
					`Студента немає у відомості (${KIND_LABEL[item.kind]}).`
				)
			}
			if (
				item.currentGrade !== undefined &&
				item.kind !== GradeSheetKind.REGULAR
			) {
				throw new BadRequestException(
					'Семестрова ставиться лише в основній відомості.'
				)
			}

			const next = {
				currentGrade:
					item.currentGrade === undefined
						? (existing?.currentGrade ?? null)
						: item.currentGrade,
				admitted: item.admitted ?? existing?.admitted ?? true,
				outcome:
					item.outcome === undefined
						? (existing?.outcome ?? null)
						: item.outcome,
				finalGrade:
					item.finalGrade === undefined
						? (existing?.finalGrade ?? null)
						: item.finalGrade,
				nationalGrade:
					item.nationalGrade === undefined
						? (existing?.nationalGrade ?? null)
						: item.nationalGrade
			}
			// Недопуск знімає результат контролю.
			if (!next.admitted) {
				next.outcome = null
				next.finalGrade = null
				next.nationalGrade = null
			}
			if (next.outcome !== GradeSheetOutcome.GRADED) {
				next.finalGrade = null
				next.nationalGrade = null
			} else if (mode !== 'CREDIT' && next.finalGrade !== null) {
				next.nationalGrade = nationalFor(
					next.finalGrade,
					sheet.gradeScale
				)
			}
			if (next.currentGrade !== null) {
				const { min, max } = finalRange(term.scale)
				if (next.currentGrade < min || next.currentGrade > max) {
					throw new BadRequestException(
						`Семестрова з цієї дисципліни — від ${min} до ${max}.`
					)
				}
			}
			// Чернетка «оцінено, але ще без оцінки» дозволена до закриття відомості.
			const draftIncomplete =
				next.outcome === GradeSheetOutcome.GRADED &&
				next.finalGrade === null &&
				next.nationalGrade === null
			if (!draftIncomplete) {
				const error = validateEntry(
					next,
					sheetMode(sheet.controlForm),
					sheet.gradeScale
				)
				if (error) throw new BadRequestException(error)
			}

			ops.push(
				this.prisma.gradeSheetEntry.upsert({
					where: {
						sheetId_studentId: {
							sheetId: sheet.id,
							studentId: item.studentId
						}
					},
					create: {
						sheetId: sheet.id,
						studentId: item.studentId,
						...next,
						updatedById: actor.userId
					},
					update: { ...next, updatedById: actor.userId }
				})
			)

			// Закрита відомість (лише адміністратор): одразу синхронізуємо SemesterGrade.
			if (closed && existing) {
				ops.push(...this.syncClosedEntry(sheet, existing, next, actor))
			}

			const list = changesBySheet.get(sheet.id) ?? []
			list.push({
				studentId: item.studentId,
				before: existing
					? {
							currentGrade: existing.currentGrade,
							admitted: existing.admitted,
							outcome: existing.outcome,
							finalGrade: existing.finalGrade,
							nationalGrade: existing.nationalGrade
						}
					: null,
				after: next
			})
			changesBySheet.set(sheet.id, list)
		}

		for (const [sheetId, changes] of changesBySheet) {
			const sheet = sheets.find(s => s.id === sheetId)
			// Відкрита відомість — чернетка викладача; аудит — для закритої (адмін).
			if (sheet?.status === GradeSheetStatus.CLOSED) {
				audits.push({
					action: 'GRADE_SHEET_ENTRY_ADMIN_EDIT',
					targetId: sheetId,
					targetType: 'GradeSheet',
					metadata: { changes }
				})
			}
		}
	}

	/** Адміністратор змінює рядок закритої відомості — оновлюємо SemesterGrade. */
	private syncClosedEntry(
		sheet: SheetRow,
		existing: SheetRow['entries'][number],
		next: EntryState & { currentGrade: number | null },
		actor: Actor
	): Prisma.PrismaPromise<unknown>[] {
		const graded =
			next.admitted && next.outcome === GradeSheetOutcome.GRADED
		if (!existing.semesterGradeId) {
			if (graded) {
				throw new ConflictException(
					'Щоб виставити оцінку студенту без оцінки в закритій відомості, відкрийте її повторно.'
				)
			}
			return []
		}
		if (!graded) {
			throw new ConflictException(
				'Щоб зняти оцінку в закритій відомості, відкрийте її повторно.'
			)
		}
		return [
			this.prisma.semesterGrade.update({
				where: { id: existing.semesterGradeId },
				data: {
					finalGrade: next.finalGrade,
					nationalGrade: next.nationalGrade as NationalGrade,
					isAdjusted: true,
					recordedById: actor.userId
				}
			})
		]
	}

	private async prepareAnnual(
		key: GridKey,
		term: TermInfo,
		items: AnnualUpdateDto[],
		actor: Actor,
		ops: Prisma.PrismaPromise<unknown>[],
		audits: FinalsAudit[]
	): Promise<void> {
		if (
			!term.isSecondary ||
			key.semesterNumber % 2 !== 0 ||
			!term.previousTermId
		) {
			throw new BadRequestException(
				'Річна оцінка ставиться лише з предметів ЗСО у другому семестрі навчального року.'
			)
		}
		const existing = await this.prisma.annualGrade.findMany({
			where: {
				curriculumComponentId: term.componentId,
				academicYear: key.academicYear,
				studentId: { in: items.map(i => i.studentId) }
			}
		})
		const before = new Map(existing.map(e => [e.studentId, e.value]))
		const changes: Prisma.InputJsonValue[] = []
		for (const item of items) {
			const value = item.value ?? null
			const prev = before.get(item.studentId) ?? null
			if (value === prev) continue
			if (value === null) {
				ops.push(
					this.prisma.annualGrade.deleteMany({
						where: {
							studentId: item.studentId,
							curriculumComponentId: term.componentId,
							academicYear: key.academicYear
						}
					})
				)
			} else {
				ops.push(
					this.prisma.annualGrade.upsert({
						where: {
							studentId_curriculumComponentId_academicYear: {
								studentId: item.studentId,
								curriculumComponentId: term.componentId,
								academicYear: key.academicYear
							}
						},
						create: {
							studentId: item.studentId,
							curriculumComponentId: term.componentId,
							academicYear: key.academicYear,
							value,
							updatedById: actor.userId
						},
						update: { value, updatedById: actor.userId }
					})
				)
			}
			changes.push({
				studentId: item.studentId,
				before: prev,
				after: value
			})
		}
		// Річна коригуванню не підлягає (п.4.13) — кожна зміна виставленої в аудит.
		const corrections = changes.filter(
			c => (c as { before: number | null }).before !== null
		)
		if (corrections.length > 0) {
			audits.push({
				action: 'ANNUAL_GRADE_CORRECTION',
				targetId: term.componentId,
				targetType: 'CurriculumComponent',
				metadata: {
					academicYear: key.academicYear,
					changes: corrections
				}
			})
		}
	}

	// ── Internal: SemesterGrade ────────────────────────────────────────────────

	private async upsertSemesterGrade(
		tx: Prisma.TransactionClient,
		sheet: SheetRow,
		e: SheetRow['entries'][number],
		actor: Actor
	): Promise<{
		attempt: number
		finalGrade: number | null
		adjusted: boolean
	}> {
		const attempt = ATTEMPT_BY_KIND[sheet.kind]
		const nationalGrade = e.nationalGrade as NationalGrade
		const data = {
			finalGrade: e.finalGrade,
			nationalGrade,
			controlForm: sheet.controlForm,
			gradeScale: sheet.gradeScale,
			gradeSheetId: sheet.id,
			recordedById: actor.userId
		}

		const linked = e.semesterGradeId
			? await tx.semesterGrade.findUnique({
					where: { id: e.semesterGradeId }
				})
			: await tx.semesterGrade.findUnique({
					where: {
						studentId_curriculumComponentTermId_attempt: {
							studentId: e.studentId,
							curriculumComponentTermId:
								sheet.curriculumComponentTermId,
							attempt
						}
					}
				})

		if (linked) {
			const changed =
				linked.finalGrade !== e.finalGrade ||
				linked.nationalGrade !== nationalGrade
			// Скоригована — зміна вже зафіксованої журналом оцінки (повторне закриття).
			const adjusted =
				linked.isAdjusted || (changed && linked.gradeSheetId !== null)
			await tx.semesterGrade.update({
				where: { id: linked.id },
				data: {
					...data,
					isAdjusted: adjusted,
					status: SemesterGradeStatus.ACTIVE
				}
			})
			if (e.semesterGradeId !== linked.id) {
				await tx.gradeSheetEntry.update({
					where: { id: e.id },
					data: { semesterGradeId: linked.id }
				})
			}
			return { attempt, finalGrade: e.finalGrade, adjusted }
		}

		const previous = await tx.semesterGrade.findFirst({
			where: {
				studentId: e.studentId,
				curriculumComponentTermId: sheet.curriculumComponentTermId,
				attempt: { lt: attempt }
			},
			orderBy: { attempt: 'desc' },
			select: { id: true }
		})
		await tx.semesterGrade.updateMany({
			where: {
				studentId: e.studentId,
				curriculumComponentTermId: sheet.curriculumComponentTermId,
				status: SemesterGradeStatus.ACTIVE
			},
			data: { status: SemesterGradeStatus.SUPERSEDED }
		})
		const created = await tx.semesterGrade.create({
			data: {
				...data,
				studentId: e.studentId,
				curriculumComponentTermId: sheet.curriculumComponentTermId,
				academicYear: sheet.academicYear,
				attempt,
				status: SemesterGradeStatus.ACTIVE,
				previousAttemptId: previous?.id ?? null
			}
		})
		await tx.gradeSheetEntry.update({
			where: { id: e.id },
			data: { semesterGradeId: created.id }
		})
		return { attempt, finalGrade: e.finalGrade, adjusted: false }
	}

	/** Після повторного відкриття оцінку знято — видаляємо її, попередня спроба знову чинна. */
	private async dropSemesterGrade(
		tx: Prisma.TransactionClient,
		semesterGradeId: string,
		entryId: string
	): Promise<void> {
		const sg = await tx.semesterGrade.findUnique({
			where: { id: semesterGradeId }
		})
		await tx.gradeSheetEntry.update({
			where: { id: entryId },
			data: { semesterGradeId: null }
		})
		if (!sg) return
		await tx.semesterGrade.delete({ where: { id: sg.id } })
		if (sg.previousAttemptId) {
			await tx.semesterGrade.update({
				where: { id: sg.previousAttemptId },
				data: { status: SemesterGradeStatus.ACTIVE }
			})
		}
	}

	// ── Internal: misc ─────────────────────────────────────────────────────────

	private async requiredStudents(
		sheet: SheetRow
	): Promise<{ id: string; personFIO: string }[]> {
		if (sheet.kind !== GradeSheetKind.REGULAR) {
			return this.prisma.student.findMany({
				where: { id: { in: sheet.entries.map(e => e.studentId) } },
				select: { id: true, personFIO: true },
				orderBy: { personFIO: 'asc' }
			})
		}
		const [students, recognized] = await Promise.all([
			this.prisma.student.findMany({
				where: { groupId: sheet.groupId, ...activeStudentWhere() },
				select: { id: true, personFIO: true },
				orderBy: { personFIO: 'asc' }
			}),
			this.prisma.semesterGrade.findMany({
				where: {
					curriculumComponentTermId: sheet.curriculumComponentTermId,
					academicYear: sheet.academicYear,
					status: SemesterGradeStatus.ACTIVE,
					gradeSheetId: null,
					origin: { not: GradeOrigin.REGULAR }
				},
				select: { studentId: true }
			})
		])
		const skip = new Set(recognized.map(r => r.studentId))
		return students.filter(s => !skip.has(s.id))
	}

	/** Яку відомість можна створити наступною і скільки в ній боржників. */
	private nextSheet(
		sheets: SheetRow[],
		scale: GradeScale
	): { kind: GradeSheetKind | null; debtors: number; from: SheetRow | null } {
		const last = [...sheets].sort(
			(a, b) => KIND_ORDER.indexOf(b.kind) - KIND_ORDER.indexOf(a.kind)
		)[0]
		if (!last || last.status !== GradeSheetStatus.CLOSED) {
			return { kind: null, debtors: 0, from: null }
		}
		const kind = NEXT_KIND[last.kind] ?? null
		const debtors = last.entries.filter(e => isDebt(e, scale)).length
		return kind && debtors > 0
			? { kind, debtors, from: last }
			: { kind: null, debtors, from: null }
	}

	private sheetDto(
		s: SheetRow,
		canManage: boolean,
		admin: boolean,
		canReopen: boolean
	): JournalGridSheetDto {
		const open = s.status === GradeSheetStatus.OPEN
		return {
			id: s.id,
			kind: s.kind,
			status: s.status,
			number: s.number,
			controlDate: s.controlDate?.toISOString().slice(0, 10) ?? null,
			closedAt: s.closedAt?.toISOString() ?? null,
			reopenReason: s.reopenReason,
			canEdit: open ? canManage : admin,
			canClose: open && canManage,
			canReopen: !open && canReopen
		}
	}

	private loadSheets(key: GridKey): Promise<SheetRow[]> {
		return this.prisma.gradeSheet
			.findMany({
				where: {
					groupId: key.groupId,
					curriculumComponentTermId: key.componentTermId,
					academicYear: key.academicYear
				},
				include: { entries: true }
			})
			.then(rows =>
				rows.sort(
					(a, b) =>
						KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
				)
			)
	}

	private async loadSheet(id: string): Promise<SheetRow> {
		const sheet = await this.prisma.gradeSheet.findUnique({
			where: { id },
			include: { entries: true }
		})
		if (!sheet) throw new NotFoundException('Відомість не знайдено.')
		return sheet
	}

	private async loadTerm(componentTermId: string): Promise<TermInfo> {
		const term =
			await this.prisma.curriculumComponentTerm.findUniqueOrThrow({
				where: { id: componentTermId },
				select: {
					controlForm: true,
					semesterNumber: true,
					workingTerms: WORKING_OVERRIDES_ARGS,
					componentId: true,
					component: {
						select: {
							section: { select: { sectionType: true } },
							terms: {
								select: { id: true, semesterNumber: true }
							}
						}
					}
				}
			})
		const previous = term.component.terms.find(
			t => t.semesterNumber === term.semesterNumber - 1
		)
		const sectionType = term.component.section.sectionType
		return {
			componentId: term.componentId,
			rawControlForm: effectiveControlForm(
				term.controlForm,
				term.workingTerms
			),
			scale: SECTION_TO_SCALE[sectionType],
			isSecondary:
				sectionType === CurriculumSectionType.SECONDARY_EDUCATION,
			previousTermId: previous?.id ?? null
		}
	}

	private async audit(
		actor: Actor,
		action: string,
		targetId: string,
		targetType: string,
		metadata: Prisma.InputJsonValue
	): Promise<void> {
		try {
			await this.prisma.auditLog.create({
				data: {
					userId: actor.userId,
					action,
					targetId,
					targetType,
					metadata
				}
			})
		} catch {
			// аудит не повинен валити основну дію
		}
	}
}

/** Чи створено наступну відомість (тоді попередню вже не відкривають). */
function hasLaterSheet(
	sheets: readonly { kind: GradeSheetKind }[],
	kind: GradeSheetKind
): boolean {
	const order = KIND_ORDER.indexOf(kind)
	return sheets.some(s => KIND_ORDER.indexOf(s.kind) > order)
}

/** Перезараховано / мобільність поза журналом. */
function isRecognized(
	g: { origin: GradeOrigin; gradeSheetId: string | null } | undefined
): boolean {
	return !!g && g.gradeSheetId === null && g.origin !== GradeOrigin.REGULAR
}

function keyOf(sheet: {
	groupId: string
	curriculumComponentTermId: string
	academicYear: string
	semesterNumber: number
}): GridKey {
	return {
		groupId: sheet.groupId,
		componentTermId: sheet.curriculumComponentTermId,
		academicYear: sheet.academicYear,
		semesterNumber: sheet.semesterNumber
	}
}

function capitalize(s: string): string {
	return s.charAt(0).toUpperCase() + s.slice(1)
}
