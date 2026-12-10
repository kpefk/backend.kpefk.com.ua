-- AlterTable
ALTER TABLE "teacher_qualification_upgrades" ADD COLUMN     "document_type" TEXT,
ADD COLUMN     "ects_credits" DECIMAL(5,2),
ADD COLUMN     "edbo_pushed_at" TIMESTAMP(3);
