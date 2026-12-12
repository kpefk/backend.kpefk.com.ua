-- Ставка з картки ЄДЕБО — підказка; чинна ставка лишається в teachers.rate.
ALTER TABLE "teachers" ADD COLUMN IF NOT EXISTS "edbo_staff_rate" DECIMAL(3,2);
