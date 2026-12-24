import { Injectable, NotFoundException } from '@nestjs/common'
import { type Prisma } from '@prisma/client'
import Docxtemplater from 'docxtemplater'
import PizZip from 'pizzip'

import { PrismaService } from '@/prisma/prisma.service'

import { componentCodeEn, componentNameEn } from './component-names.en'
import {
	type AccreditationFacts,
	admissionRequirementsUk,
	type DiplomaContext,
	durationUk,
	EMPTY_CONTEXT,
	institutionInstrumental,
	monthsBetween,
	programLengthUk,
	specialityGenitive,
	splitSpeciality
} from './diploma-context'
import { DiplomaContextService } from './diploma-context.service'
import {
	admissionRequirementsEn,
	durationEn,
	educationFormEn,
	latinize,
	programLengthEn
} from './diploma-english'
import { withBlanks, withLists } from './diploma-required-fields'
import { GRADE_LABELS } from './diploma.constants'
import { officialTemplate } from './official/official-template'

export type DiplomaDocKind = 'diploma' | 'addendum'

const UA_MONTHS_GEN = [
	'січня',
	'лютого',
	'березня',
	'квітня',
	'травня',
	'червня',
	'липня',
	'серпня',
	'вересня',
	'жовтня',
	'листопада',
	'грудня'
]
const EN_MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December'
]

const DIPLOMA_INCLUDE = {
	components: { orderBy: { orderIndex: 'asc' as const } },
	template: true
}

export type DiplomaRow = Prisma.DiplomaGetPayload<{
	include: typeof DIPLOMA_INCLUDE
}>

export interface GeneratedDoc {
	buffer: Buffer
	filename: string
}

@Injectable()
export class DiplomaGeneratorService {
	public constructor(
		private readonly prisma: PrismaService,
		private readonly contexts: DiplomaContextService
	) {}

	public async generateOne(
		id: string,
		kind: DiplomaDocKind
	): Promise<GeneratedDoc> {
		const diploma = await this.prisma.diploma.findUnique({
			where: { id },
			include: DIPLOMA_INCLUDE
		})
		if (!diploma) throw new NotFoundException('Диплом не знайдено.')
		const contexts = await this.contexts.load([diploma])
		return this.renderDiploma(diploma, kind, contexts.get(id))
	}

	/** Генерує всі дипломи партії одного виду в zip. */
	public async generateBulk(
		batchId: string,
		kind: DiplomaDocKind
	): Promise<GeneratedDoc> {
		const diplomas = await this.prisma.diploma.findMany({
			where: { batchId },
			include: DIPLOMA_INCLUDE
		})
		if (diplomas.length === 0)
			throw new NotFoundException('У партії немає дипломів.')

		const contexts = await this.contexts.load(diplomas)
		const zip = new PizZip()
		const usedNames = new Set<string>()
		for (const d of diplomas) {
			const doc = await this.renderDiploma(d, kind, contexts.get(d.id))
			// Унікалізуємо назву в архіві: тезки не повинні перезаписувати один одного.
			const filename = this.uniqueName(usedNames, doc.filename)
			zip.file(filename, doc.buffer)
		}
		const buffer = zip.generate({
			type: 'nodebuffer',
			compression: 'DEFLATE'
		})
		const label = kind === 'diploma' ? 'Дипломи' : 'Додатки'
		return { buffer, filename: `${label}.zip` }
	}

	// ── Render ─────────────────────────────────────────────────────────────────

	/**
	 * Файл, завантажений у призначений шаблон, має перевагу; без нього діє
	 * вбудована форма коледжу.
	 */
	private async renderDiploma(
		diploma: DiplomaRow,
		kind: DiplomaDocKind,
		context: DiplomaContext = EMPTY_CONTEXT
	): Promise<GeneratedDoc> {
		const uploaded = this.templateBuffer(diploma, kind)
		const data = this.buildData(diploma, context)

		const zip = new PizZip(uploaded ?? (await officialTemplate(kind)))
		const doc = new Docxtemplater(zip, {
			paragraphLoop: true,
			linebreaks: true,
			nullGetter: () => ''
		})
		doc.render(withLists(uploaded ? data : withBlanks(data, kind)))

		const buffer = doc.getZip().generate({
			type: 'nodebuffer',
			compression: 'DEFLATE'
		})

		const who = `${diploma.lastNameUk}_${diploma.firstNameUk}`.replace(
			/\s+/g,
			'_'
		)
		const label = kind === 'diploma' ? 'Диплом' : 'Додаток'
		return { buffer, filename: `${label}_${who}.docx` }
	}

