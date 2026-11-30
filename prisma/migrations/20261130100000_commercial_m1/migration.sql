-- CreateEnum
CREATE TYPE "ComWorkType" AS ENUM ('NEW_CONSTRUCTION', 'REMODEL', 'MIXED');

-- CreateEnum
CREATE TYPE "ComProjectStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "BidFileCategory" AS ENUM ('DRAWINGS', 'SPECS', 'ADDENDUM', 'QUOTE', 'OTHER');

-- CreateEnum
CREATE TYPE "ComJobState" AS ENUM ('queued', 'running', 'done', 'failed');

-- CreateEnum
CREATE TYPE "ComUploadState" AS ENUM ('open', 'completing', 'completed', 'aborted');

-- CreateTable
CREATE TABLE "ComProject" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "addressLine1" TEXT,
    "city" TEXT,
    "state" TEXT,
    "postalCode" TEXT,
    "workType" "ComWorkType" NOT NULL,
    "ownerName" TEXT,
    "architectName" TEXT,
    "occupancyNote" TEXT,
    "notes" TEXT,
    "status" "ComProjectStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ComProject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BidFile" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "category" "BidFileCategory" NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sha256" TEXT,
    "bytes" INTEGER NOT NULL,
    "mime" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BidFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComUpload" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "category" "BidFileCategory" NOT NULL,
    "storageKey" TEXT NOT NULL,
    "s3UploadId" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "totalBytes" INTEGER NOT NULL,
    "receivedBytes" INTEGER NOT NULL DEFAULT 0,
    "nextPartNumber" INTEGER NOT NULL DEFAULT 1,
    "partsJson" TEXT NOT NULL DEFAULT '[]',
    "state" "ComUploadState" NOT NULL DEFAULT 'open',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ComUpload_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComJob" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "state" "ComJobState" NOT NULL DEFAULT 'queued',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "message" TEXT,
    "resultJson" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ComJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComHistory" (
    "id" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "oldValue" TEXT,
    "newValue" TEXT,
    "by" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ComHistory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ComProject_status_createdAt_idx" ON "ComProject"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BidFile_storageKey_key" ON "BidFile"("storageKey");

-- CreateIndex
CREATE INDEX "BidFile_projectId_createdAt_idx" ON "BidFile"("projectId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ComUpload_storageKey_key" ON "ComUpload"("storageKey");

-- CreateIndex
CREATE INDEX "ComUpload_state_updatedAt_idx" ON "ComUpload"("state", "updatedAt");

-- CreateIndex
CREATE INDEX "ComUpload_projectId_idx" ON "ComUpload"("projectId");

-- CreateIndex
CREATE INDEX "ComJob_subjectType_subjectId_idx" ON "ComJob"("subjectType", "subjectId");

-- CreateIndex
CREATE INDEX "ComJob_state_createdAt_idx" ON "ComJob"("state", "createdAt");

-- CreateIndex
CREATE INDEX "ComHistory_entityType_entityId_at_idx" ON "ComHistory"("entityType", "entityId", "at");

-- AddForeignKey
ALTER TABLE "BidFile" ADD CONSTRAINT "BidFile_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "ComProject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComUpload" ADD CONSTRAINT "ComUpload_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "ComProject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

