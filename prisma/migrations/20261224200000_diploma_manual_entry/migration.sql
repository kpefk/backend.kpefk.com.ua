-- Диплом випускникові, якого немає в системі: ОПП і основа вступу зберігаються
-- в самому дипломі, а відомість вводиться окремо від шаблону групи.
ALTER TABLE "diplomas"
  ADD COLUMN IF NOT EXISTS "program_id" TEXT,
  ADD COLUMN IF NOT EXISTS "admission_basis" "AdmissionBasis",
  ADD COLUMN IF NOT EXISTS "program_duration_months" INTEGER,
  ADD COLUMN IF NOT EXISTS "is_manual" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "has_own_sheet" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "diplomas_program_id_idx" ON "diplomas"("program_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'diplomas_program_id_fkey') THEN
    ALTER TABLE "diplomas"
      ADD CONSTRAINT "diplomas_program_id_fkey" FOREIGN KEY ("program_id")
      REFERENCES "educational_programs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
