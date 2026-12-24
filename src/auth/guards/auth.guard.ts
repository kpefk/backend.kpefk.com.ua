import {
	CanActivate,
	ExecutionContext,
	ForbiddenException,
	Injectable,
	Logger,
	UnauthorizedException
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { ApiTokenKind, type UserRole } from '@prisma/client'
import type { Request } from 'express'

import { UserService } from '@/user/user.service'

import { scopeFor } from '../api-tokens/api-key-scopes'
import { extractBearerToken } from '../api-tokens/api-token.util'
import {
	API_KEY_ACCESS_KEY,
	type ApiKeyAccessRule
} from '../decorators/api-key-access.decorator'
import { IS_PUBLIC_KEY } from '../decorators/public.decorator'
import { destroySession } from '../session.util'

/**
 * Guard for checking user authentication.
 */
@Injectable()
export class AuthGuard implements CanActivate {
	private readonly logger = new Logger(AuthGuard.name)

	/**
	 * Constructor of the authentication guard.
	 * @param userService - Service for user operations.
	 * @param reflector - Reflector for reading the `@Public()` metadata.
	 */
	public constructor(
		private readonly userService: UserService,
		private readonly reflector: Reflector
	) {}

	/**
	 * Checks if the user has access to the resource.
	 * @param context - Execution context containing information about the current request.
	 * @returns true, if the user is authenticated; otherwise throws UnauthorizedException.
	 * @throws UnauthorizedException if the user is not authenticated.
	 */
	public async canActivate(context: ExecutionContext): Promise<boolean> {
		const isPublic = this.reflector.getAllAndOverride<boolean>(
			IS_PUBLIC_KEY,
			[context.getHandler(), context.getClass()]
		)
		if (isPublic) return true

		// Express Request: `session.userId` — з доповнення SessionData
		// (src/express-session.d.ts), `user` кладе сюди цей guard.
		const request = context
			.switchToHttp()
			.getRequest<Request & { user?: unknown }>()

		// Цей guard виконується двічі на захищених роутах: спершу глобально
		// (APP_GUARD), потім ще раз через @Authorization() на контролері.
		// Якщо глобальний прохід уже підвантажив користувача — не робимо
		// другий запит до БД на кожен запит.
		if (request.user) return true

		if (!request.session.userId) {
			// Застосунки (MCP-сервер) і боти користувачів ходять з токеном замість
			// cookie: сесії в них немає, а вхід у проді закритий reCAPTCHA.
			const apiToken = extractBearerToken(request.headers.authorization)
			if (apiToken)
				return this.authorizeApiToken(context, request, apiToken)

			throw new UnauthorizedException(
				'Користувач не авторизований. Будь ласка, увійдіть в систему, щоб отримати доступ.'
			)
		}

		const user = await this.userService
			.findById(request.session.userId)
			.catch(() => {
				throw new UnauthorizedException(
					'Користувач не авторизований. Будь ласка, увійдіть в систему, щоб отримати доступ.'
				)
			})

		// Деактивація має діяти одразу, а не після закінчення строку cookie
		// (SESSION_MAX_AGE, типово 30 днів): сесію знищуємо, доступ закриваємо.
		if (!user.isActive) {
			await destroySession(request).catch((error: unknown) => {
				this.logger.warn(
					`Не вдалося знищити сесію деактивованого користувача ${user.id}: ${error instanceof Error ? error.message : String(error)}`
				)
			})
			throw new UnauthorizedException(
				'Ваш акаунт деактивовано. Зверніться до адміністратора.'
			)
		}

		request.user = user

		return true
	}

	private async authorizeApiToken(
		context: ExecutionContext,
		request: Request & { user?: unknown },
		token: string
	): Promise<boolean> {
		const found = await this.userService.findByApiToken(token)
		if (!found) {
			throw new UnauthorizedException(
				'Токен доступу недійсний, відкликаний або його строк минув. Підтвердіть доступ застосунку ще раз або створіть новий API-ключ.'
			)
		}
		const { user, kind, scopes } = found
		if (!user.isActive) {
			throw new UnauthorizedException(
				'Ваш акаунт деактивовано. Зверніться до адміністратора.'
			)
		}
		// Токен застосунку (APP) діє з усіма правами ролі — його підтверджено
		// в браузері для конкретного інструмента. Персональний ключ — лише з
		// вибраними; роль на маршруті далі перевіряє RolesGuard, як завжди.
		if (kind === ApiTokenKind.PERSONAL) {
			this.assertKeyScope(context, request.method, user.role, scopes)
		}
		request.user = user
		return true
	}

	/** Маршрут без @ApiKeyAccess для персональних ключів закритий. */
	private assertKeyScope(
		context: ExecutionContext,
		method: string,
		role: UserRole,
		scopes: readonly string[]
	): void {
		const rule = this.reflector.getAllAndOverride<
			ApiKeyAccessRule | undefined
		>(API_KEY_ACCESS_KEY, [context.getHandler(), context.getClass()])
		if (
			!rule ||
			'denied' in rule ||
			(rule.roles && !rule.roles.includes(role))
		) {
			throw new ForbiddenException(
				'Цей маршрут недоступний за API-ключем.'
			)
		}

		const required = scopeFor(rule.resource, method)
		if (!scopes.includes(required)) {
			throw new ForbiddenException(
				`API-ключ не має права «${required}». Створіть ключ із цим правом у кабінеті.`
			)
		}
	}
}
