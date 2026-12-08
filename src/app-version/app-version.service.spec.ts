import type { ConfigService } from '@nestjs/config'

import { AppVersionService } from './app-version.service'

function config(env: Record<string, string>): ConfigService {
	return { get: (key: string) => env[key] } as unknown as ConfigService
}

describe('AppVersionService', () => {
	it('бере версії з env', () => {
		const service = new AppVersionService(
			config({
				MOBILE_MIN_VERSION_IOS: '1.1.0',
				MOBILE_MIN_VERSION_ANDROID: '1.0.5',
				MOBILE_LATEST_VERSION_IOS: '1.3.0',
				MOBILE_LATEST_VERSION_ANDROID: '1.3.1'
			})
		)
		expect(service.getVersions()).toEqual({
			minSupported: { ios: '1.1.0', android: '1.0.5' },
			latest: { ios: '1.3.0', android: '1.3.1' }
		})
	})

	it('порожні або відсутні змінні → 1.0.0 (оновлення не вимагається)', () => {
		const service = new AppVersionService(
			config({ MOBILE_MIN_VERSION_IOS: '' })
		)
		expect(service.getVersions().minSupported.ios).toBe('1.0.0')
		expect(service.getVersions().latest.android).toBe('1.0.0')
	})
})
