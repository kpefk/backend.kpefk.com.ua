/**
 * Unit tests for curriculum.norms — нормативні перевірки навчального плану.
 *
 * Джерела норм: Наказ МОН № 510 (розд. V і IX), ст. 54 ч. 1 п. 17 Закону № 2745-VIII,
 * стандарти ФПО (розд. 3).
 *
 * Pure functions, no Prisma/DB required.
 * Run: npx jest curriculum.norms.spec.ts
 */
import {
	type CurriculumNormInput,
	hasBlockingFindings,
	NORM_ECTS_PER_YEAR,
	NORM_HOURS_PER_ECTS,
	NORM_MIN_ELECTIVE_OFFER_FACTOR,
	NORM_MIN_ELECTIVE_SHARE,
	type NormComponentInput,
	validateCurriculumNorms
} from './curriculum.norms'

// ─── Фікстури ─────────────────────────────────────────────────────────────────

function component(
	overrides: Partial<NormComponentInput> = {}
): NormComponentInput {
	const totalEcts = overrides.totalEcts ?? 6
	return {
		name: 'Дисципліна',
		code: 'ОК 1',
		sectionType: 'PROFESSIONAL_COMPETENCY',
		isMandatory: true,
		componentType: 'DISCIPLINE',
		totalEcts,
		totalHours: totalEcts * NORM_HOURS_PER_ECTS,
		auditoryHours: null,
		lectureHours: null,
		practicalHours: null,
		seminarHours: null,
		labHours: null,
		selfStudyHours: null,
		otherHours: null,
		electiveBlockId: null,
		terms: [],
		...overrides
	}
}

/** План на 180 ЄКТС: 162 обов'язкових + 18 вибіркових (рівно 10 %). */
function baseInput(
	overrides: Partial<CurriculumNormInput> = {}
): CurriculumNormInput {
	return {
		declaredTotalEcts: 180,
		normativeEcts: 180,
		educationForm: 'FULL_TIME',
		admissionBasis: 'AFTER_11TH_GRADE',
		studyDurationMonths: 36,
		components: [
			component({ code: 'ОК 1', totalEcts: 162 }),
			component({
				code: 'ВК 1',
				totalEcts: 18,
				isMandatory: false,
				sectionType: 'ELECTIVE'
			})
		],
		electiveBlocks: [],
		calendar: [],
		timeBudgetEntryCount: 3,
		...overrides
	}
}

function codes(input: CurriculumNormInput): string[] {
	return validateCurriculumNorms(input).map(f => f.code)
}

// ─── Обсяг плану проти стандарту ──────────────────────────────────────────────

describe('обсяг ОПП (Наказ МОН № 510, п. 5.6; стандарт ФПО розд. 3)', () => {
	it('план, що збігається зі стандартом, не дає знахідок щодо обсягу', () => {
		expect(codes(baseInput())).not.toContain('STANDARD_ECTS_MISMATCH')
		expect(codes(baseInput())).not.toContain('ECTS_SUM_MISMATCH')
	})

	it('розходження суми компонентів із задекларованим обсягом блокує', () => {
		const findings = validateCurriculumNorms(
			baseInput({
				components: [component({ totalEcts: 100 })],
				declaredTotalEcts: 180
			})
		)
		const sum = findings.find(f => f.code === 'ECTS_SUM_MISMATCH')
		expect(sum?.severity).toBe('BLOCK')
	})

	it('обсяг, що не дорівнює нормативному за стандартом, блокує', () => {
		const findings = validateCurriculumNorms(
			baseInput({
				declaredTotalEcts: 150,
				normativeEcts: 180,
				components: [
					component({ totalEcts: 135 }),
					component({
						totalEcts: 15,
						isMandatory: false,
						sectionType: 'ELECTIVE'
					})
				],
				studyDurationMonths: 30
			})
		)
		expect(
			findings.find(f => f.code === 'STANDARD_ECTS_MISMATCH')?.severity
		).toBe('BLOCK')
	})

	it('без внесеного стандарту обсяг не звіряється, але є попередження', () => {
		const findings = validateCurriculumNorms(
			baseInput({ normativeEcts: null })
		)
		expect(
			findings.find(f => f.code === 'STANDARD_ECTS_UNKNOWN')?.severity
		).toBe('WARN')
		expect(codes(baseInput({ normativeEcts: null }))).not.toContain(
			'STANDARD_ECTS_MISMATCH'
		)
	})

	it('компоненти ЗСО та факультативи не входять в обсяг ОПП', () => {
		// 180 ЄКТС ОПП + окремий блок ЗСО, що ведеться в годинах (ЄКТС = 0).
		const input = baseInput({
			components: [
				component({ totalEcts: 162 }),
				component({
					totalEcts: 18,
					isMandatory: false,
					sectionType: 'ELECTIVE'
				}),
				component({
					code: 'ЗСО 1',
					totalEcts: 0,
					totalHours: 420,
					sectionType: 'SECONDARY_EDUCATION'
				})
			]
		})
		expect(codes(input)).not.toContain('ECTS_SUM_MISMATCH')
	})
})

