-- Знімає каскадне видалення з User → Student / Teacher / AuditLog.
--
-- Student і Teacher — записи з ЄДЕБО, які ніколи не видаляються (лише статус /
-- isActive). Cascade з users стирав би запис разом з усім піддеревом (історія
-- груп, плани, оцінки, підгрупи). RESTRICT робить ручне видалення користувача
-- з прив'язаним студентом/викладачем помилкою FK замість тихої втрати даних.
-- AuditLog: user_id стає nullable, ON DELETE SET NULL — журнал переживає
-- видалення користувача.
--
-- Дані не змінюються: ті самі колонки й ті самі посилання.
--
-- Явна транзакція: Prisma 7 НЕ загортає файл міграції в транзакцію, а збій між
-- DROP і ADD CONSTRAINT залишив би таблицю без FK. lock_timeout — щоб за
-- наявності довгого запиту міграція відкотилася, а не вишикувала за собою весь
-- трафік (ACCESS EXCLUSIVE на students/teachers/audit_logs/users до COMMIT).
--
-- Ідемпотентно: DROP ... IF EXISTS + ADD, DROP NOT NULL — повторний запуск безпечний.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Student → User: CASCADE → RESTRICT
ALTER TABLE "students" DROP CONSTRAINT IF EXISTS "students_user_id_fkey";
ALTER TABLE "students" ADD CONSTRAINT "students_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Teacher → User: CASCADE → RESTRICT
ALTER TABLE "teachers" DROP CONSTRAINT IF EXISTS "teachers_user_id_fkey";
ALTER TABLE "teachers" ADD CONSTRAINT "teachers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AuditLog → User: CASCADE → SET NULL (user_id nullable)
ALTER TABLE "audit_logs" ALTER COLUMN "user_id" DROP NOT NULL;
ALTER TABLE "audit_logs" DROP CONSTRAINT IF EXISTS "audit_logs_user_id_fkey";
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
