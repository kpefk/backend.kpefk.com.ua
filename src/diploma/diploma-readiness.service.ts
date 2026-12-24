import { Injectable, NotFoundException } from '@nestjs/common'

import { PrismaService } from '@/prisma/prisma.service'

import { type DiplomaContext, EMPTY_CONTEXT } from './diploma-context'
import { DiplomaContextService } from './diploma-context.service'
import {
	DiplomaGeneratorService,
	type DiplomaRow
} from './diploma-generator.service'
import { REQUIRED_FIELDS } from './diploma-required-fields'

export interface ReadinessIssue {
	/** Стабільний ключ — для групування однакових проблем партії. */
	code: string
	/** missing — у документі лишиться порожнє місце; check — варто перевірити. */
	level: 'missing' | 'check'
	message: string
	hint: string
}

export interface DiplomaReadiness {
	diplomaId: string
	fullName: string
	groupName: string | null
	issues: ReadinessIssue[]
}

const MAX_NAMES = 5

/** Що лишилось незаповненим у дипломах партії — до друку на бланках. */
@Injectable()
export class DiplomaReadinessService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly contexts: DiplomaContextService,
		private readonly generator: DiplomaGeneratorService
	) {}

	public async checkBatch(
		batchId: string
	): Promise<{ total: number; ready: number; items: DiplomaReadiness[] }> {
		const batch = await this.prisma.diplomaBatch.findUnique({
			where: { id: batchId },
			select: { id: true }
		})
		if (!batch) throw new NotFoundException('Партію не знайдено.')

		const diplomas = await this.prisma.diploma.findMany({
			where: { batchId },
			orderBy: [{ lastNameUk: 'asc' }, { firstNameUk: 'asc' }],
			include: {
				components: { orderBy: { orderIndex: 'asc' } },
				template: true
			}
		})
		const contexts = await this.contexts.load(diplomas)
		const items = diplomas.map(d => ({
			diplomaId: d.id,
			fullName: `${d.lastNameUk} ${d.firstNameUk}`.trim(),
			groupName: d.studyGroupName,
			issues: this.issuesOf(d, contexts.get(d.id) ?? EMPTY_CONTEXT)
		}))
		return {
			total: items.length,
			ready: items.filter(i => i.issues.length === 0).length,
			items
		}
	}

	/** Публічний для тестів. */
	public issuesOf(d: DiplomaRow, ctx: DiplomaContext): ReadinessIssue[] {
		const data = this.generator.buildData(d, ctx)
		const issues: ReadinessIssue[] = REQUIRED_FIELDS.filter(
			f => !data[f.key]
		).map(f => ({
			code: f.key,
			level: 'missing',
			message: f.label,
			hint: f.hint
		}))

		issues.push(...this.componentIssues(d, ctx))
		issues.push(...this.accreditationIssues(d, ctx))

		if (ctx.curriculumYearMismatch) {
			issues.push({
				code: 'curriculumYear',
				level: 'check',
				message: 'Рік вступу здобувача не збігається з планом групи',
				hint: 'Перевірте компоненти й кредити: план належить іншому набору'
			})
		}
		if (ctx.professionalQualificationUk) {
			issues.push({
				code: 'professionalQualification',
				level: 'check',
				message: `Професійна кваліфікація: ${ctx.professionalQualificationUk}`,
				hint: 'Узято з картки ЄДЕБО. Англійської назви там немає — допишіть у диплом'
			})
		}
		if (ctx.specializationUk) {
			issues.push({
				code: 'specializationEn',
				level: 'check',
				message: `Спеціалізація: ${ctx.specializationUk}`,
				hint: 'Англійської назви в ЄДЕБО немає — допишіть у диплом'
			})
		}
		if (d.entryDocumentUk?.includes('___')) {
			issues.push({
				code: 'entryDocumentCountry',
				level: 'missing',
				message: 'Країна видачі іноземного документа про освіту',
				hint: 'ЄДЕБО її не передає — допишіть у додаток'
			})
		}
		return issues
	}

	private componentIssues(
		d: DiplomaRow,
		ctx: DiplomaContext
	): ReadinessIssue[] {
		if (d.components.length === 0) {
			return [
				{
					code: 'components',
					level: 'missing',
					message: 'Немає освітніх компонентів (п. 4.3)',
					hint: 'Натисніть «Заповнити автоматично» або призначте шаблон'
				}
			]
		}
		const issues: ReadinessIssue[] = []
		const ungraded = d.components.filter(c => c.grade === null)
		if (ungraded.length > 0) {
			const names = ungraded.slice(0, MAX_NAMES).map(c => c.nameUk)
			const rest = ungraded.length - names.length
			issues.push({
				code: 'grades',
				level: 'missing',
				message: `Без оцінки: ${ungraded.length} з ${d.components.length}`,
				hint: names.join('; ') + (rest > 0 ? ` та ще ${rest}` : '')
			})
		}
		const total = d.components.reduce((s, c) => s + Number(c.ects ?? 0), 0)
		if (
			ctx.curriculum &&
			Math.abs(total - ctx.curriculum.totalEcts) > 0.05
		) {
			issues.push({
				code: 'ects',
				level: 'check',
				message: `Сума кредитів ${total}, а за планом ${ctx.curriculum.totalEcts}`,
				hint: 'Можливо, не обрано вибіркові компоненти'
			})
		}
		const hasThesis = d.components.some(
			c => c.type === 'ATTESTATION' && /робот|про[єе]кт/i.test(c.nameUk)
		)
		if (hasThesis && !d.qualificationWorkTitleUk?.trim()) {
			issues.push({
				code: 'thesisTitle',
				level: 'check',
				message: 'Тема кваліфікаційної роботи',
				hint: 'Внесіть у картці диплома'
			})
		}
		return issues
	}

	private accreditationIssues(
		d: DiplomaRow,
		ctx: DiplomaContext
	): ReadinessIssue[] {
		const endDate = ctx.accreditation?.endDate
		const issueDate = d.issueDate
		if (!endDate || !issueDate || new Date(endDate) >= issueDate) return []
		return [
			{
				code: 'accreditationExpired',
				level: 'check',
				message:
					'Строк дії акредитації ОПП закінчується до дати видачі диплома',
				hint: 'Перевірте чинний сертифікат у ЄДЕБО'
			}
		]
	}
}