// ─── Вибіркові компоненти ─────────────────────────────────────────────────────

describe('вибіркові компоненти (Наказ МОН № 510, п. 5.8; ст. 54 ч. 1 п. 17)', () => {
	it('норма — 10 %, а не 25 % (25 % — норма вищої освіти)', () => {
		expect(NORM_MIN_ELECTIVE_SHARE).toBe(0.1)
	})

	it('рівно 10 % вибіркових проходить перевірку', () => {
		expect(codes(baseInput())).not.toContain('ELECTIVE_SHARE_BELOW_MIN')
	})

	it('15 % вибіркових — теж проходить, хоча це менше 25 %', () => {
		const input = baseInput({
			components: [
				component({ totalEcts: 153 }),
				component({
					totalEcts: 27,
					isMandatory: false,
					sectionType: 'ELECTIVE'
				})
			]
		})
		expect(codes(input)).not.toContain('ELECTIVE_SHARE_BELOW_MIN')
	})

	it('менше 10 % вибіркових блокує публікацію', () => {
		const input = baseInput({
			components: [
				component({ totalEcts: 171 }),
				component({
					totalEcts: 9,
					isMandatory: false,
					sectionType: 'ELECTIVE'
				})
			]
		})
		const findings = validateCurriculumNorms(input)
		const finding = findings.find(
			f => f.code === 'ELECTIVE_SHARE_BELOW_MIN'
		)
		expect(finding?.severity).toBe('BLOCK')
		expect(finding?.message).toContain('5 %')
		expect(hasBlockingFindings(findings)).toBe(true)
	})

	it('частка рахується в кредитах ЄКТС, а не в годинах', () => {
		// ЗСО-компонент з великим обсягом годин і нульовими ЄКТС не має
		// занижувати частку вибіркових.
		const input = baseInput({
			components: [
				component({ totalEcts: 162 }),
				component({
					totalEcts: 18,
					isMandatory: false,
					sectionType: 'ELECTIVE'
				}),
				component({
					totalEcts: 0,
					totalHours: 2000,
					sectionType: 'SECONDARY_EDUCATION'
				})
			]
		})
		expect(codes(input)).not.toContain('ELECTIVE_SHARE_BELOW_MIN')
	})

	it('пропозиція має бути не менше подвійного обсягу вибору', () => {
		expect(NORM_MIN_ELECTIVE_OFFER_FACTOR).toBe(2)
		// Блок: обирається 1 дисципліна по 6 ЄКТС, у переліку лише 1 альтернатива.
		const input = baseInput({
			components: [component({ totalEcts: 162 })],
			declaredTotalEcts: 162,
			normativeEcts: 162,
			electiveBlocks: [
				{
					id: 'b1',
					name: 'Блок ВК 1',
					maxSelections: 1,
					optionEcts: [6]
				}
			]
		})
		const findings = validateCurriculumNorms(input)
		expect(
			findings.find(f => f.code === 'ELECTIVE_BLOCK_OFFER_TOO_NARROW')
				?.severity
		).toBe('WARN')
	})

	it('дві альтернативи на один вибір задовольняють подвійну пропозицію', () => {
		const input = baseInput({
			components: [component({ totalEcts: 162 })],
			declaredTotalEcts: 162,
			normativeEcts: 162,
			electiveBlocks: [
				{
					id: 'b1',
					name: 'Блок ВК 1',
					maxSelections: 1,
					optionEcts: [6, 6]
				}
			]
		})
		expect(codes(input)).not.toContain('ELECTIVE_BLOCK_OFFER_TOO_NARROW')
	})

	it('блок входить в обсяг плану обсягом вибору, а не сумою альтернатив', () => {
		// 162 обов'язкових + блок «1 з 3» по 18 ЄКТС = 180, хоча альтернатив на 54.
		const option = (code: string): NormComponentInput =>
			component({
				code,
				totalEcts: 18,
				isMandatory: false,
				sectionType: 'ELECTIVE',
				electiveBlockId: 'b1'
			})
		const input = baseInput({
			components: [
				component({ totalEcts: 162 }),
				option('ВК 1'),
				option('ВК 1.2'),
				option('ВК 1.3')
			],
			electiveBlocks: [
				{
					id: 'b1',
					name: 'Блок ВК 1',
					maxSelections: 1,
					optionEcts: [18, 18, 18]
				}
			]
		})
		const found = codes(input)
		expect(found).not.toContain('ECTS_SUM_MISMATCH')
		// Частка — 18 зі 180, а не 54 з 216.
		expect(found).not.toContain('ELECTIVE_SHARE_BELOW_MIN')
		expect(found).not.toContain('ELECTIVE_BLOCK_OFFER_TOO_NARROW')
	})

	it('зайва альтернатива не маскує справжню нестачу кредитів', () => {
		const input = baseInput({
			components: [
				component({ totalEcts: 150 }),
				component({
					code: 'ВК 1',
					totalEcts: 18,
					isMandatory: false,
					sectionType: 'ELECTIVE',
					electiveBlockId: 'b1'
				}),
				component({
					code: 'ВК 1.2',
					totalEcts: 18,
					isMandatory: false,
					sectionType: 'ELECTIVE',
					electiveBlockId: 'b1'
				})
			],
			electiveBlocks: [
				{
					id: 'b1',
					name: 'Блок ВК 1',
					maxSelections: 1,
					optionEcts: [18, 18]
				}
			]
		})
		// 150 + 18 = 168 ≠ 180, попри 186 ЄКТС у сумі всіх рядків.
		expect(codes(input)).toContain('ECTS_SUM_MISMATCH')
	})

	it('порожній вибірковий блок блокує', () => {
		const input = baseInput({
			electiveBlocks: [
				{
					id: 'b1',
					name: 'Порожній блок',
					maxSelections: 1,
					optionEcts: []
				}
			]
		})
		expect(
			validateCurriculumNorms(input).find(
				f => f.code === 'ELECTIVE_BLOCK_EMPTY'
			)?.severity
		).toBe('BLOCK')
	})
})