	/** Повертає назву, якої ще немає в наборі, додаючи суфікс _2, _3, … перед розширенням. */
	private uniqueName(used: Set<string>, name: string): string {
		if (!used.has(name)) {
			used.add(name)
			return name
		}
		const dot = name.lastIndexOf('.')
		const base = dot === -1 ? name : name.slice(0, dot)
		const ext = dot === -1 ? '' : name.slice(dot)
		let i = 2
		let candidate = `${base}_${i}${ext}`
		while (used.has(candidate)) {
			i++
			candidate = `${base}_${i}${ext}`
		}
		used.add(candidate)
		return candidate
	}

	private templateBuffer(
		diploma: DiplomaRow,
		kind: DiplomaDocKind
	): Buffer | null {
		const bytes =
			kind === 'diploma'
				? diploma.template?.diplomaDocx
				: diploma.template?.addendumDocx
		return bytes ? Buffer.from(bytes) : null
	}

	// ── Data for docxtemplater ───────────────────────────────────────────────────

	/** Публічний для тестів повноти заповнення плейсхолдерів. */
	public buildData(
		d: DiplomaRow,
		ctx: DiplomaContext = EMPTY_CONTEXT
	): Record<string, unknown> {
		const total = d.components.reduce(
			(s, c) => s + (c.ects === null ? 0 : Number(c.ects)),
			0
		)
		const t = d.template
		const accreditation = ctx.accreditation ?? this.templateAccreditation(t)
		const speciality = splitSpeciality(d.specialityName)
		const specialityEn = splitSpeciality(d.specialityNameEn)
		const specialityCode =
			ctx.specialityCode ??
			speciality.code ??
			t?.specialtyCode?.trim() ??
			''
		const universityName =
			d.universityPrintName?.trim() || ctx.institution?.name || ''
		const verbs = this.genderedVerbs(d.sexName)
		const studyPeriod = this.studyPeriod(d, t?.studyPeriod ?? null)
		const studyMonths =
			d.studyDateBegin && d.studyDateEnd
				? monthsBetween(d.studyDateBegin, d.studyDateEnd)
				: (ctx.curriculum?.studyDurationMonths ?? 0)
		const accreditedByEn =
			d.accreditationNameEn?.trim() || accreditation?.institutionEn || ''
		const admissionBasis = ctx.curriculum?.admissionBasis ?? null

		return {
			// Особа
			lastNameUk: d.lastNameUk,
			firstNameUk: d.firstNameUk,
			lastNameEn: d.lastNameEn ?? '',
			firstNameEn: d.firstNameEn ?? '',
			fullNameUk: `${d.firstNameUk} ${d.lastNameUk}`.trim(),
			fullNameEn: `${d.firstNameEn ?? ''} ${d.lastNameEn ?? ''}`.trim(),
			birthday: this.fmtBirthday(d.birthday),
			edeboPersonCode: d.edeboPersonCode ?? '',
			personId: d.personId ?? '', // §1.4 — код картки фіз. особи
			personEducationId: d.personEducationId ?? '',
			inn: d.inn ?? '', // ІПН/РНОКПП
			sexName: d.sexName ?? '', // Стать (Чоловіча/Жіноча)
			// Документ
			documentSeries: d.documentSeries ?? '',
			documentNumber: d.documentNumber ?? '',
			supplementId: d.supplementId ?? '',
			issueDate: this.fmtBirthday(d.issueDate), // DD/MM/YYYY — формат §7.1
			issueDateUk: this.fmtUaDate(d.issueDate),
			issueDateEn: this.fmtEnDate(d.issueDate),
			graduateYear: d.graduateDate
				? String(d.graduateDate.getUTCFullYear())
				: '',
			// Академічне (per-diploma, з XML ЄДЕБО)
			specialityNameUk: d.specialityName ?? '',
			specialityNameEn: d.specialityNameEn ?? '',
			specialityFullUk: speciality.name
				? join(specialityCode, speciality.name)
				: '',
			specialityFullEn: specialityEn.name
				? join(specialityCode, specialityEn.name)
				: '',
			specializationUk: ctx.specializationUk ?? '',
			studyProgramNameUk:
				d.studyProgramName?.trim() || ctx.studyProgramNameUk || '',
			studyProgramNameEn:
				d.studyProgramNameEn?.trim() || ctx.studyProgramNameEn || '',
			qualificationName: d.qualificationName ?? '',
			accreditationName: d.accreditationName ?? '',
			accreditationNameEn: d.accreditationNameEn ?? '',
			groupName: d.studyGroupName ?? '',
			courseName: d.courseName ?? '', // Назва курсу (напр. "3 курс")
			paymentTypeName: d.paymentTypeName ?? '', // Джерело фінансування (Бюджет/Контракт)
			educationFormName: d.educationFormName ?? '', // Форма навчання (Денна/Заочна)
			// Підпис / заклад
			universityNameUk: universityName,
			universityNameEn: d.universityPrintNameEn ?? '',
			bossFio: d.bossFio ?? '',
			bossFioEn: d.bossFioEn ?? '',
			bossPost: d.bossPost ?? '',
			bossPostEn: d.bossPostEn ?? '',
			bossInitialsSurname: this.initialsSurname(d.bossFio),
			bossInitialsSurnameEn: this.initialsSurname(d.bossFioEn),
			// Вступний документ (§6.2.2 — з ЄДЕБО)
			entryDocumentUk: d.entryDocumentUk ?? '',
			entryDocumentEn: latinize(d.entryDocumentEn ?? ''),
			// Зведена відомість
			qualificationWorkTitleUk: d.qualificationWorkTitleUk ?? '',
			qualificationWorkTitleEn: d.qualificationWorkTitleEn ?? '',
			isHonors: d.isHonors,
			totalEcts: this.fmtEcts(total),
			components: d.components.map((c, i) => ({
				index: i + 1,
				code: c.code ?? '',
				codeEn: c.code ?? '', // код однаковий в обох мовах
				codeLatin: componentCodeEn(c.code), // ОК1 → EC1, ВК1 → SC1
				nameUk: c.nameUk,
				nameEn: c.nameEn?.trim() || componentNameEn(c.nameUk) || '',
				ects: c.ects === null ? '' : this.fmtEcts(Number(c.ects)),
				gradeUk: c.grade ? GRADE_LABELS[c.grade].uk : '',
				gradeEn: c.grade ? GRADE_LABELS[c.grade].en : ''
			})),
			// Шаблонні поля (однакові для всіх дипломів одного шаблону)
			specialityCode,
			qualificationNameUk: t?.qualificationNameUk ?? '',
			qualificationNameUk2: t?.qualificationNameUk2 ?? '',
			qualificationNameEn: t?.qualificationNameEn ?? '',
			qualificationNameEn2: t?.qualificationNameEn2 ?? '',
			degreeNameUk: t?.degreeNameUk ?? '',
			degreeNameEn: t?.degreeNameEn ?? '',
			studyPeriod,
			accrCertSeries: accreditation?.series ?? '',
			accrCertNumber: accreditation?.number ?? '',
			accrCertDate: this.fmtAccrDate(
				accreditation?.certDate ?? accreditation?.decisionDate ?? null
			),
			accrCertEndDate: this.fmtAccrDate(accreditation?.endDate ?? null),
			accrProtocolNumber: accreditation?.protocol ?? '',
			accrInstitutionName: accreditation?.institution ?? '',
			accrInstitutionNameEn: accreditation?.institutionEn ?? '',
			// Готовий рядок сертифіката про акредитацію (з датою DD/MM/YYYY).
			accreditationText: this.accreditationText(accreditation),
			accreditationTextEn: this.accreditationTextEn(
				accreditation,
				accreditedByEn
			),
			// Орган акредитації в називному відмінку
			accreditorUk:
				d.accreditationName?.trim() ||
				accreditation?.institution?.trim() ||
				'',
			// «акредитована ким»: спершу орган із замовлення документа
			accreditedByUk: institutionInstrumental(
				d.accreditationName?.trim() || accreditation?.institution
			),
			accreditedByEn,
			// Поля форми наказу МОН № 466 — збираються з даних системи
			...verbs,
			qualificationFullUk: this.qualificationUk(d, speciality.name),
			qualificationFullEn: this.qualificationEn(d, specialityEn.name),
			professionalQualificationUk: ctx.professionalQualificationUk ?? '',
			institutionStatusUk: [universityName, ctx.institution?.statusUk]
				.filter(Boolean)
				.join('. '),
			contactsUk: ctx.institution?.contactsUk ?? '',
			programLengthUk: programLengthUk(ctx.curriculum),
			programLengthEn: programLengthEn(ctx.curriculum),
			admissionRequirementsUk: admissionRequirementsUk(admissionBasis),
			admissionRequirementsEn: admissionRequirementsEn(admissionBasis),
			isBasicSecondaryEntry: admissionBasis === 'AFTER_9TH_GRADE',
			educationFormNameEn: educationFormEn(d.educationFormName),
			isFullTime: educationFormEn(d.educationFormName) === 'Full-time',
			learningOutcomesUk: ctx.learningOutcomesUk ?? '',
			learningOutcomesEn: ctx.learningOutcomesEn ?? '',
			// П. 5.2 — перелік професій ОПП
			hasOccupations: Boolean(ctx.occupationsUk?.trim()),
			occupationsUk: ctx.occupationsUk ?? '',
			occupationsEn: ctx.occupationsEn ?? '',
			studyPlaces: [
				{
					name: universityName,
					nameEn: d.universityPrintNameEn ?? '',
					period: studyPeriod,
					durationUk: durationUk(studyMonths),
					durationEn: durationEn(studyMonths)
				},
				...ctx.mobility.map(m => ({
					name: `${m.name} (програма академічної мобільності)`,
					nameEn: `${latinize(m.name)} (academic mobility programme)`,
					period: `${this.fmtBirthday(m.from)}-${this.fmtBirthday(m.to)}`,
					durationUk: durationUk(monthsBetween(m.from, m.to)),
					durationEn: durationEn(monthsBetween(m.from, m.to))
				}))
			]
		}
	}

