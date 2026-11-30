-- Години призначень педнавантаження — дробові (екзамен 0.33/студ. = 8.91, а не 9),
-- як у тарифікації. Наявні цілі значення конвертуються без втрат.

-- AlterTable
ALTER TABLE "teacher_load_lesson_assignments" ALTER COLUMN "hours" SET DATA TYPE DECIMAL(7,2) USING "hours"::numeric;