// ─── Кредити і години ─────────────────────────────────────────────────────────

describe('кредити і години (Наказ МОН № 510, п. 9.3, 9.5)', () => {
	it('1 кредит ЄКТС = 30 годин', () => {
		expect(NORM_HOURS_PER_ECTS).toBe(30)
	})

	it('невідповідність годин кредитам блокує', () => {
		const input = baseInput({
			components: [
				component({ totalEcts: 162, totalHours: 4000 }),
				component({
					totalEcts: 18,
					isMandatory: false,
					sectionType: 'ELECTIVE'
				})
			]
		})
		expect(
			validateCurriculumNorms(input).find(
				f => f.code === 'COMPONENT_HOURS_ECTS_MISMATCH'
			)?.severity
		).toBe('BLOCK')
	})

	it('компоненти ЗСО з нульовими ЄКТС не перевіряються на 30 год/кредит', () => {
		const input = baseInput({
			components: [
				component({ totalEcts: 162 }),
				component({
					totalEcts: 18,
					isMandatory: false,
					sectionType: 'ELECTIVE'
				}),
				component({
					totalEcts: 0,
					totalHours: 420,
					sectionType: 'SECONDARY_EDUCATION'
				})
			]
		})
		expect(codes(input)).not.toContain('COMPONENT_HOURS_ECTS_MISMATCH')
	})

	it('сума ЄКТС по семестрах має дорівнювати обсягу компонента', () => {
		const input = baseInput({
			components: [
				component({
					totalEcts: 162,
					terms: [
						{
							semesterNumber: 1,
							ects: 80,
							hours: 2400,
							controlForm: null,
							hasCourseWork: false,
							hasCourseProject: false
						}
					]
				}),
				component({
					totalEcts: 18,
					isMandatory: false,
					sectionType: 'ELECTIVE'
				})
			]
		})
		expect(
			validateCurriculumNorms(input).find(
				f => f.code === 'TERM_ECTS_SUM_MISMATCH'
			)?.severity
		).toBe('BLOCK')
	})

	it('понад 20 аудиторних годин на кредит — попередження', () => {
		const input = baseInput({
			components: [
				component({ totalEcts: 162, auditoryHours: 3500 }),
				component({
					totalEcts: 18,
					isMandatory: false,
					sectionType: 'ELECTIVE'
				})
			]
		})
		expect(
			validateCurriculumNorms(input).find(
				f => f.code === 'AUDITORY_HOURS_PER_ECTS_EXCEEDED'
			)?.severity
		).toBe('WARN')
	})

	it('сума годин за видами занять не може перевищувати аудиторні', () => {
		const input = baseInput({
			components: [
				component({
					totalEcts: 162,
					auditoryHours: 100,
					lectureHours: 80,
					practicalHours: 80
				}),
				component({
					totalEcts: 18,
					isMandatory: false,
					sectionType: 'ELECTIVE'
				})
			]
		})
		expect(
			validateCurriculumNorms(input).find(
				f => f.code === 'LESSON_HOURS_EXCEED_AUDITORY'
			)?.severity
		).toBe('BLOCK')
	})

	it('розподілені години не можуть перевищувати обсяг компонента', () => {
		const input = baseInput({
			components: [
				component({
					totalEcts: 6,
					auditoryHours: 120,
					selfStudyHours: 120
				}),
				component({
					totalEcts: 174,
					isMandatory: false,
					sectionType: 'ELECTIVE'
				})
			]
		})
		expect(
			validateCurriculumNorms(input).find(
				f => f.code === 'ALLOCATED_HOURS_EXCEED_TOTAL'
			)?.severity
		).toBe('BLOCK')
	})
})

