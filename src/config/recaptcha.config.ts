import { ConfigService } from '@nestjs/config'
import { GoogleRecaptchaModuleOptions } from '@nestlab/google-recaptcha'
import type { Request } from 'express'

import type { AppCheckVerifier } from '@/auth/app-check/app-check.verifier'

import { environmentPolicy } from './environment'

/**
 * Конфігурація для Google reCAPTCHA.
 *
 * Ця функція асинхронно витягує параметри конфігурації з ConfigService
 * та формує об'єкт конфігурації для модуля Google reCAPTCHA.
 *
 * Мобільний застосунок не має reCAPTCHA — замість неї надсилає токен
 * Firebase App Check. Валідний токен звільняє запит від reCAPTCHA; без нього
 * (або з невалідним) діє звичайна перевірка, тож для вебу нічого не змінюється.
 *
 * @param configService - Сервіс для роботи з конфігурацією прикладання.
 * @param appCheck - Перевірка токенів Firebase App Check.
 * @returns Об'єкт конфігурації для Google reCAPTCHA.
 */
export const getRecaptchaConfig = (
	configService: ConfigService,
	appCheck: AppCheckVerifier
): GoogleRecaptchaModuleOptions => {
	const enforce = environmentPolicy(configService).enforceRecaptcha
	return {
		secretKey: configService.getOrThrow<string>(
			'GOOGLE_RECAPTCHA_SECRET_KEY'
		),
		response: (req: Request) => String(req.headers.recaptcha ?? ''),
		skipIf: async (request: unknown): Promise<boolean> =>
			!enforce || (await appCheck.isAttested(request))
	}
}
