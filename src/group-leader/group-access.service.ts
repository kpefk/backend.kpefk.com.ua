import { Injectable } from '@nestjs/common'
import { UserRole } from '@prisma/client'

import { PrismaService } from '@/prisma/prisma.service'

/** Ролі, що бачать будь-яку групу без додаткових закріплень. */
export const GROUP_LEADER_FULL_ACCESS_ROLES: readonly UserRole[] = [
	UserRole.DEPUTY_DIRECTOR,
	UserRole.DIRECTOR,
	UserRole.ADMINISTRATOR
]

export type GroupAccessSource = 'CURATOR' | 'DEPARTMENT'

/**
 * Хто має доступ до групи на сторінці «Моя група»:
 *  - куратор групи (Teacher.userId = user.id);
 *  - завідувач відділення — групи закріплених за ним спеціальностей;
 *  - заступник директора / директор / адміністратор — будь-яка група.
 *
 * Група належить спеціальності, якщо освітня програма хоча б одного її
 * студента (Student.universityStudyProgramId → EducationalProgram.edeboId)
 * входить до спеціальності.
 */
@Injectable()
export class GroupAccessService {
	public constructor(private readonly prisma: PrismaService) {}

	/** ЄДЕБО-коди освітніх програм спеціальностей, закріплених за завідувачем. */
	private async departmentProgramEdeboIds(userId: string): Promise<number[]> {
		const programs = await this.prisma.educationalProgram.findMany({
			where: {
				edeboId: { not: null },
				specialty: { departmentHeads: { some: { userId } } }
			},
			select: { edeboId: true }
		})
		return programs.flatMap(p => (p.edeboId === null ? [] : [p.edeboId]))
	}

	/** Активні (не архівні) групи спеціальностей завідувача. */
	public async departmentGroupIds(userId: string): Promise<string[]> {
		const edeboIds = await this.departmentProgramEdeboIds(userId)
		if (edeboIds.length === 0) return []

		const groups = await this.prisma.group.findMany({
			where: {
				archivedAt: null,
				students: {
					some: { universityStudyProgramId: { in: edeboIds } }
				}
			},
			select: { id: true }
		})
		return groups.map(g => g.id)
	}

	/** Групи, які користувач бачить у «Моїй групі», з джерелом доступу. */
	public async accessibleGroups(
		userId: string,
		role: UserRole
	): Promise<Map<string, GroupAccessSource>> {
		const result = new Map<string, GroupAccessSource>()

		const teacher = await this.prisma.teacher.findUnique({
			where: { userId },
			select: { group: { select: { id: true } } }
		})
		if (teacher?.group) result.set(teacher.group.id, 'CURATOR')

		if (role === UserRole.HEAD_OF_DEPARTMENT) {
			for (const id of await this.departmentGroupIds(userId)) {
				if (!result.has(id)) result.set(id, 'DEPARTMENT')
			}
		}

		return result
	}

	/**
	 * Чи може користувач бачити/змінювати контакти батьків студента поза
	 * маршрутами групи (картка студента в довіднику «Студенти»).
	 * Завідувач — лише студенти своїх спеціальностей (за програмою студента
	 * або його групою) та своєї групи як куратор.
	 */
	public async canAccessStudent(
		userId: string,
		role: UserRole,
		student: {
			groupId: string | null
			universityStudyProgramId: number | null
		}
	): Promise<boolean> {
		if (GROUP_LEADER_FULL_ACCESS_ROLES.includes(role)) return true

		if (role === UserRole.HEAD_OF_DEPARTMENT) {
			const edeboIds = await this.departmentProgramEdeboIds(userId)
			if (
				student.universityStudyProgramId !== null &&
				edeboIds.includes(student.universityStudyProgramId)
			)
				return true
		}

		return student.groupId === null
			? false
			: this.canAccessGroup(userId, role, student.groupId)
	}

	/** Чи може користувач працювати з групою (перегляд студентів, статистика, контакти батьків). */
	public async canAccessGroup(
		userId: string,
		role: UserRole,
		groupId: string
	): Promise<boolean> {
		if (GROUP_LEADER_FULL_ACCESS_ROLES.includes(role)) return true

		const curated = await this.prisma.group.findFirst({
			where: { id: groupId, curator: { userId } },
			select: { id: true }
		})
		if (curated) return true

		if (role !== UserRole.HEAD_OF_DEPARTMENT) return false

		const edeboIds = await this.departmentProgramEdeboIds(userId)
		if (edeboIds.length === 0) return false

		const inDepartment = await this.prisma.group.findFirst({
			where: {
				id: groupId,
				students: {
					some: { universityStudyProgramId: { in: edeboIds } }
				}
			},
			select: { id: true }
		})
		return inDepartment !== null
	}
}
