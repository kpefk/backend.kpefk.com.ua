/**
 * Ліміт визнання результатів неформальної освіти (Наказ МОН № 130).
 */
import {
	isAttestation,
	NON_FORMAL_RECOGNITION_MAX_SHARE,
	nonFormalLimitViolation
} from './credit-recognition.service'

describe('nonFormalLimitViolation', () => {
	it('загальна норма — 25 %', () => {
		expect(NON_FORMAL_RECOGNITION_MAX_SHARE).toBe(0.25)
	})

	it('30 з 120 ЄКТС — у межах ліміту', () => {
		expect(
			nonFormalLimitViolation({
				alreadyRecognizedEcts: 24,
				requestedEcts: 6,
				programEcts: 120,
				maxShare: 0.25
			})
		).toBeNull()
	})

	it('разом із раніше визнаними понад 25 % — помилка', () => {
		expect(
			nonFormalLimitViolation({
				alreadyRecognizedEcts: 24,
				requestedEcts: 9,
				programEcts: 120,
				maxShare: 0.25
			})
		).toContain('33 ЄКТС')
	})

	it('ліміт спеціальності перекриває загальний', () => {
		expect(
			nonFormalLimitViolation({
				alreadyRecognizedEcts: 0,
				requestedEcts: 40,
				programEcts: 120,
				maxShare: 0.35
			})
		).toBeNull()
	})
})

describe('isAttestation', () => {
	const component = (
		sectionType: string,
		componentKind: string,
		componentType: string
	) =>
		({
			section: { sectionType },
			componentKind,
			componentType
		}) as Parameters<typeof isAttestation>[0]

	it('розділ атестації', () => {
		expect(
			isAttestation(component('ATTESTATION', 'REGULAR', 'DISCIPLINE'))
		).toBe(true)
	})

	it('кваліфікаційний іспит у розділі професійної підготовки (імпортований план)', () => {
		expect(
			isAttestation(
				component(
					'PROFESSIONAL_COMPETENCY',
					'ATTESTATION',
					'QUALIFICATION_EXAM'
				)
			)
		).toBe(true)
	})

	it('дипломне проєктування в розділі практики', () => {
		expect(
			isAttestation(component('PRACTICE', 'REGULAR', 'DIPLOMA_PROJECT'))
		).toBe(true)
	})

	it('звичайна дисципліна — ні', () => {
		expect(
			isAttestation(
				component('PROFESSIONAL_COMPETENCY', 'REGULAR', 'DISCIPLINE')
			)
		).toBe(false)
	})
})
