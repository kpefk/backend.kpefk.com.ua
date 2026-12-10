import {
	ConflictException,
	Injectable,
	Logger,
	NotFoundException
} from '@nestjs/common'
import { Prisma, TeacherQualificationUpgrade } from '@prisma/client'

import { PrismaService } from '@/prisma/prisma.service'

import {
	CreateQualificationUpgradeDto,
	UpdateQualificationUpgradeDto
} from './dto/create-qualification-upgrade.dto'

/**
 * Управляє записами підвищення кваліфікації педагогічних працівників.
 * Ст. 24 Закону №2745-VIII: підвищення кваліфікації — не рідше 1 разу на 5 років,
 * загальний обсяг — не менше 120 годин за 5 років.
 */
@Injectable()
export class QualificationUpgradesService {
	private readonly logger = new Logger(QualificationUpgradesService.name)

	/** Мінімальний сумарний обсяг за 5 років (ст. 24 Закону №2745-VIII). */
	private static readonly MIN_HOURS_PER_5_YEARS = 120

	public constructor(private readonly prisma: PrismaService) {}

	public async findAll(
		teacherId: string
	): Promise<TeacherQualificationUpgrade[]> {
		const teacher = await this.prisma.teacher.findUnique({
			where: { id: teacherId }
		})
		if (!teacher) throw new NotFoundException('Викладача не знайдено.')

		return this.prisma.teacherQualificationUpgrade.findMany({
			where: { teacherId },
			orderBy: [{ endDate: 'desc' }, { createdAt: 'desc' }]
		})
	}

	public async create(
		teacherId: string,
		dto: CreateQualificationUpgradeDto
	): Promise<TeacherQualificationUpgrade> {
		const teacher = await this.prisma.teacher.findUnique({
			where: { id: teacherId },
			select: { id: true }
		})
		if (!teacher) throw new NotFoundException('Викладача не знайдено.')

		const issueDate = new Date(dto.issueDate)
		const record = await this.prisma.teacherQualificationUpgrade.create({
			data: {
				teacherId,
				source: 'MANUAL',
				organizationName: dto.organizationName.trim(),
				documentType: dto.documentType.trim(),
				certificateNumber: this.normalizeOptional(
					dto.certificateNumber
				),
				courseName: dto.courseName.trim(),
				// Документ має лише дату видачі — вона ж і період проходження.
				startDate: issueDate,
				endDate: issueDate,
				hours: dto.hours,
				ectsCredits: dto.ectsCredits ?? null
			}
		})

		// SOFT WARN: перевірити, чи вистачає годин за останні 5 років
		await this.checkFiveYearQuota(teacherId, issueDate)

		return record
	}

	public async update(
		teacherId: string,
		upgradeId: string,
		dto: UpdateQualificationUpgradeDto
	): Promise<TeacherQualificationUpgrade> {
		await this.findManualOrThrow(teacherId, upgradeId)

		const data: Prisma.TeacherQualificationUpgradeUpdateInput = {}
		if (dto.organizationName !== undefined)
			data.organizationName = dto.organizationName.trim()
		if (dto.documentType !== undefined)
			data.documentType = dto.documentType.trim()
		if (dto.certificateNumber !== undefined)
			data.certificateNumber = this.normalizeOptional(
				dto.certificateNumber
			)
		if (dto.courseName !== undefined)
			data.courseName = dto.courseName.trim()
		if (dto.issueDate !== undefined) {
			const issueDate = new Date(dto.issueDate)
			data.startDate = issueDate
			data.endDate = issueDate
		}
		if (dto.hours !== undefined) data.hours = dto.hours
		if (dto.ectsCredits !== undefined) data.ectsCredits = dto.ectsCredits

		return this.prisma.teacherQualificationUpgrade.update({
			where: { id: upgradeId },
			data
		})
	}

	public async remove(
		teacherId: string,
		upgradeId: string
	): Promise<TeacherQualificationUpgrade> {
		await this.findManualOrThrow(teacherId, upgradeId)
		return this.prisma.teacherQualificationUpgrade.delete({
			where: { id: upgradeId }
		})
	}

	/**
	 * Змінювати можна лише ручні записи, ще не передані в ЄДЕБО: EDEBO_PARSED
	 * синк щоночі перестворює з coursesInfo, а передані синк звіряє з рядком
	 * у coursesInfo — локальна правка розійшлася б із реєстром.
	 */
	private async findManualOrThrow(
		teacherId: string,
		upgradeId: string
	): Promise<TeacherQualificationUpgrade> {
		const record = await this.prisma.teacherQualificationUpgrade.findUnique(
			{ where: { id: upgradeId } }
		)
		if (!record || record.teacherId !== teacherId) {
			throw new NotFoundException(
				'Запис підвищення кваліфікації не знайдено.'
			)
		}
		if (record.source !== 'MANUAL') {
			throw new ConflictException(
				'Запис імпортовано з ЄДЕБО — змінити його можна лише в ЄДЕБО.'
			)
		}
		if (record.edboPushedAt) {
			throw new ConflictException(
				'Запис уже передано в ЄДЕБО — змінити його можна лише в ЄДЕБО.'
			)
		}
		return record
	}

	private normalizeOptional(value: string | null | undefined): string | null {
		const trimmed = value?.trim()
		return trimmed ? trimmed : null
	}

	/**
	 * SOFT WARN: сумарний обсяг годин за 5 років до `referenceDate`.
	 * Якщо < 120 — логує попередження (ст. 24 Закону №2745-VIII).
	 */
	private async checkFiveYearQuota(teacherId: string, referenceDate: Date) {
		const fiveYearsAgo = new Date(referenceDate)
		fiveYearsAgo.setFullYear(fiveYearsAgo.getFullYear() - 5)

		const agg = await this.prisma.teacherQualificationUpgrade.aggregate({
			where: {
				teacherId,
				endDate: { gte: fiveYearsAgo, lte: referenceDate }
			},
			_sum: { hours: true }
		})

		const total = agg._sum.hours ?? 0
		if (total < QualificationUpgradesService.MIN_HOURS_PER_5_YEARS) {
			this.logger.warn(
				`[SOFT WARN] Викладач teacherId=${teacherId} має лише ${total} год підвищення кваліфікації ` +
					`за останні 5 років. Мінімум — ${QualificationUpgradesService.MIN_HOURS_PER_5_YEARS} год ` +
					`(ст. 24 Закону №2745-VIII).`
			)
		}
	}
}
