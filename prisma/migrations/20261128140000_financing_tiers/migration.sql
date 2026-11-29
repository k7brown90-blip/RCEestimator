-- AlterTable
ALTER TABLE "FinancingFee" ADD COLUMN     "approvalNumber" TEXT,
ADD COLUMN     "depositDiscountCents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "depositUntickedIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "option" TEXT,
ADD COLUMN     "verifiedAt" TIMESTAMP(3),
ADD COLUMN     "verifiedBy" TEXT;

-- AlterTable
ALTER TABLE "IssuedEstimate" ADD COLUMN     "financingChoiceOption" TEXT,
ADD COLUMN     "financingChoicePlan" TEXT,
ADD COLUMN     "financingChosenAt" TIMESTAMP(3),
ADD COLUMN     "financingChosenBy" TEXT;

