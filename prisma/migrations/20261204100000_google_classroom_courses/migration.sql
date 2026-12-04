-- Курси Google Classroom, створені MyKPEFK (фаза 1 інтеграції): дисципліна групи
-- на навчальний рік; склад студентів синхронізується з групою/підгрупою.
-- CreateEnum
CREATE TYPE "GoogleClassroomCourseState" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateTable
CREATE TABLE "google_classroom_courses" (
    "id" TEXT NOT NULL,
    "google_course_id" TEXT NOT NULL,
    "alternate_link" TEXT,
    "name" VARCHAR(750) NOT NULL,
    "group_id" TEXT NOT NULL,
    "component_id" TEXT NOT NULL,
    "academic_year" TEXT NOT NULL,
    "subgroup_number" INTEGER NOT NULL DEFAULT 0,
    "owner_teacher_id" TEXT NOT NULL,
    "state" "GoogleClassroomCourseState" NOT NULL DEFAULT 'ACTIVE',
    "last_synced_at" TIMESTAMP(3),
    "last_sync_error" VARCHAR(1000),
    "skipped_students" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "google_classroom_courses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "google_classroom_courses_google_course_id_key" ON "google_classroom_courses"("google_course_id");

-- CreateIndex
CREATE INDEX "google_classroom_courses_owner_teacher_id_idx" ON "google_classroom_courses"("owner_teacher_id");

-- CreateIndex
CREATE INDEX "google_classroom_courses_component_id_idx" ON "google_classroom_courses"("component_id");

-- CreateIndex
CREATE INDEX "google_classroom_courses_academic_year_state_idx" ON "google_classroom_courses"("academic_year", "state");

-- CreateIndex
CREATE UNIQUE INDEX "google_classroom_courses_group_id_component_id_academic_yea_key" ON "google_classroom_courses"("group_id", "component_id", "academic_year", "subgroup_number");

-- AddForeignKey
ALTER TABLE "google_classroom_courses" ADD CONSTRAINT "google_classroom_courses_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "google_classroom_courses" ADD CONSTRAINT "google_classroom_courses_component_id_fkey" FOREIGN KEY ("component_id") REFERENCES "curriculum_components"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "google_classroom_courses" ADD CONSTRAINT "google_classroom_courses_owner_teacher_id_fkey" FOREIGN KEY ("owner_teacher_id") REFERENCES "teachers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "google_classroom_courses" ADD CONSTRAINT "google_classroom_courses_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

