import { randomBytes, timingSafeEqual } from 'node:crypto'

/** 32 байти ентропії — стандартна довжина для OAuth `state`. */
const STATE_BYTES = 32

/** Генерує непередбачуваний `state` для OAuth-запиту (захист від login CSRF). */
export function createOAuthState(): string {
	return randomBytes(STATE_BYTES).toString('base64url')
}

/**
 * Порівнює `state` з callback'а з тим, що збережено в сесії, за сталий час.
 * Відсутнє значення з будь-якого боку — завжди невідповідність.
 */
export function isValidOAuthState(
	expected: string | undefined,
	received: unknown
): boolean {
	if (typeof expected !== 'string' || typeof received !== 'string') {
		return false
	}
	const a = Buffer.from(expected)
	const b = Buffer.from(received)
	return a.length === b.length && timingSafeEqual(a, b)
}
