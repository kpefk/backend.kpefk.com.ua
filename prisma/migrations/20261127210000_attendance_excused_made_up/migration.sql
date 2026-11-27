-- Електронний журнал, етап 1: відсутність з поважної причини (н/п) і відпрацювання пропуску.
-- Додає значення enum і nullable-колонку — існуючі дані не змінюються.

-- AlterEnum
ALTER TYPE "AttendanceStatus" ADD VALUE 'EXCUSED';

-- AlterTable
ALTER TABLE "attendance_records" ADD COLUMN "made_up_at" TIMESTAMP(3);
