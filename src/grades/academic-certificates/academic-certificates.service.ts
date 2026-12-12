import {
	BadRequestException,
	ConflictException,
	Injectable,
	Logger,
	NotFoundException
} from '@nestjs/common'
import { GradeOrigin, Prisma } from '@prisma/client'

import { PrismaService } from '@/prisma/prisma.service'

import { GradesService } from '../grades.service'

import type {
	AcademicCertificateContent,
	AcademicCertificateDto
} from './academic-certificate.types'
import type { IssueAcademicCertificateDto } from './dto/issue-academic-certificate.dto'

const CERTIFICATE_INCLUDE = {
	issuedBy: { select: { id: true, email: true } }
} satisfies Prisma.AcademicCertificateInclude

type CertificateRow = Prisma.AcademicCertificateGetPayload<{
	include: typeof CERTIFICATE_INCLUDE
}>

/** Префікс реєстраційного номера: «АД-2026-0001». */
const NUMBER_PREFIX = 'АД'

const toIsoDate = (d: Date | null): string | null =>
	d === null ? null : d.toISOString().slice(0, 10)

/**
 * Академічна довідка (Наказ МОН № 510, п. 10.2) — документ для здобувача, який
 * не завершив навчання: перелік освітніх компонентів з кредитами й оцінками.
 * Зміст зберігається знімком у журналі виданих довідок.
 */
@Injectable()
export class AcademicCertificatesService {
	private readonly logger = new Logger(AcademicCertificatesService.name)

	public constructor(
		private readonly prisma: PrismaService,
		private readonly gradesService: GradesService
	) {}

	public async listByStudent(
		studentId: string
	): Promise<AcademicCertificateDto[]> {
		const rows = await this.prisma.academicCertificate.findMany({
			where: { studentId },
			include: CERTIFICATE_INCLUDE,
			orderBy: { issuedAt: 'desc' }
		})
		return rows.map(r => this.toDto(r))
	}

	public async get(id: string): Promise<AcademicCertificateDto> {
		const row = await this.prisma.academicCertificate.findUnique({
			where: { id },
			include: CERTIFICATE_INCLUDE
		})
		if (!row) throw new NotFoundException('Академічну довідку не знайдено.')
		return this.toDto(row)
	}

	/**
	 * Видає довідку: збирає результати навчання з залікової книжки, реєструє номер.
	 * Відрахованому здобувачу підставою стає причина відрахування з ЄДЕБО;
	 * в інших випадках підставу треба вказати явно.
	 */
	public async issue(
		dto: IssueAcademicCertificateDto,
		issuedById: string
	): Promise<AcademicCertificateDto> {
		const student = await this.prisma.student.findUnique({
			where: { id: dto.studentId },
			select: {
				personFIO: true,
				birthday: true,
				fullSpecialityName: true,
				studyProgramName: true,
				professionInfo: true,
				educationFormName: true,
				educationDateBegin: true,
				educationDateEnd: true,
				courseName: true,
				groupName: true,
				expelEducationTypeName: true
			}
		})
		if (!student) throw new NotFoundException('Здобувача не знайдено.')

		const reason = dto.reason?.trim() || student.expelEducationTypeName
		if (!reason) {
			throw new BadRequestException(
				'Здобувач не відрахований: вкажіть підставу видачі академічної довідки (напр. переведення).'
			)
		}

		const transcript = await this.gradesService.getStudentTranscript(
			dto.studentId,
			{}
		)
		const results = transcript.grades.map(g => ({
			componentCode: g.componentCode,
			componentName: g.subjectName,
			semesterNumber: g.semesterNumber,
			ects: Number(g.ects),
			controlForm: g.controlForm,
			finalGrade: g.finalGrade,
			nationalGrade: g.nationalGrade,
			recognized: g.origin !== GradeOrigin.REGULAR
		}))
		const content: AcademicCertificateContent = {
			student: {
				fullName: student.personFIO,
				birthday: toIsoDate(student.birthday)
			},
			study: {
				specialty: student.fullSpecialityName,
				program: student.studyProgramName,
				qualification: student.professionInfo,
				educationForm: student.educationFormName,
				dateBegin: toIsoDate(student.educationDateBegin),
				dateEnd: toIsoDate(student.educationDateEnd),
				course: student.courseName,
				group: student.groupName
			},
			results,
			totalEcts:
				Math.round(results.reduce((s, r) => s + r.ects, 0) * 100) / 100
		}

		const row = await this.createWithNumber({
			studentId: dto.studentId,
			reason,
			issuedById,
			content
		})
		this.logger.log(
			`[AcademicCertificate] issued ${row.number} student=${dto.studentId} by=${issuedById}`
		)
		return this.toDto(row)
	}

	/**
	 * Номер = префікс-рік-порядковий номер за рік. Паралельна видача може взяти
	 * той самий номер — тоді унікальний індекс дає P2002, і ми пробуємо ще раз.
	 */
	private async createWithNumber(data: {
		studentId: string
		reason: string
		issuedById: string
		content: AcademicCertificateContent
	}): Promise<CertificateRow> {
		const year = new Date().getFullYear()
		const prefix = `${NUMBER_PREFIX}-${year}-`
		for (let attempt = 0; attempt < 3; attempt++) {
			const count = await this.prisma.academicCertificate.count({
				where: { number: { startsWith: prefix } }
			})
			const number = `${prefix}${String(count + 1 + attempt).padStart(4, '0')}`
			try {
				return await this.prisma.academicCertificate.create({
					data: {
						studentId: data.studentId,
						number,
						reason: data.reason,
						issuedById: data.issuedById,
						content:
							data.content as unknown as Prisma.InputJsonValue
					},
					include: CERTIFICATE_INCLUDE
				})
			} catch (e) {
				if (
					e instanceof Prisma.PrismaClientKnownRequestError &&
					e.code === 'P2002'
				)
					continue
				throw e
			}
		}
		throw new ConflictException(
			'Не вдалося зареєструвати номер довідки — спробуйте ще раз.'
		)
	}

	private toDto(row: CertificateRow): AcademicCertificateDto {
		return {
			id: row.id,
			number: row.number,
			issuedAt: row.issuedAt,
			reason: row.reason,
			studentId: row.studentId,
			issuedBy: row.issuedBy,
			content: row.content as unknown as AcademicCertificateContent
		}
	}
}
