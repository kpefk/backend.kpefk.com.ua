-- Планові години дипломного керівництва з тарифікації (керівництво + загальне
-- керівництво ДП + консультування). NULL — як раніше, max_supervisions × 16.

-- AlterTable
ALTER TABLE "diploma_supervision_quotas" ADD COLUMN IF NOT EXISTS "planned_hours" DECIMAL(7,2);
