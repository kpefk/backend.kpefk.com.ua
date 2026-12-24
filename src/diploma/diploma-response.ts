import type { Response } from 'express'

export function sendFile(
	res: Response,
	buffer: Buffer,
	filename: string,
	mime: string
): void {
	const asciiName = filename.replace(/[^\x20-\x7E]/g, '_')
	res.set({
		'Content-Type': mime,
		'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
		'Content-Length': String(buffer.length)
	})
	res.end(buffer)
}

export const DOCX_MIME =
	'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
