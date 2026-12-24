-- Персональні API-ключі з вибраними правами. Наявні токени застосунків
-- лишаються APP: діють з усіма правами ролі, як і раніше.

-- CreateEnum
CREATE TYPE "ApiTokenKind" AS ENUM ('APP', 'PERSONAL');

-- AlterTable
ALTER TABLE "api_tokens" ADD COLUMN     "kind" "ApiTokenKind" NOT NULL DEFAULT 'APP',
ADD COLUMN     "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[];
