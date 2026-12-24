import {
	mapStudyProgramAccreditation,
	parseEdboDateOnly
} from './study-program-accreditation'

describe('mapStudyProgramAccreditation', () => {
	it('переносить сертифікат, не зміщуючи дати через часовий пояс', () => {
		expect(
			mapStudyProgramAccreditation({
				isGetAccreditation: true,
				certificateSeries: 'ДС',
				certificateNumber: ' 006743 ',
				certificateGrantDate: '2025-12-10T00:00:00+02:00',
				certificateExpireDate: '2030-07-01T00:00:00+03:00',
				rishenDate: '2025-12-08T00:00:00+02:00',
				protocolNumber: '13',
				accreditationInstitutionName: 'Державна служба якості освіти',
				accreditationInstitutionNameEn: ''
			})
		).toEqual({
			accrCertSeries: 'ДС',
			accrCertNumber: '006743',
			accrCertDate: new Date('2025-12-10T00:00:00Z'),
			accrCertEndDate: new Date('2030-07-01T00:00:00Z'),
			accrProtocolNumber: '13',
			accrDecisionDate: new Date('2025-12-08T00:00:00Z'),
			accrInstitutionName: 'Державна служба якості освіти',
			accrInstitutionNameEn: null
		})
	})

	it('відповідь без полів акредитації не стирає збережене', () => {
		expect(mapStudyProgramAccreditation({})).toEqual({})
	})

	it('нерозбірлива дата → null', () => {
		expect(parseEdboDateOnly('невідомо')).toBeNull()
	})
})
