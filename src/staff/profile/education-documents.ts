/**
 * Відбір і мапінг документів викладача з `POST api/physPersons/documents`.
 *
 * Метод ЄДЕБО повертає ВСІ документи фізособи — паспорт, РНОКПП, військовий
 * квиток тощо. У профіль потрапляють лише документи про освіту та документи
 * про науковий ступінь / вчене звання; решта відкидається тут, до запису в БД.
 */

/** Поля документа ЄДЕБО, потрібні профілю (решту відповіді ігноруємо). */
export interface EdboPhysPersonDocument {
	/**
	 * Живий API віддає `idPersonDocument` (як у таблиці полів документації і в
	 * EdboPersonDocument); приклад у документації — `id_PersonDocument`.
	 */
	idPersonDocument?: number | null
	id_PersonDocument?: number | null
	personDocumentTypeName: string | null
	documentDateGet: string | null
	documentIssued: string | null
	isCancelled: boolean | null
	isDeleted: boolean | null
	/** «Чи документ про освіту» — ЄДЕБО віддає 0/1, інколи boolean. */
	isEntrantDocument: number | boolean | null
	yearEnd: number | null
	specClasifierCode: string | null
	specClasifierName: string | null
	qualificationName: string | null
	personDocumentsAwardTypeName: string | null
	scienceDegree: string | null
	scienceSpeciality: string | null
	dissertationTopic: string | null
	academicTitle: string | null
	documentIssuedUniversityFullName: string | null
}

export interface EducationDocumentData {
	edboDocumentId: number
	documentTypeName: string
	documentDateGet: Date | null
	issuedBy: string | null
	yearEnd: number | null
	specialtyCode: string | null
	specialtyName: string | null
	qualificationName: string | null
	awardTypeName: string | null
	scienceDegree: string | null
	scienceSpeciality: string | null
	dissertationTopic: string | null
	academicTitle: string | null
}

/**
 * Шкільні документи (атестат, свідоцтво про базову середню) теж мають
 * ознаку «документ про освіту», але в профілі педагога вони — шум.
 */
const SCHOOL_DOCUMENT_RE = /атестат|загальн\S* середн/i

function clean(value: string | null | undefined): string | null {
	const trimmed = value?.trim()
	return trimmed ? trimmed : null
}

function isTruthyFlag(value: number | boolean | null | undefined): boolean {
	return value === true || value === 1
}

function documentId(doc: EdboPhysPersonDocument): number | null {
	return doc.idPersonDocument ?? doc.id_PersonDocument ?? null
}

export function isProfileEducationDocument(
	doc: EdboPhysPersonDocument
): boolean {
	// Без id документ не прив'язати до запису (unique teacherId+edboDocumentId).
	if (documentId(doc) === null) return false
	if (doc.isDeleted === true || doc.isCancelled === true) return false
	const typeName = clean(doc.personDocumentTypeName)
	if (!typeName) return false

	const isScience = !!clean(doc.scienceDegree) || !!clean(doc.academicTitle)
	if (isScience) return true

	return (
		isTruthyFlag(doc.isEntrantDocument) &&
		!SCHOOL_DOCUMENT_RE.test(typeName)
	)
}

function parseDate(value: string | null): Date | null {
	if (!value) return null
	const date = new Date(value)
	return Number.isNaN(date.getTime()) ? null : date
}

export function mapEducationDocument(
	doc: EdboPhysPersonDocument,
	edboDocumentId: number
): EducationDocumentData {
	const dateGet = parseDate(doc.documentDateGet)
	return {
		edboDocumentId,
		documentTypeName: clean(doc.personDocumentTypeName) ?? 'Документ',
		documentDateGet: dateGet,
		// Історична назва закладу з ЄДЕБО точніша за вільний текст «Ким видано».
		issuedBy:
			clean(doc.documentIssuedUniversityFullName) ??
			clean(doc.documentIssued),
		yearEnd: doc.yearEnd ?? (dateGet ? dateGet.getUTCFullYear() : null),
		specialtyCode: clean(doc.specClasifierCode),
		specialtyName: clean(doc.specClasifierName),
		qualificationName: clean(doc.qualificationName),
		awardTypeName: clean(doc.personDocumentsAwardTypeName),
		scienceDegree: clean(doc.scienceDegree),
		scienceSpeciality: clean(doc.scienceSpeciality),
		dissertationTopic: clean(doc.dissertationTopic),
		academicTitle: clean(doc.academicTitle)
	}
}

type DiplomaLevel = 'MASTER' | 'BACHELOR'

/**
 * Рівень диплома за назвою типу документа ЄДЕБО. Магістр і спеціаліст — один
 * рівень (спеціаліст — колишній другий рівень вищої освіти). «Молодший
 * бакалавр/спеціаліст», «фаховий молодший бакалавр» і нижче в профіль не йдуть.
 */
export function diplomaLevel(typeName: string): DiplomaLevel | null {
	const name = typeName.toLowerCase()
	if (name.includes('молодш')) return null
	if (/магістр|спеціаліст/.test(name)) return 'MASTER'
	if (name.includes('бакалавр')) return 'BACHELOR'
	return null
}

interface ProfileDocumentShape {
	documentTypeName: string
	scienceDegree: string | null
	academicTitle: string | null
}

/**
 * Що показує профіль (рішення користувача): дипломи магістра/спеціаліста
 * (можна два), а бакалавра — лише якщо їх немає; плюс документи про науковий
 * ступінь / вчене звання. Порядок вхідного масиву зберігається.
 */
export function pickProfileDocuments<T extends ProfileDocumentShape>(
	docs: readonly T[]
): T[] {
	const isScience = (d: T) => !!d.scienceDegree || !!d.academicTitle
	const masters = docs.filter(
		d => !isScience(d) && diplomaLevel(d.documentTypeName) === 'MASTER'
	)
	const bachelors = docs.filter(
		d => !isScience(d) && diplomaLevel(d.documentTypeName) === 'BACHELOR'
	)
	const diplomas = new Set(masters.length > 0 ? masters : bachelors)
	return docs.filter(d => isScience(d) || diplomas.has(d))
}

export function selectEducationDocuments(
	docs: readonly EdboPhysPersonDocument[]
): EducationDocumentData[] {
	return pickProfileDocuments(
		docs.flatMap(doc => {
			const id = documentId(doc)
			return id !== null && isProfileEducationDocument(doc)
				? [mapEducationDocument(doc, id)]
				: []
		})
	)
}
