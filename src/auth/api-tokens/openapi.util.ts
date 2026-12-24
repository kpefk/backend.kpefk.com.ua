import type { OpenAPIObject } from '@nestjs/swagger'

export interface OpenApiQueryParam {
	name: string
	required: boolean
	description: string | null
}

export interface OpenApiOperationSummary {
	summary: string | null
	query: OpenApiQueryParam[]
}

type PathItem = OpenAPIObject['paths'][string]
type Operation = NonNullable<PathItem['get']>
type Schemas = NonNullable<NonNullable<OpenAPIObject['components']>['schemas']>

const SCHEMA_REF_PREFIX = '#/components/schemas/'
const HTTP_VERBS = [
	'get',
	'post',
	'put',
	'patch',
	'delete',
	'head',
	'options'
] as const

/** `/schedule/by-teacher/:teacherId` → `/schedule/by-teacher/{teacherId}`. */
export function toOpenApiPath(path: string): string {
	return path.replace(/:(\w+)/g, '{$1}')
}

function verbOf(method: string): (typeof HTTP_VERBS)[number] | undefined {
	return HTTP_VERBS.find(verb => verb === method.toLowerCase())
}

/** Опис маршруту для людини: заголовок і query-параметри. */
export function readOperation(
	document: OpenAPIObject | null,
	method: string,
	path: string
): OpenApiOperationSummary {
	const verb = verbOf(method)
	const operation: Operation | undefined = verb
		? document?.paths[toOpenApiPath(path)]?.[verb]
		: undefined
	const query = (operation?.parameters ?? []).flatMap(param =>
		'in' in param && param.in === 'query'
			? [
					{
						name: param.name,
						required: param.required ?? false,
						description: param.description ?? null
					}
				]
			: []
	)
	return { summary: operation?.summary ?? null, query }
}

/**
 * Лишає в описі тільки дозволені маршрути (ключ — `GET /шлях/{id}`) і схеми,
 * на які вони посилаються. Потрібне право дописується в опис маршруту.
 */
export function filterOpenApi(
	document: OpenAPIObject,
	allowed: ReadonlyMap<string, string>
): OpenAPIObject {
	const paths: OpenAPIObject['paths'] = {}
	for (const [path, item] of Object.entries(document.paths)) {
		const kept: PathItem = {}
		for (const verb of HTTP_VERBS) {
			const operation = item[verb]
			const scope = allowed.get(`${verb.toUpperCase()} ${path}`)
			if (!operation || scope === undefined) continue
			kept[verb] = {
				...operation,
				description: [
					operation.description,
					`Право ключа: \`${scope}\`.`
				]
					.filter(Boolean)
					.join('\n\n')
			}
		}
		if (Object.keys(kept).length > 0) paths[path] = kept
	}

	return {
		...document,
		paths,
		components: {
			...document.components,
			schemas: referencedSchemas(
				paths,
				document.components?.schemas ?? {}
			)
		}
	}
}

function referencedSchemas(root: unknown, all: Schemas): Schemas {
	const result: Schemas = {}
	const queue: unknown[] = [root]
	while (queue.length > 0) {
		const node = queue.pop()
		if (typeof node !== 'object' || node === null) continue
		for (const [key, value] of Object.entries(node)) {
			if (key !== '$ref' || typeof value !== 'string') {
				queue.push(value)
				continue
			}
			const name = value.startsWith(SCHEMA_REF_PREFIX)
				? value.slice(SCHEMA_REF_PREFIX.length)
				: null
			if (name === null || name in result || !(name in all)) continue
			result[name] = all[name]
			queue.push(all[name])
		}
	}
	return result
}
