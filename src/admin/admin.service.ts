import {
	BadRequestException,
	ConflictException,
	Injectable,
	Logger,
	NotFoundException
} from '@nestjs/common'
import { Prisma, UserRole } from '@prisma/client'
import { hash } from 'argon2'
import { randomBytes } from 'crypto'

import { MailService } from '@/libs/mail/mail.service'
import { PrismaService } from '@/prisma/prisma.service'
import { UserService } from '@/user/user.service'

import { TEACHER_LINKABLE_ROLES } from './admin.constants'
import { AdminDashboardStatsDto } from './dto/admin-dashboard-stats.dto'
import { CreateUserDto } from './dto/create-user.dto'
import { LinkTeacherDto } from './dto/link-teacher.dto'
import { SetSupervisedSpecialtiesDto } from './dto/set-supervised-specialties.dto'
import { UpdateUserByAdminDto } from './dto/update-user-by-admin.dto'

/** Профілі, що показуються в адмін-списку користувачів. */
const ADMIN_USER_INCLUDE = {
	student: { select: { personFIO: true, groupName: true } },
	teacher: {
		select: {
			id: true,
			lastName: true,
			firstName: true,
			middleName: true,
			positionName: true
		}
	},
	supervisedSpecialties: {
		select: { specialty: { select: { id: true, code: true, name: true } } },
		orderBy: { specialty: { code: 'asc' } }
	}
} satisfies Prisma.UserInclude

type AdminUserRow = Prisma.UserGetPayload<{
	include: typeof ADMIN_USER_INCLUDE
}>

/** Розгортає join-таблицю в плаский список спеціальностей. */
function toAdminUser(user: AdminUserRow) {
	return {
		...user,
		supervisedSpecialties: user.supervisedSpecialties.map(s => s.specialty)
	}
}

/**
 * Сервіс для управління користувачами адміністратором.
 */
@Injectable()
export class AdminService {
	private readonly logger = new Logger(AdminService.name)

	/**
	 * Конструктор сервісу адміністратора.
	 * @param userService - Сервіс для роботи з користувачами.
	 * @param mailService - Сервіс для відправки email-повідомлень.
	 */
	public constructor(
		private readonly userService: UserService,
		private readonly mailService: MailService,
		private readonly prisma: PrismaService
	) {}

	/**
	 * Повертає список всіх користувачів.
	 * @returns Список користувачів.
	 */
	public async findAll() {
		const users = await this.prisma.user.findMany({
			orderBy: { createdAt: 'desc' },
			include: ADMIN_USER_INCLUDE
		})
		return users.map(toAdminUser)
	}

	/**
	 * Повертає користувача за ID.
	 * @param id - ID користувача.
	 * @returns Знайдений користувач.
	 * @throws NotFoundException - Якщо користувача не знайдено.
	 */
	public async findById(id: string) {
		const user = await this.prisma.user.findUnique({
			where: { id },
			include: ADMIN_USER_INCLUDE
		})
		if (!user) {
			throw new NotFoundException(
				'Користувача не знайдено. Будь ласка, перевірте введені дані.'
			)
		}
		return toAdminUser(user)
	}

	/**
	 * Створює нового користувача.
	 * Генерує тимчасовий пароль і відправляє його на email.
	 * @param dto - Дані для створення користувача.
	 * @returns Створений користувач.
	 * @throws ConflictException - Якщо користувач з таким email вже існує.
	 */
	public async create(dto: CreateUserDto) {
		const existingUser = await this.userService.findByEmail(dto.email)

		if (existingUser) {
			throw new ConflictException('Користувач з таким Email вже існує.')
		}

		if (dto.role === UserRole.STUDENT) {
			const student = await this.prisma.student.findUnique({
				where: { id: dto.studentId }
			})
			if (!student) throw new BadRequestException('Студента не знайдено.')
			if (student.userId)
				throw new ConflictException(
					"Цей студент вже прив'язаний до іншого акаунту."
				)
		}

		if (dto.teacherId) {
			const teacher = await this.prisma.teacher.findUnique({
				where: { id: dto.teacherId }
			})
			if (!teacher)
				throw new BadRequestException('Викладача не знайдено.')
			if (teacher.userId)
				throw new ConflictException(
					"Цей викладач вже прив'язаний до іншого акаунту."
				)
		}

		// Акаунт і прив'язки — однією транзакцією: збій посередині не лишає
		// акаунт без картки здобувача/викладача.
		const tempPassword = randomBytes(8).toString('hex')
		const passwordHash = await hash(tempPassword)
		const user = await this.prisma.$transaction(async tx => {
			const created = await tx.user.create({
				data: {
					email: dto.email,
					password: passwordHash,
					role: dto.role
				}
			})
			if (dto.role === UserRole.STUDENT && dto.studentId) {
				await tx.student.update({
					where: { id: dto.studentId },
					data: { userId: created.id }
				})
			}
			if (dto.teacherId) {
				await tx.teacher.update({
					where: { id: dto.teacherId },
					data: { userId: created.id }
				})
			}
			return created
		})

		// Лист — після запису: збій SMTP не скасовує створення акаунту й не дає
		// 500. Адміністратор бачить tempPasswordSent = false і повторює
		// надсилання скиданням пароля (PATCH /users/:id/reset-password).
		const tempPasswordSent = await this.trySendTempPassword(
			user.email,
			tempPassword
		)
		return { user, tempPasswordSent }
	}

