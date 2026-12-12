import { ForbiddenException, Injectable } from '@nestjs/common'
import { type Prisma, UserRole } from '@prisma/client'

import {
	GROUP_LEADER_FULL_ACCESS_ROLES,
	GroupAccessService
} from '@/group-leader/group-access.service'
import { PrismaService } from '@/prisma/prisma.service'

import { isCurrentSemester } from './attendance.calendar'
import { canViewJournalHistory } from './attendance.constants'
import type { Actor } from './attendance.service'
import type { JournalGridAccess } from './dto/journal-grid.dto'

/** Ключ «група × дисципліна × семестр» журналу. */
export interface GridKey {
	groupId: string
	componentTermId: string
	academicYear: string
	semesterNumber: number
}

/**
 * Хто бачить журнал дисципліни групи і хто керує його колонками атестацій.
 *  - FULL — заступник директора / директор / адміністратор;
 *  - TEACHER — веде хоча б одне заняття дисципліни в групі або закріплений
 *    за нею в навантаженні (керує колонками атестацій);
 *  - CURATOR / DEPARTMENT — куратор групи / завідувач відділення (перегляд).
 */
@Injectable()
export class JournalAccessService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly groupAccess: GroupAccessService
	) {}

	public async resolveAccess(
		key: GridKey,
		actor: Actor,
		teacherId: string | null
	): Promise<JournalGridAccess | null> {
		this.assertPeriodVisible(key, actor.role)
		if (GROUP_LEADER_FULL_ACCESS_ROLES.includes(actor.role)) return 'FULL'

		if (teacherId) {
			const [ownSession, assignment] = await Promise.all([
				this.prisma.lessonSession.findFirst({
					where: { ...sessionWhere(key), teacherId },
					select: { id: true }
				}),
				this.prisma.teacherLoadSubjectAssignment.findFirst({
					where: {
						primaryTeacherId: teacherId,
						curriculumComponentTermId: key.componentTermId,
						groupId: key.groupId,
						academicYear: key.academicYear
					},
					select: { id: true }
				})
			])
			if (ownSession || assignment) return 'TEACHER'
		}

		const groups = await this.groupAccess.accessibleGroups(
			actor.userId,
			actor.role
		)
		return groups.get(key.groupId) ?? null
	}

	/**
	 * Минулі семестри журналу переглядає лише завідувач відділення і вище;
	 * викладач і куратор бачать тільки поточний семестр.
	 */
	public assertPeriodVisible(key: GridKey, role: UserRole): void {
		if (canViewJournalHistory(role)) return
		if (
			!isCurrentSemester(key.academicYear, key.semesterNumber, todayUtc())
		) {
			throw new ForbiddenException(
				'Журнал минулих семестрів переглядає завідувач відділення і вище.'
			)
		}
	}

	/** 403, якщо користувач не бачить журнал дисципліни групи. */
	public async assertCanView(key: GridKey, actor: Actor): Promise<void> {
		const teacherId = await this.resolveTeacherId(actor.userId)
		if (!(await this.resolveAccess(key, actor, teacherId))) {
			throw new ForbiddenException(
				'Немає доступу до журналу цієї дисципліни групи.'
			)
		}
	}

	/** Колонки атестацій створює/змінює викладач дисципліни або керівництво. */
	public canManage(access: JournalGridAccess | null): boolean {
		return access === 'TEACHER' || access === 'FULL'
	}

	public async assertCanManage(key: GridKey, actor: Actor): Promise<void> {
		const teacherId = await this.resolveTeacherId(actor.userId)
		if (!this.canManage(await this.resolveAccess(key, actor, teacherId))) {
			throw new ForbiddenException(
				'Атестації й відомості з дисципліни веде викладач дисципліни або керівництво.'
			)
		}
	}

	/**
	 * Повторно відкрити закриту відомість: заступник / директор / адміністратор
	 * або завідувач відділення, за яким закріплена спеціальність групи.
	 */
	public async canReopen(key: GridKey, actor: Actor): Promise<boolean> {
		if (GROUP_LEADER_FULL_ACCESS_ROLES.includes(actor.role)) return true
		if (actor.role !== UserRole.HEAD_OF_DEPARTMENT) return false
		const groups = await this.groupAccess.accessibleGroups(
			actor.userId,
			actor.role
		)
		return groups.get(key.groupId) === 'DEPARTMENT'
	}

	public resolveTeacherId(userId: string): Promise<string | null> {
		return this.prisma.teacher
			.findUnique({ where: { userId }, select: { id: true } })
			.then(t => t?.id ?? null)
	}
}

export function sessionWhere(key: GridKey): Prisma.LessonSessionWhereInput {
	return {
		groupId: key.groupId,
		curriculumComponentTermId: key.componentTermId,
		academicYear: key.academicYear,
		semesterNumber: key.semesterNumber,
		deletedAt: null
	}
}

function todayUtc(): Date {
	const n = new Date()
	return new Date(
		Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate())
	)
}
