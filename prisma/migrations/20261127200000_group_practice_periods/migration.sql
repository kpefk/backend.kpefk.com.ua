-- Періоди практики групи (Положення про практичну підготовку ФПО, наказ МОН № 510, пп. 2.3, 4.5).

-- CreateEnum
CREATE TYPE "PracticeScheduleMode" AS ENUM ('FULL_TIME', 'WEEKDAYS', 'PARTIAL_DAY');

-- CreateTable
CREATE TABLE "group_practice_periods" (
    "id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "working_curriculum_id" TEXT NOT NULL,
    "curriculum_component_term_id" TEXT NOT NULL,
    "academic_year" TEXT NOT NULL,
    "semester_number" INTEGER NOT NULL,
    "date_from" DATE NOT NULL,
    "date_to" DATE NOT NULL,
    "mode" "PracticeScheduleMode" NOT NULL DEFAULT 'FULL_TIME',
    "days_of_week" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "slot_from" INTEGER,
    "slot_to" INTEGER,
    "order_number" TEXT,
    "order_date" DATE,
    "notes" TEXT,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "group_practice_periods_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "group_practice_periods_group_id_academic_year_idx" ON "group_practice_periods"("group_id", "academic_year");

-- CreateIndex
CREATE INDEX "group_practice_periods_academic_year_semester_number_idx" ON "group_practice_periods"("academic_year", "semester_number");

-- CreateIndex
CREATE INDEX "group_practice_periods_working_curriculum_id_idx" ON "group_practice_periods"("working_curriculum_id");

-- CreateIndex
CREATE INDEX "group_practice_periods_curriculum_component_term_id_idx" ON "group_practice_periods"("curriculum_component_term_id");

-- AddForeignKey
ALTER TABLE "group_practice_periods" ADD CONSTRAINT "group_practice_periods_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_practice_periods" ADD CONSTRAINT "group_practice_periods_working_curriculum_id_fkey" FOREIGN KEY ("working_curriculum_id") REFERENCES "working_curricula"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_practice_periods" ADD CONSTRAINT "group_practice_periods_curriculum_component_term_id_fkey" FOREIGN KEY ("curriculum_component_term_id") REFERENCES "curriculum_component_terms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
