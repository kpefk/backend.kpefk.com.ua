import {
	BadRequestException,
	ForbiddenException,
	NotFoundException
} from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import type { EventEmitter2 } from '@nestjs/event-emitter'
import { DeviceAuthorizationStatus } from '@prisma/client'

import type { PrismaService } from '@/prisma/prisma.service'

import { hashSecret } from './api-token.util'
import { DeviceAuthorizationService } from './device-authorization.service'

interface StoredRequest {
	id: string
	deviceCodeHash: string
	userCode: string
	clientName: string
	status: DeviceAuthorizationStatus
	expiresAt: Date
	userId: string | null
	decidedAt: Date | null
	createdAt: Date
}

function setup(initial?: Partial<StoredRequest>) {
	const stored: StoredRequest = {
		id: 'r1',
		deviceCodeHash: hashSecret('device-secret'),
		userCode: 'BCDF-GHJK',
		clientName: 'MCP',
		status: DeviceAuthorizationStatus.PENDING,
		expiresAt: new Date(Date.now() + 60_000),
		userId: null,
		decidedAt: null,
		createdAt: new Date(),
		...initial
	}
	const createdTokens: Array<{ userId: string; tokenHash: string }> = []

	const conditionalUpdate = jest.fn(
		({
			where,
			data
		}: {
			where: { status: DeviceAuthorizationStatus }
			data: Partial<StoredRequest>
		}) => {
			if (stored.status !== where.status)
				return Promise.resolve({ count: 0 })
			Object.assign(stored, data)
			return Promise.resolve({ count: 1 })
		}
	)
	const deviceAuthorization = {
		findUnique: jest.fn(
			({
				where
			}: {
				where: { deviceCodeHash?: string; userCode?: string }
			}) =>
				Promise.resolve(
					where.deviceCodeHash === stored.deviceCodeHash ||
						where.userCode === stored.userCode
						? { ...stored }
						: null
				)
		),
		updateMany: conditionalUpdate,
		create: jest.fn(() => Promise.resolve(stored)),
		deleteMany: jest.fn(() => Promise.resolve({ count: 0 }))
	}
	const apiToken = {
		create: jest.fn(
			({ data }: { data: { userId: string; tokenHash: string } }) => {
				createdTokens.push(data)
				return Promise.resolve(data)
			}
		)
	}
	const tx = { deviceAuthorization, apiToken }
	const prisma = {
		deviceAuthorization,
		apiToken,
		$transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) =>
			fn(tx)
		)
	} as unknown as PrismaService
	const config = {
		getOrThrow: () => 'https://my.kpefk.com.ua/'
	} as unknown as ConfigService
	const emit = jest.fn()
	const events = { emit } as unknown as EventEmitter2

	return {
		service: new DeviceAuthorizationService(prisma, config, events),
		stored,
		createdTokens,
		emit
	}
}

async function errorCode(promise: Promise<unknown>): Promise<string> {
	try {
		await promise
	} catch (error) {
		expect(error).toBeInstanceOf(BadRequestException)
		const body = (error as BadRequestException).getResponse() as {
			error: string
		}
		return body.error
	}
	throw new Error('очікувалась помилка')
}

describe('DeviceAuthorizationService', () => {
	it('видає device_code, user_code і посилання на кабінет', async () => {
		const { service } = setup()
		const res = await service.requestCode('  MCP  ')
		expect(res.verificationUri).toBe('https://my.kpefk.com.ua/device')
		expect(res.verificationUriComplete).toBe(
			`https://my.kpefk.com.ua/device?code=${res.userCode}`
		)
		expect(res.deviceCode.length).toBeGreaterThan(40)
		expect(res.interval).toBe(5)
	})

	it('поки не підтверджено — authorization_pending', async () => {
		const { service } = setup()
		expect(await errorCode(service.exchange('device-secret'))).toBe(
			'authorization_pending'
		)
	})

	it('невідомий device_code — invalid_grant', async () => {
		const { service } = setup()
		expect(await errorCode(service.exchange('other'))).toBe('invalid_grant')
	})

	it('прострочений — expired_token', async () => {
		const { service } = setup({ expiresAt: new Date(Date.now() - 1000) })
		expect(await errorCode(service.exchange('device-secret'))).toBe(
			'expired_token'
		)
	})

	it('відхилений — access_denied', async () => {
		const { service } = setup()
		await service.decide('bcdf ghjk', 'u1', false)
		expect(await errorCode(service.exchange('device-secret'))).toBe(
			'access_denied'
		)
	})

	it('підтверджений — один токен, повторний обмін не проходить', async () => {
		const { service, createdTokens, emit } = setup()
		await service.decide('BCDF-GHJK', 'u1', true)
		expect(emit).toHaveBeenCalledWith(expect.any(String), {
			userId: 'u1',
			kind: 'APP_ACCESS_GRANTED'
		})

		const res = await service.exchange('device-secret')
		expect(res.accessToken).toMatch(/^mkp_/)
		expect(createdTokens).toEqual([
			{
				userId: 'u1',
				name: 'MCP',
				tokenHash: hashSecret(res.accessToken),
				expiresAt: res.expiresAt
			}
		])

		expect(await errorCode(service.exchange('device-secret'))).toBe(
			'invalid_grant'
		)
	})

	it('вирішений запит повторно не вирішується', async () => {
		const { service } = setup()
		await service.decide('BCDF-GHJK', 'u1', false)
		await expect(
			service.decide('BCDF-GHJK', 'u1', true)
		).rejects.toBeInstanceOf(BadRequestException)
	})

	it('прострочений або кривий user_code — 404', async () => {
		const { service } = setup({ expiresAt: new Date(Date.now() - 1000) })
		await expect(service.describe('BCDF-GHJK')).rejects.toBeInstanceOf(
			NotFoundException
		)
		await expect(service.describe('nonsense')).rejects.toBeInstanceOf(
			NotFoundException
		)
	})

	it('підтвердження лише сесією браузера', () => {
		const { service } = setup()
		expect(() => service.assertBrowserSession(undefined)).toThrow(
			ForbiddenException
		)
		expect(() => service.assertBrowserSession('u1')).not.toThrow()
	})
})
