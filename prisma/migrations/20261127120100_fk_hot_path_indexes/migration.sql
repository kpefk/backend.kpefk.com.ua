-- Індекси на FK-колонки гарячих шляхів (з 40 FK без провідного індексу).
--
-- students.group_id                     — ≥15 запитів «студенти групи» (журнал, відвідуваність, вибіркові, навантаження)
-- lesson_sessions.schedule_entry_id     — ON DELETE SET NULL: кожне перегенерування розкладу інакше сканує lesson_sessions на кожен видалений запис
-- tokens.user_id                        — пошук токенів 2FA / скидання пароля / зміни email
-- student_group_history.*               — історія студента, переведення групи, SET NULL при видаленні групи
-- *.curriculum_component_term_id,
-- working_curriculum_component_terms.component_term_id
--                                       — RESTRICT-перевірки при масовому видаленні термінів у редакторі планів
--
-- CONCURRENTLY: не блокує читання/запис (SHARE UPDATE EXCLUSIVE). Prisma 7 не
-- загортає файл міграції в транзакцію, тож CONCURRENTLY тут допустимий.
-- НЕ додавати сюди BEGIN/COMMIT та інші оператори.
--
-- IF NOT EXISTS — ідемпотентно. Але невдала побудова лишає INVALID-індекс, який
-- IF NOT EXISTS мовчки пропустить. Після deploy:
--   SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;  -- має бути 0 рядків
-- Якщо ні: DROP INDEX CONCURRENTLY "<name>"; prisma migrate resolve --rolled-back <ця міграція>; deploy.
--
-- Імена — дефолтні Prisma (з обрізанням до 63 символів), щоб не було drift.

CREATE INDEX CONCURRENTLY IF NOT EXISTS "students_group_id_idx" ON "students"("group_id");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "student_group_history_student_id_idx" ON "student_group_history"("student_id");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "student_group_history_from_group_id_idx" ON "student_group_history"("from_group_id");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "student_group_history_to_group_id_idx" ON "student_group_history"("to_group_id");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "lesson_sessions_schedule_entry_id_idx" ON "lesson_sessions"("schedule_entry_id");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "tokens_user_id_idx" ON "tokens"("user_id");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "schedule_entries_curriculum_component_term_id_idx" ON "schedule_entries"("curriculum_component_term_id");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "teacher_load_subject_assignments_curriculum_component_term__idx" ON "teacher_load_subject_assignments"("curriculum_component_term_id");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "diploma_supervision_assignments_curriculum_component_term_i_idx" ON "diploma_supervision_assignments"("curriculum_component_term_id");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "working_curriculum_component_terms_component_term_id_idx" ON "working_curriculum_component_terms"("component_term_id");