	/** Дієслова диплома за статтю; невідома стать → нейтральна форма «(ла)». */
	private genderedVerbs(sexName: string | null): {
		graduatedVerb: string
		obtainedVerb: string
	} {
		if (/^чол/i.test(sexName ?? ''))
			return { graduatedVerb: 'закінчив', obtainedVerb: 'Здобув' }
		if (/^жін/i.test(sexName ?? ''))
			return { graduatedVerb: 'закінчила', obtainedVerb: 'Здобула' }
		return { graduatedVerb: 'закінчив(ла)', obtainedVerb: 'Здобув(ла)' }
	}

	/**
	 * Акредитація зі шаблону — запасне джерело, доки ОПП не синхронізовано.
	 * Дата там одна, і вона друкується як дата рішення.
	 */
	private templateAccreditation(
		t: DiplomaRow['template']
	): AccreditationFacts | null {
		if (!t) return null
		return {
			series: t.accrCertSeries,
			number: t.accrCertNumber,
			certDate: null,
			endDate: t.accrCertEndDate,
			protocol: t.accrProtocolNumber,
			decisionDate: t.accrCertDate,
			institution: t.accrInstitutionName,
			institutionEn: t.accrInstitutionNameEn
		}
	}

	/**
	 * Композитний рядок сертифіката про акредитацію, напр.:
	 * «Сертифікат про акредитацію серія ДС № 006743, виданий Державною службою
	 *  якості освіти України (протокол № 13 від 08/12/2025), дійсний до 01/07/2030».
	 * Порожні частини акуратно опускаються (без «протокол №  від»).
	 */
	private accreditationText(a: AccreditationFacts | null): string {
		const series = a?.series?.trim() ?? ''
		const number = a?.number?.trim() ?? ''
		const institution = institutionInstrumental(a?.institution)
		const protocol = a?.protocol?.trim() ?? ''
		const certDate = this.fmtAccrDate(a?.certDate ?? null)
		const decisionDate = this.fmtAccrDate(a?.decisionDate ?? null)
		const endDate = this.fmtAccrDate(a?.endDate ?? null)

		const known = [
			series,
			number,
			institution,
			protocol,
			certDate,
			decisionDate
		]
		if (!known.some(Boolean)) return ''

		let s = 'Сертифікат про акредитацію'
		if (series) s += ` серія ${series}`
		if (number) s += ` № ${number}`
		if (certDate) s += ` від ${certDate}`
		if (institution) s += `, виданий ${institution}`

		const inner: string[] = []
		if (protocol) inner.push(`протокол № ${protocol}`)
		if (decisionDate) inner.push(`від ${decisionDate}`)
		if (inner.length > 0) s += ` (${inner.join(' ')})`
		if (endDate) s += `, дійсний до ${endDate}`

		return s
	}

