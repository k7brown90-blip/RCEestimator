-- Commercial estimating M2: NECA labor units. Two statements the diff also produced were REMOVED by hand: DROP INDEX "PriceBookDraftEstimate_changeOrderForId_idx" and
-- ALTER TABLE "IssuedEstimate" ALTER COLUMN "selectedOptions" DROP DEFAULT. They are old schema/migration drift (earlier migrations note the same two) and nothing to do with this feature.

-- CreateEnum
CREATE TYPE "NecaEditionStatus" AS ENUM ('staged', 'active', 'retired');

-- AlterTable
ALTER TABLE "ComUpload" ADD COLUMN     "necaCode" TEXT,
ADD COLUMN     "necaTitle" TEXT,
ADD COLUMN     "target" TEXT NOT NULL DEFAULT 'PROJECT',
ALTER COLUMN "projectId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "NecaEdition" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "sourceFileSha256" TEXT NOT NULL,
    "sourceFileName" TEXT NOT NULL,
    "sourceBytes" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "status" "NecaEditionStatus" NOT NULL DEFAULT 'staged',
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "importedBy" TEXT NOT NULL,
    "parsedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    "retiredAt" TIMESTAMP(3),
    "retiredBy" TEXT,
    "reportJson" TEXT NOT NULL DEFAULT '{}',
    "pageCount" INTEGER NOT NULL DEFAULT 0,
    "parserRowCount" INTEGER,
    "independentRowCount" INTEGER,

    CONSTRAINT "NecaEdition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NecaSection" (
    "id" TEXT NOT NULL,
    "editionId" TEXT NOT NULL,
    "masterFormat" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "parentMasterFormat" TEXT,
    "division" INTEGER,
    "pageStart" INTEGER NOT NULL,
    "pageEnd" INTEGER NOT NULL,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "NecaSection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NecaHeading" (
    "id" TEXT NOT NULL,
    "editionId" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "parentId" TEXT,
    "title" TEXT NOT NULL,
    "depth" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "page" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "notes" TEXT,

    CONSTRAINT "NecaHeading_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NecaLaborUnit" (
    "id" TEXT NOT NULL,
    "editionId" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "headingId" TEXT,
    "stableKey" TEXT NOT NULL,
    "rowLabel" TEXT NOT NULL,
    "fullDescription" TEXT NOT NULL,
    "unitBasis" TEXT,
    "divisor" INTEGER,
    "rawNormal" DECIMAL(14,6),
    "rawDifficult" DECIMAL(14,6),
    "rawVeryDifficult" DECIMAL(14,6),
    "perUnitNormal" DECIMAL(20,10),
    "perUnitDifficult" DECIMAL(20,10),
    "perUnitVeryDifficult" DECIMAL(20,10),
    "page" INTEGER NOT NULL,
    "printedPage" INTEGER,
    "notes" TEXT,
    "revised" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL,
    "repeatOriginalKey" TEXT,
    "repeatNumberedKey" TEXT,
    "repeatConfirmedAt" TIMESTAMP(3),
    "repeatConfirmedBy" TEXT,

    CONSTRAINT "NecaLaborUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanyLaborUnit" (
    "id" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "unitBasis" TEXT NOT NULL,
    "divisor" INTEGER NOT NULL,
    "rawNormal" DECIMAL(14,6),
    "rawDifficult" DECIMAL(14,6),
    "rawVeryDifficult" DECIMAL(14,6),
    "perUnitNormal" DECIMAL(20,10),
    "perUnitDifficult" DECIMAL(20,10),
    "perUnitVeryDifficult" DECIMAL(20,10),
    "sourceNote" TEXT NOT NULL,
    "evidence" TEXT,
    "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveTo" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanyLaborUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NecaOverride" (
    "id" TEXT NOT NULL,
    "necaUnitId" TEXT NOT NULL,
    "rawNormal" DECIMAL(14,6),
    "rawDifficult" DECIMAL(14,6),
    "rawVeryDifficult" DECIMAL(14,6),
    "perUnitNormal" DECIMAL(20,10),
    "perUnitDifficult" DECIMAL(20,10),
    "perUnitVeryDifficult" DECIMAL(20,10),
    "reason" TEXT NOT NULL,
    "approvedBy" TEXT NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveTo" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NecaOverride_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "NecaEdition_code_key" ON "NecaEdition"("code");

-- CreateIndex
CREATE UNIQUE INDEX "NecaEdition_storageKey_key" ON "NecaEdition"("storageKey");

-- CreateIndex
CREATE INDEX "NecaEdition_status_idx" ON "NecaEdition"("status");

-- CreateIndex
CREATE INDEX "NecaEdition_sourceFileSha256_idx" ON "NecaEdition"("sourceFileSha256");

-- CreateIndex
CREATE INDEX "NecaSection_editionId_sortOrder_idx" ON "NecaSection"("editionId", "sortOrder");

-- CreateIndex
CREATE INDEX "NecaSection_editionId_division_idx" ON "NecaSection"("editionId", "division");

-- CreateIndex
CREATE INDEX "NecaHeading_editionId_sectionId_sortOrder_idx" ON "NecaHeading"("editionId", "sectionId", "sortOrder");

-- CreateIndex
CREATE INDEX "NecaHeading_sectionId_idx" ON "NecaHeading"("sectionId");

-- CreateIndex
CREATE INDEX "NecaHeading_parentId_idx" ON "NecaHeading"("parentId");

-- CreateIndex
CREATE INDEX "NecaLaborUnit_editionId_page_idx" ON "NecaLaborUnit"("editionId", "page");

-- CreateIndex
CREATE INDEX "NecaLaborUnit_editionId_printedPage_idx" ON "NecaLaborUnit"("editionId", "printedPage");

-- CreateIndex
CREATE INDEX "NecaLaborUnit_editionId_sectionId_sortOrder_idx" ON "NecaLaborUnit"("editionId", "sectionId", "sortOrder");

-- CreateIndex
CREATE INDEX "NecaLaborUnit_headingId_idx" ON "NecaLaborUnit"("headingId");

-- CreateIndex
CREATE INDEX "NecaLaborUnit_sectionId_idx" ON "NecaLaborUnit"("sectionId");

-- CreateIndex
CREATE UNIQUE INDEX "NecaLaborUnit_editionId_stableKey_key" ON "NecaLaborUnit"("editionId", "stableKey");

-- CreateIndex
CREATE INDEX "NecaOverride_necaUnitId_idx" ON "NecaOverride"("necaUnitId");

-- AddForeignKey
ALTER TABLE "NecaSection" ADD CONSTRAINT "NecaSection_editionId_fkey" FOREIGN KEY ("editionId") REFERENCES "NecaEdition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NecaHeading" ADD CONSTRAINT "NecaHeading_editionId_fkey" FOREIGN KEY ("editionId") REFERENCES "NecaEdition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NecaHeading" ADD CONSTRAINT "NecaHeading_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "NecaSection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NecaHeading" ADD CONSTRAINT "NecaHeading_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "NecaHeading"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NecaLaborUnit" ADD CONSTRAINT "NecaLaborUnit_editionId_fkey" FOREIGN KEY ("editionId") REFERENCES "NecaEdition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NecaLaborUnit" ADD CONSTRAINT "NecaLaborUnit_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "NecaSection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NecaLaborUnit" ADD CONSTRAINT "NecaLaborUnit_headingId_fkey" FOREIGN KEY ("headingId") REFERENCES "NecaHeading"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NecaOverride" ADD CONSTRAINT "NecaOverride_necaUnitId_fkey" FOREIGN KEY ("necaUnitId") REFERENCES "NecaLaborUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

