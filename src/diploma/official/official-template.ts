import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Вбудовані .docx-шаблони коледжу: диплом фахового молодшого бакалавра і
 * двомовний додаток до нього (форми — наказ МОН від 26.04.2021 № 466).
 *
 * Це звичайні документи Word із плейсхолдерами docxtemplater: щоб змінити
 * вигляд, достатньо відредагувати файл у `assets/` — код не змінюється.
 * Застосовуються, коли для диплома не завантажено власного файла.
 */
export type OfficialTemplateKind = 'diploma' | 'addendum'

/**
 * Файли лежать поруч із кодом: у dist їх копіює nest-cli (`assets`).
 * Шлях — від кореня проєкту: `__dirname` недоступний в ESM-режимі Jest.
 */
function templatePath(kind: OfficialTemplateKind): string {
	const relative = join('diploma', 'official', 'assets', `${kind}.docx`)
	const path = ['dist', 'src']
		.map(root => join(process.cwd(), root, relative))
		.find(existsSync)
	if (!path) throw new Error(`Не знайдено вбудований шаблон: ${relative}`)
	return path
}

const cache = new Map<OfficialTemplateKind, Promise<Buffer>>()

/** .docx вбудованого шаблону з плейсхолдерами; читається один раз на процес. */
export function officialTemplate(kind: OfficialTemplateKind): Promise<Buffer> {
	let file = cache.get(kind)
	if (!file) {
		file = readFile(templatePath(kind))
		// Невдале читання не кешуємо — інакше помилка лишилась би до рестарту.
		file.catch(() => cache.delete(kind))
		cache.set(kind, file)
	}
	return file
}
