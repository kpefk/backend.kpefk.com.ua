-- CreateTable
CREATE TABLE "diploma_review_loads" (
    "id" TEXT NOT NULL,
    "teacher_id" TEXT NOT NULL,
    "academic_year" TEXT NOT NULL,
    "hours" DECIMAL(6,2) NOT NULL,
    "notes" TEXT,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "diploma_review_loads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "diploma_review_loads_teacher_id_academic_year_key" ON "diploma_review_loads"("teacher_id", "academic_year");

-- AddForeignKey
ALTER TABLE "diploma_review_loads" ADD CONSTRAINT "diploma_review_loads_teacher_id_fkey" FOREIGN KEY ("teacher_id") REFERENCES "teachers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diploma_review_loads" ADD CONSTRAINT "diploma_review_loads_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
