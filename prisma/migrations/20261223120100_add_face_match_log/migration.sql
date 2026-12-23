-- CreateTable
CREATE TABLE "FaceMatchLog" (
    "id" VARCHAR(36) NOT NULL,
    "outcome" VARCHAR(20) NOT NULL,
    "employeeId" VARCHAR(36),
    "employeeName" TEXT,
    "confidence" DOUBLE PRECISION,
    "mode" VARCHAR(10),
    "operatorId" VARCHAR(36),
    "message" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isDeleted" TIMESTAMP(3),

    CONSTRAINT "FaceMatchLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FaceMatchLog_createdAt_idx" ON "FaceMatchLog"("createdAt");

-- CreateIndex
CREATE INDEX "FaceMatchLog_employeeId_createdAt_idx" ON "FaceMatchLog"("employeeId", "createdAt");

-- CreateIndex
CREATE INDEX "FaceMatchLog_outcome_createdAt_idx" ON "FaceMatchLog"("outcome", "createdAt");
