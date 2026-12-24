import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'

/**
 * Статична перевірка контролерів на типовий клас помилок доступу.
 *
 * `RolesGuard` не глобальний: він підключається лише через `@Authorization(...roles)`
 * з аргументами або `@UseGuards(RolesGuard)`. Голий `@Roles(...)` під класом з
 * `@Authorization()` без ролей ніхто не перевіряє — маршрут відкритий будь-якому
 * авторизованому користувачу (так було з PATCH /groups/:id/curator).
 */

interface RouteInfo {
	file: string
	handler: string
	route: string
	verb: string
	isPublic: boolean
	rolesGuardActive: boolean
	roles: string[] | null
}

interface DecoratorSummary {
	authorization: string[] | null
	roles: string[] | null
	guards: string[]
	isPublic: boolean
	verb: string | null
	path: string
}

const HTTP_VERBS = new Set(['Get', 'Post', 'Patch', 'Put', 'Delete'])
const SRC_DIR = join(process.cwd(), 'src')

function controllerFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
		const full = join(dir, entry.name)
		if (entry.isDirectory()) return controllerFiles(full)
		return entry.name.endsWith('.controller.ts') ? [full] : []
	})
}

function summarize(node: ts.Node, sf: ts.SourceFile): DecoratorSummary {
	const summary: DecoratorSummary = {
		authorization: null,
		roles: null,
		guards: [],
		isPublic: false,
		verb: null,
		path: ''
	}
	const decorators = ts.canHaveDecorators(node)
		? (ts.getDecorators(node) ?? [])
		: []
	for (const decorator of decorators) {
		const call = decorator.expression
		if (!ts.isCallExpression(call)) continue
		const name = call.expression.getText(sf)
		const args = call.arguments.map(arg => arg.getText(sf))
		const firstArg = (args[0] ?? '').replace(/['"`]/g, '')
		if (name === 'Authorization') summary.authorization = args
		else if (name === 'Roles') summary.roles = args
		else if (name === 'UseGuards') summary.guards.push(...args)
		else if (name === 'Public') summary.isPublic = true
		else if (name === 'Controller') summary.path = firstArg
		else if (HTTP_VERBS.has(name)) {
			summary.verb = name
			summary.path = firstArg
		}
	}
	return summary
}

function collectRoutes(): RouteInfo[] {
	const routes: RouteInfo[] = []
	for (const file of controllerFiles(SRC_DIR)) {
		const sf = ts.createSourceFile(
			file,
			readFileSync(file, 'utf8'),
			ts.ScriptTarget.Latest,
			true
		)
		ts.forEachChild(sf, node => {
			if (!ts.isClassDeclaration(node)) return
			const cls = summarize(node, sf)
			for (const member of node.members) {
				if (!ts.isMethodDeclaration(member)) continue
				const method = summarize(member, sf)
				if (method.verb === null) continue
				const hasRoleArgs = (args: string[] | null): args is string[] =>
					args !== null && args.length > 0
				routes.push({
					file: relative(SRC_DIR, file),
					handler: member.name.getText(sf),
					verb: method.verb,
					route: `/${cls.path}/${method.path}`
						.replace(/\/+/g, '/')
						.replace(/(.)\/$/, '$1'),
					isPublic: cls.isPublic || method.isPublic,
					rolesGuardActive:
						hasRoleArgs(method.authorization) ||
						hasRoleArgs(cls.authorization) ||
						[...cls.guards, ...method.guards].some(g =>
							g.includes('RolesGuard')
						),
					roles: hasRoleArgs(method.authorization)
						? method.authorization
						: (method.roles ??
							(hasRoleArgs(cls.authorization)
								? cls.authorization
								: cls.roles))
				})
			}
		})
	}
	return routes
}

describe('Контроль доступу маршрутів (статичний аналіз)', () => {
	const routes = collectRoutes()

	it('знаходить контролери', () => {
		expect(routes.length).toBeGreaterThan(100)
	})

	it('жоден маршрут не оголошує ролі без активного RolesGuard', () => {
		const unenforced = routes
			.filter(r => !r.isPublic && r.roles !== null && !r.rolesGuardActive)
			.map(r => `${r.verb} ${r.route} (${r.file}#${r.handler})`)
		expect(unenforced).toEqual([])
	})

	// Ключ, що змінює пароль, 2FA чи акаунти або випускає ключі, — це вже не
	// обмежений ключ. Ці контролери мають лишатися без @ApiKeyAccess.
	it.each([
		'admin/admin.controller.ts',
		'auth/auth.controller.ts',
		'auth/api-tokens/api-tokens.controller.ts',
		'auth/two-factor-auth/two-factor.controller.ts',
		'edbo/entrance/entrance.controller.ts',
		'edbo/sync/edbo-sync.controller.ts',
		'setup/setup.controller.ts'
	])('%s закритий для персональних API-ключів', file => {
		expect(readFileSync(join(SRC_DIR, file), 'utf8')).not.toContain(
			'@ApiKeyAccess'
		)
	})

	it.each([
		['Patch', '/groups/:id/curator'],
		['Post', '/staff/:teacherId/qualification-upgrades'],
		['Delete', '/staff/:teacherId/qualification-upgrades/:id']
	])('%s %s обмежено ролями', (verb, path) => {
		const route = routes.find(r => r.verb === verb && r.route === path)
		expect(route).toBeDefined()
		expect(route?.rolesGuardActive).toBe(true)
		expect(route?.roles?.length ?? 0).toBeGreaterThan(0)
	})
})
