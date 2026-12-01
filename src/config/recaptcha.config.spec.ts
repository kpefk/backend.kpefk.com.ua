import type { ConfigService } from '@nestjs/config'

import type { AppCheckVerifier } from '@/auth/app-check/app-check.verifier'

import { getRecaptchaConfig } from './recaptcha.config'

describe('getRecaptchaConfig — мобільна заміна reCAPTCHA', () => {
	const config = (nodeEnv: string): ConfigService =>
		({
			get: (key: string) => (key === 'NODE_ENV' ? nodeEnv : undefined),
			getOrThrow: () => 'secret'
		}) as unknown as ConfigService

	const verifier = (attested: boolean) => {
		const isAttested = jest.fn().mockResolvedValue(attested)
		return {
			isAttested,
			appCheck: { isAttested } as unknown as AppCheckVerifier
		}
	}

	async function skip(
		nodeEnv: string,
		appCheck: AppCheckVerifier
	): Promise<boolean> {
		const { skipIf } = getRecaptchaConfig(config(nodeEnv), appCheck)
		if (typeof skipIf !== 'function')
			throw new Error('skipIf має бути функцією')
		return skipIf({ headers: {} })
	}

	it('production без App Check — reCAPTCHA обовʼязкова', async () => {
		await expect(
			skip('production', verifier(false).appCheck)
		).resolves.toBe(false)
	})

	it('production з валідним App Check — reCAPTCHA пропускається', async () => {
		await expect(skip('production', verifier(true).appCheck)).resolves.toBe(
			true
		)
	})

	it('dev — reCAPTCHA вимкнена, App Check навіть не перевіряється', async () => {
		const { appCheck, isAttested } = verifier(false)
		await expect(skip('development', appCheck)).resolves.toBe(true)
		expect(isAttested).not.toHaveBeenCalled()
	})
})
