-- РНП може відрізнятися від навчального плану (Наказ МОН №510, п. 5.14):
-- власні кредити, форма контролю й назва рядка, а також семестри, додані РНП.
-- Лише nullable-колонки — наявні дані не змінюються.

ALTER TABLE "working_curriculum_component_terms"
    ADD COLUMN IF NOT EXISTS "ects" DECIMAL(6,2),
    ADD COLUMN IF NOT EXISTS "control_form" "TermControlForm",
    ADD COLUMN IF NOT EXISTS "display_name" TEXT;

ALTER TABLE "curriculum_component_terms"
    ADD COLUMN IF NOT EXISTS "added_by_working_curriculum_id" TEXT;

CREATE INDEX IF NOT EXISTS "curriculum_component_terms_added_by_working_curriculum_id_idx"
    ON "curriculum_component_terms"("added_by_working_curriculum_id");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'curriculum_component_terms_added_by_working_curriculum_id_fkey'
    ) THEN
        ALTER TABLE "curriculum_component_terms"
            ADD CONSTRAINT "curriculum_component_terms_added_by_working_curriculum_id_fkey"
            FOREIGN KEY ("added_by_working_curriculum_id") REFERENCES "working_curricula"("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;
