-- CreateTable
CREATE TABLE "diploma_supervision_quotas" (
    "id" TEXT NOT NULL,
    "teacher_id" TEXT NOT NULL,
    "academic_year" TEXT NOT NULL,
    "max_supervisions" INTEGER NOT NULL,
    "notes" TEXT,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "diploma_supervision_quotas_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "diploma_supervision_quotas_teacher_id_academic_year_key" ON "diploma_supervision_quotas"("teacher_id", "academic_year");

-- AddForeignKey
ALTER TABLE "diploma_supervision_quotas" ADD CONSTRAINT "diploma_supervision_quotas_teacher_id_fkey" FOREIGN KEY ("teacher_id") REFERENCES "teachers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diploma_supervision_quotas" ADD CONSTRAINT "diploma_supervision_quotas_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
