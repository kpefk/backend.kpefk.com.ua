import {
	BadRequestException,
	Injectable,
	NotFoundException
} from '@nestjs/common'
import { Prisma } from '@prisma/client'

import { PrismaService } from '@/prisma/prisma.service'

import { componentNameEn } from './component-names.en'
import { DiplomaAutofillService } from './diploma-autofill.service'
import { splitSpeciality } from './diploma-context'
import { diplomaFieldsData } from './diploma-fields'
import { computeHonors } from './diploma-honors'
import {
	deriveComponents,
	normalizeName,
	type PlanComponent
} from './diploma-plan-components'
import { CreateDiplomaDto, SetSheetDto } from './dto/diploma.dto'

export type SheetSourceKind = 'plan' | 'template' | 'diploma'

export interface SheetSource {
	kind: SheetSourceKind
	id: string
	label: string
	/** Джерело тієї самої ОПП або групи, що й диплом. */
	suggested: boolean
}

export type SheetRow = Pick<
	Prisma.DiplomaComponentGetPayload<object>,
	'code' | 'nameUk' | 'nameEn' | 'type' | 'controlForm'
> & { ects: number | null }

/** Скільки останніх виданих дипломів пропонувати як зразок відомості. */
const DIPLOMA_SOURCES_LIMIT = 300

const ROW_SELECT = {
	code: true,
	nameUk: true,
	nameEn: true,
	ects: true,
	type: true,
	controlForm: true
} as const

/**
 * Дипломи випускників, яких немає в системі: створення картки без XML і
 * введення зведеної відомості цілим списком.
 */
