import type { Teacher } from '@prisma/client'
import { UserRole } from '@prisma/client'

import type { PrismaService } from '@/prisma/prisma.service'

import { StaffService } from './staff.service'

const teacher = {
	id: 't1',
	userId: null,
	personId: 123456,
	staffId: 42,
	lastName: 'Петренко',
	firstName: 'Олена',
	middleName: 'Іванівна',
	birthday: new Date('1980-05-01'),
	countryName: 'Україна',
	personSexName: 'Жіноча',
	positionName: 'Викладач'
} as unknown as Teacher

const PERSONAL = ['birthday', 'personSexName', 'countryName', 'personId']

describe('StaffService — мінімізація особистих даних', () => {
	const service = new StaffService({
		teacher: {
			findMany: jest.fn().mockResolvedValue([teacher]),
			findUnique: jest.fn().mockResolvedValue(teacher)
		}
	} as unknown as PrismaService)

	it.each([UserRole.STUDENT, UserRole.TEACHER, UserRole.SCHEDULE_DISPATCHER])(
		'%s не бачить особистих полів',
		async role => {
			const [listed] = await service.findAll(role)
			const single = await service.findById('t1', role)
			for (const view of [listed, single]) {
				for (const field of PERSONAL)
					expect(view).not.toHaveProperty(field)
				expect(view).toMatchObject({
					lastName: 'Петренко',
					positionName: 'Викладач'
				})
			}
		}
	)

	it.each([
		UserRole.HEAD_OF_DEPARTMENT,
		UserRole.DEPUTY_DIRECTOR,
		UserRole.DIRECTOR,
		UserRole.ADMINISTRATOR
	])('%s бачить повний запис', async role => {
		const single = await service.findById('t1', role)
		for (const field of PERSONAL) expect(single).toHaveProperty(field)
	})
})
