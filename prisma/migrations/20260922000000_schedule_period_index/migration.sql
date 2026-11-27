-- Найгарячіший фільтр модуля розкладу: вибірка занять періоду по ВСІХ групах
-- (розрахунок конфліктів, зведений перегляд «Усі групи», крос-перегляди,
-- генератор). Наявний unique має префікс group_id і для запиту без групи
-- не використовується.
--
-- IF NOT EXISTS — бо індекс міг бути створений вручну на наявних тірах.
CREATE INDEX IF NOT EXISTS "schedules_academic_year_semester_number_idx"
    ON "schedules"("academic_year", "semester_number");
