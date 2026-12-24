import { Controller, Get, Post } from '@nestjs/common'
import { DiscoveryModule } from '@nestjs/core'
import type { OpenAPIObject } from '@nestjs/swagger'
import { Test } from '@nestjs/testing'
import { UserRole } from '@prisma/client'

import {
	ApiKeyAccess,
	ApiKeyDenied
} from '../decorators/api-key-access.decorator'
import { Public } from '../decorators/public.decorator'
import { Roles } from '../decorators/roles.decorator'

import { ApiKeyCatalogService } from './api-key-catalog.service'

@Controller('schedule')
@ApiKeyAccess('schedule')
class ScheduleStub {
	@Get('me')
	public me() {}

	@Roles(UserRole.SCHEDULE_DISPATCHER)
	@Post('entries')
	public create() {}

	@Roles(UserRole.STUDENT)
	@ApiKeyDenied()
	@Get('denied')
	public denied() {}

	@Public()
	@Get('public')
	public open() {}
}

@Controller()
@ApiKeyAccess('my-group', [UserRole.TEACHER])
class GroupStub {
	@Get('group-leader/:groupId/students')
	public students() {}
}

@Controller('auth/2fa')
class SecurityStub {
	@Get('status')
	public status() {}
}

const DOCUMENT = {
	openapi: '3.0.0',
	info: { title: 't', version: '1' },
	paths: {
		'/schedule/me': {
			get: {
				summary: 'Мій розклад',
				parameters: [
					{ name: 'semesterNumber', in: 'query', required: true }
				],
				responses: {
					200: {
						description: '',
						content: {
							'application/json': {
								schema: { $ref: '#/components/schemas/Day' }
							}
						}
					}
				}
			}
		},
		'/schedule/entries': { post: { responses: {} } },
		'/auth/2fa/status': { get: { responses: {} } }
	},
	components: {
		schemas: {
			Day: {
				type: 'object',
				properties: { slot: { $ref: '#/components/schemas/Slot' } }
			},
			Slot: { type: 'object' },
			Secret: { type: 'object' }
		}
	}
} as OpenAPIObject

async function makeCatalog(): Promise<ApiKeyCatalogService> {
	const module = await Test.createTestingModule({
		imports: [DiscoveryModule],
		controllers: [ScheduleStub, GroupStub, SecurityStub],
		providers: [ApiKeyCatalogService]
	}).compile()
	return module.get(ApiKeyCatalogService)
}

describe('ApiKeyCatalogService', () => {
	it('показує ролі лише права, для яких у неї є маршрути', async () => {
		const catalog = await makeCatalog()
		const scopes = (role: UserRole) =>
			catalog.scopesForRole(role).map(info => info.scope)

		expect(scopes(UserRole.STUDENT)).toEqual(['schedule:read'])
		expect(scopes(UserRole.SCHEDULE_DISPATCHER)).toEqual([
			'schedule:read',
			'schedule:write'
		])
		expect(scopes(UserRole.TEACHER)).toEqual([
			'schedule:read',
			'my-group:read'
		])
	})

	it('закриті, публічні й не позначені маршрути в каталог не йдуть', async () => {
		const catalog = await makeCatalog()
		catalog.setDocument(DOCUMENT)

		expect(catalog.scopesForRole(UserRole.STUDENT)[0].endpoints).toEqual([
			{
				method: 'GET',
				path: '/schedule/me',
				summary: 'Мій розклад',
				query: [
					{
						name: 'semesterNumber',
						required: true,
						description: null
					}
				]
			}
		])
	})

	it('OpenAPI містить лише маршрути ролі та потрібні їм схеми', async () => {
		const catalog = await makeCatalog()
		expect(catalog.openApiForRole(UserRole.STUDENT)).toBeNull()
		catalog.setDocument(DOCUMENT)

		const filtered = catalog.openApiForRole(UserRole.STUDENT)
		expect(Object.keys(filtered?.paths ?? {})).toEqual(['/schedule/me'])
		expect(Object.keys(filtered?.components?.schemas ?? {}).sort()).toEqual(
			['Day', 'Slot']
		)
	})
})
