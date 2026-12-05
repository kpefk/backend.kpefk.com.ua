-- Профілі викладачів (перенесення з kpefk.com.ua) + документи про освіту з ЄДЕБО
-- CreateEnum
CREATE TYPE "TeacherProfileSection" AS ENUM ('PEDAGOGICAL_ACTIVITY', 'PUBLICATION', 'ACHIEVEMENT', 'STUDENT_ACHIEVEMENT', 'EDUCATIONAL_WORK', 'ADDITIONAL_INFO');

-- AlterTable
ALTER TABLE "teachers" ADD COLUMN     "person_code" TEXT;

-- CreateTable
CREATE TABLE "teacher_profiles" (
    "teacher_id" TEXT NOT NULL,
    "photo_google_file_id" TEXT,
    "phone" TEXT,
    "public_email" TEXT,
    "social_links" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "education_synced_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "teacher_profiles_pkey" PRIMARY KEY ("teacher_id")
);

-- CreateTable
CREATE TABLE "teacher_profile_entries" (
    "id" TEXT NOT NULL,
    "teacher_id" TEXT NOT NULL,
    "section" "TeacherProfileSection" NOT NULL,
    "year" INTEGER,
    "text" TEXT NOT NULL,
    "order_index" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "teacher_profile_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "teacher_education_documents" (
    "id" TEXT NOT NULL,
    "teacher_id" TEXT NOT NULL,
    "edbo_document_id" INTEGER NOT NULL,
    "document_type_name" TEXT NOT NULL,
    "document_date_get" TIMESTAMP(3),
    "issued_by" TEXT,
    "year_end" INTEGER,
    "specialty_code" TEXT,
    "specialty_name" TEXT,
    "qualification_name" TEXT,
    "award_type_name" TEXT,
    "science_degree" TEXT,
    "science_speciality" TEXT,
    "dissertation_topic" TEXT,
    "academic_title" TEXT,
    "synced_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "teacher_education_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "teacher_profile_entries_teacher_id_section_idx" ON "teacher_profile_entries"("teacher_id", "section");

-- CreateIndex
CREATE UNIQUE INDEX "teacher_education_documents_teacher_id_edbo_document_id_key" ON "teacher_education_documents"("teacher_id", "edbo_document_id");

-- AddForeignKey
ALTER TABLE "teacher_profiles" ADD CONSTRAINT "teacher_profiles_teacher_id_fkey" FOREIGN KEY ("teacher_id") REFERENCES "teachers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teacher_profile_entries" ADD CONSTRAINT "teacher_profile_entries_teacher_id_fkey" FOREIGN KEY ("teacher_id") REFERENCES "teachers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teacher_education_documents" ADD CONSTRAINT "teacher_education_documents_teacher_id_fkey" FOREIGN KEY ("teacher_id") REFERENCES "teachers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

