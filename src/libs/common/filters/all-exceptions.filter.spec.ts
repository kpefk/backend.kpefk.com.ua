import { ArgumentsHost, NotFoundException } from '@nestjs/common'

import { AllExceptionsFilter } from './all-exceptions.filter'

function mockHost(): {
	host: ArgumentsHost
	status: jest.Mock
	json: jest.Mock
} {
	const json = jest.fn()
	const status = jest.fn(() => ({ json }))
	const response = { headersSent: false, status, json, destroy: jest.fn() }
	const request = {
		method: 'POST',
		originalUrl: '/teacher-load/import/commit'
	}
	const host = {
		switchToHttp: () => ({
			getResponse: () => response,
			getRequest: () => request
		})
	} as unknown as ArgumentsHost
	return { host, status, json }
}

/** Помилка у форматі http-errors, як її кидає body-parser. */
function httpError(status: number, message: string, expose: boolean): Error {
	return Object.assign(new Error(message), {
		status,
		statusCode: status,
		expose
	})
}

describe('AllExceptionsFilter', () => {
	const filter = new AllExceptionsFilter()

	it('переповнене тіло (body-parser) → 413, а не 500', () => {
		const { host, status, json } = mockHost()
		filter.catch(httpError(413, 'request entity too large', true), host)
		expect(status).toHaveBeenCalledWith(413)
		expect(json).toHaveBeenCalledWith(
			expect.objectContaining({
				statusCode: 413,
				message: 'request entity too large'
			})
		)
	})

	it('помилка з expose: false лишається узагальненою 500', () => {
		const { host, status, json } = mockHost()
		filter.catch(httpError(400, 'internal detail', false), host)
		expect(status).toHaveBeenCalledWith(500)
		expect(json).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'Внутрішня помилка сервера' })
		)
	})

	it('HttpException віддається без змін', () => {
		const { host, status } = mockHost()
		filter.catch(new NotFoundException('нема'), host)
		expect(status).toHaveBeenCalledWith(404)
	})
})
