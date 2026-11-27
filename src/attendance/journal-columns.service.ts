import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Injectable,
	NotFoundException
} from '@nestjs/common'
import { type Prisma, UserRole } from '@prisma/client'

import { SECTION_TO_SCALE } from '@/grades/grades.constants'
import { activeStudentWhere } from '@/libs/common/active-student'
import { PrismaService } from '@/prisma/prisma.service'

import {
	academicYearOf,
	parseDateOnly,
	semesterMatchesTerm,
	termOf
} from './attendance.calendar'
import { isElevated, isSystemAdmin } from './attendance.constants'
import type { Actor } from './attendance.service'
import { AttendanceService } from './attendance.service'
import type {
	CreateJournalColumnDto,
	JournalColumnDto,
	ThematicGradeUpdateDto,
	UpdateJournalColumnDto
} from './dto/journal-grid.dto'
import { type GridKey, JournalAccessService } from './journal-access.service'
import { thematicRange } from './thematic'

/** Зміна оцінки атестації — для аудиту. */
interface ThematicChange {
	studentId: string
	before: { value: number | null; notAttested: boolean } | null
	after: { value: number | null; notAttested: boolean } | null
}

export interface ThematicAudit {
	columnId: string
	changes: ThematicChange[]
}

interface ColumnRow {
	id: string
	groupId: string
	curriculumComponentTermId: string
	academicYear: string
	semesterNumber: number
	title: string
	date: Date
}

/**
 * Колонки тематичних оцінок / проміжних атестацій і оцінки в них
 * (Положення про оцінювання КПЕФК п.2.5, 3.4–3.14).
 *
 * Колонками керує викладач дисципліни або керівництво. Оцінки змінюються в
 * тому ж вікні, що й відмітки занять (за датою атестації): викладач — 30 днів,
 * керівництво — семестр, адміністратор — будь-коли. Тематичні оцінки не
 * підлягають коригуванню (п.3.14), тож кожна зміна вже виставленої оцінки
 * пишеться в аудит, хоч би хто її змінив.
 */
