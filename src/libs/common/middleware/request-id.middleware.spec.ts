import type { NextFunction, Request, Response } from 'express'

import { requestIdMiddleware } from './request-id.middleware'

function run(incoming?: string): { id: string | undefined; header: unknown } {
	const req = {
		header: (name: string) =>
			name === 'x-request-id' ? incoming : undefined
	} as unknown as Request
	const setHeader = jest.fn<void, [string, string]>()
	const next: NextFunction = jest.fn()
	requestIdMiddleware(req, { setHeader } as unknown as Response, next)
	expect(next).toHaveBeenCalled()
	return { id: req.requestId, header: setHeader.mock.calls[0]?.[1] }
}

describe('requestIdMiddleware', () => {
	it('генерує UUID, якщо заголовка немає', () => {
		const { id, header } = run()
		expect(id).toMatch(/^[0-9a-f-]{36}$/)
		expect(header).toBe(id)
	})

	it('повторно використовує безпечний вхідний ID', () => {
		expect(run('traefik-abc.123').id).toBe('traefik-abc.123')
	})

	it('відкидає небезпечний вхідний ID (log injection)', () => {
		const { id } = run('evil\nFAKE LOG LINE')
		expect(id).not.toContain('\n')
		expect(id).toMatch(/^[0-9a-f-]{36}$/)
	})
})
