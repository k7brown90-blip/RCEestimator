-- CreateTable
CREATE TABLE "RceLaborAssembly" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "headingId" TEXT,
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "voidedAt" TIMESTAMP(3),
    "voidedBy" TEXT,
    "voidReason" TEXT,

    CONSTRAINT "RceLaborAssembly_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RceLaborAssemblyLine" (
    "id" TEXT NOT NULL,
    "assemblyId" TEXT NOT NULL,
    "necaUnitId" TEXT NOT NULL,
    "stableKey" TEXT NOT NULL,
    "quantity" DECIMAL(14,4) NOT NULL,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "RceLaborAssemblyLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RceLaborAssembly_voidedAt_idx" ON "RceLaborAssembly"("voidedAt");

-- CreateIndex
CREATE INDEX "RceLaborAssembly_nameKey_idx" ON "RceLaborAssembly"("nameKey");

-- CreateIndex
CREATE INDEX "RceLaborAssembly_sectionId_idx" ON "RceLaborAssembly"("sectionId");

-- CreateIndex
CREATE INDEX "RceLaborAssembly_headingId_idx" ON "RceLaborAssembly"("headingId");

-- CreateIndex
CREATE INDEX "RceLaborAssemblyLine_necaUnitId_idx" ON "RceLaborAssemblyLine"("necaUnitId");

-- CreateIndex
CREATE UNIQUE INDEX "RceLaborAssemblyLine_assemblyId_necaUnitId_key" ON "RceLaborAssemblyLine"("assemblyId", "necaUnitId");

-- AddForeignKey
ALTER TABLE "RceLaborAssembly" ADD CONSTRAINT "RceLaborAssembly_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "NecaSection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RceLaborAssembly" ADD CONSTRAINT "RceLaborAssembly_headingId_fkey" FOREIGN KEY ("headingId") REFERENCES "NecaHeading"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RceLaborAssemblyLine" ADD CONSTRAINT "RceLaborAssemblyLine_assemblyId_fkey" FOREIGN KEY ("assemblyId") REFERENCES "RceLaborAssembly"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RceLaborAssemblyLine" ADD CONSTRAINT "RceLaborAssemblyLine_necaUnitId_fkey" FOREIGN KEY ("necaUnitId") REFERENCES "NecaLaborUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