// ─── Контрольні заходи ────────────────────────────────────────────────────────

describe('кредити під контрольні заходи (Наказ МОН № 510, п. 9.5)', () => {
	it('екзамен без зарезервованого кредиту — попередження', () => {
		const input = baseInput({
			components: [
				component({
					totalEcts: 0.5,
					totalHours: 15,
					terms: [
						{
							semesterNumber: 1,
							ects: 0.5,
							hours: 15,
							controlForm: 'EXAM',
							hasCourseWork: false,
							hasCourseProject: false
						}
					]
				}),
				component({
					totalEcts: 179.5,
					isMandatory: false,
					sectionType: 'ELECTIVE'
				})
			]
		})
		expect(
			validateCurriculumNorms(input).find(
				f => f.code === 'EXAM_ECTS_NOT_RESERVED'
			)?.severity
		).toBe('WARN')
	})

	it('курсова як окремий компонент — не менше 3 кредитів', () => {
		const input = baseInput({
			components: [
				component({
					totalEcts: 2,
					totalHours: 60,
					componentType: 'COURSE_WORK',
					terms: [
						{
							semesterNumber: 3,
							ects: 2,
							hours: 60,
							controlForm: null,
							hasCourseWork: true,
							hasCourseProject: false
						}
					]
				}),
				component({
					totalEcts: 178,
					isMandatory: false,
					sectionType: 'ELECTIVE'
				})
			]
		})
		const finding = validateCurriculumNorms(input).find(
			f => f.code === 'COURSE_WORK_ECTS_BELOW_MIN'
		)
		expect(finding?.severity).toBe('WARN')
		expect(finding?.message).toContain('3')
	})
})

