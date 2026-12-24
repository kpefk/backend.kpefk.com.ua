import { BadRequestException } from '@nestjs/common'
import type { EventEmitter2 } from '@nestjs/event-emitter'
import { ApiTokenKind, UserRole } from '@prisma/client'

import type { PrismaService } from '@/prisma/prisma.service'

import type { ApiKeyCatalogService } from './api-key-catalog.service'
import { hashSecret } from './api-token.util'
import { ApiTokensService, MAX_ACTIVE_API_KEYS } from './api-tokens.service'

interface CreateArgs {
	data: {
		kind: ApiTokenKind
		scopes: string[]
		tokenHash: string
		expiresAt: Date
	}
}

function makeService(activeKeys = 0) {
	const create = jest.fn(({ data }: CreateArgs) =>
		Promise.resolve({ id: 'k1', kind: data.kind, scopes: data.scopes })
	)
	const prisma = {
		apiToken: { create, count: jest.fn().mockResolvedValue(activeKeys) }
	} as unknown as PrismaService
	const catalog = {
		scopesForRole: () => [{ scope: 'schedule:read' }]
	} as unknown as ApiKeyCatalogService
	const emit = jest.fn()
	const events = { emit } as unknown as EventEmitter2
	return {
		service: new ApiTokensService(prisma, catalog, events),
		create,
		emit
	}
}

const DTO = { name: 'Бот', scopes: ['schedule:read'], expiresInDays: 30 }

describe('ApiTokensService.createKey', () => {
	it('зберігає лише хеш ключа й сповіщає власника', async () => {
		const { service, create, emit } = makeService()
		const { key } = await service.createKey('u1', UserRole.STUDENT, DTO)

		expect(key).toMatch(/^mkp_/)
		const { data } = create.mock.calls[0][0]
		expect(data.tokenHash).toBe(hashSecret(key))
		expect(JSON.stringify(data)).not.toContain(key)
		expect(data.kind).toBe(ApiTokenKind.PERSONAL)
		expect(data.scopes).toEqual(['schedule:read'])
		expect(emit).toHaveBeenCalledWith(expect.any(String), {
			userId: 'u1',
			kind: 'API_KEY_CREATED'
		})
	})

	it('відхиляє право, недоступне ролі', async () => {
		const { service, create } = makeService()
		await expect(
			service.createKey('u1', UserRole.STUDENT, {
				...DTO,
				scopes: ['schedule:read', 'schedule:write']
			})
		).rejects.toThrow('schedule:write')
		expect(create).not.toHaveBeenCalled()
	})

	it('обмежує кількість чинних ключів', async () => {
		const { service, create } = makeService(MAX_ACTIVE_API_KEYS)
		await expect(
			service.createKey('u1', UserRole.STUDENT, DTO)
		).rejects.toBeInstanceOf(BadRequestException)
		expect(create).not.toHaveBeenCalled()
	})
})
