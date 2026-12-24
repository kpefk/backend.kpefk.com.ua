-- Акредитація ОПП з ЄДЕБО (universityStudyPrograms/list) і програмні результати
-- навчання (п. 4.2 додатка до диплома) — дані для автозаповнення дипломів.
ALTER TABLE "educational_programs"
  ADD COLUMN IF NOT EXISTS "accr_cert_series" TEXT,
  ADD COLUMN IF NOT EXISTS "accr_cert_number" TEXT,
  ADD COLUMN IF NOT EXISTS "accr_cert_date" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "accr_cert_end_date" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "accr_protocol_number" TEXT,
  ADD COLUMN IF NOT EXISTS "accr_decision_date" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "accr_institution_name" TEXT,
  ADD COLUMN IF NOT EXISTS "accr_institution_name_en" TEXT,
  ADD COLUMN IF NOT EXISTS "learning_outcomes" TEXT;
