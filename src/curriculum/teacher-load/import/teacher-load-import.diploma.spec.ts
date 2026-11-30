import { normalizeSubjectName } from './tariff-name-match'
import {
	classifyDiplomaRow,
	DiplomaPlanContext,
	DiplomaPlanRowInput,
	planDiplomaLoads
} from './teacher-load-import.diploma'

const emptyContext = (
	overrides: Partial<DiplomaPlanContext> = {}
): DiplomaPlanContext => ({
	quotaByTeacher: new Map(),
	assignedSupervisorsByTeacher: new Map(),
	reviewHoursByTeacher: new Map(),
	plannedHoursByTeacher: new Map(),
	...overrides
})

const row = (
	kind: DiplomaPlanRowInput['kind'],
	hours: number,
	sourceRow = 1,
	teacherId = 't1'
): DiplomaPlanRowInput => ({
	teacherId,
	teacherName: 'Селівончик Т.В.',
	sourceRow,
	kind,
	hours
})

// Назви взято з реальної тарифікації 2026/2027.
describe('classifyDiplomaRow', () => {
	it.each([
		['Рецензування ДП', 'REVIEW'],
		['Кваліфікаційна комісія', 'COMMITTEE'],
		['Керівник Кваліфікаційної роботи', 'SUPERVISION'],
		['Загальне керівництво ДП', 'GENERAL_SUPERVISION'],
		['Консультації з економічної частини ДП', 'CONSULTATION']
	])('«%s» → %s', (name, kind) => {
		expect(classifyDiplomaRow(normalizeSubjectName(name))).toBe(kind)
	})

	it.each([
		'Нормоконтроль',
		'Керівник практики',
		'Консультації з математики',
		'Технічна механіка'
	])('«%s» не дипломний рядок', name => {
		expect(classifyDiplomaRow(normalizeSubjectName(name))).toBeNull()
	})
})

describe('planDiplomaLoads', () => {
	it('рахує квоту як години / 16 (96 год → 6 робіт)', () => {
		const [plan] = planDiplomaLoads(
			[row('SUPERVISION', 96)],
			emptyContext()
		)
		expect(plan?.supervision).toMatchObject({
			hours: 96,
			proposedQuota: 6,
			currentQuota: null,
			change: 'NEW'
		})
		expect(plan?.warnings).toEqual([])
	})

	it('сумує години кількох рядків; квота вгору, а години — як у тарифікації', () => {
		const [plan] = planDiplomaLoads(
			[row('SUPERVISION', 96, 10), row('SUPERVISION', 12, 11)],
			emptyContext()
		)
		expect(plan?.supervision?.proposedQuota).toBe(7)
		expect(plan?.supervision?.plannedHours).toBe(108)
		expect(plan?.sourceRows).toEqual([10, 11])
	})

	it('Хорунжий: 72 год керівника → 5 робіт, але 72 год (не 80)', () => {
		const [plan] = planDiplomaLoads(
			[row('SUPERVISION', 72)],
			emptyContext()
		)
		expect(plan?.supervision).toMatchObject({
			proposedQuota: 5,
			plannedHours: 72
		})
	})

	it('загальне керівництво ДП додає години, але не роботи (Присада: 60 + 27)', () => {
		const [plan] = planDiplomaLoads(
			[row('SUPERVISION', 60), row('GENERAL_SUPERVISION', 27)],
			emptyContext()
		)
		expect(plan?.supervision).toMatchObject({
			hours: 60,
			generalHours: 27,
			proposedQuota: 4,
			plannedHours: 87
		})
	})

	it('консультант без керівництва: 0 робіт, години консультування (Селівончик: 54)', () => {
		const [plan] = planDiplomaLoads(
			[row('CONSULTATION', 54)],
			emptyContext()
		)
		expect(plan?.supervision).toMatchObject({
			proposedQuota: 0,
			consultationHours: 54,
			plannedHours: 54
		})
	})

	it('позначає SAME і DIFFERENT щодо збереженої квоти', () => {
		const same = planDiplomaLoads(
			[row('SUPERVISION', 96)],
			emptyContext({
				quotaByTeacher: new Map([['t1', 6]]),
				plannedHoursByTeacher: new Map([['t1', 96]])
			})
		)
		const different = planDiplomaLoads(
			[row('SUPERVISION', 96)],
			emptyContext({ quotaByTeacher: new Map([['t1', 4]]) })
		)
		expect(same[0]?.supervision?.change).toBe('SAME')
		expect(different[0]?.supervision?.change).toBe('DIFFERENT')
	})

	it('попереджає, коли понад 8 робіт або вже призначено більше за квоту', () => {
		const [over] = planDiplomaLoads(
			[row('SUPERVISION', 160)],
			emptyContext()
		)
		expect(over?.warnings.join(' ')).toContain('Понад 8 робіт')

		const [below] = planDiplomaLoads(
			[row('SUPERVISION', 32)],
			emptyContext({ assignedSupervisorsByTeacher: new Map([['t1', 5]]) })
		)
		expect(below?.warnings.join(' ')).toContain('Уже призначено 5')
	})

	it('рецензування зберігається годинами, комісія — лише довідково', () => {
		const [plan] = planDiplomaLoads(
			[row('REVIEW', 82), row('COMMITTEE', 28), row('CONSULTATION', 108)],
			emptyContext({ reviewHoursByTeacher: new Map([['t1', 40]]) })
		)
		expect(plan?.supervision).toMatchObject({
			proposedQuota: 0,
			plannedHours: 108
		})
		expect(plan?.review).toMatchObject({
			hours: 82,
			currentHours: 40,
			change: 'DIFFERENT'
		})
		expect(plan?.committeeHours).toBe(28)
		expect(plan?.consultationHours).toBe(108)
	})

	it('розділяє плани різних викладачів', () => {
		const plans = planDiplomaLoads(
			[row('SUPERVISION', 16, 1, 't1'), row('SUPERVISION', 32, 2, 't2')],
			emptyContext()
		)
		expect(plans.map(p => p.teacherId).sort()).toEqual(['t1', 't2'])
	})
})
