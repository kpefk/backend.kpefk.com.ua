import {
	ForbiddenException,
	Injectable,
	Logger,
	NotFoundException
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import {
	type TeacherEducationDocument,
	type TeacherProfileEntry,
	TeacherProfileSection,
	type TeacherQualificationUpgrade,
	UserRole
} from '@prisma/client'

import { academicYearOf } from '@/attendance/attendance.calendar'
import {
	type TeacherEducationSyncResult,
	TeacherEducationSyncService
} from '@/edbo/sync/teacher-education-sync.service'
import {
	isTeacherPosition,
	TeacherSlugService
} from '@/edbo/sync/teacher-slug.service'
import { GoogleDriveService } from '@/libs/google-drive/google-drive.service'
import { PrismaService } from '@/prisma/prisma.service'

import { STAFF_MANAGE_ROLES } from '../attestations.constants'

import type {
	ReplaceTeacherProfileEntriesDto,
	UpdateQualificationLinksDto,
	UpdateTeacherContactsDto
} from './dto/teacher-profile.dto'
import { pickProfileDocuments } from './education-documents'

export interface CurrentUser {
	id: string
	role: UserRole
}

export interface TeacherComponentView {
	name: string
	isMandatory: boolean
}

/** Рядок sitemap: адреса /teachers/<slug> і час останньої правки профілю. */
export interface TeacherSitemapEntry {
	slug: string
	updatedAt: Date | null
}

export interface TeacherProfileView {
	teacher: {
		id: string
		/** Адреса /teachers/<slug>; null — ще не призначено (до першого синку). */
		slug: string | null
		lastName: string
		firstName: string
		middleName: string | null
		isActive: boolean
		positionName: string | null
		chairName: string | null
		facultyName: string | null
		skillName: string | null
		dignityNames: string | null
		stage: number | null
		dateRecruit: Date | null
	}
	photoUrl: string | null
	phone: string | null
	publicEmail: string | null
	socialLinks: string[]
	educationSyncedAt: Date | null
	educationDocuments: TeacherEducationDocument[]
	entries: Record<
		TeacherProfileSection,
		Pick<TeacherProfileEntry, 'id' | 'year' | 'text' | 'url'>[]
	>
	components: { academicYear: string; items: TeacherComponentView[] }
	qualificationUpgrades: TeacherQualificationUpgrade[]
	canEdit: boolean
}

interface ComponentSource {
	name: string
	isMandatory: boolean
}

const COMPONENT_SELECT = {
	component: { select: { name: true, isMandatory: true } }
} as const

function isStaffManagerRole(role: UserRole): boolean {
	return (STAFF_MANAGE_ROLES as readonly UserRole[]).includes(role)
}

function emptyToNull(
	value: string | null | undefined
): string | null | undefined {
	if (value === undefined) return undefined
	const trimmed = value?.trim() ?? ''
	return trimmed.length > 0 ? trimmed : null
}

/**
 * Профіль викладача (перенесено зі сторінок kpefk.com.ua/pro-nas/vikladachi).
 *
 * Джерела даних:
 * - ЄДЕБО staff/list (Teacher): ПІБ, посада, підрозділ, категорія, звання;
 * - ЄДЕБО physPersons/documents (TeacherEducationDocument): освіта, ступінь;
 * - навантаження поточного навчального року: освітні компоненти;
 * - ПК: лише записи з ЄДЕБО (EDEBO_PARSED), у профілі не редагуються;
 * - ручне (TeacherProfile / TeacherProfileEntry): фото, контакти, розділи-списки.
 */
@Injectable()
export class TeacherProfileService {
	private readonly logger = new Logger(TeacherProfileService.name)
	private readonly publicBaseUrl: string

	public constructor(
		private readonly prisma: PrismaService,
		private readonly drive: GoogleDriveService,
		private readonly educationSync: TeacherEducationSyncService,
		private readonly slugs: TeacherSlugService,
		configService: ConfigService
	) {
		this.publicBaseUrl = configService
			.getOrThrow<string>('APPLICATION_URL')
			.replace(/\/+$/, '')
	}

	/** Користувач поточної сесії або null для гостя / неіснуючого користувача. */
	public async resolveViewer(
		userId: string | undefined
	): Promise<CurrentUser | null> {
		if (!userId) return null
		return this.prisma.user.findUnique({
			where: { id: userId },
			select: { id: true, role: true }
		})
	}

	/** Активні викладачі з slug — для sitemap.xml публічних профілів. */
	public async listSitemapProfiles(): Promise<TeacherSitemapEntry[]> {
		const teachers = await this.prisma.teacher.findMany({
			where: { isActive: true, slug: { not: null } },
			select: { slug: true, profile: { select: { updatedAt: true } } },
			orderBy: { slug: 'asc' }
		})
		return teachers.flatMap(t =>
			t.slug
				? [{ slug: t.slug, updatedAt: t.profile?.updatedAt ?? null }]
				: []
		)
	}

	/** Профіль за UUID, поточним або попереднім slug (старі посилання). */
	public async getProfileByIdOrSlug(
		idOrSlug: string,
		viewer: CurrentUser | null
	): Promise<TeacherProfileView> {
		const teacherId = await this.slugs.resolveTeacherId(idOrSlug)
		if (!teacherId) throw new NotFoundException('Викладача не знайдено.')
		return this.getProfile(teacherId, viewer)
	}

	public async getProfile(
		teacherId: string,
		viewer: CurrentUser | null
	): Promise<TeacherProfileView> {
		const teacher = await this.prisma.teacher.findUnique({
			where: { id: teacherId },
			include: {
				profile: true,
				profileEntries: { orderBy: { orderIndex: 'asc' } },
				educationDocuments: {
					orderBy: [{ documentDateGet: 'desc' }, { yearEnd: 'desc' }]
				},
				// У профілі — лише ПК, внесене в ЄДЕБО: розпарсене з coursesInfo і
				// ручні записи, які адміністратор уже передав у ЄДЕБО. Решта ручних
				// лишається в картці викладача, але не публікується тут.
				qualificationUpgrades: {
					where: {
						OR: [
							{ source: 'EDEBO_PARSED' },
							{ source: 'MANUAL', edboPushedAt: { not: null } }
						]
					},
					orderBy: { endDate: 'desc' }
				}
			}
		})
		// Профіль — лише для викладацької посади (адміністративна картка тієї ж
		// людини профілю не має). Звільнених публічно не показуємо.
		if (
			!teacher ||
			!isTeacherPosition(teacher.positionName) ||
			(!viewer && !teacher.isActive)
		) {
			throw new NotFoundException('Викладача не знайдено.')
		}

		const entries = Object.fromEntries(
			Object.values(TeacherProfileSection).map(section => [section, []])
		) as unknown as TeacherProfileView['entries']
		for (const entry of teacher.profileEntries) {
			entries[entry.section].push({
				id: entry.id,
				year: entry.year,
				text: entry.text,
				url: entry.url
			})
		}

		const academicYear = academicYearOf(new Date())
		const profile = teacher.profile

		return {
			teacher: {
				id: teacher.id,
				slug: teacher.slug,
				lastName: teacher.lastName,
				firstName: teacher.firstName,
				middleName: teacher.middleName,
				isActive: teacher.isActive,
				positionName: teacher.positionName,
				chairName:
					teacher.universityFacultyChairFullName ??
					teacher.universityFacultyChairShortName,
				facultyName:
					teacher.universityFacultyFullName ??
					teacher.universityFacultyShortName,
				skillName: teacher.skillName,
				dignityNames: teacher.dignityNames,
				stage: teacher.stage,
				dateRecruit: teacher.dateRecruit
			},
			photoUrl: profile?.photoGoogleFileId
				? this.photoUrl(profile.photoGoogleFileId)
				: null,
			phone: profile?.phone ?? null,
			publicEmail: profile?.publicEmail ?? null,
			socialLinks: profile?.socialLinks ?? [],
			educationSyncedAt: profile?.educationSyncedAt ?? null,
			// Фільтр і на читанні: записи, синхронізовані до зміни правил відбору.
			educationDocuments: pickProfileDocuments(
				teacher.educationDocuments
			),
			entries,
			components: {
				academicYear,
				items: await this.findComponents(teacherId, academicYear)
			},
			qualificationUpgrades: teacher.qualificationUpgrades,
			canEdit:
				viewer !== null &&
				(isStaffManagerRole(viewer.role) ||
					(await this.isOwner(teacher, viewer.id)))
		}
	}

	public async updateContacts(
		teacherId: string,
		dto: UpdateTeacherContactsDto,
		user: CurrentUser
	): Promise<void> {
		await this.assertCanEdit(teacherId, user)
		const data = {
			phone: emptyToNull(dto.phone),
			publicEmail: emptyToNull(dto.publicEmail),
			socialLinks: dto.socialLinks?.map(link => link.trim())
		}
		await this.prisma.teacherProfile.upsert({
			where: { teacherId },
			create: {
				teacherId,
				phone: data.phone ?? null,
				publicEmail: data.publicEmail ?? null,
				socialLinks: data.socialLinks ?? []
			},
			update: data
		})
	}

	/** Замінює всі записи розділу одним знімком — так редагує форма на фронтенді. */
	public async replaceEntries(
		teacherId: string,
		section: TeacherProfileSection,
		dto: ReplaceTeacherProfileEntriesDto,
		user: CurrentUser
	): Promise<void> {
		await this.assertCanEdit(teacherId, user)
		await this.prisma.$transaction([
			this.prisma.teacherProfileEntry.deleteMany({
				where: { teacherId, section }
			}),
			this.prisma.teacherProfileEntry.createMany({
				data: dto.entries.map((entry, index) => ({
					teacherId,
					section,
					year: entry.year ?? null,
					text: entry.text.trim(),
					url: emptyToNull(entry.url) ?? null,
					orderIndex: index
				}))
			})
		])
	}

	public async uploadPhoto(
		teacherId: string,
		file: Express.Multer.File,
		user: CurrentUser
	): Promise<{ photoUrl: string }> {
		const teacher = await this.assertCanEdit(teacherId, user)
		const previous = await this.prisma.teacherProfile.findUnique({
			where: { teacherId },
			select: { photoGoogleFileId: true }
		})

		const { googleFileId } = await this.drive.uploadTeacherPhoto(
			file,
			teacher.staffId
		)
		await this.prisma.teacherProfile.upsert({
			where: { teacherId },
			create: { teacherId, photoGoogleFileId: googleFileId },
			update: { photoGoogleFileId: googleFileId }
		})

		if (previous?.photoGoogleFileId) {
			await this.deleteDriveFileQuietly(previous.photoGoogleFileId)
		}
		return { photoUrl: this.photoUrl(googleFileId) }
	}

	public async deletePhoto(
		teacherId: string,
		user: CurrentUser
	): Promise<void> {
		await this.assertCanEdit(teacherId, user)
		const profile = await this.prisma.teacherProfile.findUnique({
			where: { teacherId },
			select: { photoGoogleFileId: true }
		})
		if (!profile?.photoGoogleFileId) return

		await this.prisma.teacherProfile.update({
			where: { teacherId },
			data: { photoGoogleFileId: null }
		})
		await this.deleteDriveFileQuietly(profile.photoGoogleFileId)
	}

	public async syncEducation(
		teacherId: string,
		user: CurrentUser
	): Promise<TeacherEducationSyncResult> {
		await this.assertCanEdit(teacherId, user)
		return this.educationSync.syncTeacher(teacherId)
	}

	/** Проксі фото публічний — тож стрімимо лише файли, що справді є фото викладача. */
	public async assertKnownPhotoFileId(googleFileId: string): Promise<void> {
		const exists = await this.prisma.teacherProfile.findFirst({
			where: { photoGoogleFileId: googleFileId },
			select: { teacherId: true }
		})
		if (!exists) throw new NotFoundException('Файл не знайдено.')
	}

	/**
	 * Редагувати профіль може сам викладач (обліковий запис прив'язаний через
	 * Teacher.userId) або керівництво (STAFF_MANAGE_ROLES).
	 */
	public async assertCanEdit(
		teacherId: string,
		user: CurrentUser
	): Promise<{ staffId: number }> {
		const teacher = await this.prisma.teacher.findUnique({
			where: { id: teacherId },
			select: { userId: true, staffId: true, personId: true }
		})
		if (!teacher) throw new NotFoundException('Викладача не знайдено.')
		if (
			!isStaffManagerRole(user.role) &&
			!(await this.isOwner(teacher, user.id))
		) {
			throw new ForbiddenException(
				'Редагувати профіль може лише сам викладач або керівництво.'
			)
		}
		return { staffId: teacher.staffId }
	}

	/**
	 * Посилання до записів ПК з ЄДЕБО (EDEBO_PARSED і передані в ЄДЕБО ручні
	 * записи цього викладача — саме їх показує профіль). Дані ЄДЕБО не змінюються.
	 */
	public async updateQualificationLinks(
		teacherId: string,
		dto: UpdateQualificationLinksDto,
		user: CurrentUser
	): Promise<void> {
		await this.assertCanEdit(teacherId, user)
		const ids = dto.links.map(link => link.id)
		const owned = await this.prisma.teacherQualificationUpgrade.count({
			where: {
				id: { in: ids },
				teacherId,
				OR: [
					{ source: 'EDEBO_PARSED' },
					{ source: 'MANUAL', edboPushedAt: { not: null } }
				]
			}
		})
		if (owned !== new Set(ids).size) {
			throw new NotFoundException(
				'Запис підвищення кваліфікації не знайдено в цьому профілі.'
			)
		}
		await this.prisma.$transaction(
			dto.links.map(link =>
				this.prisma.teacherQualificationUpgrade.update({
					where: { id: link.id },
					data: { url: emptyToNull(link.url) ?? null }
				})
			)
		)
	}

	/**
	 * Власник профілю — та сама фізособа: користувач може бути прив'язаний до
	 * іншої своєї картки ЄДЕБО (напр. адміністративної), а профіль — на
	 * викладацькій картці за суміщенням.
	 */
	private async isOwner(
		teacher: { userId: string | null; personId: number },
		userId: string
	): Promise<boolean> {
		if (teacher.userId === userId) return true
		const own = await this.prisma.teacher.findUnique({
			where: { userId },
			select: { personId: true }
		})
		return own !== null && own.personId === teacher.personId
	}

	/**
	 * Освітні компоненти поточного навчального року: основний викладач у
	 * тарифікації, викладач-виняток для виду заняття або викладач рядка РНП.
	 */
	private async findComponents(
		teacherId: string,
		academicYear: string
	): Promise<TeacherComponentView[]> {
		const [subjects, lessons, workingTerms] = await Promise.all([
			this.prisma.teacherLoadSubjectAssignment.findMany({
				where: { primaryTeacherId: teacherId, academicYear },
				select: {
					curriculumComponentTerm: { select: COMPONENT_SELECT }
				}
			}),
			this.prisma.teacherLoadLessonAssignment.findMany({
				where: {
					overrideTeacherId: teacherId,
					subjectAssignment: { academicYear }
				},
				select: {
					subjectAssignment: {
						select: {
							curriculumComponentTerm: {
								select: COMPONENT_SELECT
							}
						}
					}
				}
			}),
			this.prisma.workingCurriculumComponentTerm.findMany({
				where: { teacherId, workingCurriculum: { academicYear } },
				select: {
					displayName: true,
					componentTerm: { select: COMPONENT_SELECT }
				}
			})
		])

		const sources: ComponentSource[] = [
			...subjects.map(s => s.curriculumComponentTerm.component),
			...lessons.map(
				l => l.subjectAssignment.curriculumComponentTerm.component
			),
			...workingTerms.map(w => ({
				name: w.displayName ?? w.componentTerm.component.name,
				isMandatory: w.componentTerm.component.isMandatory
			}))
		]

		const unique = new Map<string, TeacherComponentView>()
		for (const { name, isMandatory } of sources) {
			const key = `${isMandatory}:${name.trim().toLowerCase()}`
			if (!unique.has(key))
				unique.set(key, { name: name.trim(), isMandatory })
		}
		return [...unique.values()].sort((a, b) =>
			a.name.localeCompare(b.name, 'uk')
		)
	}

	private photoUrl(googleFileId: string): string {
		return `${this.publicBaseUrl}/staff/photos/${googleFileId}`
	}

	private async deleteDriveFileQuietly(googleFileId: string): Promise<void> {
		await this.drive.deleteFile(googleFileId).catch((error: unknown) => {
			this.logger.error(
				`Failed to delete teacher photo ${googleFileId}`,
				error
			)
		})
	}
}