// ─── Річне навантаження ───────────────────────────────────────────────────────

describe('річне навантаження (Наказ МОН № 510, п. 9.3)', () => {
	/** Компонент з рівномірним розподілом кредитів по семестрах. */
	function spread(
		ectsPerSemester: number,
		semesters: number[],
		overrides: Partial<NormComponentInput> = {}
	): NormComponentInput {
		return component({
			totalEcts: ectsPerSemester * semesters.length,
			terms: semesters.map(semesterNumber => ({
				semesterNumber,
				ects: ectsPerSemester,
				hours: ectsPerSemester * NORM_HOURS_PER_ECTS,
				controlForm: null,
				hasCourseWork: false,
				hasCourseProject: false
			})),
			...overrides
		})
	}

	it('норма — 60 кредитів на рік', () => {
		expect(NORM_ECTS_PER_YEAR).toBe(60)
	})

	it('без розподілу по семестрах — не перевіряється', () => {
		expect(codes(baseInput())).not.toContain('ANNUAL_ECTS_OFF_NORM')
	})

	it('по 60 ЄКТС за кожен із трьох років — без зауважень', () => {
		const input = baseInput({
			components: [spread(30, [1, 2, 3, 4, 5, 6])]
		})
		expect(codes(input)).not.toContain('ANNUAL_ECTS_OFF_NORM')
	})

	it('перекіс між роками — попередження з номером року', () => {
		const input = baseInput({
			components: [
				spread(45, [1, 2]),
				spread(30, [3, 4]),
				spread(15, [5, 6])
			]
		})
		const messages = validateCurriculumNorms(input)
			.filter(f => f.code === 'ANNUAL_ECTS_OFF_NORM')
			.map(f => f.message)
		expect(messages).toHaveLength(2)
		expect(messages[0]).toContain('1-й рік')
		expect(messages[1]).toContain('3-й рік')
	})

	it('1 р. 10 міс.: другий рік має пропорційну норму 50 ЄКТС', () => {
		const input = baseInput({
			declaredTotalEcts: 110,
			normativeEcts: null,
			studyDurationMonths: 22,
			components: [spread(30, [1, 2]), spread(25, [3, 4])]
		})
		expect(codes(input)).not.toContain('ANNUAL_ECTS_OFF_NORM')
	})

	it('вступ на основі 9 класів: роки з ПЗСО не перевіряються', () => {
		const input = baseInput({
			admissionBasis: 'AFTER_9TH_GRADE',
			components: [
				spread(0, [1, 2], { sectionType: 'SECONDARY_EDUCATION' }),
				spread(10, [1, 2]),
				spread(30, [3, 4, 5, 6])
			]
		})
		expect(codes(input)).not.toContain('ANNUAL_ECTS_OFF_NORM')
	})

	it('перезараховані на рівні плану компоненти не входять у навантаження', () => {
		const input = baseInput({
			components: [
				spread(30, [1, 2, 3, 4, 5, 6]),
				spread(10, [1, 2], { isRecognizedAtPlanLevel: true })
			]
		})
		expect(codes(input)).not.toContain('ANNUAL_ECTS_OFF_NORM')
	})

	it('для заочної форми норма 60/рік не застосовується', () => {
		const input = baseInput({
			educationForm: 'PART_TIME',
			components: [spread(45, [1, 2]), spread(15, [3, 4, 5, 6])]
		})
		expect(codes(input)).not.toContain('ANNUAL_ECTS_OFF_NORM')
	})
})

