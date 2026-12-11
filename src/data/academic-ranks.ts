// Academic rank labels. ERPNext sends only the key (_note/erpnext_api.md §2); the website owns the text.

export type AcademicRank =
  | 'lecturer'
  | 'assistant_professor'
  | 'associate_professor'
  | 'professor'
  | 'professor_emeritus'
  | 'professor_practice'

export const academicRanks: Record<AcademicRank, { th: string; thShort: string; en: string; enShort: string }> = {
  lecturer: { th: 'อาจารย์', thShort: 'อ.', en: 'Lecturer', enShort: '' },
  assistant_professor: { th: 'ผู้ช่วยศาสตราจารย์', thShort: 'ผศ.', en: 'Assistant Professor', enShort: 'Asst. Prof.' },
  associate_professor: { th: 'รองศาสตราจารย์', thShort: 'รศ.', en: 'Associate Professor', enShort: 'Assoc. Prof.' },
  professor: { th: 'ศาสตราจารย์', thShort: 'ศ.', en: 'Professor', enShort: 'Prof.' },
  professor_emeritus: { th: 'ศาสตราจารย์เกียรติคุณ', thShort: 'ศ.(เกียรติคุณ)', en: 'Emeritus Professor', enShort: 'Prof. Emer.' },
  professor_practice: { th: 'ศาสตราจารย์ปฏิบัติ', thShort: 'ศ.ปฏิบัติ', en: 'Professor of Practice', enShort: 'Prof. Practice' },
}
