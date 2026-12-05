import {
	type EdboPhysPersonDocument,
	selectEducationDocuments
} from './education-documents'

function doc(
	overrides: Partial<EdboPhysPersonDocument>
): EdboPhysPersonDocument {
	return {
		idPersonDocument: 1,
		personDocumentTypeName: 'Диплом магістра',
		documentDateGet: '2018-01-31T00:00:00+02:00',
		documentIssued: 'ЛНТУ',
		isCancelled: false,
		isDeleted: false,
		isEntrantDocument: 1,
		yearEnd: null,
		specClasifierCode: '122',
		specClasifierName: "Комп'ютерні науки",
		qualificationName: ' аналітик комп’ютерних систем ',
		personDocumentsAwardTypeName: null,
		scienceDegree: null,
		scienceSpeciality: null,
		dissertationTopic: null,
		academicTitle: null,
		documentIssuedUniversityFullName:
			'Луцький національний технічний університет',
		...overrides
	}
}

describe('selectEducationDocuments', () => {
	it('keeps diplomas and maps fields', () => {
		const [result] = selectEducationDocuments([doc({})])
		expect(result).toMatchObject({
			edboDocumentId: 1,
			documentTypeName: 'Диплом магістра',
			issuedBy: 'Луцький національний технічний університет',
			yearEnd: 2018,
			specialtyCode: '122',
			qualificationName: 'аналітик комп’ютерних систем'
		})
	})

	it('drops identity documents, school certificates, cancelled and foreign-owned ones', () => {
		const result = selectEducationDocuments([
			doc({
				idPersonDocument: 2,
				personDocumentTypeName: 'Паспорт громадянина України',
				isEntrantDocument: 0
			}),
			doc({
				idPersonDocument: 3,
				personDocumentTypeName: 'РНОКПП',
				isEntrantDocument: null
			}),
			doc({
				idPersonDocument: 4,
				personDocumentTypeName:
					'Атестат про повну загальну середню освіту'
			}),
			doc({ idPersonDocument: 5, isCancelled: true }),
			doc({ idPersonDocument: 6, isDeleted: true })
		])
		expect(result).toEqual([])
	})

	it('keeps science degree documents even without the education flag', () => {
		const result = selectEducationDocuments([
			doc({
				idPersonDocument: 7,
				personDocumentTypeName: 'Диплом кандидата наук',
				isEntrantDocument: 0,
				scienceDegree: 'кандидат технічних наук'
			})
		])
		expect(result).toHaveLength(1)
		expect(result[0]?.scienceDegree).toBe('кандидат технічних наук')
	})

	it('reads the live idPersonDocument field, falls back to the doc variant, skips docs without id', () => {
		const result = selectEducationDocuments([
			doc({ idPersonDocument: 11 }),
			doc({ idPersonDocument: undefined, id_PersonDocument: 12 }),
			doc({ idPersonDocument: null, id_PersonDocument: null })
		])
		expect(result.map(d => d.edboDocumentId)).toEqual([11, 12])
	})

	it('keeps master and specialist diplomas, drops bachelor and lower when they exist', () => {
		const result = selectEducationDocuments([
			doc({
				idPersonDocument: 21,
				personDocumentTypeName: 'Диплом магістра'
			}),
			doc({
				idPersonDocument: 22,
				personDocumentTypeName: 'Диплом спеціаліста'
			}),
			doc({
				idPersonDocument: 23,
				personDocumentTypeName: 'Диплом бакалавра'
			}),
			doc({
				idPersonDocument: 24,
				personDocumentTypeName: 'Диплом молодшого спеціаліста'
			}),
			doc({
				idPersonDocument: 25,
				personDocumentTypeName: 'Диплом фахового молодшого бакалавра'
			})
		])
		expect(result.map(d => d.edboDocumentId)).toEqual([21, 22])
	})

	it('falls back to bachelor diplomas only when there is no master/specialist', () => {
		const result = selectEducationDocuments([
			doc({
				idPersonDocument: 31,
				personDocumentTypeName: 'Диплом бакалавра'
			}),
			doc({
				idPersonDocument: 32,
				personDocumentTypeName: 'Диплом молодшого бакалавра'
			}),
			doc({
				idPersonDocument: 33,
				personDocumentTypeName: 'Диплом кваліфікованого робітника'
			})
		])
		expect(result.map(d => d.edboDocumentId)).toEqual([31])
	})

	it('keeps science degree documents next to the diplomas', () => {
		const result = selectEducationDocuments([
			doc({
				idPersonDocument: 41,
				personDocumentTypeName: 'Диплом магістра'
			}),
			doc({
				idPersonDocument: 42,
				personDocumentTypeName: 'Диплом доктора філософії',
				isEntrantDocument: 0,
				scienceDegree: 'доктор філософії'
			})
		])
		expect(result.map(d => d.edboDocumentId)).toEqual([41, 42])
	})
})
