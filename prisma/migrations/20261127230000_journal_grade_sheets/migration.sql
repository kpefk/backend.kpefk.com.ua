-- Електронний журнал, етап 3: відомості семестрового контролю (закриття, перескладання),
-- річні оцінки ЗСО, зв'язок SemesterGrade з відомістю. Нові таблиці + 2 nullable/default-колонки.


-- CreateEnum
CREATE TYPE "GradeSheetKind" AS ENUM ('REGULAR', 'RETAKE', 'COMMISSION');

-- CreateEnum
CREATE TYPE "GradeSheetStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "GradeSheetOutcome" AS ENUM ('GRADED', 'ABSENT', 'ABSENT_EXCUSED');

-- AlterTable
ALTER TABLE "semester_grades" ADD COLUMN     "grade_sheet_id" TEXT,
ADD COLUMN     "is_adjusted" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "grade_sheets" (
    "id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "curriculum_component_term_id" TEXT NOT NULL,
    "academic_year" TEXT NOT NULL,
    "semester_number" INTEGER NOT NULL,
    "kind" "GradeSheetKind" NOT NULL DEFAULT 'REGULAR',
    "status" "GradeSheetStatus" NOT NULL DEFAULT 'OPEN',
    "control_form" "TermControlForm" NOT NULL,
    "grade_scale" "GradeScale" NOT NULL,
    "number" VARCHAR(50),
    "control_date" DATE,
    "closed_at" TIMESTAMP(3),
    "closed_by_id" TEXT,
    "reopened_at" TIMESTAMP(3),
    "reopened_by_id" TEXT,
    "reopen_reason" VARCHAR(500),
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "grade_sheets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grade_sheet_entries" (
    "id" TEXT NOT NULL,
    "sheet_id" TEXT NOT NULL,
    "student_id" TEXT NOT NULL,
    "current_grade" INTEGER,
    "admitted" BOOLEAN NOT NULL DEFAULT true,
    "outcome" "GradeSheetOutcome",
    "final_grade" INTEGER,
    "national_grade" "NationalGrade",
    "semester_grade_id" TEXT,
    "updated_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "grade_sheet_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "annual_grades" (
    "id" TEXT NOT NULL,
    "student_id" TEXT NOT NULL,
    "curriculum_component_id" TEXT NOT NULL,
    "academic_year" TEXT NOT NULL,
    "value" INTEGER NOT NULL,
    "updated_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "annual_grades_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "grade_sheets_curriculum_component_term_id_idx" ON "grade_sheets"("curriculum_component_term_id");

-- CreateIndex
CREATE UNIQUE INDEX "grade_sheets_group_id_curriculum_component_term_id_academic_key" ON "grade_sheets"("group_id", "curriculum_component_term_id", "academic_year", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "grade_sheet_entries_semester_grade_id_key" ON "grade_sheet_entries"("semester_grade_id");

-- CreateIndex
CREATE INDEX "grade_sheet_entries_student_id_idx" ON "grade_sheet_entries"("student_id");

-- CreateIndex
CREATE UNIQUE INDEX "grade_sheet_entries_sheet_id_student_id_key" ON "grade_sheet_entries"("sheet_id", "student_id");

-- CreateIndex
CREATE INDEX "annual_grades_curriculum_component_id_idx" ON "annual_grades"("curriculum_component_id");

-- CreateIndex
CREATE UNIQUE INDEX "annual_grades_student_id_curriculum_component_id_academic_y_key" ON "annual_grades"("student_id", "curriculum_component_id", "academic_year");

-- CreateIndex
CREATE INDEX "semester_grades_grade_sheet_id_idx" ON "semester_grades"("grade_sheet_id");

-- AddForeignKey
ALTER TABLE "semester_grades" ADD CONSTRAINT "semester_grades_grade_sheet_id_fkey" FOREIGN KEY ("grade_sheet_id") REFERENCES "grade_sheets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grade_sheets" ADD CONSTRAINT "grade_sheets_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grade_sheets" ADD CONSTRAINT "grade_sheets_curriculum_component_term_id_fkey" FOREIGN KEY ("curriculum_component_term_id") REFERENCES "curriculum_component_terms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grade_sheets" ADD CONSTRAINT "grade_sheets_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grade_sheets" ADD CONSTRAINT "grade_sheets_reopened_by_id_fkey" FOREIGN KEY ("reopened_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grade_sheets" ADD CONSTRAINT "grade_sheets_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grade_sheet_entries" ADD CONSTRAINT "grade_sheet_entries_sheet_id_fkey" FOREIGN KEY ("sheet_id") REFERENCES "grade_sheets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grade_sheet_entries" ADD CONSTRAINT "grade_sheet_entries_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grade_sheet_entries" ADD CONSTRAINT "grade_sheet_entries_semester_grade_id_fkey" FOREIGN KEY ("semester_grade_id") REFERENCES "semester_grades"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grade_sheet_entries" ADD CONSTRAINT "grade_sheet_entries_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "annual_grades" ADD CONSTRAINT "annual_grades_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "annual_grades" ADD CONSTRAINT "annual_grades_curriculum_component_id_fkey" FOREIGN KEY ("curriculum_component_id") REFERENCES "curriculum_components"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "annual_grades" ADD CONSTRAINT "annual_grades_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