@Injectable()
export class DiplomaManualService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly autofill: DiplomaAutofillService
	) {}

	// ── Картка ───────────────────────────────────────────────────────────────

	/** ОПП для вибору та значення, спільні з уже виданими дипломами. */
	public async formOptions(batchId?: string) {
		const shared = {
			universityPrintName: true,
			universityPrintNameEn: true,
			bossPost: true,
			bossPostEn: true,
			bossFio: true,
			bossFioEn: true,
			educationFormName: true
		} as const
		const [programs, specialities, inBatch, latest] = await Promise.all([
			this.prisma.educationalProgram.findMany({
				orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
				select: {
					id: true,
					name: true,
					studyProgramNameEn: true,
					isActive: true,
					specialty: { select: { code: true, name: true } }
				}
			}),
			// Англійської назви спеціальності в довіднику немає — її приносить
			// XML ЄДЕБО, тож беремо з раніше імпортованих дипломів.
			this.prisma.diploma.findMany({
				where: {
					specialityName: { not: null },
					specialityNameEn: { not: null }
				},
				distinct: ['specialityName', 'specialityNameEn'],
				orderBy: { createdAt: 'asc' },
				select: { specialityName: true, specialityNameEn: true }
			}),
			batchId
				? this.prisma.diploma.findFirst({
						where: { batchId },
						orderBy: { createdAt: 'desc' },
						select: {
							...shared,
							documentSeries: true,
							graduateDate: true,
							issueDate: true
						}
					})
				: null,
			this.prisma.diploma.findFirst({
				where: { universityPrintName: { not: null } },
				orderBy: { createdAt: 'desc' },
				select: shared
			})
		])
		const specialityEn = new Map(
			specialities.map(s => [
				normalizeName(splitSpeciality(s.specialityName).name),
				splitSpeciality(s.specialityNameEn).name
			])
		)

		return {
			programs: programs.map(p => ({
				id: p.id,
				name: p.name,
				nameEn: p.studyProgramNameEn,
				isActive: p.isActive,
				specialityName: `${p.specialty.code} ${p.specialty.name}`,
				specialityNameEn:
					specialityEn.get(normalizeName(p.specialty.name)) ?? null
			})),
			defaults: inBatch
				? {
						...inBatch,
						graduateDate:
							inBatch.graduateDate?.toISOString() ?? null,
						issueDate: inBatch.issueDate?.toISOString() ?? null
					}
				: latest
		}
	}

	public async create(
		dto: CreateDiplomaDto,
		userId: string
	): Promise<{ id: string; batchId: string }> {
		const batchName = dto.batchName?.trim()
		if (!dto.batchId && !batchName) {
			throw new BadRequestException('Оберіть партію або назвіть нову.')
		}
		return this.prisma.$transaction(async tx => {
			if (dto.batchId) {
				const { count } = await tx.diplomaBatch.updateMany({
					where: { id: dto.batchId },
					data: { count: { increment: 1 } }
				})
				if (count === 0) {
					throw new NotFoundException('Партію не знайдено.')
				}
			}
			const batchId =
				dto.batchId ??
				(
					await tx.diplomaBatch.create({
						data: {
							name: batchName!,
							importedById: userId,
							count: 1
						},
						select: { id: true }
					})
				).id
			const { id } = await tx.diploma.create({
				data: {
					...diplomaFieldsData(dto),
					lastNameUk: dto.lastNameUk.trim(),
					firstNameUk: dto.firstNameUk.trim(),
					batchId,
					isManual: true
				},
				select: { id: true }
			})
			return { id, batchId }
		})
	}

	/** Видаляє лише додане вручну: дипломи з XML належать замовленню ЄДЕБО. */
	public async remove(id: string): Promise<void> {
		const diploma = await this.prisma.diploma.findUnique({
			where: { id },
			select: { isManual: true, batchId: true }
		})
		if (!diploma) throw new NotFoundException('Диплом не знайдено.')
		if (!diploma.isManual) {
			throw new BadRequestException(
				'Диплом із замовлення ЄДЕБО окремо не видаляється.'
			)
		}
		await this.prisma.$transaction([
			this.prisma.diploma.delete({ where: { id } }),
			...(diploma.batchId
				? [
						this.prisma.diplomaBatch.update({
							where: { id: diploma.batchId },
							data: { count: { decrement: 1 } }
						})
					]
				: [])
		])
	}

	// ── Відомість ────────────────────────────────────────────────────────────

	/** Звідки взяти перелік компонентів; найімовірніші — першими. */
	public async sheetSources(diplomaId: string): Promise<SheetSource[]> {
		const diploma = await this.prisma.diploma.findUnique({
			where: { id: diplomaId },
			select: {
				programId: true,
				specialityName: true,
				studyGroupName: true,
				batchId: true
			}
		})
		if (!diploma) throw new NotFoundException('Диплом не знайдено.')

		const [curricula, templates, diplomas] = await Promise.all([
			this.prisma.curriculum.findMany({
				where: { versions: { some: { sections: { some: {} } } } },
				orderBy: { entryYear: 'desc' },
				select: {
					programId: true,
					entryYear: true,
					studyDurationMonths: true,
					program: {
						select: {
							name: true,
							specialty: { select: { code: true } }
						}
					},
					versions: {
						where: { sections: { some: {} } },
						orderBy: { versionNumber: 'desc' },
						take: 1,
						select: { id: true }
					}
				}
			}),
			this.prisma.diplomaTemplate.findMany({
				where: { components: { some: {} } },
				orderBy: { name: 'asc' },
				select: { id: true, name: true, specialtyCode: true }
			}),
			this.prisma.diploma.findMany({
				where: { id: { not: diplomaId }, components: { some: {} } },
				orderBy: { createdAt: 'desc' },
				take: DIPLOMA_SOURCES_LIMIT,
				select: {
					id: true,
					lastNameUk: true,
					firstNameUk: true,
					studyGroupName: true,
					specialityName: true,
					batchId: true,
					hasOwnSheet: true
				}
			})
		])

		const speciality = splitSpeciality(diploma.specialityName)
		// Одногрупники мають однаковий перелік — досить одного з групи.
		const seenGroups = new Set<string>()
		const samples = diplomas.filter(d => {
			if (d.hasOwnSheet || !d.studyGroupName) return true
			const key = `${d.batchId} ${d.studyGroupName}`
			if (seenGroups.has(key)) return false
			seenGroups.add(key)
			return true
		})

		const sources: SheetSource[] = [
			...curricula.map(c => ({
				kind: 'plan' as const,
				id: c.versions[0].id,
				label: `${c.program.specialty.code} ${c.program.name}, вступ ${c.entryYear}, ${c.studyDurationMonths} міс.`,
				suggested: c.programId === diploma.programId
			})),
			...templates.map(t => ({
				kind: 'template' as const,
				id: t.id,
				label: t.name,
				suggested:
					speciality.code !== null &&
					t.specialtyCode?.toUpperCase() === speciality.code
			})),
			...samples.map(d => ({
				kind: 'diploma' as const,
				id: d.id,
				label: [
					`${d.lastNameUk} ${d.firstNameUk}`,
					d.studyGroupName,
					d.specialityName
				]
					.filter(Boolean)
					.join(', '),
				suggested:
					speciality.name !== '' &&
					normalizeName(splitSpeciality(d.specialityName).name) ===
						normalizeName(speciality.name)
			}))
		]
		return sources.sort((a, b) => Number(b.suggested) - Number(a.suggested))
	}

	/** Рядки відомості з обраного джерела — без оцінок. */
	public async sourceRows(
		kind: SheetSourceKind,
		id: string
	): Promise<SheetRow[]> {
		const orderBy = { orderIndex: 'asc' } as const
		if (kind === 'plan') return this.planRows(id)
		const rows =
			kind === 'template'
				? await this.prisma.diplomaTemplateComponent.findMany({
						where: { templateId: id },
						orderBy,
						select: ROW_SELECT
					})
				: await this.prisma.diplomaComponent.findMany({
						where: { diplomaId: id },
						orderBy,
						select: ROW_SELECT
					})
		return this.translated(
			rows.map(r => ({
				...r,
				ects: r.ects === null ? null : Number(r.ects)
			}))
		)
	}

	/** Замінює відомість диплома цілком. Порожній список прибирає її. */
	public async saveSheet(id: string, dto: SetSheetDto): Promise<void> {
		const diploma = await this.prisma.diploma.findUnique({
			where: { id },
			select: { id: true }
		})
		if (!diploma) throw new NotFoundException('Диплом не знайдено.')

		const rows = await this.translated(
			dto.components.map(c => ({
				code: c.code ?? null,
				nameUk: c.nameUk.trim(),
				nameEn: c.nameEn ?? null,
				ects: c.ects ?? null,
				type: c.type,
				controlForm: c.controlForm ?? null,
				grade: c.grade ?? null
			}))
		)
		// Відзнака — лише за повним набором оцінок, як і в автозаповненні.
		const isComplete = rows.length > 0 && rows.every(r => r.grade !== null)

		await this.prisma.$transaction([
			this.prisma.diplomaComponent.deleteMany({
				where: { diplomaId: id }
			}),
			this.prisma.diplomaComponent.createMany({
				data: rows.map((r, orderIndex) => ({
					...r,
					diplomaId: id,
					orderIndex
				}))
			}),
			this.prisma.diploma.update({
				where: { id },
				data: {
					hasOwnSheet: rows.length > 0,
					isHonors: isComplete && computeHonors(rows)
				}
			})
		])
	}

	// ── Helpers ──────────────────────────────────────────────────────────────

	private async planRows(versionId: string): Promise<SheetRow[]> {
		const [plans, assignments] = await Promise.all([
			this.autofill.loadPlans([versionId]),
			this.prisma.groupCurriculumAssignment.findMany({
				where: { versionId },
				orderBy: { effectiveFrom: 'desc' },
				select: {
					electiveSelections: { select: { componentId: true } }
				}
			})
		])
		const plan: PlanComponent[] | undefined = plans.get(versionId)
		if (!plan) throw new NotFoundException('Навчальний план не знайдено.')
		// Вибір ВК випускника невідомий: пропонуємо вибір останньої групи плану.
		const chosen =
			assignments.find(a => a.electiveSelections.length > 0)
				?.electiveSelections ?? []
		return this.translated(
			deriveComponents(plan, {
				chosenComponentIds: new Set(chosen.map(s => s.componentId)),
				semesterGrades: new Map(),
				annualGrades: new Map()
			}).map(({ code, nameUk, ects, type, controlForm }) => ({
				code,
				nameUk,
				nameEn: null,
				ects,
				type,
				controlForm
			}))
		)
	}

	/** Дописує відомі англійські назви там, де їх немає. */
	private async translated<
		T extends { nameUk: string; nameEn: string | null }
	>(rows: readonly T[]): Promise<T[]> {
		if (rows.every(r => r.nameEn?.trim())) return [...rows]
		const translations = await this.autofill.loadTranslations()
		return rows.map(r => ({
			...r,
			nameEn: r.nameEn?.trim() || componentNameEn(r.nameUk, translations)
		}))
	}
}
