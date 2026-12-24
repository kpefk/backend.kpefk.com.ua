import { Injectable, NotFoundException } from '@nestjs/common'
import { Teacher, UserRole } from '@prisma/client'

import { PrismaService } from '@/prisma/prisma.service'

import { STAFF_MANAGE_ROLES } from './attestations.constants'

/**
 * Особисті дані викладача, які бачить лише керівництво (STAFF_MANAGE_ROLES).
 * Закон №2297-VI ст. 6 — мінімізація: студентам і викладачам у розкладі,
 * кабінетах і навантаженні потрібні ПІБ і посада, а не дата народження чи
 * код фізособи ЄДЕБО.
 */
type PersonalField =
	'birthday' | 'personSexName' | 'countryName' | 'personId' | 'personCode'

/** Викладач у відповіді API: повний для керівництва, без особистих полів для решти. */
export type StaffView = Teacher | Omit<Teacher, PersonalField>

function canSeePersonalData(role: UserRole): boolean {
	return (STAFF_MANAGE_ROLES as readonly UserRole[]).includes(role)
}

/**
 * Сервіс для роботи зі списком викладачів.
 * Дані синхронізуються з ЄДЕБО через EdboSyncService.
 */
@Injectable()
export class StaffService {
	public constructor(private readonly prisma: PrismaService) {}

	/**
	 * Повертає повний список викладачів, відсортований за прізвищем і ім'ям.
	 * Включає поле userId — наявність облікового запису в системі.
	 */
	public async findAll(role: UserRole): Promise<StaffView[]> {
		const teachers = await this.prisma.teacher.findMany({
			orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }]
		})
		return teachers.map(teacher => this.toView(teacher, role))
	}

	/**
	 * Повертає одного викладача за UUID.
	 * @throws NotFoundException якщо не знайдено.
	 */
	public async findById(id: string, role: UserRole): Promise<StaffView> {
		const teacher = await this.prisma.teacher.findUnique({
			where: { id }
		})

		if (!teacher) {
			throw new NotFoundException('Викладача не знайдено.')
		}

		return this.toView(teacher, role)
	}

	/** Чинна ставка викладача (ставка ЄДЕБО — лише підказка, див. edboStaffRate). */
	public async updateRate(
		id: string,
		rate: number,
		role: UserRole
	): Promise<StaffView> {
		const exists = await this.prisma.teacher.findUnique({
			where: { id },
			select: { id: true }
		})
		if (!exists) throw new NotFoundException('Викладача не знайдено.')
		const teacher = await this.prisma.teacher.update({
			where: { id },
			data: { rate }
		})
		return this.toView(teacher, role)
	}

	/** Прибирає особисті поля для ролей поза керівництвом. */
	private toView(teacher: Teacher, role: UserRole): StaffView {
		if (canSeePersonalData(role)) return teacher
		const {
			birthday: _birthday,
			personSexName: _personSexName,
			countryName: _countryName,
			personId: _personId,
			personCode: _personCode,
			...publicFields
		} = teacher
		return publicFields
	}
}
