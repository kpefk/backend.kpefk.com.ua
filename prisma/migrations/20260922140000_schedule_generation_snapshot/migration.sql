-- Знімок розкладу групи перед генерацією — для «Скасувати генерацію» (Фаза 2).
-- Один знімок на розклад: нова генерація перезаписує, успішний відкат видаляє.
CREATE TABLE IF NOT EXISTS "schedule_generation_snapshots" (
    "id" TEXT NOT NULL,
    "schedule_id" TEXT NOT NULL,
    "entries" JSONB NOT NULL,
    "homeroom_day_of_week" INTEGER,
    "previous_generated_at" TIMESTAMP(3),
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "schedule_generation_snapshots_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "schedule_generation_snapshots_schedule_id_key"
    ON "schedule_generation_snapshots"("schedule_id");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'schedule_generation_snapshots_schedule_id_fkey'
    ) THEN
        ALTER TABLE "schedule_generation_snapshots"
            ADD CONSTRAINT "schedule_generation_snapshots_schedule_id_fkey"
            FOREIGN KEY ("schedule_id") REFERENCES "schedules"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
