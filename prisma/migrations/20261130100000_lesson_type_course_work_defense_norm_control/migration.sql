-- Педнавантаження: перевірка курсових робіт (0.33 год/здобувача, 2 викладачі) і
-- нормоконтроль дипломних робіт (1 год/здобувача) — як у тарифікації коледжу.

-- AlterEnum
ALTER TYPE "LessonType" ADD VALUE IF NOT EXISTS 'COURSE_WORK_DEFENSE';
ALTER TYPE "LessonType" ADD VALUE IF NOT EXISTS 'NORM_CONTROL';
