import {
	CanActivate,
	ExecutionContext,
	Injectable,
	NotFoundException,
	UnauthorizedException
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import type { Request } from 'express'
import { createHash, timingSafeEqual } from 'node:crypto'

export const INTEGRATION_KEY_HEADER = 'x-integration-key'

/**
 * Доступ для зовнішньої системи (десктопний «CRM Вступ.Офіс» / VSTUP) за статичним
 * ключем із `VSTUP_INTEGRATION_KEY`, без сесії користувача.
 *
 * - Ключ не задано → маршрути вимкнені (404), а не відкриті.
 * - Порівняння через sha256 + timingSafeEqual: рівна довжина буферів і без
 *   витоку довжини/префікса ключа через час відповіді.
 *
 * Guard дає доступ ЛИШЕ до роутів контролера інтеграції (тільки читання);
 * сесійні ролі він не підміняє.
 */
@Injectable()
export class IntegrationKeyGuard implements CanActivate {
	public constructor(private readonly config: ConfigService) {}

	public canActivate(context: ExecutionContext): boolean {
		const expected = this.config.get<string>('VSTUP_INTEGRATION_KEY')
		if (!expected) throw new NotFoundException()

		const request = context.switchToHttp().getRequest<Request>()
		const provided = request.headers[INTEGRATION_KEY_HEADER]
		if (typeof provided !== 'string' || provided.length === 0) {
			throw new UnauthorizedException('Не передано ключ інтеграції')
		}

		const digest = (v: string) => createHash('sha256').update(v).digest()
		if (!timingSafeEqual(digest(provided), digest(expected))) {
			throw new UnauthorizedException('Невірний ключ інтеграції')
		}
		return true
	}
}
