import { Injectable, NotFoundException } from '@nestjs/common'

import { PrismaService } from '@/prisma/prisma.service'

export interface ApiTokenSummary {
	id: string
	name: string
	createdAt: Date
	expiresAt: Date
	lastUsedAt: Date | null
}

/** Перегляд і відкликання власних токенів застосунків у кабінеті. */
@Injectable()
export class ApiTokensService {
	public constructor(private readonly prisma: PrismaService) {}

	/** Лише чинні: відкликані й прострочені в кабінеті нічого не означають. */
	public listActive(userId: string): Promise<ApiTokenSummary[]> {
		return this.prisma.apiToken.findMany({
			where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
			orderBy: { createdAt: 'desc' },
			select: {
				id: true,
				name: true,
				createdAt: true,
				expiresAt: true,
				lastUsedAt: true
			}
		})
	}

	public async revoke(userId: string, id: string): Promise<void> {
		const { count } = await this.prisma.apiToken.updateMany({
			where: { id, userId, revokedAt: null },
			data: { revokedAt: new Date() }
		})
		if (count === 0) throw new NotFoundException('Токен не знайдено.')
	}
}