describe('вибіркові блоки: кредити і вибір закладу (Наказ МОН № 510, п. 5.8)', () => {
	it('обсяг вибору в кредитах замість кількості × середнього', () => {
		const input = baseInput({
			components: [
				component({ code: 'ОК 1', totalEcts: 156 }),
				...[4, 6, 8, 10, 12, 8].map((ects, i) =>
					component({
						code: `ВК ${i + 1}`,
						totalEcts: ects,
						isMandatory: false,
						sectionType: 'ELECTIVE',
						electiveBlockId: 'b1'
					})
				)
			],
			electiveBlocks: [
				{
					id: 'b1',
					name: 'Вибіркові',
					maxSelections: 3,
					optionEcts: [4, 6, 8, 10, 12, 8],
					selectionEcts: 24
				}
			]
		})
		expect(codes(input)).not.toContain('ECTS_SUM_MISMATCH')
		expect(codes(input)).not.toContain('ELECTIVE_SHARE_BELOW_MIN')
	})

	it('вибір закладу не зараховується у 10 % вільного вибору', () => {
		const input = baseInput({
			components: [
				component({ code: 'ОК 1', totalEcts: 162 }),
				...[6, 6, 6].map((ects, i) =>
					component({
						code: `ВК ${i + 1}`,
						totalEcts: ects,
						isMandatory: false,
						sectionType: 'ELECTIVE',
						electiveBlockId: 'b1'
					})
				)
			],
			electiveBlocks: [
				{
					id: 'b1',
					name: 'За вибором закладу',
					maxSelections: 3,
					optionEcts: [6, 6, 6],
					chosenBy: 'INSTITUTION'
				}
			]
		})
		expect(codes(input)).toContain('ELECTIVE_SHARE_BELOW_MIN')
		expect(codes(input)).not.toContain('ELECTIVE_BLOCK_OFFER_TOO_NARROW')
	})
})

describe('скорочений строк (стандарт ФПО, розд. 3)', () => {
	it('кваліфікований робітник: 120 з нормативних 180 — без блоку', () => {
		const input = baseInput({
			admissionBasis: 'QUALIFIED_WORKER',
			declaredTotalEcts: 120,
			components: [
				component({ code: 'ОК 1', totalEcts: 108 }),
				component({
					code: 'ВК 1',
					totalEcts: 12,
					isMandatory: false,
					sectionType: 'ELECTIVE'
				})
			]
		})
		expect(codes(input)).not.toContain('STANDARD_ECTS_MISMATCH')
		expect(codes(input)).not.toContain('SHORTENED_ECTS_OUT_OF_RANGE')
	})

	it('менше половини нормативного обсягу — блок', () => {
		const input = baseInput({
			admissionBasis: 'QUALIFIED_WORKER',
			declaredTotalEcts: 80,
			components: [
				component({ code: 'ОК 1', totalEcts: 72 }),
				component({
					code: 'ВК 1',
					totalEcts: 8,
					isMandatory: false,
					sectionType: 'ELECTIVE'
				})
			]
		})
		expect(codes(input)).toContain('SHORTENED_ECTS_OUT_OF_RANGE')
	})

	it('перезарахований компонент з 0 ЄКТС не дає помилки годин', () => {
		const input = baseInput({
			components: [
				...baseInput().components,
				component({
					code: 'ОК 9',
					totalEcts: 0,
					totalHours: 90,
					isRecognizedAtPlanLevel: true
				})
			]
		})
		expect(codes(input)).not.toContain('COMPONENT_HOURS_ECTS_MISMATCH')
	})
})

// ─── Графік освітнього процесу ────────────────────────────────────────────────

