-- Двомовний додаток до диплома: англійські програмні результати навчання (п. 4.2)
-- і види професійної діяльності випускника (п. 5.2) для кожної ОПП.
ALTER TABLE "educational_programs"
  ADD COLUMN IF NOT EXISTS "learning_outcomes_en" TEXT,
  ADD COLUMN IF NOT EXISTS "occupations_uk" TEXT,
  ADD COLUMN IF NOT EXISTS "occupations_en" TEXT;
