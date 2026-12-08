import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import type { AppVersionDto } from './app-version.dto'

/** Версія за замовчуванням, поки змінні не задано: примусового оновлення немає. */
export const DEFAULT_MOBILE_VERSION = '1.0.0'

/**
 * Версії мобільного застосунку для перевірки примусового оновлення:
 * клієнт порівнює власну версію з `minSupported` (нижче — блокуючий екран
 * оновлення) і `latest` (нижче — м'яка підказка). Джерело — env, щоб
 * змінювати без релізу бекенду.
 */
@Injectable()
export class AppVersionService {
	private readonly versions: AppVersionDto

	public constructor(config: ConfigService) {
		const read = (key: string): string =>
			config.get<string>(key)?.trim() || DEFAULT_MOBILE_VERSION
		this.versions = {
			minSupported: {
				ios: read('MOBILE_MIN_VERSION_IOS'),
				android: read('MOBILE_MIN_VERSION_ANDROID')
			},
			latest: {
				ios: read('MOBILE_LATEST_VERSION_IOS'),
				android: read('MOBILE_LATEST_VERSION_ANDROID')
			}
		}
	}

	public getVersions(): AppVersionDto {
		return this.versions
	}
}