	/** Англійський відповідник {@link accreditationText}. */
	private accreditationTextEn(
		a: AccreditationFacts | null,
		institution: string
	): string {
		if (!this.accreditationText(a)) return ''
		const certDate = this.fmtAccrDate(a?.certDate ?? null)
		const decisionDate = this.fmtAccrDate(a?.decisionDate ?? null)
		const endDate = this.fmtAccrDate(a?.endDate ?? null)
		const protocol = [
			a?.protocol?.trim() && `protocol № ${a.protocol.trim()}`,
			decisionDate && `dated ${decisionDate}`
		]
			.filter(Boolean)
			.join(' ')
		const certificate = join(
			'Certificate of accreditation',
			latinize(a?.series?.trim() ?? ''),
			a?.number?.trim() ? `№ ${a.number.trim()}` : '',
			certDate && `dated ${certDate}`
		)
		return [
			join(
				institution
					? `${certificate}, issued by ${institution}`
					: certificate,
				protocol && `(${protocol})`
			),
			endDate && `valid until ${endDate}`
		]
			.filter(Boolean)
			.join(', ')
	}

	/**
	 * П. 2.1: «Фаховий молодший бакалавр з менеджменту». Замовлення ЄДЕБО часто
	 * має лише ступінь — тоді спеціальність дописується, якщо її назву вдалося
	 * поставити в родовий відмінок.
	 */
	private qualificationUk(d: DiplomaRow, speciality: string): string {
		const name =
			d.qualificationName?.trim() ||
			d.template?.qualificationNameUk?.trim() ||
			'Фаховий молодший бакалавр'
		if (/\sзі?\s/i.test(name)) return name
		const genitive = specialityGenitive(speciality)
		return join(
			name,
			d.template?.qualificationNameUk2?.trim() ||
				(genitive ? `з ${genitive}` : '')
		)
	}

