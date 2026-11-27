import { looksLikeXml, parseDiplomaXml } from './diploma-xml.parser'

describe('looksLikeXml', () => {
	it('приймає XML з декларацією', () => {
		expect(
			looksLikeXml(Buffer.from('<?xml version="1.0"?><Documents/>'))
		).toBe(true)
	})

	it('приймає XML з BOM і пробілами на початку', () => {
		const bom = Buffer.from([0xef, 0xbb, 0xbf])
		expect(
			looksLikeXml(
				Buffer.concat([bom, Buffer.from('\r\n  <Documents/>')])
			)
		).toBe(true)
	})

	it('відхиляє бінарні файли (zip/xlsx/docx, pdf) і порожній файл', () => {
		expect(looksLikeXml(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(false)
		expect(looksLikeXml(Buffer.from('%PDF-1.7'))).toBe(false)
		expect(looksLikeXml(Buffer.alloc(0))).toBe(false)
	})
})

describe('parseDiplomaXml', () => {
	it('повертає порожній список для XML без <Document>', () => {
		expect(parseDiplomaXml(Buffer.from('<Documents></Documents>'))).toEqual(
			[]
		)
	})
})
