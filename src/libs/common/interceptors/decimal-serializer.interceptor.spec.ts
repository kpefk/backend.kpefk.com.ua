import { ClassSerializerInterceptor } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { Prisma } from '@prisma/client'
import { Exclude } from 'class-transformer'
import { lastValueFrom, type Observable, of } from 'rxjs'

import { DecimalSerializerInterceptor } from './decimal-serializer.interceptor'

class Entity {
	public id = 'u1'
	@Exclude()
	public password = 'hash'
	public rate = new Prisma.Decimal(0.75)

	public constructor(partial: Partial<Entity> = {}) {
		Object.assign(this, partial)
	}
}

describe('DecimalSerializerInterceptor', () => {
	it('лишає екземпляр класу класом — @Exclude спрацьовує після нього', async () => {
		const decimal = new DecimalSerializerInterceptor()
		const serializer = new ClassSerializerInterceptor(new Reflector())
		const ctx = {} as never
		// Порядок як у main.ts: Decimal виконується першим на відповіді.
		const afterDecimal: unknown = await lastValueFrom(
			decimal.intercept(ctx, { handle: () => of(new Entity()) })
		)
		const result = (await lastValueFrom(
			(await serializer.intercept(
				{
					getHandler: () => () => undefined,
					getClass: () => Entity
				} as never,
				{ handle: () => of(afterDecimal) }
			)) as Observable<unknown>
		)) as Record<string, unknown>
		expect(result.password).toBeUndefined()
		expect(result.id).toBe('u1')
		expect(result.rate).toBe('0.75')
	})
})
