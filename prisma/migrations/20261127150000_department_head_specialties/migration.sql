-- Закріплення спеціальностей за завідувачем відділення (роль HEAD_OF_DEPARTMENT).
-- Нова таблиця, існуючі дані не зачіпаються.

-- CreateTable
CREATE TABLE "department_head_specialties" (
    "user_id" TEXT NOT NULL,
    "specialty_id" TEXT NOT NULL,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "department_head_specialties_pkey" PRIMARY KEY ("user_id","specialty_id")
);

-- CreateIndex
CREATE INDEX "department_head_specialties_specialty_id_idx" ON "department_head_specialties"("specialty_id");

-- AddForeignKey
ALTER TABLE "department_head_specialties" ADD CONSTRAINT "department_head_specialties_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "department_head_specialties" ADD CONSTRAINT "department_head_specialties_specialty_id_fkey" FOREIGN KEY ("specialty_id") REFERENCES "specialties"("id") ON DELETE CASCADE ON UPDATE CASCADE;