	private qualificationEn(d: DiplomaRow, speciality: string): string {
		const name =
			d.template?.qualificationNameEn?.trim() ||
			(speciality
				? 'Professional Junior Bachelor in'
				: 'Professional Junior Bachelor')
		return join(
			name,
			d.template?.qualificationNameEn2?.trim() ||
				(/\sin$/i.test(name) ? speciality : '')
		)
	}

	/**
	 * Дата акредитації у форматі DD/MM/YYYY. Приймає ISO з часовою зоною
	 * («2021-04-21T00:00:00+03:00»), «DD.MM.YYYY», «DD/MM/YYYY», «YYYY-MM-DD».
	 * Розбираємо регулярками, а не через Date — щоб зсув часового поясу не
	 * зміщував календарну дату на день.
	 */
	private fmtAccrDate(raw: string | null): string {
		if (!raw) return ''
		const s = raw.trim()
		let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/) // ISO (з часовою зоною теж)
		if (m) return `${m[3]}/${m[2]}/${m[1]}`
		m = s.match(/^(\d{2})\.(\d{2})\.(\d{4})/) // DD.MM.YYYY
		if (m) return `${m[1]}/${m[2]}/${m[3]}`
		m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/) // DD/MM/YYYY
		if (m) return `${m[1]}/${m[2]}/${m[3]}`
		return s
	}

	// ── Formatting ───────────────────────────────────────────────────────────────

	private fmtEcts(n: number): string {
		return n.toFixed(1).replace('.', ',')
	}

	/**
	 * Період навчання §7.1: «{початок}-{кінець}» у форматі DD/MM/YYYY.
	 * Пріоритет: Student.educationDateBegin/End (studyDateBegin/End) →
	 * далі «01/09/{entryYearEnd}-{graduateDate}» → рядок шаблону.
	 */
	private studyPeriod(d: DiplomaRow, templatePeriod: string | null): string {
		if (d.studyDateBegin && d.studyDateEnd) {
			return `${this.fmtBirthday(d.studyDateBegin)}-${this.fmtBirthday(d.studyDateEnd)}`
		}
		if (d.entryYearEnd && d.graduateDate) {
			return `01/09/${d.entryYearEnd}-${this.fmtBirthday(d.graduateDate)}`
		}
		return templatePeriod ?? ''
	}

	private fmtBirthday(date: Date | null): string {
		if (!date) return ''
		const dd = String(date.getUTCDate()).padStart(2, '0')
		const mm = String(date.getUTCMonth() + 1).padStart(2, '0')
		return `${dd}/${mm}/${date.getUTCFullYear()}`
	}

	private fmtUaDate(date: Date | null): string {
		if (!date) return ''
		return `«${String(date.getUTCDate()).padStart(2, '0')}» ${UA_MONTHS_GEN[date.getUTCMonth()]} ${date.getUTCFullYear()} р.`
	}

	private fmtEnDate(date: Date | null): string {
		if (!date) return ''
		return `${date.getUTCDate()} ${EN_MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`
	}

	/** "Ірина ВАХОВИЧ" → "І. ВАХОВИЧ" (§7.3.1); працює і для латиниці. */
	private initialsSurname(fio: string | null): string {
		if (!fio) return ''
		const parts = fio.trim().split(/\s+/)
		if (parts.length < 2) return fio
		const surname = parts[parts.length - 1]
		const initials = parts
			.slice(0, -1)
			.map(p => `${p[0]}.`)
			.join(' ')
		return `${initials} ${surname}`
	}
}

/** З'єднує непорожні частини пробілом. */
function join(...parts: string[]): string {
	return parts.filter(Boolean).join(' ')
}
