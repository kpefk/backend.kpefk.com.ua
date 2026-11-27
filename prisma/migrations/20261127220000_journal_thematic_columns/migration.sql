-- Електронний журнал, етап 2: тематичні оцінки / проміжні атестації
-- (Положення про оцінювання КПЕФК п.2.5, 3.4–3.14). Лише нові таблиці.

-- CreateEnum
CREATE TYPE "JournalColumnKind" AS ENUM ('THEMATIC');

-- CreateTable
CREATE TABLE "journal_columns" (
    "id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "curriculum_component_term_id" TEXT NOT NULL,
    "academic_year" TEXT NOT NULL,
    "semester_number" INTEGER NOT NULL,
    "kind" "JournalColumnKind" NOT NULL DEFAULT 'THEMATIC',
    "title" VARCHAR(200) NOT NULL,
    "date" DATE NOT NULL,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "journal_columns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_column_grades" (
    "id" TEXT NOT NULL,
    "column_id" TEXT NOT NULL,
    "student_id" TEXT NOT NULL,
    "value" INTEGER,
    "not_attested" BOOLEAN NOT NULL DEFAULT false,
    "comment" VARCHAR(1000),
    "updated_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "journal_column_grades_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "journal_columns_group_id_curriculum_component_term_id_acade_idx" ON "journal_columns"("group_id", "curriculum_component_term_id", "academic_year", "semester_number");

-- CreateIndex
CREATE INDEX "journal_columns_curriculum_component_term_id_idx" ON "journal_columns"("curriculum_component_term_id");

-- CreateIndex
CREATE INDEX "journal_column_grades_student_id_idx" ON "journal_column_grades"("student_id");

-- CreateIndex
CREATE UNIQUE INDEX "journal_column_grades_column_id_student_id_key" ON "journal_column_grades"("column_id", "student_id");

-- AddForeignKey
ALTER TABLE "journal_columns" ADD CONSTRAINT "journal_columns_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_columns" ADD CONSTRAINT "journal_columns_curriculum_component_term_id_fkey" FOREIGN KEY ("curriculum_component_term_id") REFERENCES "curriculum_component_terms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_columns" ADD CONSTRAINT "journal_columns_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_column_grades" ADD CONSTRAINT "journal_column_grades_column_id_fkey" FOREIGN KEY ("column_id") REFERENCES "journal_columns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_column_grades" ADD CONSTRAINT "journal_column_grades_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_column_grades" ADD CONSTRAINT "journal_column_grades_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
