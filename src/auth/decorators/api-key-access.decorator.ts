import { SetMetadata } from '@nestjs/common'
import type { UserRole } from '@prisma/client'

import type { ApiKeyResource } from '../api-tokens/api-key-scopes'

export const API_KEY_ACCESS_KEY = 'apiKeyAccess'

export type ApiKeyAccessRule =
	{ resource: ApiKeyResource; roles?: readonly UserRole[] } | { denied: true }

/**
 * Відкриває контролер або маршрут для персональних API-ключів у розділі
 * `resource`: GET потребує `resource:read`, решта методів — `resource:write`.
 *
 * Без цього декоратора маршрут для ключів закритий (fail closed) — новий
 * контролер не стане доступним ботам, доки про це не вирішать явно.
 *
 * @param roles - Звуження за роллю лише для ключів: там, де @Authorization()
 * стоїть без ролей, а чужих відсікає сервіс, або де ключу треба дати менше,
 * ніж кабінету. Права ролі це не розширює — RolesGuard діє як завжди.
 */
export const ApiKeyAccess = (
	resource: ApiKeyResource,
	roles?: readonly UserRole[]
) =>
	SetMetadata<string, ApiKeyAccessRule>(API_KEY_ACCESS_KEY, {
		resource,
		roles
	})

/** Закриває для API-ключів окремий маршрут контролера з @ApiKeyAccess. */
export const ApiKeyDenied = () =>
	SetMetadata<string, ApiKeyAccessRule>(API_KEY_ACCESS_KEY, { denied: true })
