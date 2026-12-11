-- CreateEnum
CREATE TYPE "ElectiveChooser" AS ENUM ('STUDENT', 'INSTITUTION');

-- AlterEnum
ALTER TYPE "AdmissionBasis" ADD VALUE 'QUALIFIED_WORKER';
ALTER TYPE "AdmissionBasis" ADD VALUE 'JUNIOR_BACHELOR';
ALTER TYPE "AdmissionBasis" ADD VALUE 'HIGHER_EDUCATION';

-- AlterEnum
ALTER TYPE "EducationForm" ADD VALUE 'EVENING';
ALTER TYPE "EducationForm" ADD VALUE 'DISTANCE';
ALTER TYPE "EducationForm" ADD VALUE 'NETWORK';

-- DropIndex
DROP INDEX "student_individual_plans_student_id_key";

-- AlterTable
ALTER TABLE "curriculum_components" ADD COLUMN     "is_recognized_at_plan_level" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "recognition_note" TEXT;

-- AlterTable
ALTER TABLE "elective_blocks" ADD COLUMN     "chosen_by" "ElectiveChooser" NOT NULL DEFAULT 'STUDENT',
ADD COLUMN     "selection_ects" DECIMAL(6,2);

-- AlterTable
ALTER TABLE "specialties" ADD COLUMN     "non_formal_recognition_max_share" DECIMAL(4,3);

-- AlterTable
ALTER TABLE "student_individual_plans" ADD COLUMN     "academic_year" TEXT;

-- Наявні ІНП відносимо до навчального року, в якому їх створено (рік — з 1 вересня).
UPDATE "student_individual_plans"
SET "academic_year" = CASE
    WHEN EXTRACT(MONTH FROM "created_at") >= 9
        THEN EXTRACT(YEAR FROM "created_at")::int || '-' || (EXTRACT(YEAR FROM "created_at")::int + 1)
    ELSE (EXTRACT(YEAR FROM "created_at")::int - 1) || '-' || EXTRACT(YEAR FROM "created_at")::int
END;

ALTER TABLE "student_individual_plans" ALTER COLUMN "academic_year" SET NOT NULL;

-- CreateTable
CREATE TABLE "academic_certificates" (
    "id" TEXT NOT NULL,
    "student_id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "issued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT,
    "issued_by_id" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "academic_certificates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "academic_certificates_number_key" ON "academic_certificates"("number");

-- CreateIndex
CREATE INDEX "academic_certificates_student_id_idx" ON "academic_certificates"("student_id");

-- CreateIndex
CREATE INDEX "student_individual_plans_academic_year_idx" ON "student_individual_plans"("academic_year");

-- CreateIndex
CREATE UNIQUE INDEX "student_individual_plans_student_id_academic_year_key" ON "student_individual_plans"("student_id", "academic_year");

-- AddForeignKey
ALTER TABLE "academic_certificates" ADD CONSTRAINT "academic_certificates_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "academic_certificates" ADD CONSTRAINT "academic_certificates_issued_by_id_fkey" FOREIGN KEY ("issued_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