	private async trySendTempPassword(
		email: string,
		tempPassword: string
	): Promise<boolean> {
		try {
			await this.mailService.sendTempPassword(email, tempPassword)
			return true
		} catch (error) {
			this.logger.error(
				`Лист із тимчасовим паролем не надіслано (${email}): ${error instanceof Error ? error.message : String(error)}`
			)
			return false
		}
	}

	public async findUnlinkedStudents() {
		return this.prisma.student.findMany({
			where: { userId: null },
			select: {
				id: true,
				personFIO: true,
				groupName: true,
				courseName: true
			},
			orderBy: { personFIO: 'asc' }
		})
	}

	public async findUnlinkedTeachers() {
		return this.prisma.teacher.findMany({
			where: { userId: null },
			select: {
				id: true,
				lastName: true,
				firstName: true,
				middleName: true,
				positionName: true
			},
			orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }]
		})
	}

	/**
	 * Оновлює дані користувача.
	 * @param id - ID користувача.
	 * @param dto - Дані для оновлення користувача.
	 * @returns Оновлений користувач.
	 */
	public async update(id: string, dto: UpdateUserByAdminDto) {
		await this.userService.findById(id)

		await this.userService.updateByAdmin(id, dto)

		// Закріплені спеціальності мають сенс лише для завідувача відділення:
		// зі зміною ролі вони не повинні тихо «ожити», якщо роль повернуть.
		if (dto.role && dto.role !== UserRole.HEAD_OF_DEPARTMENT) {
			await this.prisma.departmentHeadSpecialty.deleteMany({
				where: { userId: id }
			})
		}

		return this.findById(id)
	}

	/**
	 * Замінює набір спеціальностей, закріплених за завідувачем відділення.
	 * Вони визначають групи, доступні йому на сторінці «Моя група».
	 *
	 * @throws BadRequestException - Роль не завідувач відділення або спеціальність не знайдено.
	 */
	public async setSupervisedSpecialties(
		id: string,
		dto: SetSupervisedSpecialtiesDto
	) {
		const user = await this.userService.findById(id)

		if (user.role !== UserRole.HEAD_OF_DEPARTMENT) {
			throw new BadRequestException(
				'Закріплювати спеціальності можна лише за завідувачем відділення.'
			)
		}

		const found = await this.prisma.specialty.count({
			where: { id: { in: dto.specialtyIds } }
		})
		if (found !== dto.specialtyIds.length) {
			throw new BadRequestException('Деякі спеціальності не знайдено.')
		}

		await this.prisma.$transaction([
			this.prisma.departmentHeadSpecialty.deleteMany({
				where: { userId: id, specialtyId: { notIn: dto.specialtyIds } }
			}),
			this.prisma.departmentHeadSpecialty.createMany({
				data: dto.specialtyIds.map(specialtyId => ({
					userId: id,
					specialtyId
				})),
				skipDuplicates: true
			})
		])

		return this.findById(id)
	}

	/**
	 * Зведені лічильники для головної сторінки адміністратора.
	 * Лише агрегати (count/groupBy) — списки не вивантажуються.
	 */
	public async getDashboardStats(): Promise<AdminDashboardStatsDto> {
		// «Навчається» — та сама умова, що й у списку студентів.
		const studying: Prisma.StudentWhereInput = {
			expelEducationTypeName: null,
			academicLeaveTypeName: null,
			OR: [
				{ educationDateEnd: null },
				{ educationDateEnd: { gte: new Date() } }
			]
		}

		const [
			usersTotal,
			usersActive,
			usersNeverLoggedIn,
			usersByRoleRaw,
			studentsTotal,
			studentsStudying,
			studentsWithAccount,
			teachersTotal,
			teachersActive,
			teachersWithAccount,
			groupsTotal,
			groupsArchived,
			groupsWithoutCurator,
			universityCount,
			classroomsCount,
			specialtiesCount,
			programsCount,
			publishedVersionsCount,
			groupAssignmentsCount,
			workingCurriculaCount,
			confirmedLoadCount,
			publishedSchedulesCount
		] = await Promise.all([
			this.prisma.user.count(),
			this.prisma.user.count({ where: { isActive: true } }),
			this.prisma.user.count({ where: { isFirstLogin: true } }),
			this.prisma.user.groupBy({ by: ['role'], _count: { _all: true } }),
			this.prisma.student.count(),
			this.prisma.student.count({ where: studying }),
			this.prisma.student.count({ where: { userId: { not: null } } }),
			this.prisma.teacher.count(),
			this.prisma.teacher.count({ where: { isActive: true } }),
			this.prisma.teacher.count({ where: { userId: { not: null } } }),
			this.prisma.group.count(),
			this.prisma.group.count({ where: { archivedAt: { not: null } } }),
			this.prisma.group.count({
				where: { curatorId: null, archivedAt: null }
			}),
			// ── Лічильники чек-листа первинного налаштування ──────────────
			this.prisma.university.count(),
			this.prisma.classroom.count(),
			this.prisma.specialty.count({ where: { isActive: true } }),
			this.prisma.educationalProgram.count({ where: { isActive: true } }),
			this.prisma.curriculumVersion.count({
				where: { isPublished: true, deprecatedAt: null }
			}),
			this.prisma.groupCurriculumAssignment.count({
				where: { isActive: true }
			}),
			this.prisma.workingCurriculum.count(),
			this.prisma.teacherLoadSubjectAssignment.count({
				where: { status: 'CONFIRMED' }
			}),
			this.prisma.schedule.count({ where: { status: 'PUBLISHED' } })
		])

		const byRole = Object.fromEntries(
			Object.values(UserRole).map(role => [role, 0])
		) as Record<UserRole, number>
		for (const row of usersByRoleRaw) {
			byRole[row.role] = row._count._all
		}

		return {
			users: {
				total: usersTotal,
				active: usersActive,
				inactive: usersTotal - usersActive,
				neverLoggedIn: usersNeverLoggedIn,
				byRole
			},
			students: {
				total: studentsTotal,
				studying: studentsStudying,
				withAccount: studentsWithAccount
			},
			teachers: {
				total: teachersTotal,
				active: teachersActive,
				withAccount: teachersWithAccount
			},
			groups: {
				total: groupsTotal,
				active: groupsTotal - groupsArchived,
				archived: groupsArchived,
				withoutCurator: groupsWithoutCurator
			},
			setup: {
				university: universityCount,
				classrooms: classroomsCount,
				specialties: specialtiesCount,
				educationalPrograms: programsCount,
				publishedCurriculumVersions: publishedVersionsCount,
				groupCurriculumAssignments: groupAssignmentsCount,
				workingCurricula: workingCurriculaCount,
				confirmedTeacherLoad: confirmedLoadCount,
				publishedSchedules: publishedSchedulesCount
			}
		}
	}

	/**
	 * Прив'язує картку викладача (ЄДЕБО) до акаунту або відв'язує її (`teacherId: null`).
	 * Зв'язок 1:1 — попередня картка цього акаунту звільняється автоматично.
	 *
	 * @param id - ID користувача.
	 * @param dto - Картка викладача або null.
	 * @returns Оновлений користувач із профілем викладача.
	 * @throws BadRequestException - Роль не підтримує зв'язок або викладача не знайдено.
	 * @throws ConflictException - Викладач уже прив'язаний до іншого акаунту.
	 */
	public async linkTeacher(id: string, dto: LinkTeacherDto) {
		const user = await this.userService.findById(id)

		if (!TEACHER_LINKABLE_ROLES.includes(user.role)) {
			throw new BadRequestException(
				"Прив'язка викладача доступна лише для ролей: викладач, завідувач відділення, заступник директора, директор, адміністратор."
			)
		}

		if (dto.teacherId) {
			const teacher = await this.prisma.teacher.findUnique({
				where: { id: dto.teacherId },
				select: { id: true, userId: true }
			})
			if (!teacher) {
				throw new BadRequestException('Викладача не знайдено.')
			}
			if (teacher.userId && teacher.userId !== id) {
				throw new ConflictException(
					"Цей викладач вже прив'язаний до іншого акаунту."
				)
			}
		}

		await this.prisma.$transaction(async tx => {
			// Звільняємо попередню картку акаунту (зв'язок 1:1 — Teacher.userId @unique).
			await tx.teacher.updateMany({
				where: { userId: id },
				data: { userId: null }
			})
			if (dto.teacherId) {
				await tx.teacher.update({
					where: { id: dto.teacherId },
					data: { userId: id }
				})
			}
		})

		return this.findById(id)
	}

	/**
	 * Деактивує користувача.
	 * @param id - ID користувача.
	 * @returns Деактивований користувач.
	 */
	public async deactivate(id: string) {
		await this.userService.findById(id)

		return this.userService.updateByAdmin(id, { isActive: false })
	}
}
