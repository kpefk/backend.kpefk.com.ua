import {
	BadGatewayException,
	ConflictException,
	Injectable,
	Logger,
	NotFoundException
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { TeacherQualificationUpgrade } from '@prisma/client'

import { EdboService } from '@/edbo/core/edbo.service'
import { PrismaService } from '@/prisma/prisma.service'

import {
	appendCoursesInfoLine,
	formatQualificationUpgradeLine
} from './qualification-upgrade-format'

/**
 * Картка працівника зі `staff/list` — лише поля, які `staff/update` вимагає
 * передати назад (метод перезаписує картку цілком).
 */
interface EdboStaffCard {
	staffId: number
	personId: number
	dativeCaseFullName: string | null
	positionName: string | null
	universityFacultyId: number
	universityFacultyChairId: number | null
	positionPluralityName: string
	dateRecruit: string
	startDate: string
	stageTypeId: number
	stage: number | null
	isStageSolid: boolean | null
	positionPlace: string | null
	coursesInfo: string | null
	profession: string | null
	dignityIds: number[] | null
	skillId: number | null
	rang: string | null
	staffRate: number
	adminPositionId: number | null
	scientificPositionId: number | null
	isOrderSigned: boolean | null
	orderTypeId: number | null
	orderNumber: string | null
	orderDate: string | null
	orderApplyDate: string | null
	orderComment: string | null
	isRestore: boolean | null
	restoreOrderNumber: string | null
	restoreOrderDate: string | null
	restoreOrderApplyDate: string | null
	restoreOrderComment: string | null
}

/**
 * Дописує ручний запис підвищення кваліфікації в CoursesInfo картки
 * працівника ЄДЕБО (`POST api/university/staff/update`).
 *
 * Запис у реєстр — лише за явною дією адміністратора з картки викладача;
 * поза production його блокує `EdboService.post()`. Навантаження: 2 запити
 * (staff/list для актуальної картки + staff/update).
 */
@Injectable()
export class QualificationUpgradesEdboService {
	private readonly logger = new Logger(QualificationUpgradesEdboService.name)
	private readonly universityId: number

	public constructor(
		private readonly prisma: PrismaService,
		private readonly edbo: EdboService,
		configService: ConfigService
	) {
		this.universityId = Number(
			configService.getOrThrow<string>('EDEBO_CODE')
		)
	}

	public async pushToEdbo(
		teacherId: string,
		upgradeId: string
	): Promise<TeacherQualificationUpgrade> {
		const record = await this.prisma.teacherQualificationUpgrade.findUnique(
			{
				where: { id: upgradeId },
				include: {
					teacher: { select: { staffId: true, lastName: true } }
				}
			}
		)
		if (!record || record.teacherId !== teacherId) {
			throw new NotFoundException(
				'Запис підвищення кваліфікації не знайдено.'
			)
		}
		if (record.source !== 'MANUAL') {
			throw new ConflictException('Запис уже імпортовано з ЄДЕБО.')
		}
		if (record.edboPushedAt) {
			throw new ConflictException('Запис уже передано в ЄДЕБО.')
		}

		const card = await this.fetchStaffCard(
			record.teacher.staffId,
			record.teacher.lastName
		)

		const line = formatQualificationUpgradeLine({
			...record,
			ectsCredits:
				record.ectsCredits !== null
					? record.ectsCredits.toNumber()
					: null
		})
		const coursesInfo = appendCoursesInfoLine(card.coursesInfo, line)

		if (coursesInfo !== (card.coursesInfo ?? '').trim()) {
			const ok = await this.edbo.post<boolean>(
				'/api/university/staff/update',
				this.buildUpdateParams(card, coursesInfo)
			)
			if (ok !== true) {
				throw new BadGatewayException(
					'ЄДЕБО не підтвердило оновлення картки працівника.'
				)
			}
			this.logger.log(
				`ПК ${upgradeId} дописано в CoursesInfo staffId=${card.staffId}`
			)
		}

		const [updated] = await this.prisma.$transaction([
			this.prisma.teacherQualificationUpgrade.update({
				where: { id: upgradeId },
				data: { edboPushedAt: new Date() }
			}),
			this.prisma.teacher.update({
				where: { id: teacherId },
				data: { coursesInfo }
			})
		])
		return updated
	}

	/** Актуальна картка — щоб не перезаписати свіжі зміни в ЄДЕБО застарілими. */
	private async fetchStaffCard(
		staffId: number,
		lastName: string
	): Promise<EdboStaffCard> {
		const records = await this.edbo.post<EdboStaffCard[] | null>(
			'/api/university/staff/list',
			{
				universityId: this.universityId,
				activeId: 3, // усі, зокрема звільнені
				searchString: lastName,
				pageNo: 0,
				pageSize: 100
			}
		)
		const card = (records ?? []).find(r => r.staffId === staffId)
		if (!card) {
			throw new NotFoundException(
				'Не вдалося знайти картку працівника в ЄДЕБО.'
			)
		}
		return card
	}

	/**
	 * Параметри `staff/update`: картка як є + новий CoursesInfo. Поля наказу
	 * передаємо лише для непідписаного поточного наказу — підписаний не
	 * редагується (опис `IsOrderSigned` у StaffListEntity), а CoursesInfo не з
	 * полів з історичністю, тож новий наказ не потрібен.
	 */
	private buildUpdateParams(
		card: EdboStaffCard,
		coursesInfo: string
	): Record<string, unknown> {
		const params: Record<string, unknown> = {
			staffId: card.staffId,
			personId: card.personId,
			dativeCaseFullName: card.dativeCaseFullName,
			positionName: card.positionName,
			universityFacultyId: card.universityFacultyId,
			universityFacultyChairId: card.universityFacultyChairId,
			positionPluralityName: card.positionPluralityName,
			dateRecruit: card.dateRecruit,
			startDate: card.startDate,
			stageTypeId: card.stageTypeId,
			stage: card.stage,
			isStageSolid: card.isStageSolid,
			positionPlace: card.positionPlace,
			coursesInfo,
			profession: card.profession,
			dignityIds: card.dignityIds ?? [],
			skillId: card.skillId,
			rang: card.rang,
			staffRate: card.staffRate,
			adminPositionId: card.adminPositionId,
			scientificPositionId: card.scientificPositionId
		}
		if (card.isOrderSigned === false) {
			Object.assign(params, {
				orderTypeId: card.orderTypeId,
				orderNumber: card.orderNumber,
				orderDate: card.orderDate,
				orderApplyDate: card.orderApplyDate,
				orderComment: card.orderComment,
				isRestore: card.isRestore,
				restoreOrderNumber: card.restoreOrderNumber,
				restoreOrderDate: card.restoreOrderDate,
				restoreOrderApplyDate: card.restoreOrderApplyDate,
				restoreOrderComment: card.restoreOrderComment
			})
		}
		return params
	}
}
