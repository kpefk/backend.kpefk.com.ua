import { Injectable, NotFoundException } from '@nestjs/common'

import { PrismaService } from '@/prisma/prisma.service'

import { componentNameEn } from './component-names.en'
import { type DiplomaContext, EMPTY_CONTEXT } from './diploma-context'
import { DiplomaContextService } from './diploma-context.service'
import {
	DiplomaGeneratorService,
	type DiplomaRow
} from './diploma-generator.service'
import { REQUIRED_FIELDS } from './diploma-required-fields'
import type { TemplateFileKind } from './diploma-template.service'
import { extractDocxText } from './diploma.placeholders'
import { officialTemplate } from './official/official-template'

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

/** Текст шаблонів, за якими друкуватиметься диплом: з нього видно вжиті теги. */
export type TemplateTexts = Record<TemplateFileKind, string>

/** Випускника немає в системі: заповнюють не sync і плани, а форма диплома. */
const OWN_DATA = 'Внесіть у картці диплома, кнопка «Дані для диплома»'
const OWN_PROGRAM =
	'Оберіть ОПП у даних диплома; якщо її вибрано, синхронізуйте освітні програми з ЄДЕБО'
const PROGRAM_TEXTS =
	'Оберіть ОПП у даних диплома й перевірте тексти в розділі «Освітні програми»'
const OWN_HINTS: Readonly<Record<string, string>> = {
	programLengthUk: 'Обчислюється з кредитів відомості: введіть відомість',
	learningOutcomesUk: PROGRAM_TEXTS,
	learningOutcomesEn: PROGRAM_TEXTS,
	accreditationText: OWN_PROGRAM,
	contactsUk: 'Синхронізуйте інформацію про заклад з ЄДЕБО'
}

const MAX_NAMES = 5

/** «ОК, ЛК, АК та ще 3» — короткий перелік для підказки. */
function shortList(names: readonly string[]): string {
	const rest = names.length - MAX_NAMES
	return (
		names.slice(0, MAX_NAMES).join('; ') +
		(rest > 0 ? ` та ще ${rest}` : '')
	)
}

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
		const templates = new Map<string | null, TemplateTexts>()
		for (const d of diplomas) {
			const id = d.template?.id ?? null
			if (!templates.has(id)) {
				templates.set(id, await this.templateTexts(d.template))
			}
		}
		const items = diplomas.map(d => ({
			diplomaId: d.id,
			fullName: `${d.lastNameUk} ${d.firstNameUk}`.trim(),
			groupName: d.studyGroupName,
			issues: this.issuesOf(
				d,
				contexts.get(d.id) ?? EMPTY_CONTEXT,
				templates.get(d.template?.id ?? null)!
			)
		}))
		return {
			total: items.length,
			ready: items.filter(i => i.issues.length === 0).length,
			items
		}
	}

	/** Завантажений файл шаблону або, якщо його немає, вбудована форма. */
	public async templateTexts(
		template: DiplomaRow['template']
	): Promise<TemplateTexts> {
		const text = async (
			kind: TemplateFileKind,
			uploaded: Uint8Array | null | undefined
		): Promise<string> =>
			extractDocxText(
				uploaded ? Buffer.from(uploaded) : await officialTemplate(kind)
			)
		return {
			diploma: await text('diploma', template?.diplomaDocx),
			addendum: await text('addendum', template?.addendumDocx)
		}
	}

	/**
	 * Публічний для тестів. Поля, яких немає в шаблоні, не перевіряються: інакше
	 * додаток лише українською вимагав би англійських назв.
	 */
	public issuesOf(
		d: DiplomaRow,
		ctx: DiplomaContext,
		templates: TemplateTexts
	): ReadinessIssue[] {
		const data = this.generator.buildData(d, ctx)
		const uses = (kind: TemplateFileKind, key: string): boolean =>
			new RegExp(`\\{[#^]?${key}`).test(templates[kind])
		const issues: ReadinessIssue[] = REQUIRED_FIELDS.filter(
			f => !data[f.key] && f.docs.some(kind => uses(kind, f.key))
		).map(f => ({
			code: f.key,
			level: 'missing',
			message: f.label,
			hint: ctx.studentFound ? f.hint : (OWN_HINTS[f.key] ?? OWN_DATA)
		}))

		// Доданого вручну й так вносять без картки; після відомості нагадувати
		// нема про що.
		if (
			!ctx.studentFound &&
			!d.isManual &&
			(d.components.length === 0 ||
				d.components.some(c => c.grade === null))
		) {
			issues.push({
				code: 'studentNotFound',
				level: 'check',
				message: 'Випускника немає серед здобувачів системи',
				hint: 'Оцінок у системі немає: відкрийте диплом і введіть відомість'
			})
		}
		issues.push(...this.componentIssues(d, ctx))
		if (uses('addendum', 'nameEn')) {
			issues.push(...this.untranslatedComponents(d))
		}
		if (uses('addendum', 'occupations')) {
			issues.push(...this.occupationIssues(ctx))
		}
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
					hint: ctx.studentFound
						? 'Натисніть «Заповнити автоматично» або призначте шаблон'
						: 'Введіть відомість у картці диплома'
				}
			]
		}
		const issues: ReadinessIssue[] = []
		const ungraded = d.components.filter(c => c.grade === null)
		if (ungraded.length > 0) {
			issues.push({
				code: 'grades',
				level: 'missing',
				message: `Без оцінки: ${ungraded.length} з ${d.components.length}`,
				hint: shortList(ungraded.map(c => c.nameUk))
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

	private untranslatedComponents(d: DiplomaRow): ReadinessIssue[] {
		const names = d.components
			.filter(c => !c.nameEn?.trim() && !componentNameEn(c.nameUk))
			.map(c => c.nameUk)
		if (names.length === 0) return []
		return [
			{
				code: 'componentNamesEn',
				level: 'missing',
				message: `Без англійської назви: ${names.length} з ${d.components.length}`,
				hint: shortList(names)
			}
		]
	}

	/** П. 5.2 — «за наявності», тож порожній перелік лише варто перевірити. */
	private occupationIssues(ctx: DiplomaContext): ReadinessIssue[] {
		const hint =
			'Перенесіть зі стандарту спеціальності або ОПП у розділ «Освітні програми»'
		if (!ctx.occupationsUk?.trim()) {
			return [
				{
					code: 'occupationsUk',
					level: 'check',
					message: 'Перелік професій випускника (п. 5.2)',
					hint
				}
			]
		}
		if (ctx.occupationsEn?.trim()) return []
		return [
			{
				code: 'occupationsEn',
				level: 'missing',
				message: 'Перелік професій англійською (п. 5.2)',
				hint
			}
		]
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