describe('графік освітнього процесу (Наказ МОН № 510, п. 9.1, 9.2)', () => {
	function weeks(
		courseNumber: number,
		spec: { instruction: number; holiday: number; attestation?: number }
	) {
		return [
			...Array.from({ length: spec.instruction }, () => ({
				courseNumber,
				weekType: 'INSTRUCTION' as const
			})),
			...Array.from({ length: spec.holiday }, () => ({
				courseNumber,
				weekType: 'HOLIDAY' as const
			})),
			...Array.from({ length: spec.attestation ?? 0 }, () => ({
				courseNumber,
				weekType: 'STATE_ATTESTATION' as const
			}))
		]
	}

	it('порожній графік — попередження', () => {
		expect(
			validateCurriculumNorms(baseInput({ calendar: [] })).find(
				f => f.code === 'CALENDAR_EMPTY'
			)?.severity
		).toBe('WARN')
	})

	it('коректний рік: 40 тижнів навчання + 12 канікул = 52', () => {
		const input = baseInput({
			calendar: [
				...weeks(1, { instruction: 40, holiday: 12 }),
				...weeks(2, { instruction: 40, holiday: 12 })
			]
		})
		const found = codes(input)
		expect(found).not.toContain('HOLIDAY_WEEKS_BELOW_MIN')
		expect(found).not.toContain('INSTRUCTION_WEEKS_EXCEEDED')
		expect(found).not.toContain('ACADEMIC_YEAR_WEEKS_OFF_NORM')
	})

	it('менше 8 тижнів канікул блокує', () => {
		const input = baseInput({
			calendar: [
				...weeks(1, { instruction: 46, holiday: 6 }),
				...weeks(2, { instruction: 40, holiday: 12 })
			]
		})
		const findings = validateCurriculumNorms(input)
		expect(
			findings.find(f => f.code === 'HOLIDAY_WEEKS_BELOW_MIN')?.severity
		).toBe('BLOCK')
	})

	it('понад 40 тижнів навчання блокує', () => {
		const input = baseInput({
			calendar: [
				...weeks(1, { instruction: 44, holiday: 8 }),
				...weeks(2, { instruction: 40, holiday: 12 })
			]
		})
		expect(
			validateCurriculumNorms(input).find(
				f => f.code === 'INSTRUCTION_WEEKS_EXCEEDED'
			)?.severity
		).toBe('BLOCK')
	})

	it('останній рік навчання коротший за 52 тижні — без зауважень', () => {
		const input = baseInput({
			calendar: [
				...weeks(1, { instruction: 40, holiday: 12 }),
				...weeks(2, { instruction: 20, holiday: 0 })
			]
		})
		const found = codes(input)
		expect(found).not.toContain('ACADEMIC_YEAR_WEEKS_OFF_NORM')
		expect(found).not.toContain('HOLIDAY_WEEKS_BELOW_MIN')
	})

	it('понад 4 тижні атестації — попередження', () => {
		const input = baseInput({
			calendar: [
				...weeks(1, { instruction: 38, holiday: 8, attestation: 6 }),
				...weeks(2, { instruction: 40, holiday: 12 })
			]
		})
		expect(
			validateCurriculumNorms(input).find(
				f => f.code === 'ATTESTATION_WEEKS_EXCEEDED'
			)?.severity
		).toBe('WARN')
	})
})

// ─── Бюджет часу ──────────────────────────────────────────────────────────────

describe('бюджет часу (Наказ МОН № 510, п. 9.4–9.5)', () => {
	it('порожня таблиця бюджету часу — попередження', () => {
		expect(
			validateCurriculumNorms(
				baseInput({ timeBudgetEntryCount: 0 })
			).find(f => f.code === 'TIME_BUDGET_EMPTY')?.severity
		).toBe('WARN')
	})

	it('заповнена таблиця бюджету часу зауважень не дає', () => {
		expect(codes(baseInput({ timeBudgetEntryCount: 5 }))).not.toContain(
			'TIME_BUDGET_EMPTY'
		)
	})
})

// ─── Кожна знахідка має посилання на джерело ──────────────────────────────────

describe('оформлення знахідок', () => {
	it('кожна знахідка посилається на конкретний пункт норми', () => {
		const findings = validateCurriculumNorms(
			baseInput({
				declaredTotalEcts: 150,
				normativeEcts: 180,
				timeBudgetEntryCount: 0
			})
		)
		expect(findings.length).toBeGreaterThan(0)
		for (const finding of findings) {
			expect(finding.source).toMatch(/Наказ|Закон|стандарт/)
			expect(finding.message.length).toBeGreaterThan(10)
			expect(['BLOCK', 'WARN']).toContain(finding.severity)
		}
	})
})
