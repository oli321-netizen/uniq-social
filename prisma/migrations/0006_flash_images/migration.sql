-- CreateTable
CREATE TABLE "FlashImage" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "teamId" TEXT,
    "name" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "size" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FlashImage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FlashImage_userId_idx" ON "FlashImage"("userId");

-- CreateIndex
CREATE INDEX "FlashImage_teamId_idx" ON "FlashImage"("teamId");

-- AddForeignKey
ALTER TABLE "FlashImage" ADD CONSTRAINT "FlashImage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