@Injectable()
export class JournalColumnsService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly access: JournalAccessService,
		private readonly attendance: AttendanceService
	) {}

	// ── Columns ────────────────────────────────────────────────────────────────

	public async createColumn(
		dto: CreateJournalColumnDto,
		actor: Actor
	): Promise<JournalColumnDto> {
		const key: GridKey = {
			groupId: dto.groupId,
			componentTermId: dto.componentTermId,
			academicYear: dto.academicYear,
			semesterNumber: dto.semesterNumber
		}
		await this.access.assertCanManage(key, actor)
		const date = this.validColumnDate(dto.date, key)

		const created = await this.prisma.journalColumn.create({
			data: {
				groupId: key.groupId,
				curriculumComponentTermId: key.componentTermId,
				academicYear: key.academicYear,
				semesterNumber: key.semesterNumber,
				title: dto.title.trim(),
				date,
				createdById: actor.userId
			}
		})
		await this.audit(actor, 'JOURNAL_COLUMN_CREATE', created.id, {
			title: created.title,
			date: dto.date
		})
		return toColumnDto(created)
	}

	public async updateColumn(
		id: string,
		dto: UpdateJournalColumnDto,
		actor: Actor
	): Promise<JournalColumnDto> {
		const column = await this.loadColumn(id)
		const key = keyOf(column)
		await this.access.assertCanManage(key, actor)
		const date =
			dto.date === undefined
				? undefined
				: this.validColumnDate(dto.date, key)

		const updated = await this.prisma.journalColumn.update({
			where: { id },
			data: { title: dto.title?.trim(), date }
		})
		await this.audit(actor, 'JOURNAL_COLUMN_UPDATE', id, {
			before: { title: column.title, date: toDateString(column.date) },
			after: { title: updated.title, date: toDateString(updated.date) }
		})
		return toColumnDto(updated)
	}

	/**
	 * Видалити колонку. Колонку з виставленими оцінками видаляє лише
	 * адміністратор (оцінки — частина журналу).
	 */
	public async deleteColumn(id: string, actor: Actor): Promise<void> {
		const column = await this.loadColumn(id)
		await this.access.assertCanManage(keyOf(column), actor)

		const graded = await this.prisma.journalColumnGrade.count({
			where: {
				columnId: id,
				OR: [{ value: { not: null } }, { notAttested: true }]
			}
		})
		if (graded > 0 && !isSystemAdmin(actor.role)) {
			throw new ConflictException(
				'У колонці вже є оцінки — спершу очистіть їх або зверніться до адміністратора.'
			)
		}

		await this.prisma.journalColumn.delete({ where: { id } })
		await this.audit(actor, 'JOURNAL_COLUMN_DELETE', id, {
			title: column.title,
			date: toDateString(column.date),
			gradedStudents: graded
		})
	}

	// ── Grades ─────────────────────────────────────────────────────────────────

	/**
	 * Перевіряє оцінки атестацій і готує операції (транзакцію виконує
	 * JournalGridService разом із клітинками занять).
	 */
	public async prepareGrades(
		items: ThematicGradeUpdateDto[],
		actor: Actor
	): Promise<{
		ops: Prisma.PrismaPromise<unknown>[]
		audits: ThematicAudit[]
	}> {
		const byColumn = new Map<string, ThematicGradeUpdateDto[]>()
		for (const item of items) {
			const list = byColumn.get(item.columnId) ?? []
			list.push(item)
			byColumn.set(item.columnId, list)
		}
		if (byColumn.size === 0) return { ops: [], audits: [] }

		const columns = await this.prisma.journalColumn.findMany({
			where: { id: { in: [...byColumn.keys()] } }
		})
		if (columns.length !== byColumn.size) {
			throw new NotFoundException('Одну з колонок атестації не знайдено.')
		}

		const ops: Prisma.PrismaPromise<unknown>[] = []
		const audits: ThematicAudit[] = []
		for (const column of columns) {
			const list = byColumn.get(column.id) ?? []
			const prepared = await this.prepareColumnGrades(column, list, actor)
			ops.push(...prepared.ops)
			if (prepared.changes.length > 0) {
				audits.push({ columnId: column.id, changes: prepared.changes })
			}
		}
		return { ops, audits }
	}

	/**
	 * Аудит: керівництво й адміністратор — усі зміни; викладач — лише зміни вже
	 * виставлених оцінок (коригування тематичних, п.3.14).
	 */
	public async auditGrades(
		actor: Actor,
		audits: ThematicAudit[]
	): Promise<void> {
		for (const a of audits) {
			const changes = isElevated(actor.role)
				? a.changes
				: a.changes.filter(c => c.before !== null)
			if (changes.length === 0) continue
			await this.audit(actor, 'JOURNAL_THEMATIC_SAVE', a.columnId, {
				changes: changes as unknown as Prisma.InputJsonValue
			})
		}
	}

	/** Чи може користувач змінювати оцінки колонки з такою датою. */
	public canEditGrades(date: Date, role: UserRole): boolean {
		return this.attendance.isWritable(date, role)
	}

	// ── Internal ───────────────────────────────────────────────────────────────

	private async prepareColumnGrades(
		column: ColumnRow,
		items: ThematicGradeUpdateDto[],
		actor: Actor
	): Promise<{
		ops: Prisma.PrismaPromise<unknown>[]
		changes: ThematicChange[]
	}> {
		await this.access.assertCanManage(keyOf(column), actor)
		if (!this.canEditGrades(column.date, actor.role)) {
			throw new ForbiddenException(
				`Оцінки атестації «${column.title}» змінювати вже не можна — поза дозволеним періодом для вашої ролі.`
			)
		}
		if (new Set(items.map(i => i.studentId)).size !== items.length) {
			throw new BadRequestException(
				'Оцінку одного студента в колонці передано двічі.'
			)
		}

		const [students, term] = await Promise.all([
			this.prisma.student.findMany({
				where: {
					groupId: column.groupId,
					id: { in: items.map(i => i.studentId) },
					...activeStudentWhere()
				},
				select: { id: true }
			}),
			this.prisma.curriculumComponentTerm.findUniqueOrThrow({
				where: { id: column.curriculumComponentTermId },
				select: {
					component: {
						select: { section: { select: { sectionType: true } } }
					}
				}
			})
		])
		if (students.length !== items.length) {
			throw new BadRequestException(
				'Один зі студентів не належить до цієї групи.'
			)
		}

		const { min, max } = thematicRange(
			SECTION_TO_SCALE[term.component.section.sectionType]
		)
		for (const i of items) {
			if (i.notAttested && i.value != null) {
				throw new BadRequestException(
					'Не можна одночасно поставити оцінку і «н/а».'
				)
			}
			if (i.value != null && (i.value < min || i.value > max)) {
				throw new BadRequestException(
					`Оцінка атестації з цієї дисципліни — від ${min} до ${max}.`
				)
			}
		}

		const existing = await this.prisma.journalColumnGrade.findMany({
			where: {
				columnId: column.id,
				studentId: { in: items.map(i => i.studentId) }
			},
			select: { studentId: true, value: true, notAttested: true }
		})
		const before = new Map(existing.map(e => [e.studentId, e]))

		const ops: Prisma.PrismaPromise<unknown>[] = []
		const changes: ThematicChange[] = []
		for (const i of items) {
			const prev = before.get(i.studentId)
			const value = i.value ?? null
			const notAttested = i.notAttested === true
			const empty = value === null && !notAttested
			const prevState =
				prev && (prev.value !== null || prev.notAttested)
					? { value: prev.value, notAttested: prev.notAttested }
					: null
			const nextState = empty ? null : { value, notAttested }

			if (
				(prevState === null) !== (nextState === null) ||
				(prevState !== null &&
					nextState !== null &&
					(prevState.value !== nextState.value ||
						prevState.notAttested !== nextState.notAttested))
			) {
				changes.push({
					studentId: i.studentId,
					before: prevState,
					after: nextState
				})
			}

			if (empty) {
				if (prev) {
					ops.push(
						this.prisma.journalColumnGrade.deleteMany({
							where: {
								columnId: column.id,
								studentId: i.studentId
							}
						})
					)
				}
				continue
			}
			ops.push(
				this.prisma.journalColumnGrade.upsert({
					where: {
						columnId_studentId: {
							columnId: column.id,
							studentId: i.studentId
						}
					},
					create: {
						columnId: column.id,
						studentId: i.studentId,
						value,
						notAttested,
						updatedById: actor.userId
					},
					update: { value, notAttested, updatedById: actor.userId }
				})
			)
		}
		return { ops, changes }
	}

	/** Дата атестації: у межах навчального року й семестру, не в майбутньому. */
	private validColumnDate(value: string, key: GridKey): Date {
		const date = parseDateOnly(value)
		const now = new Date()
		const today = new Date(
			Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
		)
		if (date.getTime() > today.getTime()) {
			throw new BadRequestException(
				'Дата атестації не може бути в майбутньому.'
			)
		}
		if (
			academicYearOf(date) !== key.academicYear ||
			!semesterMatchesTerm(key.semesterNumber, termOf(date))
		) {
			throw new BadRequestException(
				`Дата атестації має бути в межах ${key.semesterNumber} семестру ${key.academicYear} н. р.`
			)
		}
		return date
	}

	private async loadColumn(id: string): Promise<ColumnRow> {
		const column = await this.prisma.journalColumn.findUnique({
			where: { id }
		})
		if (!column)
			throw new NotFoundException('Колонку атестації не знайдено.')
		return column
	}

	private async audit(
		actor: Actor,
		action: string,
		targetId: string,
		metadata: Prisma.InputJsonValue
	): Promise<void> {
		try {
			await this.prisma.auditLog.create({
				data: {
					userId: actor.userId,
					action,
					targetId,
					targetType: 'JournalColumn',
					metadata
				}
			})
		} catch {
			// аудит не повинен валити основну дію
		}
	}
}

function keyOf(column: ColumnRow): GridKey {
	return {
		groupId: column.groupId,
		componentTermId: column.curriculumComponentTermId,
		academicYear: column.academicYear,
		semesterNumber: column.semesterNumber
	}
}

function toDateString(date: Date): string {
	return date.toISOString().slice(0, 10)
}

function toColumnDto(c: {
	id: string
	title: string
	date: Date
}): JournalColumnDto {
	return { id: c.id, title: c.title, date: toDateString(c.date) }
}
