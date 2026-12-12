-- AlterTable
ALTER TABLE "students" ADD COLUMN     "base_qualification_name" TEXT,
ADD COLUMN     "budget_year" INTEGER,
ADD COLUMN     "edu_program_choose_date" TIMESTAMP(3),
ADD COLUMN     "enroll_info" TEXT,
ADD COLUMN     "history_type_name" TEXT,
ADD COLUMN     "is_legal_entity_payment" BOOLEAN,
ADD COLUMN     "order_of_enrollment_id" INTEGER,
ADD COLUMN     "source_type_name" TEXT,
ADD COLUMN     "specialization_name" TEXT,
ADD COLUMN     "status_history_synced_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "student_education_statuses" (
    "id" TEXT NOT NULL,
    "student_id" TEXT NOT NULL,
    "education_history_id" INTEGER NOT NULL,
    "history_type_id" INTEGER NOT NULL,
    "history_type_name" TEXT,
    "date_begin" TIMESTAMP(3),
    "date_end" TIMESTAMP(3),
    "is_blocked" BOOLEAN NOT NULL DEFAULT false,
    "education_form_name" TEXT,
    "payment_type_name" TEXT,
    "speciality_name" TEXT,
    "study_program_name" TEXT,
    "cancel_education_type_id" INTEGER,
    "expel_education_type_name" TEXT,
    "academic_leave_type_id" INTEGER,
    "academic_leave_type_name" TEXT,
    "description" TEXT,
    "reinstatement_reason" TEXT,
    "modify_date" TIMESTAMP(3),
    "synced_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_education_statuses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "student_education_statuses_education_history_id_key" ON "student_education_statuses"("education_history_id");

-- CreateIndex
CREATE INDEX "student_education_statuses_student_id_date_begin_idx" ON "student_education_statuses"("student_id", "date_begin");

-- AddForeignKey
ALTER TABLE "student_education_statuses" ADD CONSTRAINT "student_education_statuses_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;

