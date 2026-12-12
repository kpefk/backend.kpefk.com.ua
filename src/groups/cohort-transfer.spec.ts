import { GroupChangeReason } from '@prisma/client'

import {
	detectCohortTransfers,
	orderCohortTransfers,
	promotionAcademicYear
} from './cohort-transfer'

const promo = (from: string, to: string) => ({
	fromGroupId: from,
	toGroupId: to,
	reason: GroupChangeReason.COURSE_PROMOTION
})

describe('detectCohortTransfers', () => {
	it('бере ціль, куди перейшла більшість', () => {
		expect(
			detectCohortTransfers([
				promo('pi11', 'pi21'),
				promo('pi11', 'pi21'),
				promo('pi11', 'pi22')
			])
		).toEqual([{ fromGroupId: 'pi11', toGroupId: 'pi21' }])
	})

	it('ігнорує індивідуальні переведення й перше призначення', () => {
		expect(
			detectCohortTransfers([
				{
					fromGroupId: 'a',
					toGroupId: 'b',
					reason: GroupChangeReason.TRANSFER
				},
				{
					fromGroupId: null,
					toGroupId: 'b',
					reason: GroupChangeReason.EDEBO_SYNC
				}
			])
		).toEqual([])
	})
})

describe('orderCohortTransfers', () => {
	it('старший курс віддає раніше, ніж приймає молодший', () => {
		const { ordered, cyclic } = orderCohortTransfers([
			{ fromGroupId: 'pi11', toGroupId: 'pi21' },
			{ fromGroupId: 'pi21', toGroupId: 'pi31' },
			{ fromGroupId: 'fk11', toGroupId: 'fk21' }
		])
		expect(ordered.map(t => t.fromGroupId)).toEqual([
			'pi21',
			'pi11',
			'fk11'
		])
		expect(cyclic).toEqual([])
	})

	it('порядок не залежить від порядку вхідних пар', () => {
		const { ordered } = orderCohortTransfers([
			{ fromGroupId: 'pi21', toGroupId: 'pi31' },
			{ fromGroupId: 'pi11', toGroupId: 'pi21' }
		])
		expect(ordered.map(t => t.fromGroupId)).toEqual(['pi21', 'pi11'])
	})

	it('цикл не переноситься', () => {
		const { ordered, cyclic } = orderCohortTransfers([
			{ fromGroupId: 'a', toGroupId: 'b' },
			{ fromGroupId: 'b', toGroupId: 'a' }
		])
		expect(ordered).toEqual([])
		expect(cyclic).toHaveLength(2)
	})
})

describe('promotionAcademicYear', () => {
	it('з липня — наступний навчальний рік', () => {
		expect(promotionAcademicYear(new Date('2026-08-25T00:00:00Z'))).toBe(
			'2026-2027'
		)
		expect(promotionAcademicYear(new Date('2026-09-02T00:00:00Z'))).toBe(
			'2026-2027'
		)
		expect(promotionAcademicYear(new Date('2026-03-01T00:00:00Z'))).toBe(
			'2025-2026'
		)
	})
})
