import { BadRequestException, Injectable, Logger } from '@nestjs/common'
import { AdmissionCampaignStatus } from '@prisma/client'

import { PrismaService } from '@/prisma/prisma.service'

/** КП у відповіді інтеграції. */
export interface IntegrationOfferDto {
	universitySpecialitiesId: number
	name: string | null
	specialityCode: string | null
	specialityName: string | null
	educationFormName: string | null
	educationBaseName: string | null
	courseName: string | null
	offerTypeName: string | null
}

/** Заява у відповіді інтеграції — поля, потрібні VSTUP для особової справи. */
export interface IntegrationApplicationDto {
	personRequestId: string
	universitySpecialitiesId: number
	personCodeU: string | null
	statusTypeId: string | null
	statusTypeName: string | null
	personalCode: string | null
	fio: string | null
	birthday: string | null
	personSexName: string | null
	phone: string | null
	email: string | null
	countryId: number | null
	/** Документ, на основі якого вступ (з personRequest/list2); якщо порожній — entryEduDoc*. */
	documentSeries: string | null
	documentNumbers: string | null
	documentIssued: string | null
	documentDateGet: string | null
	isClaimForBudget: boolean | null
	isClaimForContract: boolean | null
	dateCreate: string | null
	dateLastChange: string | null
}

export interface IntegrationApplicationsResponseDto {
	admissionYear: number
	lastSyncedAt: string | null
	offers: IntegrationOfferDto[]
	applications: IntegrationApplicationDto[]
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null)

/**
 * Знімок заяв для VSTUP. Лише читання з нашої БД — у ЄДЕБО не ходить
 * (дані туди тягне AdmissionSyncService за власним розкладом).
 */
@Injectable()
export class AdmissionsIntegrationService {
	private readonly logger = new Logger(AdmissionsIntegrationService.name)

	public constructor(private readonly prisma: PrismaService) {}

	public async getApplications(
		year: number,
		ip: string | null
	): Promise<IntegrationApplicationsResponseDto> {
		const campaign = await this.prisma.admissionCampaign.findUnique({
			where: { admissionYear: year }
		})
		if (!campaign) {
			throw new BadRequestException('Кампанію за цей рік не знайдено.')
		}
		if (campaign.status === AdmissionCampaignStatus.ARCHIVED) {
			throw new BadRequestException(
				'Рік архівовано — персональні дані заяв вичищено.'
			)
		}

		const [offers, apps] = await Promise.all([
			this.prisma.admissionOffer.findMany({
				where: { admissionYear: year },
				orderBy: { universitySpecialitiesId: 'asc' }
			}),
			this.prisma.admissionApplication.findMany({
				where: { admissionYear: year },
				orderBy: [
					{ dateCreate: { sort: 'asc', nulls: 'last' } },
					{ personRequestId: 'asc' }
				],
				include: {
					offer: { select: { universitySpecialitiesId: true } }
				}
			})
		])

		// AuditLog вимагає userId, а інтеграція працює без користувача — фіксуємо доступ до ПД у лозі.
		this.logger.log(
			`VSTUP integration: видано ${apps.length} заяв за ${year} рік (ip=${ip ?? '—'})`
		)

		return {
			admissionYear: year,
			lastSyncedAt: iso(campaign.lastSyncedAt),
			offers: offers.map(o => ({
				universitySpecialitiesId: o.universitySpecialitiesId,
				name: o.universitySpecialitiesName,
				specialityCode: o.specialityCode,
				specialityName: o.specialityName,
				educationFormName: o.educationFormName,
				educationBaseName: o.educationBaseName,
				courseName: o.courseName,
				offerTypeName: o.offerTypeName
			})),
			applications: apps.map(a => {
				const hasDoc = !!a.documentNumbers
				return {
					personRequestId: a.personRequestId,
					universitySpecialitiesId: a.offer.universitySpecialitiesId,
					personCodeU: a.personCodeU,
					statusTypeId: a.statusTypeId,
					statusTypeName: a.statusTypeName,
					personalCode: a.personalCode,
					fio: a.fio,
					birthday: iso(a.birthday),
					personSexName: a.personSexName,
					phone: a.phone,
					email: a.email,
					countryId: a.countryId,
					documentSeries: hasDoc
						? a.documentSeries
						: a.entryEduDocSeries,
					documentNumbers: hasDoc
						? a.documentNumbers
						: a.entryEduDocNumber,
					documentIssued: hasDoc
						? a.documentIssued
						: a.entryEduDocIssued,
					documentDateGet: iso(
						hasDoc ? a.documentDateGet : a.entryEduDocDateGet
					),
					isClaimForBudget: a.isClaimForBudget,
					isClaimForContract: a.isClaimForContract,
					dateCreate: iso(a.dateCreate),
					dateLastChange: iso(a.dateLastChange)
				}
			})
		}
	}
}
