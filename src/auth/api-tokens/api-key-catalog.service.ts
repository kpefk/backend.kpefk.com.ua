import { Injectable, RequestMethod } from '@nestjs/common'
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js'
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core'
import type { OpenAPIObject } from '@nestjs/swagger'
import { UserRole } from '@prisma/client'

import {
	API_KEY_ACCESS_KEY,
	type ApiKeyAccessRule
} from '../decorators/api-key-access.decorator'
import { IS_PUBLIC_KEY } from '../decorators/public.decorator'
import { ROLES_KEY } from '../decorators/roles.decorator'

import {
	actionForMethod,
	API_KEY_RESOURCES,
	type ApiKeyAction,
	type ApiKeyResource,
	type ApiKeyScope,
	scopeFor
} from './api-key-scopes'
import {
	filterOpenApi,
	type OpenApiOperationSummary,
	readOperation,
	toOpenApiPath
} from './openapi.util'

export interface ApiKeyRoute {
	/** `GET`, `POST`, … */
	method: string
	/** Шлях у вигляді Nest: `/schedule/by-teacher/:teacherId`. */
	path: string
	scope: ApiKeyScope
	resource: ApiKeyResource
	roles: readonly UserRole[]
}

export interface ApiKeyEndpoint extends OpenApiOperationSummary {
	method: string
	path: string
}

export interface ApiKeyScopeInfo {
	scope: ApiKeyScope
	resource: ApiKeyResource
	resourceName: string
	action: ApiKeyAction
	endpoints: ApiKeyEndpoint[]
}

/**
 * Які права API-ключа доступні ролі та які маршрути вони відкривають.
 *
 * Збирається з метаданих самих маршрутів — тих, що їх читають AuthGuard і
 * RolesGuard, — тож у кабінеті не з'явиться право, яке роль не може
 * використати, і навпаки.
 */
@Injectable()
export class ApiKeyCatalogService {
	private cachedRoutes: ApiKeyRoute[] | null = null
	private document: OpenAPIObject | null = null

	public constructor(
		private readonly discovery: DiscoveryService,
		private readonly scanner: MetadataScanner,
		private readonly reflector: Reflector
	) {}

	/**
	 * Повний OpenAPI-опис передає main.ts після створення застосунку. Назовні
	 * він іде лише відфільтрованим за роллю — `/docs` у production закрито.
	 */
	public setDocument(document: OpenAPIObject): void {
		this.document = document
	}

	public scopesForRole(role: UserRole): ApiKeyScopeInfo[] {
		const byScope = new Map<ApiKeyScope, ApiKeyScopeInfo>()
		for (const route of this.routesForRole(role)) {
			let info = byScope.get(route.scope)
			if (!info) {
				info = {
					scope: route.scope,
					resource: route.resource,
					resourceName: API_KEY_RESOURCES[route.resource],
					action: actionForMethod(route.method),
					endpoints: []
				}
				byScope.set(route.scope, info)
			}
			info.endpoints.push({
				method: route.method,
				path: route.path,
				...readOperation(this.document, route.method, route.path)
			})
		}

		const order = Object.keys(API_KEY_RESOURCES)
		return [...byScope.values()].sort(
			(a, b) =>
				order.indexOf(a.resource) - order.indexOf(b.resource) ||
				a.action.localeCompare(b.action)
		)
	}

	/** OpenAPI 3 лише з маршрутами, доступними ключам цієї ролі. */
	public openApiForRole(role: UserRole): OpenAPIObject | null {
		if (!this.document) return null
		const allowed = new Map(
			this.routesForRole(role).map(route => [
				`${route.method} ${toOpenApiPath(route.path)}`,
				route.scope
			])
		)
		return filterOpenApi(this.document, allowed)
	}

	private routesForRole(role: UserRole): ApiKeyRoute[] {
		return this.routes().filter(route => route.roles.includes(role))
	}

	private routes(): ApiKeyRoute[] {
		this.cachedRoutes ??= this.collectRoutes()
		return this.cachedRoutes
	}

	private collectRoutes(): ApiKeyRoute[] {
		return this.discovery.getControllers().flatMap(wrapper => {
			const controller = wrapper.metatype
			if (typeof controller !== 'function') return []
			const prototype = controller.prototype as Record<string, unknown>
			return this.scanner.getAllMethodNames(prototype).flatMap(name => {
				const handler = prototype[name]
				return typeof handler === 'function'
					? this.describeHandler(controller, handler)
					: []
			})
		})
	}

	private describeHandler(
		controller: NonNullable<unknown> & { prototype: unknown },
		handler: unknown
	): ApiKeyRoute[] {
		const target = handler as () => unknown
		const cls = controller as unknown as new () => unknown
		const methodId = this.reflector.get<RequestMethod | undefined>(
			METHOD_METADATA,
			target
		)
		if (methodId === undefined) return []

		const targets = [target, cls]
		const rule = this.reflector.getAllAndOverride<
			ApiKeyAccessRule | undefined
		>(API_KEY_ACCESS_KEY, targets)
		if (!rule || 'denied' in rule) return []
		// Публічний маршрут працює і без ключа — права для нього не потрібні.
		if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets))
			return []

		const routeRoles =
			this.reflector.getAllAndOverride<UserRole[] | undefined>(
				ROLES_KEY,
				targets
			) ?? Object.values(UserRole)
		const method = RequestMethod[methodId]

		return [
			{
				method,
				path: joinPath(
					this.reflector.get<string | undefined>(PATH_METADATA, cls),
					this.reflector.get<string | undefined>(
						PATH_METADATA,
						target
					)
				),
				scope: scopeFor(rule.resource, method),
				resource: rule.resource,
				roles: routeRoles.filter(
					role => !rule.roles || rule.roles.includes(role)
				)
			}
		]
	}
}

function joinPath(...parts: (string | undefined)[]): string {
	return (
		'/' +
		parts
			.flatMap(part => (part ?? '').split('/'))
			.filter(segment => segment !== '')
			.join('/')
	)
}
